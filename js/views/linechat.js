// LINE 整理（#/linechat?id=案件）：選匯出的聊天記錄 → 自動遮蔽、送給 AI 轉接程式（js/lineAi.js）→ 預覽案件欄位 → 勾選後匯入。
// 離開手機的只有自動遮蔽後的文字；代號是誰、電話對照都留在這一頁。
// AI 不能用時，或使用者選「自己整理」：人工檢查遮蔽 → 複製，或存成每日搜救紀錄。
// 對話和名字只放在這個檔案的 work 變數裡：不寫進 IndexedDB、localStorage、使用記錄或雲端，離開這一頁就清掉。
// 所以這裡出錯時不能把內容放進錯誤訊息（js/log.js 會記下來並上傳）。
import { esc, toast, copyText, pickFile, sheet, closeSheet, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { state as cloud, onChange } from '../cloud.js';
import { watchTeam } from '../callout.js';
import { canUseLine, saveDay, saveFields } from '../linechat.js';
import { hasLineAi, openModels, extract } from '../lineAi.js';
import { modelOf, pickModel, sentTo, errorText } from '../lib/lineAi.js';
import { MAX_PARTS, MAX_DAY, labelledNames, maskedLines, splitParts, halve, readJson, toFields, fieldRows, fixValue } from '../lib/lineCase.js';
import { parseChat, inRange } from '../lib/lineChat.js';
import { createMasker, caseNames, fold } from '../lib/lineMask.js';
import { chatText, draftFor, dayEntries, dayTitle, entriesOn } from '../lib/lineRecord.js';
import { page, leave, busy, fld, showErrors } from './people.js';
import { fieldName } from './editor.js';

const PAGE = 100; // 檢查時一段幾則
const MAX_MB = 20;
const TEAM_WAIT = 4000; // 等召集名單（非搜救員的姓名）最多多久

export const linechatHref = (c) => `#/linechat?id=${encodeURIComponent(c.id)}`;
export { canUseLine };

let work = null; // { chat, mask, from, to, step, teamMissing }，自己整理：{ list, at, seen, checked, drafts, day }，AI：{ ai }（見 startAi）
let self = false; // 選了「不用 AI，自己整理」：之後選的檔案都不送出
let open = null; // 現在開放的模型編號；null：還沒問到
let free = []; // 其中的免費版：Google 會拿內容去訓練，只能放虛構對話
let model = null; // 要用哪個 AI。關掉 App 前都記得
let stop = () => {};
let asking = null; // 正在等 AI 整理：{ quit }
const quitAsking = () => {
  asking?.quit.abort();
  asking = null;
};
export function destroy() {
  quitAsking();
  stop();
  stop = () => {};
  if (work) toast('LINE 對話已經清掉');
  work = null;
  self = false;
  leave();
}

const H1 = '<h1 class="page-title">LINE 整理</h1>';
const stepHtml = (n, title) => `<p class="muted small">第 ${n} 步，共 3 步</p><h2 class="lc-step" tabindex="-1">${title}</h2>`;
const count = (n) => n.toLocaleString('en-US');

// ---------- 檢查畫面：一則訊息 ----------
const maskBtn = (s, extra) => `<button type="button" class="lc-mask" ${extra} aria-label="${esc(s.code)}，已遮蔽，按一下可以取消">${esc(s.code)}</button>`;
function bodyHtml(m, mask) {
  let at = 0;
  let html = '';
  const plain = (end) => end > at && (html += `<span data-s="${at}" data-e="${end}">${esc(m.text.slice(at, end))}</span>`);
  for (const s of mask.spans(m)) {
    plain(s.start);
    html += maskBtn(s, `data-s="${s.start}" data-e="${s.end}"`);
    at = s.end;
  }
  plain(m.text.length);
  return html;
}
export function messageHtml(m, mask) {
  const code = m.name && mask.speaker(m.name);
  const who = !m.name ? '' : code === m.name ? ` <button type="button" class="lc-mask off" data-who aria-label="${esc(code)}，沒有遮蔽，按一下可以遮住">${esc(code)}</button>` : ` ${maskBtn({ code }, 'data-who')}`;
  return `<li class="lc-msg" data-i="${m.i}" tabindex="-1"><div class="lc-head"><time>${m.time}</time>${who}</div><p class="lc-text">${bodyHtml(m, mask)}</p></li>`;
}

// 選取的文字在哪一則、第幾個字到第幾個字。沒選、或跨了好幾則回傳 null／'many'
function readSelection(box) {
  const sel = document.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!box.contains(r.commonAncestorContainer) && !r.intersectsNode(box)) return null;
  const hits = [];
  for (const p of box.querySelectorAll('.lc-text')) {
    if (!r.intersectsNode(p)) continue;
    let start = Infinity;
    let end = -1;
    for (const el of p.children) {
      if (!r.intersectsNode(el)) continue;
      const from = Number(el.dataset.s);
      const isText = el.matches('span');
      const s = isText && r.startContainer === el.firstChild ? from + r.startOffset : from;
      const e = isText && r.endContainer === el.firstChild ? from + r.endOffset : Number(el.dataset.e);
      if (e <= s) continue;
      start = Math.min(start, s);
      end = Math.max(end, e);
    }
    if (end > start) hits.push({ i: Number(p.closest('.lc-msg').dataset.i), start, end });
  }
  return hits.length > 1 ? 'many' : hits[0] || null;
}

// 開放兩個以上才有得選
const modelField = () => {
  const m = modelOf(model);
  if (!m) return '';
  if (open.length < 2) return `<p class="small" style="margin-top:10px">使用的 AI：<b>${esc(m.name)}</b>（${esc(m.by)}），一段大約 ${m.secs} 秒。</p>`;
  return fld('model', '用哪個 AI', `<select id="f-model">${open.map(modelOf).map((x) => `<option value="${x.id}" ${x.id === model ? 'selected' : ''}>${esc(x.name)}・${free.includes(x.id) ? '免費測試' : `約 ${x.secs} 秒`}</option>`).join('')}</select>`, `遮蔽後的對話會送到 <span data-to>${sentTo(m)}</span>。整理一段大約要 <span data-secs>${m.secs}</span> 秒。`)
    + `<p class="banner err" data-free role="status" style="margin-top:8px" ${free.includes(model) ? '' : 'hidden'}><span><b>免費版只能用虛構的對話。</b>Google 會拿內容去改進產品，也可能有人看到。</span></p>`;
};
async function loadModels() {
  const r = await openModels();
  if (r) ({ open, free } = r);
  model = pickModel(open, model);
}

export async function render(el, app) {
  destroy();
  const { root, alive } = page(el);
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || app.current?.id;
  const find = () => app.cases.find((x) => x.id === id);
  let c = find();
  let base = null; // 預覽要匯入的欄位時，手機裡存的這個案件
  let team = null; // 召集核准的人（含非搜救員）；null：還沒讀到或讀不到
  let offTeam = null;
  let heard = () => {};
  const teamReady = new Promise((r) => (heard = r));

  const focusStep = () => {
    window.scrollTo(0, 0);
    root.querySelector('.lc-step')?.focus({ preventScroll: true });
  };
  const backLink = () => `<div class="btn-row"><a class="btn" href="#/case?id=${encodeURIComponent(id || '')}">回案件設定</a></div>`;

  let drawn = false; // 畫面現在是不是可以用的樣子
  function draw() {
    drawn = canUseLine(c);
    if (!drawn) {
      const why = !cloud.user ? '請先登入。' : !cloud.role && cloud.status !== 'denied' ? '正在確認你的權限…' : '只有幹部和這個案件的帶隊官可以用。';
      root.innerHTML = `${H1}<div class="card empty"><p>${why}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
      return;
    }
    if (!work?.step) return drawPick();
    if (work.step === 'ai') return drawWait();
    if (work.step === 'fields') return drawFields();
    if (work.step === 2) return drawCheck();
    drawResult();
  }

  // ---------- 第 1 步：選檔案與日期 ----------
  function drawPick() {
    const chat = work?.chat;
    const useAi = hasLineAi() && !self;
    const opts = (sel) => chat.days.map((d) => `<option value="${d.date}" ${d.date === sel ? 'selected' : ''}>${dayTitle(d.date)}・${count(d.count)} 則</option>`).join('');
    root.innerHTML = `${H1}
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      ${useAi ? `<div class="banner plain" role="note">${icon('alert')}<span><b>選好檔案就會送給 AI 整理，送出後收不回來。</b>App 會先把電話、身分證字號和認得的姓名換成代號，再送到 <span data-to>${sentTo(modelOf(model))}</span>。<b>暱稱、地址和名單外的姓名可能沒遮到。</b></span></div>`
    : `<div class="banner plain" role="note">${icon('eyeOff')}<span><b>${work?.sent ? '剛才已經把遮蔽後的對話送給 AI，接下來的不會再送出。' : '對話只留在這一頁，不會上傳。'}</b>離開這一頁就會清掉，要重新選檔案。</span></div>`}
      <section class="card">
        ${useAi ? '<h2 class="lc-step" tabindex="-1">選擇聊天記錄</h2>' : stepHtml(1, '選擇聊天記錄')}
        <p class="small">先在 LINE 群組的設定按「傳送聊天記錄」，存成檔案。</p>
        ${useAi ? `<div id="lcModel">${modelField()}</div>` : ''}
        <button type="button" class="btn ${chat ? '' : 'primary'}" style="width:100%;margin-top:10px" id="lcPick">${icon('folder')}${chat ? '換一個檔案' : '選擇檔案（.txt）'}</button>
        <div id="lcErr" role="alert"></div>
        ${useAi ? '<p class="muted small" style="margin-top:10px">整理好會先給你看要匯入哪些案件欄位，你按「匯入」才會存。</p><button type="button" class="btn" style="width:100%;margin-top:10px" id="lcSelf">不用 AI，自己整理</button>' : ''}
        ${chat ? `<p style="margin-top:14px" role="status"><b>讀到 ${count(chat.messages.length)} 則訊息，共 ${chat.days.length} 天</b></p>
        <form id="lcRange">
          ${fld('from', '從哪一天', `<select id="f-from">${opts(work.from)}</select>`)}
          ${fld('to', '到哪一天', `<select id="f-to">${opts(work.to)}</select>`)}
          <p class="muted small" id="lcCount" role="status" style="margin-top:8px"></p>
          <button type="submit" class="btn primary" style="width:100%;margin-top:12px">開始檢查</button>
        </form>` : ''}
      </section>
      ${backLink()}`;
    root.querySelector('#lcPick').onclick = (e) => choose(e.currentTarget);
    root.querySelector('#lcSelf')?.addEventListener('click', selfMade);
    listenModel();
    const form = root.querySelector('#lcRange');
    if (!form) return;
    const pick = () => [form.querySelector('#f-from').value, form.querySelector('#f-to').value];
    const show = () => {
      const n = inRange(chat.messages, ...pick()).length;
      form.querySelector('#lcCount').textContent = n ? `${count(n)} 則訊息，要分 ${count(Math.ceil(n / PAGE))} 段檢查` : '';
    };
    form.onchange = () => {
      showErrors(form, {});
      show();
    };
    show();
    form.onsubmit = (e) => {
      e.preventDefault();
      const [from, to] = pick();
      if (showErrors(form, from > to ? { to: '結束的日子要在開始之後' } : {})) return;
      Object.assign(work, { from, to, step: 2, list: inRange(chat.messages, from, to), at: 0, seen: new Set(), checked: false, drafts: new Map(), day: null });
      draw();
      focusStep();
    };
  }

  const showTo = () => root.querySelectorAll('[data-to]').forEach((x) => (x.textContent = sentTo(modelOf(model))));
  const okFree = () => !free.includes(model) || confirmBox('這是虛構的對話嗎？免費版的內容 Google 會拿去改進產品，也可能有人看到。真實案件請改選 GPT-OSS。', { ok: '是虛構的，送出' });
  function listenModel() {
    const sel = root.querySelector('#f-model');
    if (!sel) return;
    sel.onchange = () => {
      model = sel.value;
      showTo();
      root.querySelectorAll('[data-secs]').forEach((x) => (x.textContent = modelOf(model).secs));
      root.querySelectorAll('[data-free]').forEach((x) => (x.hidden = !free.includes(model)));
    };
  }
  // 進頁面後才問得到有哪些 AI，只補這一塊，不重畫整頁
  async function showModels() {
    await loadModels();
    const box = alive() && root.querySelector('#lcModel');
    if (!box) return;
    box.innerHTML = modelField();
    showTo();
    listenModel();
  }

  async function choose(btn) {
    const file = await pickFile('.txt,text/plain');
    if (!file || !alive()) return;
    const fail = (msg) => alive() && (root.querySelector('#lcErr').innerHTML = `<p class="banner err">${msg}</p>`);
    if (file.size > MAX_MB * 1048576) return fail(`檔案超過 ${MAX_MB} MB，不像 LINE 的聊天記錄。`);
    let next = null;
    try {
      next = await busy(btn, '讀取中…', async () => {
        const chat = parseChat(await file.text());
        if (!chat.messages.length) return null;
        await Promise.race([teamReady, new Promise((r) => setTimeout(r, TEAM_WAIT))]);
        const mask = createMasker({ known: [...caseNames(c, (team || []).map((t) => t.name)), ...labelledNames(chat.messages.map((m) => m.text))], speakers: chat.names, texts: chat.messages.map((m) => m.text) });
        return { chat, mask, from: chat.days[0].date, to: chat.days.at(-1).date, step: 0, teamMissing: cloud.restricted && (!team || (!team.length && !navigator.onLine)) };
      });
    } catch {
      next = null; // 錯誤內容可能帶到對話，不記錄也不顯示
    }
    btn.disabled = false; // 離線也能選檔案
    if (!alive() || !canUseLine(c)) return;
    if (!next) return fail('讀不出訊息。請確認選的是 LINE「傳送聊天記錄」存下來的 .txt 檔。');
    if (hasLineAi() && !self && !(await okFree())) return;
    if (!alive() || !canUseLine(c)) return;
    quitAsking();
    work = next;
    if (hasLineAi() && !self) return startAi();
    draw();
    root.querySelector('#f-from').focus({ preventScroll: true });
  }

  // ---------- 用 AI 整理成案件欄位 ----------
  // work.ai：{ queue 還沒送的段, done 整理好的段, model, phones, short 只整理後面幾天, err, fields, picked, edit, saving }
  function startAi() {
    const { lines, phones } = maskedLines(inRange(work.chat.messages, work.from, work.to), work.mask);
    const parts = splitParts(lines);
    const queue = parts.slice(-MAX_PARTS);
    work.ai = { queue, done: [], model, phones, short: queue.length < parts.length, err: queue.length ? '' : 'none', fields: [], picked: new Set(), edit: null, saving: false, saved: 0 };
    if (work.ai.short) work.from = queue[0].lines[0].date;
    work.step = 'ai';
    if (queue.length) runAi();
    else draw();
    focusStep();
  }

  async function runAi() {
    const mine = work;
    const { ai } = mine;
    const job = { quit: new AbortController() };
    const gone = () => asking !== job || work !== mine || mine.ai !== ai || !alive();
    asking = job;
    ai.err = '';
    drawWait();
    const fail = async (code) => {
      // 選的 AI 剛被關掉：重新問有哪些，讓人看過再送，不自己換成別家
      if (code === 'off') await loadModels();
      if (gone()) return;
      asking = null;
      ai.err = code;
      drawWait();
      root.querySelector('#lcAgain')?.focus({ preventScroll: true });
    };
    if (!ai.model) {
      await loadModels();
      if (gone()) return;
      if (!model) return fail(open ? 'off' : 'offline');
      ai.model = model;
      drawWait();
    }
    while (ai.queue.length) {
      const part = ai.queue[0];
      mine.sent = true;
      const r = await extract({ caseId: id, model: ai.model, text: part.text, signal: job.quit.signal });
      if (gone()) return;
      const data = r.error ? null : readJson(r.text);
      if (!data) {
        // 太長寫不完，或寫壞了：切成兩半再試
        const half = !r.error || ['empty', 'timeout'].includes(r.error) ? halve(part) : null;
        if (!half) return fail(r.error || 'empty');
        ai.queue.splice(0, 1, ...half);
      } else {
        ai.queue.shift();
        ai.done.push({ ...part, data });
      }
      drawWait();
    }
    asking = null;
    showFields();
  }

  function drawWait() {
    const { ai } = work;
    const total = ai.queue.length + ai.done.length;
    if (!ai.err) {
      root.innerHTML = `${H1}<section class="card"><h2 class="lc-step" tabindex="-1">${ai.model ? esc(modelOf(ai.model).name) : 'AI'} 整理中…</h2>
        <p role="status">${total > 1 ? `正在整理第 ${ai.done.length + 1} 段，共 ${total} 段。` : ''}${ai.model ? `大約還要 ${count(modelOf(ai.model).secs * ai.queue.length)} 秒。` : '正在連線…'}</p>
        <progress class="lc-wait" max="${total}" value="${ai.done.length}" aria-label="整理進度"></progress>
        <p class="muted small">請留在這一頁，離開就要重新選檔案。</p>
        <button type="button" class="btn" style="width:100%;margin-top:10px" id="lcStop">取消</button></section>`;
      root.querySelector('#lcStop').onclick = () => {
        quitAsking();
        work = null;
        draw();
        focusStep();
      };
      return;
    }
    const none = ai.err === 'none';
    root.innerHTML = `${H1}<section class="card"><h2 class="lc-step" tabindex="-1">${none ? '沒有可以整理的文字' : '沒有整理完'}</h2>
      <p class="banner err" role="alert">${none ? '這個檔案裡只有照片、貼圖或系統訊息。' : esc(errorText(ai.err))}</p>
      ${none ? '' : modelField()}
      <div class="stack" style="margin-top:12px">
        ${none ? '' : `<button type="button" class="btn primary" style="width:100%" id="lcAgain">${ai.done.length ? '繼續整理' : '再試一次'}</button>`}
        ${ai.done.length ? `<button type="button" class="btn" style="width:100%" id="lcPart">先看整理好的 ${ai.done.length} 段</button>` : ''}
        ${none ? '' : '<button type="button" class="btn" style="width:100%" id="lcSelf">不用 AI，自己整理</button>'}
        <button type="button" class="btn" style="width:100%" id="lcOther">換一個檔案</button>
      </div></section>${backLink()}`;
    root.querySelector('#lcAgain')?.addEventListener('click', async () => {
      if (!(await okFree()) || work?.ai !== ai || asking) return;
      ai.model = model;
      runAi();
    });
    listenModel();
    root.querySelector('#lcPart')?.addEventListener('click', showFields);
    root.querySelector('#lcSelf')?.addEventListener('click', selfMade);
    root.querySelector('#lcOther').onclick = () => {
      work = null;
      draw();
      focusStep();
    };
  }
  function selfMade() {
    self = true;
    if (work) work.step = 0;
    draw();
    focusStep();
  }

  // 比對和存檔都用手機裡存的那份：app.cases 補過空欄位，拿來存會誤以為隊友改過
  async function readBase() {
    const rec = await db.get('cases', id);
    if (rec) base = rec;
  }
  async function showFields() {
    const mine = work;
    const { ai } = mine;
    await readBase();
    if (work !== mine || !alive() || !base) return;
    ai.fields = toFields(ai.done, { people: work.mask.people(), phones: ai.phones });
    // 案件還沒填、也沒有疑問的先勾好；會換掉現有內容的要自己勾
    ai.picked = new Set(rowsOf().filter((r) => !r.same && !r.long && !r.doubts.length && (r.append || !r.current)).map((r) => r.key));
    work.step = 'fields';
    draw();
    focusStep();
  }
  const rowsOf = () => fieldRows(work.ai.fields, base);

  function drawFields() {
    const { ai } = work;
    const days = work.chat.days.map((d) => d.date).filter((d) => d >= work.from && d <= work.to);
    const opts = (sel) => work.chat.days.map((d) => `<option value="${d.date}" ${d.date === sel ? 'selected' : ''}>${dayTitle(d.date)}・${count(d.count)} 則</option>`).join('');
    root.innerHTML = `${H1}
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      <section class="card">
        <h2 class="lc-step" tabindex="-1">要匯入的案件欄位</h2>
        <p class="small">${dayTitle(days[0])}${days.length > 1 ? ` 到 ${dayTitle(days.at(-1))}` : ''}。勾選後<b>按「匯入」才會存進案件</b>。</p>
        ${ai.short ? `<p class="banner" role="note" style="margin-top:8px">對話太長，只整理了 ${dayTitle(work.from)} 之後的。要更早的，請在最下面換日期。</p>` : ''}
        ${ai.queue.length ? `<p class="banner" role="note" style="margin-top:8px">後面還有 ${ai.queue.length} 段沒整理到。</p>` : ''}
        <p class="banner plain" role="note" style="margin-top:8px">${icon('alert')}<span><b>AI 會漏記，也會寫錯。</b>匯入前請對照原本的對話；寫著「請核對」的，是對話裡找不到的數字、時間或代號。</span></p>
      </section>
      <div id="lcRows"></div>
      <details class="card fold"><summary><b>換日期，或自己整理</b></summary><div class="fold-body">
        <form id="lcRange">
          ${fld('from', '從哪一天', `<select id="f-from">${opts(work.from)}</select>`)}
          ${fld('to', '到哪一天', `<select id="f-to">${opts(work.to)}</select>`)}
          ${modelField()}
          <button type="submit" class="btn" style="width:100%;margin-top:12px" data-net>用這幾天重新整理</button>
        </form>
        <button type="button" class="btn" style="width:100%;margin-top:8px" id="lcSelf">不用 AI，自己整理</button>
      </div></details>
      ${legend()}
      <div class="btn-row"><a class="btn" href="#/case?id=${encodeURIComponent(id)}">完成，回案件設定</a></div>`;
    root.querySelector('#lcSelf').onclick = selfMade;
    listenModel();
    const form = root.querySelector('#lcRange');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const [from, to] = [form.querySelector('#f-from').value, form.querySelector('#f-to').value];
      if (showErrors(form, from > to ? { to: '結束的日子要在開始之後' } : {}) || ai.saving) return;
      if (!(await okFree()) || work?.ai !== ai || ai.saving) return;
      Object.assign(work, { from, to });
      startAi();
    };
    const box = root.querySelector('#lcRows');
    box.onchange = (e) => {
      const { key } = e.target.dataset;
      if (e.target.type !== 'checkbox' || !key) return;
      e.target.checked ? ai.picked.add(key) : ai.picked.delete(key);
      drawBar();
    };
    box.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b || ai.saving) return;
      if (b.id === 'lcSave') return importFields(b);
      const f = ai.fields.find((x) => x.key === b.dataset.key);
      if (b.dataset.do === 'edit') {
        ai.edit = f.key;
        drawRows();
        box.querySelector('textarea').focus();
      } else if (b.dataset.do === 'cancel') {
        ai.edit = null;
        drawRows();
        focusRow(f.key);
      } else if (b.dataset.do === 'ok') {
        const v = fixValue(f, box.querySelector('textarea').value);
        if (v.error) return void (box.querySelector('.lc-edit-err').textContent = v.error);
        Object.assign(f, { value: v.value, doubts: [] });
        ai.edit = null;
        ai.picked.add(f.key);
        drawRows();
        focusRow(f.key);
      }
    };
    drawRows();
  }
  const focusRow = (key) => [...root.querySelectorAll('#lcRows [data-do="edit"]')].find((x) => x.dataset.key === key)?.focus({ preventScroll: true });

  function rowHtml(r, n) {
    const name = r.path === 'log' ? dayTitle(r.date) : fieldName(r.path.split('.')).split('：').pop();
    const val = `<span class="fam-val">${esc(r.value)}</span>`;
    if (r.same) return `<li class="same"><div class="fam-head">${esc(name)} <span class="chip">案件已經有</span></div>${val}</li>`;
    if (work.ai.edit === r.key) {
      return `<li><label class="fam-head" for="lcEditText">${esc(name)}</label>
        <textarea id="lcEditText" class="${r.path === 'log' ? 'lc-draft' : ''}" rows="${r.path === 'log' ? 12 : 3}" autocomplete="off" spellcheck="false">${esc(r.value)}</textarea>
        <p class="lc-edit-err small" role="alert"></p>
        <div class="btn-row"><button type="button" class="btn primary" data-do="ok" data-key="${esc(r.key)}">改好了</button><button type="button" class="btn" data-do="cancel" data-key="${esc(r.key)}">取消</button></div></li>`;
    }
    const tags = [
      r.long ? '<span class="chip warn">太長，請先修改</span>' : '',
      r.doubts.length ? '<span class="chip warn">請核對</span>' : '',
      !r.current ? '<span class="chip">案件還沒填</span>' : r.append ? '<span class="chip">加在現有的後面</span>' : '<span class="chip warn">會換掉現有的</span>',
    ].join(' ');
    const two = r.current && !r.append;
    const change = `<button type="button" class="btn" data-do="edit" data-key="${esc(r.key)}" aria-label="修改${esc(name)}">修改</button>`;
    return `<li><label class="fam-head"><input type="checkbox" id="lcPick${n}" data-key="${esc(r.key)}" ${work.ai.picked.has(r.key) && !r.long ? 'checked' : ''} ${r.long ? 'disabled' : ''}><span>${esc(name)}</span> ${tags}</label>
      ${two ? `<span class="fam-two"><span><small>AI 整理的</small>${val}</span><span><small>案件現有的</small><span class="fam-val">${esc(r.current)}</span></span></span>` : r.edit ? `<div class="lc-val">${val}${change}</div>` : val}
      ${r.doubts.length ? `<p class="small" style="margin-top:6px">對話裡找不到：${r.doubts.map((d) => `「${esc(d)}」`).join('、')}</p>` : ''}
      ${two && r.edit ? `<div style="margin-top:8px">${change}</div>` : ''}</li>`;
  }

  async function refreshRows() {
    await readBase();
    if (alive() && work?.step === 'fields' && !work.ai.edit && !work.ai.saving) drawRows();
  }
  function drawRows() {
    const box = root.querySelector('#lcRows');
    if (!box) return;
    const { ai } = work;
    const groups = new Map();
    for (const r of rowsOf()) {
      const title = fieldName(r.path.split('.')).split('：')[0];
      groups.set(title, [...(groups.get(title) || []), r]);
    }
    let n = 0;
    box.dataset.left = [...groups.values()].flat().some((r) => !r.same) ? '1' : '';
    const done = ai.saved ? `<div class="banner ok" role="status" id="lcSaved" tabindex="-1">${icon('checkCircle')}<span><b>已匯入 ${ai.saved} 項。</b>要再改，請到<a href="#/edit?id=${encodeURIComponent(id)}">編輯案件資料</a>。</span></div>` : '';
    box.innerHTML = groups.size
      ? `${done}${[...groups].map(([title, rows]) => `<section class="card fam"><h2>${esc(title)}</h2><ul class="fam-list">${rows.map((r) => rowHtml(r, n++)).join('')}</ul></section>`).join('')}
        ${box.dataset.left ? '<div class="lc-bar"><button type="button" class="btn primary" id="lcSave" data-net></button></div>' : ''}`
      : '<section class="card"><p>這段對話裡沒有找到可以放進案件的內容。</p></section>';
    drawBar();
  }
  const chosen = () => rowsOf().filter((r) => !r.same && !r.long && work.ai.picked.has(r.key));
  function drawBar() {
    const b = root.querySelector('#lcSave');
    if (!b) return;
    const k = chosen().length;
    b.textContent = work.ai.edit ? '先改好正在修改的欄位' : k ? `匯入勾選的 ${k} 項` : '先勾選要匯入的欄位';
    b.disabled = !k || !!work.ai.edit;
  }

  async function importFields(btn) {
    const mine = work;
    const { ai } = mine;
    const rows = chosen();
    if (!rows.length || ai.edit) return;
    const over = rows.filter((r) => r.current && !r.append).map((r) => fieldName(r.path.split('.')));
    if (!(await confirmBox(`把 ${rows.length} 項存進「${c.meta.name}」？看得到這個案件的人都會看到。${over.length ? `會換掉現有的：${over.join('、')}。` : ''}`, { ok: '匯入' }))) return;
    if (work !== mine || !alive() || ai.saving) return;
    ai.saving = true;
    root.querySelector('#lcRows').inert = true;
    let r;
    try {
      r = await busy(btn, '匯入中…', () => saveFields(id, ai.fields.filter((f) => rows.some((x) => x.key === f.key)), base));
    } catch {
      r = { blocked: true, reason: '沒有存進去，請再試一次' }; // 錯誤內容可能帶到對話
    }
    ai.saving = false;
    if (!r.blocked) await app.reload();
    await readBase();
    if (work !== mine || !alive()) return;
    c = find() || c;
    root.querySelector('#lcRows').inert = false;
    if (r.blocked) {
      drawBar();
      return toast(r.reason, 6000);
    }
    // 存檔時可能選了保留隊友的，只算真的進了案件的
    const kept = rowsOf().filter((x) => x.same && rows.some((y) => y.key === x.key));
    ai.saved += kept.length;
    kept.forEach((x) => ai.picked.delete(x.key));
    if (!r.uploaded) toast(r.reason, 6000);
    else if (!kept.length) toast('保留案件原本的內容，沒有匯入', 5000);
    drawRows();
    const at = root.querySelector('#lcSaved');
    at?.focus({ preventScroll: true });
    at?.scrollIntoView({ block: 'center' });
  }

  // ---------- 自己整理，第 2 步：檢查遮蔽 ----------
  const pages = () => Math.ceil(work.list.length / PAGE);
  const shown = () => work.list.slice(work.at * PAGE, (work.at + 1) * PAGE);
  const legend = () => {
    const used = work.mask.people().filter((p) => p.names.some(Boolean));
    return used.length ? `<details class="card fold"><summary><b>代號是誰</b></summary><div class="fold-body"><p class="muted small">只有你看得到，離開就清掉。</p><ul class="lc-who">${used.map((p) => `<li><b>${esc(p.code)}</b><span>${esc(p.names.join('、'))}</span></li>`).join('')}</ul></div></details>` : '';
  };

  function drawCheck() {
    root.innerHTML = `${H1}
      <section class="card">
        ${stepHtml(2, '檢查遮蔽結果')}
        <div class="banner plain" role="note">${icon('alert')}<span><b>暱稱、外號、地址和名單外的姓名可能沒遮到</b>，請一段一段看完。${work.teamMissing ? '這次讀不到召集名單，也請留意非搜救員的姓名。' : ''}</span></div>
        <ul class="lc-tips small">
          <li><b>漏掉的</b>：選取文字，再按「遮住文字」。</li>
          <li><b>遮錯的</b>：點一下代號，就能取消。</li>
        </ul>
      </section>
      <div id="lcLegend">${legend()}</div>
      <section class="card" aria-label="對話內容"><div id="lcList"></div></section>
      <div class="lc-bar">
        <button type="button" class="btn" id="lcPrev">上一段</button>
        <button type="button" class="btn" id="lcAdd">${icon('eyeOff')}遮住文字</button>
        <button type="button" class="btn" id="lcNext">下一段</button>
      </div>
      <section class="card">
        <label class="check"><input type="checkbox" id="lcOk"><span>我看完了，沒有漏掉的姓名、暱稱、電話和地址</span></label>
        <p class="muted small" id="lcLeft" role="status"></p>
        <button type="button" class="btn primary" style="width:100%;margin-top:10px" id="lcDone">下一步</button>
      </section>
      <div class="btn-row"><button type="button" class="btn" id="lcBack">回上一步</button></div>`;
    const list = root.querySelector('#lcList');
    const ok = root.querySelector('#lcOk');
    const status = () => {
      const left = pages() - work.seen.size;
      ok.disabled = left > 0;
      ok.checked = work.checked;
      root.querySelector('#lcLeft').textContent = left ? `還有 ${count(left)} 段沒看，看完才能勾選。` : '';
      root.querySelector('#lcDone').disabled = !work.checked;
    };
    const drawList = () => {
      work.seen.add(work.at);
      let day = '';
      let html = '';
      for (const m of shown()) {
        if (m.date !== day) html += `${day ? '</ol>' : ''}<h3 class="lc-day">${dayTitle((day = m.date))}</h3><ol class="lc-list">`;
        html += messageHtml(m, work.mask);
      }
      list.innerHTML = `<p class="muted small" id="lcWhere" tabindex="-1">第 ${count(work.at + 1)} 段，共 ${count(pages())} 段</p>${html}</ol>`;
      root.querySelector('#lcPrev').disabled = work.at === 0;
      root.querySelector('#lcNext').disabled = work.at === pages() - 1;
      status();
    };
    // 改了遮蔽：這一段和代號表重畫，停在原本那一則
    const changed = (i) => {
      drawList();
      const open = root.querySelector('#lcLegend details')?.open;
      root.querySelector('#lcLegend').innerHTML = legend();
      if (open) root.querySelector('#lcLegend details').open = true;
      list.querySelector(`[data-i="${i}"]`)?.focus({ preventScroll: true });
    };
    const turn = (d) => {
      work.at += d;
      drawList();
      const where = list.querySelector('#lcWhere');
      where.focus({ preventScroll: true });
      where.scrollIntoView({ block: 'center' });
    };
    drawList();
    root.querySelector('#lcPrev').onclick = () => turn(-1);
    root.querySelector('#lcNext').onclick = () => turn(1);
    ok.onchange = () => {
      work.checked = ok.checked;
      status();
    };
    root.querySelector('#lcBack').onclick = () => {
      work.step = 0;
      draw();
      focusStep();
    };
    root.querySelector('#lcDone').onclick = () => {
      if (!work.checked) return;
      work.step = 3;
      draw();
      focusStep();
    };

    // 手機上按按鈕時選取可能先被取消，所以手指一碰到按鈕就先記下來
    const add = root.querySelector('#lcAdd');
    let picked = null;
    add.addEventListener('pointerdown', () => (picked = readSelection(list)));
    add.onclick = () => {
      const sel = picked || readSelection(list);
      picked = null;
      if (sel === 'many') return toast('一次只能選一則訊息裡的文字', 4000);
      const m = sel && work.chat.messages[sel.i];
      addSheet({ word: m ? m.text.slice(sel.start, sel.end).trim() : '', at: sel, done: changed });
    };
    list.onclick = (e) => {
      const b = e.target.closest('.lc-mask');
      if (!b) return;
      const m = work.chat.messages[Number(b.closest('.lc-msg').dataset.i)];
      if ('who' in b.dataset) return maskSheet({ i: m.i, code: b.textContent, word: m.name, who: true, off: b.classList.contains('off'), done: changed });
      const [start, end] = [Number(b.dataset.s), Number(b.dataset.e)];
      maskSheet({ i: m.i, start, end, code: b.textContent, word: m.text.slice(start, end), done: changed });
    };
  }

  // 有幾則訊息裡有這些字（含發言者）
  const uses = (word) => {
    const f = fold(word).trim();
    return f ? work.list.filter((m) => fold(m.text).includes(f) || fold(m.name).includes(f)).length : 0;
  };

  function addSheet({ word, at = null, done }) {
    const people = work.mask.people();
    const s = sheet(`<h2>遮住文字</h2>
      <form id="lcForm" autocomplete="off">
        ${fld('word', '要遮住的文字', `<input type="text" id="f-word" value="${esc(word)}" autocomplete="off" autocorrect="off" spellcheck="false">`)}
        ${fld('as', '換成', `<select id="f-as"><option value="new">一個新的人（自動給代號）</option><option value="l:地址">〔地址〕</option><option value="l:個資">〔個資〕</option>${people.length ? `<optgroup label="和這個人是同一個人">${people.map((p) => `<option value="p:${p.id}">${esc(p.code)}${p.names[0] ? `（${esc(p.names[0])}）` : ''}</option>`).join('')}</optgroup>` : ''}</select>`)}
        ${at ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="lcAll" ${word.length > 1 ? 'checked' : ''}><span>其他地方一樣的文字也遮住</span></label>` : ''}
        <div class="btn-row" style="margin-top:12px"><button type="submit" class="btn primary">遮住</button><button type="button" class="btn" id="lcNo">取消</button></div>
      </form>`);
    const form = s.querySelector('#lcForm');
    const input = form.querySelector('#f-word');
    if (!word) setTimeout(() => input.focus(), 50);
    s.querySelector('#lcNo').onclick = closeSheet;
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      const as = form.querySelector('#f-as').value;
      const to = as === 'new' ? { person: 'new' } : as.startsWith('p:') ? { person: Number(as.slice(2)) } : { label: as.slice(2) };
      const here = at && !form.querySelector('#lcAll').checked && text === word;
      const n = here ? 1 : uses(text);
      if (showErrors(form, !text ? { word: '請輸入要遮住的文字' } : !n ? { word: '對話裡沒有這些字，請檢查有沒有打錯' } : {})) return;
      work.mask.add(here ? { text, at: { i: at.i, start: at.start, end: at.end }, ...to } : { text, ...to });
      closeSheet();
      done(at?.i ?? shown()[0].i);
      toast(here ? '已遮住' : `已遮住，共 ${count(n)} 則訊息有這些字`);
    };
  }

  function maskSheet({ i, start, end, code, word, who = false, off = false, done }) {
    const s = sheet(`<h2>${esc(code)}</h2>
      <p>原本的文字：<b class="lc-raw">${esc(word)}</b></p>
      <div class="stack" style="margin-top:14px">
        ${off ? '' : `${who ? '' : '<button type="button" class="btn" style="width:100%" data-do="one">只取消這一處</button>'}
        <button type="button" class="btn" style="width:100%" data-do="all">${who ? '不要遮這個名字' : '一樣的文字都取消'}</button>`}
        <button type="button" class="btn" style="width:100%" data-do="change">${off ? '遮住這個名字' : '換成別的代號'}</button>
        <button type="button" class="btn" style="width:100%" data-do="">關閉</button>
      </div>`);
    s.onclick = (e) => {
      const act = e.target.closest('[data-do]')?.dataset.do;
      if (act == null) return;
      closeSheet();
      if (act === 'change') return addSheet({ word, done: () => done(i) });
      if (!act) return;
      work.mask.remove(act === 'one' ? { i, start, end } : { text: word });
      done(i);
    };
  }

  // ---------- 自己整理，第 3 步：複製、存成每日紀錄 ----------
  const draftOf = (date) => {
    if (!work.drafts.has(date)) work.drafts.set(date, { text: draftFor(work.list, date, work.mask), edited: false, saved: false });
    return work.drafts.get(date);
  };
  function drawResult() {
    const days = [...new Set(work.list.map((m) => m.date))];
    work.day ??= days[0];
    root.innerHTML = `${H1}
      <section class="card">
        ${stepHtml(3, '複製或存成紀錄')}
        <p class="small">${dayTitle(days[0])}${days.length > 1 ? ` 到 ${dayTitle(days.at(-1))}` : ''}，${count(work.list.length)} 則訊息，已遮蔽。</p>
        <button type="button" class="btn" style="width:100%;margin-top:10px" id="lcCopy">複製遮蔽後的文字</button>
      </section>
      <section class="card">
        <h2>每日紀錄草稿</h2>
        <p class="small">刪掉不需要的，留下重點。一行一則。<b>「隊員 A」每次整理可能是不同人</b>，請改成看得懂的稱呼。</p>
        <form id="lcDraft" autocomplete="off">
          ${fld('day', '日期', `<select id="f-day">${days.map((d) => `<option value="${d}" ${d === work.day ? 'selected' : ''}>${dayTitle(d)}${work.drafts.get(d)?.saved ? '・已存' : ''}</option>`).join('')}</select>`)}
          <div id="lcEdit"></div>
        </form>
      </section>
      ${legend()}
      <div class="btn-row"><button type="button" class="btn" id="lcBack">回去檢查</button><a class="btn" href="#/case?id=${encodeURIComponent(id)}">完成</a></div>`;
    root.querySelector('#lcCopy').onclick = () => copyText(chatText(work.list, work.mask));
    root.querySelector('#f-day').onchange = (e) => {
      work.day = e.target.value;
      drawDraft();
    };
    root.querySelector('#lcBack').onclick = async () => {
      if ([...work.drafts.values()].some((d) => d.edited && !d.saved) && !(await confirmBox('回去檢查會放棄改過的草稿，確定？', { ok: '放棄草稿' }))) return;
      if (!work) return;
      for (const [d, x] of work.drafts) if (!x.saved) work.drafts.delete(d);
      Object.assign(work, { step: 2, checked: false });
      draw();
      focusStep();
    };
    root.querySelector('#lcDraft').onsubmit = (e) => {
      e.preventDefault();
      save(e.target);
    };
    drawDraft();
  }

  function drawDraft() {
    const d = draftOf(work.day);
    const box = root.querySelector('#lcEdit');
    if (d.saved) {
      box.innerHTML = `<div class="banner ok" role="status" style="margin-top:12px">${icon('checkCircle')}<span><b>這一天已存進案件。</b>要再改，請到<a href="#/edit?id=${encodeURIComponent(id)}&sec=log">編輯每日搜救紀錄</a>。</span></div>`;
      return;
    }
    const had = entriesOn(c.log, work.day).length;
    box.innerHTML = `${fld('text', '紀錄內容', `<textarea id="f-text" class="lc-draft" rows="12" autocomplete="off" spellcheck="false">${esc(d.text)}</textarea>`)}
      <p class="muted small" id="lcLen" role="status"></p>
      ${had ? `<p class="small">案件這一天已經有 ${had} 則紀錄，新的會加在後面。</p>` : ''}
      <button type="submit" class="btn primary" style="width:100%;margin-top:12px">${icon('cloud')}存進這一天的紀錄</button>`;
    const area = box.querySelector('textarea');
    const len = () => (box.querySelector('#lcLen').textContent = `${count(dayEntries(area.value).length)} 則，${count(area.value.length)} 字（最多 ${count(MAX_DAY)} 字）`);
    len();
    area.oninput = () => {
      Object.assign(d, { text: area.value, edited: true });
      len();
    };
  }

  async function save(form) {
    const date = work.day;
    const d = draftOf(date);
    if (d.saved) return;
    const entries = dayEntries(d.text);
    if (showErrors(form, !entries.length ? { text: '這一天還沒有內容' } : d.text.length > MAX_DAY ? { text: `太長了，請刪到 ${count(MAX_DAY)} 字以內，只留重點` } : {})) return;
    if (!(await confirmBox(`把 ${count(entries.length)} 則紀錄存進「${c.meta.name}」的 ${dayTitle(date)}？看得到這個案件的人都會看到。`, { ok: '存進案件' }))) return;
    if (!work || !alive()) return;
    form.inert = true;
    const btn = form.querySelector('[type="submit"]');
    let r;
    try {
      r = await busy(btn, '儲存中…', () => saveDay(id, date, entries));
    } catch {
      r = { blocked: true, reason: '沒有存進去，請再試一次' };
    }
    form.inert = false;
    btn.disabled = false; // 離線時按下去會說明要連線
    if (r.blocked) return toast(r.reason, 6000);
    toast(r.uploaded ? '已存進案件並上傳' : r.reason, r.uploaded ? 2400 : 6000);
    d.saved = true;
    await app.reload();
    if (!work || !alive()) return;
    c = find();
    draw();
  }

  // ---------- 權限或案件變了 ----------
  const loadTeam = () => {
    if (offTeam || !cloud.role || !canUseLine(c)) return;
    offTeam = watchTeam(c.id, (list) => {
      team = list;
      heard();
    });
  };
  const check = () => {
    c = find();
    const can = canUseLine(c);
    loadTeam();
    // 正在檢查或編輯，不重畫；預覽時案件現有的內容要跟著換
    if (can && drawn) return void (work?.step === 'fields' && refreshRows());
    if (!can && work) {
      quitAsking();
      work = null;
      closeSheet();
    }
    draw();
  };
  const off = onChange(check);
  window.addEventListener('cloud-data', check);
  stop = () => {
    off();
    window.removeEventListener('cloud-data', check);
    offTeam?.();
  };
  loadTeam();
  draw();
  if (hasLineAi()) showModels();
}
