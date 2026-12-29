// LINE 整理（#/linechat?id=案件）：選匯出的聊天記錄 → 遮蔽個資、人工檢查 → 複製，或存成每日搜救紀錄。
// 使用者在第 3 步確認後，遮蔽後的一天文字會送給 AI 轉接程式（js/lineAi.js）整理；其他都不離開手機。
// 對話和名字只放在這個檔案的 work 變數裡：不寫進 IndexedDB、localStorage、使用記錄或雲端，離開這一頁就清掉。
// 所以這裡出錯時不能把內容放進錯誤訊息（js/log.js 會記下來並上傳）。
import { esc, toast, copyText, pickFile, sheet, closeSheet, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { state as cloud, onChange } from '../cloud.js';
import { watchTeam } from '../callout.js';
import { canUseLine, saveDay } from '../linechat.js';
import { hasLineAi, openModels, summarize } from '../lineAi.js';
import { MODELS, MAX_TEXT, modelOf, errorText, tidy, mismatches } from '../lib/lineAi.js';
import { parseChat, inRange } from '../lib/lineChat.js';
import { createMasker, caseNames, fold } from '../lib/lineMask.js';
import { chatText, draftFor, dayEntries, dayTitle, entriesOn } from '../lib/lineRecord.js';
import { page, leave, busy, fld, showErrors } from './people.js';

const PAGE = 100; // 檢查時一段幾則
const MAX_MB = 20;
const MAX_DAY = 5000; // 一天的紀錄最多幾個字：會同步到每個人的手機，只留重點
const TEAM_WAIT = 4000; // 等召集名單（非搜救員的姓名）最多多久

export const linechatHref = (c) => `#/linechat?id=${encodeURIComponent(c.id)}`;
export { canUseLine };

let work = null; // { chat, mask, from, to, list, step, at, seen, checked, drafts, day, teamMissing, open, model }
let stop = () => {};
let asking = null; // 正在等 AI 整理：{ date, model, quit }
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

export async function render(el, app) {
  destroy();
  const { root, alive } = page(el);
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || app.current?.id;
  const find = () => app.cases.find((x) => x.id === id);
  let c = find();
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
    if (work.step === 2) return drawCheck();
    drawResult();
  }

  // ---------- 第 1 步：選檔案與日期 ----------
  function drawPick() {
    const chat = work?.chat;
    const opts = (sel) => chat.days.map((d) => `<option value="${d.date}" ${d.date === sel ? 'selected' : ''}>${dayTitle(d.date)}・${count(d.count)} 則</option>`).join('');
    root.innerHTML = `${H1}
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      <div class="banner plain" role="note">${icon('eyeOff')}<span><b>${hasLineAi() ? '對話只留在這一頁。</b>只有你選擇用 AI 整理時，才會送出遮蔽後的文字。' : '對話只留在這一頁，不會上傳。</b>'}離開這一頁就會清掉，要重新選檔案。</span></div>
      <section class="card">
        ${stepHtml(1, '選擇聊天記錄')}
        <p class="small">先在 LINE 群組的設定按「傳送聊天記錄」，存成檔案。</p>
        <button type="button" class="btn ${chat ? '' : 'primary'}" style="width:100%;margin-top:10px" id="lcPick">${icon('folder')}${chat ? '換一個檔案' : '選擇檔案（.txt）'}</button>
        <div id="lcErr" role="alert"></div>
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
        const mask = createMasker({ known: caseNames(c, (team || []).map((t) => t.name)), speakers: chat.names, texts: chat.messages.map((m) => m.text) });
        return { chat, mask, from: chat.days[0].date, to: chat.days.at(-1).date, step: 0, teamMissing: cloud.restricted && (!team || (!team.length && !navigator.onLine)) };
      });
    } catch {
      next = null; // 錯誤內容可能帶到對話，不記錄也不顯示
    }
    btn.disabled = false; // 離線也能選檔案
    if (!alive() || !canUseLine(c)) return;
    if (!next) return fail('讀不出訊息。請確認選的是 LINE「傳送聊天記錄」存下來的 .txt 檔。');
    work = next;
    draw();
    root.querySelector('#f-from').focus({ preventScroll: true });
  }

  // ---------- 第 2 步：檢查遮蔽 ----------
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

  // ---------- 第 3 步：複製、存成每日紀錄 ----------
  const draftOf = (date) => {
    if (!work.drafts.has(date)) work.drafts.set(date, { text: draftFor(work.list, date, work.mask), edited: false, saved: false, ai: null, past: [], err: '' });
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
      if ([...work.drafts.values()].some((d) => (d.edited || d.ai) && !d.saved) && !(await confirmBox('回去檢查會放棄改過的草稿，確定？', { ok: '放棄草稿' }))) return;
      if (!work) return;
      quitAsking();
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
    if (hasLineAi() && !work.open) loadModels();
  }

  // ---------- AI 整理：只送遮蔽後的文字，結果放進草稿，不會自己存 ----------
  // work.open：還沒問是 undefined，連不上是 null，連得上是可以選的模型編號
  async function loadModels() {
    const mine = work;
    mine.open = undefined;
    const open = await openModels();
    if (work !== mine || !alive()) return;
    work.open = open;
    if (!open?.includes(work.model)) work.model = open?.[0];
    drawAi();
  }
  const listed = (x) => x.map((v) => `「${esc(v)}」`).join('、');
  function doubts(ai) {
    const m = ai.doubts;
    const rows = [m.times.length && `時間對不上：${listed(m.times)}`, m.who.length && `可能不是這個人說的：${listed(m.who)}`, m.numbers.length && `對話裡沒有的數字：${listed(m.numbers)}`, m.codes.length && `對話裡沒有的代號：${listed(m.codes)}`, ai.cut && 'AI 沒有寫完，可能少了一段'].filter(Boolean);
    return rows.length ? `<div class="banner" role="note" style="margin-top:8px">${icon('alert')}<span><b>請核對這些地方</b><br>${rows.join('<br>')}</span></div>` : '';
  }
  function drawAi() {
    const box = root.querySelector('#lcAi');
    if (!box) return;
    const d = draftOf(work.day);
    const busyNow = !!asking;
    root.querySelector('#f-day').disabled = busyNow;
    for (const el of root.querySelectorAll('#f-text, #lcDraft [type="submit"]')) el.disabled = busyNow;
    if (busyNow) {
      const m = modelOf(asking.model);
      box.innerHTML = `<div class="lc-ai"><p role="status"><b>${esc(m.name)} 整理中…</b></p><p class="muted small">大約 ${m.secs} 秒，請留在這一頁。</p><button type="button" class="btn" style="width:100%;margin-top:8px" id="lcStop">取消</button></div>`;
      box.querySelector('#lcStop').onclick = () => {
        quitAsking();
        drawAi();
        box.querySelector('#lcAsk')?.focus({ preventScroll: true });
      };
      return;
    }
    const err = d.err ? `<p class="banner err" role="alert">${esc(d.err)}</p>` : '';
    if (work.open === undefined) {
      box.innerHTML = '<p class="muted small lc-ai" role="status">正在確認 AI 整理能不能用…</p>';
      return;
    }
    if (!work.open?.length) {
      box.innerHTML = `<div class="lc-ai"><p class="small" role="status">${work.open ? 'AI 整理還沒開放。' : '現在連不上 AI 整理。'}你可以自己整理下面的草稿。</p><button type="button" class="btn" style="width:100%;margin-top:8px" id="lcAgain">再試一次</button></div>`;
      box.querySelector('#lcAgain').onclick = () => {
        loadModels();
        drawAi();
      };
      return;
    }
    const opts = MODELS.map((m) => {
      const open = work.open.includes(m.id);
      return `<option value="${m.id}" ${open ? '' : 'disabled'} ${m.id === work.model ? 'selected' : ''}>${esc(m.name)}${open ? '' : '（還沒開放）'}</option>`;
    }).join('');
    box.innerHTML = `<div class="lc-ai">
      ${d.ai ? `<div class="banner ok" id="lcAiDone" role="status" tabindex="-1">${icon('checkCircle')}<span><b>${esc(modelOf(d.ai.model).name)} 整理好了，還沒存。</b>AI 會漏記或寫錯，請對照原本的對話看完再存。</span></div>${doubts(d.ai)}` : ''}
      ${fld('model', '用 AI 整理', `<select id="f-model">${opts}</select>`)}
      <p class="muted small" id="lcBy" role="status" style="margin-top:6px"></p>
      ${err}
      <button type="button" class="btn" style="width:100%;margin-top:10px" id="lcAsk" data-net ${navigator.onLine ? '' : 'disabled'}>${d.ai ? '重新整理這一天' : '整理這一天'}</button>
      <p class="muted small" data-offline ${navigator.onLine ? 'hidden' : ''}>要連上網路才能用 AI 整理。</p>
      ${d.ai ? '<button type="button" class="btn" style="width:100%;margin-top:8px" id="lcUndo">換回上一份草稿</button>' : ''}
    </div>`;
    const by = () => {
      const m = modelOf(work.model);
      box.querySelector('#lcBy').textContent = `遮蔽後的文字會送到 ${m.by}，大約 ${m.secs} 秒。`;
    };
    by();
    box.querySelector('#f-model').onchange = (e) => {
      work.model = e.target.value;
      by();
    };
    box.querySelector('#lcAsk').onclick = askAi;
    box.querySelector('#lcUndo')?.addEventListener('click', async () => {
      const mine = work;
      if (d.edited && !(await confirmBox('整理後又改過的內容會不見，確定換回？', { ok: '換回' }))) return;
      if (work !== mine || !alive() || asking || !d.past.length) return;
      Object.assign(d, d.past.pop(), { err: '' });
      drawDraft();
      root.querySelector('#f-text').focus({ preventScroll: true });
      toast('已換回上一份草稿');
    });
  }

  async function askAi() {
    const date = work.day;
    const d = draftOf(date);
    const m = modelOf(work.model);
    // 一律送遮蔽後的原文，不送編輯過的草稿：草稿可能已經把代號改回名字
    const source = draftFor(work.list, date, work.mask);
    const fail = (code) => {
      d.err = errorText(code);
      drawAi();
    };
    if (!source) return fail('empty');
    if (source.length > MAX_TEXT) return fail('long');
    const mine = work;
    if (!(await confirmBox(`把 ${dayTitle(date)} 遮蔽後的 ${count(source.length)} 個字，送到 ${m.by} 的 ${m.name} 整理？送出後收不回來。${d.edited ? '你改過的草稿會被換掉，可以再換回來。' : ''}`, { ok: '送出整理' }))) return;
    if (work !== mine || !alive() || asking || work.day !== date) return;
    const job = { date, model: m.id, quit: new AbortController() };
    asking = job;
    d.err = '';
    drawAi();
    const r = await summarize({ caseId: id, model: m.id, text: source, signal: job.quit.signal });
    if (asking !== job || work !== mine || !alive()) return; // 取消了，或已經離開
    asking = null;
    const text = tidy(r.text);
    if (r.error || !text) return fail(r.error || 'empty');
    d.past.push({ text: d.text, edited: d.edited, ai: d.ai });
    Object.assign(d, { text, edited: false, ai: { model: m.id, cut: r.cut === true, doubts: mismatches(source, text) } });
    drawDraft();
    const done = root.querySelector('#lcAiDone');
    done.focus({ preventScroll: true });
    done.scrollIntoView({ block: 'center' });
  }

  function drawDraft() {
    const d = draftOf(work.day);
    const box = root.querySelector('#lcEdit');
    if (d.saved) {
      box.innerHTML = `<div class="banner ok" role="status" style="margin-top:12px">${icon('checkCircle')}<span><b>這一天已存進案件。</b>要再改，請到<a href="#/edit?id=${encodeURIComponent(id)}&sec=log">編輯每日搜救紀錄</a>。</span></div>`;
      return;
    }
    const had = entriesOn(c.log, work.day).length;
    box.innerHTML = `${hasLineAi() ? '<div id="lcAi"></div>' : ''}${fld('text', '紀錄內容', `<textarea id="f-text" class="lc-draft" rows="12" autocomplete="off" spellcheck="false">${esc(d.text)}</textarea>`)}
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
    drawAi();
  }

  async function save(form) {
    const date = work.day;
    const d = draftOf(date);
    if (d.saved || asking) return;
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
    if (can && drawn) return; // 正在檢查或編輯，不重畫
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
}
