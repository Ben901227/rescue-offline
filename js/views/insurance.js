// 保險：我的保險資料（#/insurance）、投保名單（#/insured，只有保險承辦人），以及召集報名用的簽名與代填面板。
// 這裡的內容都是個資：要連線才看得到，不存在手機，離開頁面就清掉，錯誤訊息也不能帶出內容。
import { esc, toast, sheet, closeSheet, confirmBox, fmtTime, downloadFile } from '../ui.js';
import { icon } from '../icons.js';
import * as cloud from '../cloud.js';
import { getPerson, myPid } from '../people.js';
import { getMyInsurance, saveInsurance, deleteMyInsurance, formErrors, insuredCases, insuredList, lastExport, exportInsured } from '../insurance.js';
import { CONSENT, missingFields } from '../lib/insurance.js';
import { FIELDS, valuesOf as shownOf, isSigned, exportRows, exportName, incomplete, leftOut, toCheck, changedSince } from '../lib/insuredExport.js';
import { GROUPS, tripName } from '../lib/callout.js';
import { todayTW } from '../lib/roster.js';
import { openSignaturePad } from '../signaturePad.js';
import { page, leave, busy, errBox, showErrors, fld, card } from './people.js';

const H1 = 'class="page-title"';
const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
const consentHtml = (text) => `<div class="consent">${esc(text)}</div>`;
const dateText = (list) => list.map((d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`).join('、');

// 沒登入、學員、還在確認身分、離線：畫說明，回傳 false。這些頁面離線時什麼都不顯示
function ready(root, title, offline = '保險資料不會存在手機，要連上網路才看得到。') {
  const { state } = cloud;
  let msg = '';
  if (!state.user) msg = '<p>登入後才能看保險資料。</p><a class="btn" href="#/cases">去登入</a>';
  else if (!state.role) msg = `<p>${state.status === 'denied' ? '這個帳號不在成員名單內。' : '確認權限中…'}</p>`;
  else if (cloud.isTrainee()) msg = '<p>學員帳號沒有保險資料。</p>';
  else if (!navigator.onLine) msg = `<p>${offline}</p>`;
  if (msg) root.innerHTML = `<h1 ${H1}>${title}</h1>${card(msg)}`;
  return !msg;
}
// 開始一頁，斷線或連上時整頁重畫（離線就清空）
let stop = () => {};
function start(el, draw) {
  destroy();
  const base = page(el);
  let turn = 0;
  // 每次重畫都是新的一輪：上一輪晚回來的結果不能蓋掉現在的畫面
  const run = () => {
    const mine = ++turn;
    return draw({ ...base, alive: () => mine === turn && base.alive(), redraw: run });
  };
  const again = () => base.alive() && run();
  window.addEventListener('offline', again);
  window.addEventListener('online', again);
  // 關掉分頁或被瀏覽器暫存時也清掉
  const wipe = () => {
    closeSheet();
    base.root.replaceChildren();
  };
  window.addEventListener('pagehide', wipe);
  window.addEventListener('pageshow', again);
  stop = () => {
    document.removeEventListener('copy', oneOnly);
    for (const [k, fn] of [['offline', again], ['online', again], ['pagehide', wipe], ['pageshow', again]]) window.removeEventListener(k, fn);
    base.root.replaceChildren();
  };
  return run();
}
function destroy() {
  stop();
  stop = () => {};
  leave();
}

// ---------- 四個要填的欄位（我的保險資料、帶隊官代填共用） ----------
const keepHint = (tail) => `已經填過，末四碼 ${tail}。不改就留空；要改請重打整組。`;
function fieldsHtml(mine, who) {
  const idInput = (key) => `<input type="text" id="f-${key}" maxlength="20" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false">`;
  return `${fld('idNo', `${who}身分證字號`, idInput('idNo'), mine?.last4 ? keepHint(esc(mine.last4)) : '一個英文字母加 9 個數字，居留證也可以')}
    ${fld('birthday', `${who}出生年月日`, `<input type="date" id="f-birthday" min="1900-01-01" max="${todayTW()}" value="${esc(mine?.birthday || '')}" autocomplete="off">`)}
    ${fld('beneficiary', '保險受益人姓名', `<input type="text" id="f-beneficiary" maxlength="60" value="${esc(mine?.beneficiary || '')}" autocomplete="off">`, '領取保險金的人，例如父母、配偶。請先告訴對方')}
    ${fld('beneficiaryId', '受益人身分證字號', idInput('beneficiaryId'), mine?.beneficiaryLast4 ? keepHint(esc(mine.beneficiaryLast4)) : '不能和本人相同')}`;
}
const valuesOf = (form) => Object.fromEntries(['idNo', 'birthday', 'beneficiary', 'beneficiaryId'].map((k) => [k, form.querySelector(`#f-${k}`).value]));

// ---------- 我的保險資料 ----------
export const mine = {
  render: (el) => start(el, drawMine),
  destroy,
};
async function drawMine(p) {
  const { root, alive, refresh } = p;
  const title = '我的保險資料';
  closeSheet();
  if (!ready(root, title)) return;
  root.innerHTML = `<h1 ${H1}>${title}</h1><p class="muted">讀取中…</p>`;
  // 從報名頁過來的，填完要回去。只接受 App 裡的頁面
  const to = params().get('back');
  const back = /^#\/\w+(\?.*)?$/.test(to || '') ? to : '';
  const backHtml = back ? `<a class="btn" href="${esc(back)}">← 回到報名</a>` : '<a class="btn" href="#/settings">← 回設定</a>';
  let data;
  let ins;
  let pid;
  try {
    pid = await myPid();
    if (!pid) {
      if (alive()) root.innerHTML = `<h1 ${H1}>${title}</h1>${card('<p>你的帳號還沒有連到名冊，請先申請綁定。</p><a class="btn" href="#/bind">申請綁定</a>')}`;
      return;
    }
    [data, ins] = await Promise.all([getPerson(pid), getMyInsurance()]);
  } catch (e) {
    if (alive()) root.innerHTML = `<h1 ${H1}>${title}</h1>${errBox(e)}<div class="btn-row"><button type="button" class="btn" id="insRetry">再試一次</button>${backHtml}</div>`;
    root.querySelector('#insRetry')?.addEventListener('click', p.redraw);
    return;
  }
  if (!alive() || !navigator.onLine) return;
  const { person, priv } = data;
  const agreed = !!ins?.consentAt && ins.consentVersion === CONSENT.version;
  const missing = missingFields({ name: person?.name, phone: priv?.phone, emergency: priv?.emergency, insurance: ins });
  const shown = {
    name: person?.name, idNo: ins?.last4 && `末四碼 ${ins.last4}`, birthday: ins?.birthday, phone: priv?.phone, emergencyName: priv?.emergency?.name, emergencyPhone: priv?.emergency?.phone,
    beneficiary: ins?.beneficiary, beneficiaryId: ins?.beneficiaryLast4 && `末四碼 ${ins.beneficiaryLast4}`,
  };
  const list = `<section class="card"><h2>投保要用的 8 項</h2>
      <dl class="kv ins-list">${Object.entries(FIELDS).map(([k, label]) => `<dt>${label}</dt><dd>${missing.includes(k) ? '<span class="chip err">還沒填</span>' : esc(shown[k])}</dd>`).join('')}</dl>
      ${missing.some((k) => ['phone', 'emergencyName', 'emergencyPhone'].includes(k)) ? '<p style="margin-top:10px">電話和緊急聯絡人要到「我的資料」填。</p><a class="btn" href="#/person" style="margin-top:8px">去填電話與緊急聯絡人</a>' : '<p class="muted small" style="margin-top:8px">電話和緊急聯絡人和「我的資料」是同一份，要改請到<a href="#/person">我的資料</a>。</p>'}
    </section>`;
  const status = agreed
    ? missing.length ? `<p class="banner note" role="status">還差 ${missing.length} 項，填齊才能報名現場和空拍。</p>` : `<p class="banner ok" role="status">${icon('checkCircle', { size: 20 })}<span>資料都齊了，可以報名任務。</span></p>`
    : '';

  if (!agreed) {
    root.innerHTML = `<h1 ${H1}>${title}</h1>
      <p>報名任務前要先填好保險資料。請先看下面的說明。</p>
      <section class="card">${consentHtml(CONSENT.purpose)}
        <div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="insAgree">我同意，開始填寫</button></div>
      </section>${ins ? removeHtml : ''}${backHtml}`;
    root.querySelector('#insAgree').onclick = () => {
      form();
      window.scrollTo(0, 0);
      root.querySelector('h1').focus();
    };
  } else {
    root.innerHTML = `<h1 ${H1}>${title}</h1>${status}${back && !missing.length ? `<a class="btn primary" href="${esc(back)}">回到報名</a>` : ''}${list}
      <button type="button" class="btn" id="insEdit" style="width:100%" data-net>修改保險資料</button>
      <details class="card fold"><summary><h2>個人資料怎麼使用</h2></summary><div class="fold-body">${consentHtml(CONSENT.purpose)}</div></details>
      ${removeHtml}${back && !missing.length ? '' : backHtml}`;
    root.querySelector('#insEdit').onclick = () => {
      form();
      const h = root.querySelector('#insForm h2');
      h.focus({ preventScroll: true });
      h.scrollIntoView({ block: 'start' });
    };
    if (missing.some((k) => ['idNo', 'birthday', 'beneficiary', 'beneficiaryId'].includes(k))) form();
  }
  root.querySelector('#insDelete')?.addEventListener('click', remove);
  refresh();

  // 填寫。沒有改的號碼可以留空
  function form() {
    root.innerHTML = `<h1 ${H1} tabindex="-1">${title}</h1>${list}
      <form class="card" id="insForm" novalidate autocomplete="off"><h2 tabindex="-1">${ins?.beneficiary ? '修改' : '填寫'}</h2>
        ${fieldsHtml(ins, '我的')}
        <div class="form-msg" aria-live="polite"></div>
        <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary" data-net>儲存</button>${agreed ? '<button type="button" class="btn" id="insCancel">取消</button>' : ''}</div>
      </form>${agreed ? '' : backHtml}`;
    refresh();
    const f = root.querySelector('#insForm');
    f.querySelector('#insCancel')?.addEventListener('click', p.redraw);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const input = valuesOf(f);
      if (showErrors(f, formErrors(input, ins))) return;
      const msg = f.querySelector('.form-msg');
      msg.innerHTML = '';
      try {
        await busy(f.querySelector('[type=submit]'), '儲存中…', () => saveInsurance(pid, input, { consent: true }));
      } catch (err) {
        if (alive()) msg.innerHTML = errBox(err);
        else toast(`保險資料：${err.message}`, 8000);
        return;
      }
      toast('保險資料已儲存');
      if (!alive()) return;
      const contactOk = !missing.some((k) => ['name', 'phone', 'emergencyName', 'emergencyPhone'].includes(k));
      if (back && contactOk) location.hash = back;
      else p.redraw();
    };
  }

  async function remove() {
    if (!(await confirmBox('要刪除保險資料嗎？刪除後就不能報名現場和空拍，要報名得重新填。已經送出的報名和簽名會保留。', { ok: '刪除' })) || !alive()) return;
    const btn = root.querySelector('#insDelete');
    try {
      await busy(btn, '刪除中…', deleteMyInsurance);
      toast('保險資料已刪除');
      if (alive()) p.redraw();
    } catch (err) {
      toast(`沒有刪除：${err.message}`, 8000);
    }
  }
}
const removeHtml = '<button type="button" class="btn danger" id="insDelete" style="width:100%" data-net>刪除我的保險資料</button>';

// ---------- 投保名單 ----------
export const list = {
  render: (el) => start(el, drawList),
  destroy,
};
const STATUS = { open: '召集中', cancelled: '已取消', ended: '已結束' };
async function drawList(p) {
  const { root, alive } = p;
  const id = params().get('id');
  const title = '投保名單';
  closeSheet(); // 斷線重畫時，匯出面板上的名單也要一起清掉
  if (!ready(root, title, '目前離線，不能看投保名單，也不能匯出 Excel。名單不會存在手機，而且每次查看和匯出都要先在雲端留下紀錄。連上網路後會自動顯示。')) return;
  if (!cloud.isInsurer()) {
    root.innerHTML = `<h1 ${H1}>${title}</h1>${card('<p>只有保險承辦人可以看投保名單。</p>')}`;
    return;
  }
  root.innerHTML = `<h1 ${H1}>${title}</h1><p class="muted">讀取中…</p>`;
  const back = `<a class="btn" href="${id ? '#/insured' : '#/settings'}">← ${id ? '選別的召集' : '回設定'}</a>`;
  try {
    const cases = await insuredCases();
    if (!alive()) return;
    if (!id) {
      root.innerHTML = `<h1 ${H1}>${title}</h1><p>選一個召集。打開後會看到每個人的身分證字號等資料，每次查看都會留下紀錄。</p>
        <section class="card">${cases.length ? `<nav class="link-list" aria-label="召集">${cases.map((c) => `<a href="#/insured?id=${encodeURIComponent(c.id)}"><div><b>${esc(c.title)}</b>${c.batch ? ` ${esc(c.batch)}` : ''}<br><small class="muted">${esc(c.startDate)}～${esc(c.endDate)}・${STATUS[c.status]}</small></div><span aria-hidden="true">›</span></a>`).join('')}</nav>` : '<p class="muted">還沒有召集。</p>'}</section>${back}`;
      return;
    }
    let c = cases.find((x) => x.id === id);
    // 讀名單和上次匯出的紀錄。後者讀不到不影響看名單，只要說明
    const load = () => Promise.all([insuredList(id), lastExport(id).catch(() => undefined)]);
    const show = ([rows, last]) => {
      const bad = rows.filter((r) => !r.archived && (r.missing.length || !isSigned(r))).length;
      const count = exportRows(rows).length;
      root.innerHTML = `<h1 ${H1}>${title}</h1>
      <section class="card"><h2>${esc(nameOf(c))}</h2><p>${c ? `${esc(c.startDate)}～${esc(c.endDate)}・` : ''}要投保的共 ${rows.length} 人${bad ? `，<b>${bad} 人資料或簽名不完整</b>` : ''}</p>
        <p class="muted small" style="margin-top:4px">後勤不用投保，不會列在這裡。這次查看已經留下紀錄。離開這一頁，內容就會清掉。點一下內容可以單獨選取。</p>${stateHtml(c)}</section>
      <section class="card"><h2>匯出 Excel</h2>${lastHtml(last, rows)}
        <button type="button" class="btn primary" id="insExport" style="width:100%;margin-top:12px"${count ? ' data-net' : ' disabled aria-describedby="insNone"'}>${icon('download', { size: 18 })}匯出 Excel（${count} 人）</button>
        ${count ? '' : '<p class="small" id="insNone" style="margin-top:8px">還沒有已核准、需要投保的人，所以不能匯出。</p>'}</section>
      <div class="insured">${rows.map(rowHtml).join('') || card('<p>還沒有需要投保的人。</p>')}</div>${back}`;
      root.querySelector('#insExport').onclick = exportNow;
      p.refresh();
    };
    // 按下去先重讀一次，畫面開著的這段時間可能有人剛核准或取消，召集也可能剛取消
    const exportNow = async (e) => {
      let got;
      try {
        got = await busy(e.currentTarget, '讀取最新名單…', async () => {
          const now = await insuredCases();
          const next = await load();
          c = now.find((x) => x.id === id);
          return next;
        });
      } catch (err) {
        if (alive()) toast(`沒有匯出：${err.message}`, 8000);
        return;
      }
      if (!alive() || !navigator.onLine) return;
      show(got);
      root.querySelector('#insExport').focus({ preventScroll: true });
      if (!exportRows(got[0]).length) return toast('已核准的人都不在名單上了，沒有匯出', 8000);
      if (!(await askExport(id, c, got[0]))) return;
      toast('已下載。用完請刪除檔案');
      const last = await lastExport(id).catch(() => undefined);
      if (alive() && navigator.onLine) show([got[0], last]);
    };
    const got = await load();
    if (!alive() || !navigator.onLine) return;
    show(got);
    document.addEventListener('copy', oneOnly);
  } catch (e) {
    if (alive()) root.innerHTML = `<h1 ${H1}>${title}</h1>${errBox(e)}${back}`;
  }
}
const nameOf = (c) => (c ? `${c.title} ${tripName(c)}` : '這次召集');
// 已取消或演練的召集不要投保，先提醒
const stateHtml = (c) => (c?.status === 'cancelled' || c?.drill ? `<p class="banner note" role="status" style="margin-top:10px"><b>${c.status === 'cancelled' ? '這次召集已取消' : '這是演練'}，請先確認要不要投保。</b></p>` : '');
// 上次匯出的時間，和之後名單有沒有變。last：null 沒匯出過，undefined 讀不到
function lastHtml(last, rows) {
  if (last === undefined) return '<p class="banner note" role="status">讀不到上次匯出的紀錄，沒辦法比對名單有沒有變。</p>';
  if (!last) return '<p>這一梯還沒有匯出過。</p>';
  const changed = changedSince(last, rows);
  return `<p>上次匯出：${esc(fmtTime(new Date(last.at)))}，${last.count} 人<br><span class="muted small" style="overflow-wrap:anywhere">${esc(last.by)}</span></p>
    ${changed ? `<p class="banner note" role="status" style="margin-top:8px"><span><b>名單在上次匯出後有變動。</b>${esc(changed)}。請重新匯出。</span></p>` : '<p class="muted small" style="margin-top:4px">之後人員、組別和日期沒有變動。號碼或受益人改過，這裡看不出來。</p>'}
    <p class="muted small" style="margin-top:4px">當時沒有拿到檔案的話，請再匯出一次。</p>`;
}
// 匯出前的確認：檔案有個資、誰不完整、誰不在檔案裡。下載了回傳 true，取消是 null
function askExport(trip, c, rows) {
  const people = (list, text) => `<ul class="ins-people">${list.map((x) => `<li><b>${esc(x.name)}</b>：${esc(text(x))}</li>`).join('')}</ul>`;
  const bad = incomplete(rows);
  const out = leftOut(rows);
  const check = toCheck(rows);
  return panel((open, finish) => {
    const s = open(`<h2>匯出投保名單</h2><p>${esc(nameOf(c))}，共 ${exportRows(rows).length} 人</p>${stateHtml(c)}
      ${bad.length ? `<h3 style="margin-top:14px">${bad.length} 人不完整</h3><p class="small">會列在檔案裡，缺的欄位是空白。</p>${people(bad, (x) => x.problems.join('、'))}` : ''}
      ${check.length ? `<h3 style="margin-top:14px">${check.length} 人的日期或組別要確認</h3>${people(check, (x) => x.problems.join('；'))}` : ''}
      ${out.length ? `<h3 style="margin-top:14px">${out.length} 人不在檔案裡</h3>${people(out, (x) => x.reason)}` : ''}
      <p class="banner note" style="margin-top:14px"><span><b>檔案裡有身分證字號、生日等個人資料。</b>只能交給保險公司投保，不要傳給別人，用完請刪除。這次匯出會留下紀錄。</span></p>
      <div class="form-msg" aria-live="polite"></div>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="exGo">${bad.length || check.length || stateHtml(c) ? '仍要下載 Excel' : '下載 Excel'}</button><button type="button" class="btn" data-cancel>取消</button></div>`);
    s.querySelector('#exGo').onclick = async (e) => {
      const msg = s.querySelector('.form-msg');
      msg.innerHTML = '';
      try {
        const file = await busy(e.currentTarget, '準備中…', () => exportInsured(trip, rows));
        if (!s.isConnected) return toast('已離開匯出畫面，沒有下載檔案。需要的話請再匯出一次。', 8000);
        downloadFile(exportName({ id: trip, title: c?.title, batch: c?.batch }, todayTW()), file, file.type);
        finish(true);
      } catch (err) {
        if (s.isConnected) msg.innerHTML = errBox(err);
        else toast(`沒有匯出：${err.message}`, 8000);
      }
    };
  });
}
function rowHtml(r) {
  const { name, ...value } = shownOf(r);
  return `<article class="card"><h2><span class="one">${esc(r.name)}</span> <span class="chip ${r.status === 'approved' ? 'ok' : 'muted'}">${r.status === 'approved' ? '已核准' : r.status === 'pending' ? '等待審核' : '已離開'}</span>${r.kind === 'guest' ? ' <span class="chip muted">非搜救員</span>' : ''}</h2>
    <dl class="kv"><dt>出勤日期</dt><dd><span class="one">${esc(dateText(r.dates))}</span></dd>
      ${r.archived ? '<dt>保險資料</dt><dd>已封存，只有管理員看得到</dd>' : Object.entries(value).map(([k, v]) => `<dt>${FIELDS[k]}</dt><dd>${r.missing.includes(k) ? '<span class="chip err">沒有資料</span>' : `<span class="one">${esc(v)}</span>`}</dd>`).join('')}</dl>
    ${r.image?.startsWith('data:image/') ? `<img class="sign-img" src="${esc(r.image)}" alt="${esc(r.name)}的簽名"><p class="muted small">${r.signedAt ? `${esc(fmtTime(new Date(r.signedAt)))} 簽名` : ''}</p>` : `<p style="margin-top:10px">${r.signedAt ? `<span class="chip muted">簽名圖檔已刪除</span> <span class="muted small">${esc(fmtTime(new Date(r.signedAt)))} 簽名</span>` : '<span class="chip err">沒有簽名</span>'}</p>`}
  </article>`;
}
// 一次只能複製一格，不能把整份名單複製出去。掛在 document：全選時事件不會經過名單
function oneOnly(e) {
  const s = getSelection();
  const box = document.querySelector('.insured');
  if (!box || !s.rangeCount || !s.getRangeAt(0).intersectsNode(box)) return;
  const at = (n) => (n?.nodeType === 1 ? n : n?.parentElement)?.closest('.one');
  if (at(s.anchorNode) && at(s.anchorNode) === at(s.focusNode)) return;
  e.preventDefault();
  toast('一次只能複製一格');
}

// ---------- 給召集報名用的面板 ----------
// 會回傳結果的面板。按取消、點背景、換頁、或被別的面板蓋掉都是 null，不會卡著沒有結果。
// body(open, finish)：open(html) 打開（或換成）一個有取消鈕的面板，finish(值) 結束
function panel(body) {
  return new Promise((resolve) => {
    let shown = null;
    const watch = new MutationObserver(() => shown && !shown.isConnected && finish(null));
    function finish(v) {
      if (!shown) return;
      const open = shown.isConnected;
      shown = null;
      watch.disconnect();
      if (open) closeSheet();
      resolve(v);
    }
    const open = (html) => {
      shown = sheet(html);
      shown.querySelector('[data-cancel]').onclick = () => finish(null);
      return shown;
    };
    const quit = () => finish(null);
    window.addEventListener('hashchange', quit, { once: true });
    watch.observe(document.body, { childList: true });
    body(open, finish);
  });
}
// 看同意內容並簽名。回傳簽名圖（data URL），關掉就是 null。
//   title 案名、dates 出勤日期、group 組別、name 簽名的人
//   onBehalf  在帶隊官的手機上簽：先請他把手機交給本人，並多顯示個人資料怎麼使用
export function askSignature({ title, dates, group = '', name, onBehalf = false }) {
  return panel((open, finish) => {
    const sign = () => {
      const s = open(`<h2>看過內容再簽名</h2>
        <dl class="kv"><dt>任務</dt><dd><b>${esc(title)}</b></dd><dt>姓名</dt><dd>${esc(name)}</dd>${GROUPS[group] ? `<dt>組別</dt><dd>${GROUPS[group]}</dd>` : ''}<dt>出勤日期</dt><dd><b>${esc(dateText(dates))}</b>（${dates.length} 天）</dd></dl>
        ${onBehalf ? consentHtml(CONSENT.purpose) : ''}${consentHtml(CONSENT.insure)}
        <h3 id="signLabel" style="margin-top:14px">在白色框裡簽名</h3>
        <div id="signBox" style="margin-top:6px"></div>
        <p class="small" id="signShort" role="status" style="margin-top:6px;color:var(--danger);font-weight:600"></p><p class="muted small" style="margin-top:6px">${onBehalf ? '沒辦法自己寫的人，請帶隊官扶著一起簽。' : '沒辦法自己寫的話，請找帶隊官幫忙。'}</p>
        <div class="form-msg" aria-live="polite"></div>
        <div class="btn-row" style="margin-top:12px"><button type="button" class="btn primary" id="signOk" disabled>同意並簽名</button><button type="button" class="btn" id="signClear" disabled>清除重簽</button><button type="button" class="btn" data-cancel>取消</button></div>`);
      const ok = s.querySelector('#signOk');
      const clear = s.querySelector('#signClear');
      const pad = openSignaturePad(s.querySelector('#signBox'), {
        label: `${name}的簽名欄，請用手指簽名`,
        onChange: () => {
          ok.disabled = pad.isEmpty();
          clear.disabled = pad.isBlank();
          s.querySelector('#signShort').textContent = pad.isEmpty() && !pad.isBlank() ? '太短了，請簽完整的姓名。' : '';
        },
      });
      clear.onclick = () => pad.clear();
      ok.onclick = () => {
        const image = pad.toImage();
        if (image) finish(image);
        else s.querySelector('.form-msg').innerHTML = '<p class="banner err" role="alert">簽名沒有存好，請按「清除重簽」再簽一次。</p>';
      };
    };
    if (!onBehalf) return sign();
    const s = open(`<h2>請把手機交給 ${esc(name)}</h2><p>接下來要由本人看投保內容並簽名，不能代簽。</p>
      <div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="signGo">我是${esc(name)}，開始看</button><button type="button" class="btn" data-cancel>取消</button></div>`);
    s.querySelector('#signGo').onclick = sign;
  });
}

// 在帶隊官的手機上，替沒有資料的人填保險資料。回傳 { idNo, birthday, beneficiary, beneficiaryId }，取消是 null。
// 內容直接交給 submitSignup 的 insurance，不要存起來
export function askInsurance({ name }) {
  return panel((open, finish) => {
    const s = open(`<h2>${esc(name)}的保險資料</h2><p class="muted">請本人看過下面的說明再填。送出後，這支手機就看不到了。</p>${consentHtml(CONSENT.purpose)}
      <form novalidate autocomplete="off" style="margin-top:12px">${fieldsHtml(null, '')}
        <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary">同意，下一步</button><button type="button" class="btn" data-cancel>取消</button></div></form>`);
    s.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const input = valuesOf(e.currentTarget);
      if (!showErrors(e.currentTarget, formErrors(input, null))) finish(input);
    };
  });
}
