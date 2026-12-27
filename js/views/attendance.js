// 出勤（#/attendance?id=案件）：記錄人確認每個人實際到了哪幾天，帶隊官核定後加積分、算補貼。
// 金額只有帶隊官、幹部、管理員看得到，而且只在這一頁；不存在手機，離線時不顯示。真正的權限在 firestore.rules。
// 另外提供：出勤履歷 showAttendanceHistory（個人頁用）、補貼單價 rateAdmin（管理頁用）。
import { esc, toast, confirmBox, servedConflictBox } from '../ui.js';
import { icon } from '../icons.js';
import * as cloud from '../cloud.js';
import { loadAttendance, attendanceRights, setActual, finalizeAttendance, listAttendance, copyRate, getAllowanceRate, setAllowanceRate, whenSent, flushServed, clashOf, resolveServed, dropServed, stuckServed } from '../attendance.js';
import { servedDays, attendanceDays } from '../lib/attendance.js';
import { needsCover, GROUPS, dateRange } from '../lib/callout.js';
import { RATES } from '../lib/points.js';
import { CATEGORIES, todayTW } from '../lib/roster.js';
import { page, leave, busy, errBox, showErrors, fld, card } from './people.js';

const TITLE = '<h1 class="page-title">出勤</h1>';
const ORDER = ['field', 'drone', 'support'];
const STATE = {
  new: ['還沒記錄', 'muted'], open: ['待核定', 'warn'], final: ['已核定', 'ok'], changed: ['改過，要重新核定', 'warn'], pay: ['補貼要重算', 'warn'], guest: ['非搜救員', 'muted'],
};
const chip = (text, kind) => `<span class="chip ${kind}">${text}</span>`;
const money = (n) => `${n.toLocaleString('en-US')} 元`;
const week = (d) => '日一二三四五六'[new Date(`${d}T00:00:00Z`).getUTCDay()];
const dayText = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${week(d)}）`;
// 例如「現場 2 天、後勤 1 天」
const byGroup = (actual) => ORDER.map((g) => [g, servedDays(actual).filter(([, x]) => x === g).length]).filter(([, n]) => n).map(([g, n]) => `${GROUPS[g]} ${n} 天`).join('、');

export const attendanceHref = (id) => `#/attendance?id=${encodeURIComponent(id)}`;
// 案件頁要不要放「出勤」的入口。召集只用在已經切換成「只有參與的人看得到」的正式案件
export const showAttendance = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases' && cloud.state.restricted && attendanceRights(c).record;

// 要列出哪幾天：第一梯的召集期間和每一梯核准的日子（只到今天）、任何人記過的、自己加的
export function dayColumns(notice, rows, extra = [], today = todayTW()) {
  const period = notice.startDate && notice.endDate ? dateRange(notice.startDate, notice.endDate).filter((d) => d <= today) : [];
  return [...new Set([...period, ...rows.flatMap((r) => [...Object.keys(r.plan).filter((d) => d <= today), ...Object.keys(r.actual), ...Object.keys(r.was)]), ...extra])].sort();
}
// 現在可不可以核定這個人
export const ready = (r, v) => v.rights.lead && !v.notice.drill && !v.unread && !r.guest && r.recorded && !r.dirty && !r.pending && !r.clash && !r.pay?.error && ['open', 'changed', 'pay'].includes(r.state);
// 把還沒儲存的修改疊上去。edits 只有自己改過的那幾天 { 日期: 組別，沒到是空字串 }，別人後來記的其他天才會留著
export function overlay(r, edits = {}) {
  const mine = Object.entries(edits).filter(([d, g]) => (r.actual[d] || '') !== g);
  if (!mine.length) return r;
  const actual = Object.fromEntries(servedDays({ ...r.actual, ...Object.fromEntries(mine) }));
  const days = attendanceDays(actual);
  return { ...r, actual, days, points: r.guest ? 0 : days * RATES.mission, missing: r.missing?.filter((d) => !actual[d]), dirty: true };
}
// 沒存進去的（failed）不算在「全部」：畫面帶的是核准的日子，一起按會蓋掉他原本記的
const inAll = (r) => unsaved(r) && !r.failed;
const unsaved = (r) => !r.clash && (r.dirty || !r.recorded);
const dayGroups = (a) => Object.keys(a).sort().map((d) => `${dayText(d)}${a[d] ? GROUPS[a[d]] : '沒到'}`).join('、') || '都沒到';
// 選要留哪一份時，兩邊各記了什麼
export const clashText = ({ dates, mine, theirs }) => {
  const list = (a) => dates.map((d) => `<span>${dayText(d)}${a[d] ? GROUPS[a[d]] : '沒到'}</span>`).join('、');
  return `<dl class="att-clash"><dt>你記的</dt><dd>${list(mine)}</dd><dt>別人記的</dt><dd>${list(theirs)}</dd></dl>`;
};

// ---------- 一個人一張卡 ----------
function payHtml(r, v) {
  if (!v.rights.lead || r.guest || v.notice.drill) return '';
  if (r.dirty) return '<p class="muted small">補貼儲存後重新計算</p>';
  if (v.moneyError) return '<p class="muted small">補貼暫時讀不到，請稍後再打開這一頁</p>';
  if (!v.money) return '<p class="muted small">連上網路才看得到補貼</p>';
  if (!r.pay) return '<p class="small">補貼：尚未設定單價</p>';
  if (r.pay.error) return `<p class="small">補貼：${esc(r.pay.error)}，請稍後再打開，或請幹部核定</p>`;
  return `<p>補貼 ${r.pay.days} 天 <b>${money(r.pay.amount)}</b> ${r.pay.final ? chip('已核定', 'ok') : chip('預估', 'muted')}</p>`;
}
// 核准的是後勤，卻記到現場或空拍。不在核准日子裡的，看他有沒有任何一天是要投保的組
const unsure = (r) => Object.keys(r.plan).length > 0 && servedDays(r.actual).some(([d, g]) => needsCover(g) && !(r.plan[d] ? needsCover(r.plan[d]) : Object.values(r.plan).some(needsCover)));
const headHtml = (r, v) => `<h2>${esc(r.name)} ${r.clash ? chip('別人也記過', 'warn') : r.dirty ? chip('還沒儲存', 'warn') : r.pending ? chip('尚未送達', 'warn') : v.notice.drill && !r.guest && r.recorded ? chip('已記錄', 'ok') : chip(...STATE[r.state])}${r.status !== 'approved' ? ` ${chip('已離開', 'muted')}` : ''}</h2>
  <p>${r.recorded || r.dirty ? '實際出勤' : '核准的日子'} <b>${r.days} 天</b>${r.days ? `（${byGroup(r.actual)}）` : ''}${r.guest || v.notice.drill ? '' : `・積分 <b>${r.points} 分</b>`}</p>${payHtml(r, v)}${r.missing?.length ? `<p class="small">核准的 ${r.missing.map(dayText).join('、')} 沒有記到場。有到的話，請補上</p>` : ''}${unsure(r) ? '<p class="small"><b>報名的是後勤，可能沒有投保。</b>請確認組別有沒有選錯</p>' : ''}${r.clash ? '<p class="small"><b>你記的和別人不一樣，還沒存進去。</b>這裡顯示的是別人記的</p>' : ''}`;
const actHtml = (r, v) => r.clash ? '<button type="button" class="btn primary" data-clash>選擇要留哪一份</button>' : `${unsaved(r) ? `<button type="button" class="btn ${v.rights.lead ? '' : 'primary'}" data-save>${r.recorded ? '儲存修改' : '確認出勤'}</button>` : ''}${ready(r, v) ? `<button type="button" class="btn primary" data-final data-net>${r.state === 'open' ? '核定' : '重新核定'}</button>` : ''}`;

export function cardHtml(r, v) {
  const choice = (d) => {
    const id = `att-${esc(r.id)}-${d}`;
    return `<div class="att-day"><label for="${id}">${dayText(d)}</label><select id="${id}" data-day="${d}" ${r.clash ? 'disabled' : ''}><option value="">沒到</option>${ORDER.map((g) => `<option value="${g}" ${r.actual[d] === g ? 'selected' : ''}>${GROUPS[g]}</option>`).join('')}</select></div>`;
  };
  return `<article class="card att" data-pid="${esc(r.id)}"><div class="att-head">${headHtml(r, v)}</div>
    <details class="fold" ${r.open ? 'open' : ''}><summary><b>哪幾天到、在哪一組</b></summary><div class="fold-body att-days">${v.dates.map(choice).join('') || '<p class="muted">召集的日子還沒到。</p>'}</div></details>
    <div class="btn-row att-act">${actHtml(r, v)}</div>
    <div class="att-msg" aria-live="polite">${r.error && !r.failed ? `<p class="banner err" role="alert">${esc(r.error)}</p>` : ''}${r.failed ? `<div class="banner err" role="alert"><span>${esc(r.failed)}${r.lost ? `<br>你記的是：${dayGroups(r.lost)}` : ''}</span></div><button type="button" class="btn" style="margin-top:8px" data-drop>知道了</button>` : ''}</div></article>`;
}

export function summaryHtml(rows, v) {
  const members = rows.filter((r) => !r.guest);
  const save = rows.filter(inAll).length;
  const final = rows.filter((r) => ready(r, v)).length;
  const paid = v.rights.lead && v.money && v.rate && !v.notice.drill ? members.filter((r) => !r.dirty && r.pay && !r.pay.error) : null;
  const guess = paid?.filter((r) => !r.pay.final).length;
  const out = members.length - (paid?.length || 0);
  return `<h2>${esc(v.notice.title || '')}</h2>
    <p>${rows.length} 人，已記錄 ${rows.filter((r) => r.recorded).length} 人${v.notice.drill ? '' : `，已核定 ${members.filter((r) => r.state === 'final' && !r.dirty).length} 人`}</p>
    ${paid?.length ? `<p style="margin-top:4px">補貼合計 <b>${money(paid.reduce((n, r) => n + r.pay.amount, 0))}</b>${guess ? `（其中 ${guess} 人是預估）` : ''}${out ? `。另外 ${out} 人還沒儲存或算不出來，沒有算進去` : ''}</p>` : ''}
    ${save || final ? `<div class="btn-row" style="margin-top:12px">${save ? `<button type="button" class="btn" id="attSaveAll">確認全部出勤（${save} 人）</button>` : ''}${final ? `<button type="button" class="btn primary" id="attFinalAll" data-net>核定全部（${final} 人）</button>` : ''}</div>` : ''}`;
}

// ---------- 案件目錄上的提醒 ----------
// 停在手機上的出勤：別人也記過的要去選，雲端不收的寫出原因和內容。open 是還打得開的案件；打不開的只能看內容，轉告別人補記
export function stuckHtml(list, open) {
  if (!list.length) return '';
  const pick = new Map(); // 案件 → 要選的人
  for (const x of list) if (x.clash && open.has(x.caseId)) pick.set(x.caseId, [...(pick.get(x.caseId) || []), x]);
  const read = list.filter((x) => !(x.clash && open.has(x.caseId)));
  const who = (x) => esc(x.name || '一位隊員');
  const title = (x) => esc(x.title || '案件');
  return `<div class="card lost-card" role="alert"><h2>有出勤還沒存進去</h2>
    ${[...pick.values()].map((g) => `<p><b>${title(g[0])}</b>：${g.map(who).join('、')}<br>別人也記過，內容和你的不一樣。</p><a class="btn primary" style="width:100%;margin:8px 0 12px" href="${esc(attendanceHref(g[0].caseId))}">選擇要留哪一份</a>`).join('')}
    ${read.length ? `<ul>${read.map((x) => `<li><b>${title(x)}</b>：${who(x)}<br>${esc(x.error || '別人也記過，內容和你的不一樣。你現在打不開這個案件，所以不能選。')}<br><span class="small">你記的是：${dayGroups(x.mine)}</span></li>`).join('')}</ul>
    <p class="small">需要的話，請先記下來，告訴帶隊官或幹部。</p>
    <button type="button" class="btn" style="width:100%;margin-top:10px" data-stuck-ok>知道了，從手機刪除</button>` : ''}</div>`;
}
// 畫在 root 裡的 [data-stuck]；待送的有變動就重畫，離開頁面就停
export function showStuck(root, app) {
  const box = root.querySelector('[data-stuck]');
  let turn = 0;
  const draw = async () => {
    if (turn && !box.isConnected) return window.removeEventListener('served-outbox', draw);
    const mine = ++turn;
    const list = cloud.inPractice() ? [] : await stuckServed().catch(() => []);
    if (mine !== turn) return;
    const open = new Set(app.cases.filter((c) => !cloud.shutOut(c) && attendanceRights(c).record).map((c) => c.id));
    box.innerHTML = stuckHtml(list, open);
    box.hidden = !list.length;
    const ok = box.querySelector('[data-stuck-ok]');
    if (ok) ok.onclick = () => busy(ok, '刪除中…', async () => {
      for (const x of list) if (!(x.clash && open.has(x.caseId))) await dropServed(x.caseId, x.pid);
    });
  };
  window.addEventListener('served-outbox', draw);
  draw();
}

// ---------- 整頁 ----------
const drafts = new Map(); // 改到一半離開，回來接著改：帳號|案件 → { 人員編號: { 改過的日期: 組別 } }
window.addEventListener('cloud-signout', () => drafts.clear());
let stop = () => {};
export function destroy() {
  stop();
  stop = () => {};
  leave();
}

export async function render(el, app) {
  destroy();
  const { root, alive, refresh } = page(el);
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || app.current?.id;
  const c = app.cases.find((x) => x.id === id);
  const back = '<a class="btn" href="#/summary" style="width:100%">回案件摘要</a>';
  const say = (msg, more = '') => (root.innerHTML = `${TITLE}${card(`<p>${msg}</p>${more}`)}`);
  const { state } = cloud;
  if (!state.user) return say('登入後才能看出勤。', '<a class="btn" href="#/cases">去登入</a>');
  if (!state.role) return say(state.status === 'denied' ? '這個帳號不在成員名單內。' : '確認權限中…');
  if (!c || (c._sync?.root || 'cases') !== 'cases' || c._sync?.source !== 'cloud') return say('找不到這個案件，或你不在參與名單裡。', '<a class="btn" href="#/list">回案件目錄</a>');
  if (!attendanceRights(c).record) return say('只有這個案件的帶隊官、記錄人和幹部可以看。', back);

  const key = `${cloud.email()}|${id}`;
  const draft = drafts.get(key) || {};
  drafts.set(key, draft);
  const opened = new Set();
  const errors = {};
  const extra = new Set();
  let v = null;
  let turn = 0;
  let working = false;
  // 看頁面時被移除或換了職務：馬上換掉畫面，不留著補貼
  const onRights = () => {
    const now = app.cases.find((x) => x.id === id);
    if (alive() && !working && (!now || JSON.stringify(attendanceRights(now)) !== JSON.stringify(attendanceRights(c)))) render(el, app);
  };
  const onDropped = (e) => {
    if (e.detail !== id || !alive()) return;
    turn++;
    say('你已不在這個案件的參與名單。', '<a class="btn" href="#/list">回案件目錄</a>');
  };
  window.addEventListener('cloud-data', onRights);
  window.addEventListener('case-dropped', onDropped);
  stop = () => {
    window.removeEventListener('cloud-data', onRights);
    window.removeEventListener('case-dropped', onDropped);
    window.removeEventListener('online', onNet);
    window.removeEventListener('offline', onNet);
    window.removeEventListener('served-outbox', onBox);
    if (drafts.get(key) === draft && Object.keys(draft).length) toast('出勤還沒儲存。回到這一頁可以接著改', 5000);
    else drafts.delete(key);
  };
  const onBox = () => alive() && !working && load();
  const onNet = async () => {
    if (navigator.onLine) await Promise.race([Promise.all([whenSent(), flushServed()]), new Promise((res) => setTimeout(res, 8000))]);
    if (alive() && !working) load();
  };
  window.addEventListener('online', onNet);
  window.addEventListener('offline', onNet);
  window.addEventListener('served-outbox', onBox);
  root.innerHTML = `${TITLE}<p class="muted">讀取中…</p>`;

  // 把還沒儲存的修改疊上去
  const view = (r) => {
    if (r.clash) return { ...r, open: opened.has(r.id), error: errors[r.id] }; // 先選好，還沒儲存的修改再疊上來
    const now = overlay(r, draft[r.id]);
    if (!now.dirty) delete draft[r.id];
    return { ...now, open: opened.has(r.id), error: errors[r.id] };
  };
  const list = () => v.rows.map(view);

  async function load() {
    const mine = ++turn;
    let got;
    try {
      got = await loadAttendance(c);
    } catch (e) {
      if (!alive() || mine !== turn) return;
      root.innerHTML = `${TITLE}${errBox(e)}<div class="btn-row"><button type="button" class="btn" id="attRetry">再試一次</button>${back}</div>`;
      root.querySelector('#attRetry').onclick = load;
      return;
    }
    if (!alive() || mine !== turn || working) return; // 送出中不重畫，送完會再讀一次
    v = got;
    draw();
  }

  function draw() {
    if (v.unreadable) {
      say(navigator.onLine ? '讀不到這個案件的召集，所以不能記出勤。你的效期可能過了，或你不在這次的召集名單裡，請找幹部。' : '這支手機還沒有下載過這個案件的召集。請連上網路再打開。', back);
      return;
    }
    if (!v.notice) return say('這個案件還沒有發送召集，沒有出勤要記錄。', back);
    const rows = list();
    v.dates = dayColumns(v.notice, rows, [...extra]);
    const lead = v.rights.lead;
    root.innerHTML = `${TITLE}
      <p class="muted">${v.notice.drill ? '確認每個人實際到了哪幾天。' : lead ? '先確認每個人實際到了哪幾天，再核定。核定後會自動加積分、算出補貼；之後改了出勤，要再核定一次。' : '確認每個人實際到了哪幾天。記好之後，由帶隊官核定。'}</p>
      <p class="banner note" role="status" data-offline hidden>目前離線。可以先記出勤，連上網路後會自動送出；核定要有網路。離線時名單可能不完整。</p>
      ${v.notice.drill ? `<p class="banner plain" role="note">${icon('alert')}<span><b>這是演練</b>，可以練習記出勤，不能核定，也沒有積分和補貼。</span></p>` : ''}
      ${v.unread && lead ? `<p class="banner plain" role="note">${icon('alert')}<span>讀不到以前核定的紀錄，暫時不能核定。可能是還沒連上網路，或你的效期已經過了。</span></p>` : ''}
      ${lead && v.money && !v.rate && !v.notice.drill ? `<div class="card"><p><b>尚未設定單價</b>，所以算不出補貼。出勤和積分還是可以核定。</p>${v.rights.staff ? '<div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="attRate" data-net>套用目前的單價</button></div>' : '<p class="muted small" style="margin-top:4px">請幹部打開這一頁，把單價套用到這個案件。</p>'}</div>` : ''}
      <section class="card" id="attSum">${summaryHtml(rows, v)}</section>
      ${rows.length ? '' : card('<p>還沒有核准的人。</p>')}
      ${rows.map((r) => cardHtml(r, v)).join('')}
      ${rows.length ? `<form class="card" id="attAdd" novalidate>${fld('addDay', '有人在召集日期以外出勤？', `<input type="date" id="f-addDay" max="${todayTW()}">`, '加了之後，每個人都會多這一天可以選')}<button type="submit" class="btn" style="width:100%;margin-top:10px">加這一天</button></form>` : ''}
      ${back}`;
    refresh();
  }
  // 選了組別之後只更新這張卡的說明與按鈕，選單不重畫，焦點才不會跑掉
  function touch(pid) {
    const r = view(v.rows.find((x) => x.id === pid));
    const box = [...root.querySelectorAll('.att')].find((x) => x.dataset.pid === pid);
    box.querySelector('.att-head').innerHTML = headHtml(r, v);
    box.querySelector('.att-act').innerHTML = actHtml(r, v);
    root.querySelector('#attSum').innerHTML = summaryHtml(list(), v);
    refresh();
  }

  root.addEventListener('toggle', (e) => {
    const pid = e.target.closest?.('.att')?.dataset.pid;
    if (pid) opened[e.target.open ? 'add' : 'delete'](pid);
  }, true);
  root.addEventListener('change', (e) => {
    const day = e.target.dataset.day;
    if (!day || working) return;
    const pid = e.target.closest('.att').dataset.pid;
    draft[pid] = { ...draft[pid], [day]: e.target.value };
    touch(pid);
  });
  root.addEventListener('submit', (e) => {
    if (e.target.id !== 'attAdd') return;
    e.preventDefault();
    const day = e.target.querySelector('#f-addDay').value;
    if (showErrors(e.target, !day ? { addDay: '請選日期' } : day > todayTW() ? { addDay: '還沒到的日子不能記錄' } : {})) return;
    extra.add(day);
    draw();
    toast(`已加上 ${dayText(day)}，請打開每個人的「哪幾天到」選組別`, 5000);
  });

  // 送出期間不讓人改，結束後重新讀取
  async function run(btn, text, fn) {
    working = true;
    const pid = btn.closest('.att')?.dataset.pid;
    const cards = root.querySelectorAll('.att, #attAdd');
    cards.forEach((x) => (x.inert = true));
    try {
      await busy(btn, text, fn);
    } finally {
      working = false;
      cards.forEach((x) => (x.inert = false));
      if (alive()) await load();
      // 整頁重畫過，焦點放回原本那個人（或最上面），用鍵盤的人才不用從頭來
      const at = alive() && [...root.querySelectorAll('.att')].find((x) => x.dataset.pid === pid);
      if (alive()) (at ? at.querySelector('.att-act button') || at.querySelector('summary') : root.querySelector('#attSum button') || root.querySelector('.att summary'))?.focus({ preventScroll: true });
    }
  }
  async function save(btn, rows) {
    await run(btn, '儲存中…', async () => {
      let queued = 0;
      let bad = 0;
      const clash = [];
      const saved = await Promise.all(rows.map(async (r) => {
        delete errors[r.id];
        try {
          const how = await setActual(id, r.id, r.actual, { was: r.was, recorded: r.recorded, title: v.notice.title, name: r.name });
          if (how === 'queued') queued++;
          delete draft[r.id];
          if (how === 'conflict') return void clash.push(r);
          return true;
        } catch (e) {
          bad++;
          errors[r.id] = e.message;
          return false;
        }
      }));
      const n = saved.filter(Boolean).length;
      if (clash.length) toast(clash.length > 1 || n || bad ? `${clash.length} 人別人也記過，還沒存進去。請在卡片上選要留哪一份` : '別人也記過，還沒存進去。請選要留哪一份', 7000);
      else if (bad) toast(`${n} 人已儲存，${bad} 人沒有存進去，原因寫在各人的卡片上`, 7000);
      else toast(queued ? '已記在手機，還沒送達。連上網路後會自動送出' : `已儲存 ${n} 人的出勤`, queued ? 6000 : 2400);
    });
  }
  // 別人也記過同一個人：先和雲端再比一次，再問要留哪一份。選的時候別人又改了就再問
  async function choose(btn, r) {
    let how = 'conflict';
    delete errors[r.id];
    await run(btn, '確認中…', async () => {
      try {
        while (how === 'conflict') {
          const both = await clashOf(id, r.id);
          if (!both) return void toast('已經不用選了，現在是最新的內容');
          if (!alive()) return;
          const keep = await servedConflictBox(r.name, clashText(both), both.more);
          if (!keep) return;
          how = await resolveServed(id, r.id, keep);
          if (how === 'conflict') toast('別人剛才又改過，請再選一次', 5000);
        }
        toast(how === 'queued' ? '已記在手機，還沒送達。連上網路後會自動送出' : '已儲存', how === 'queued' ? 6000 : 2400);
      } catch (e) {
        errors[r.id] = e.message;
      }
    });
  }
  async function finalize(btn, rows) {
    await run(btn, '核定中…', async () => {
      const { done, failed, reasons } = await finalizeAttendance(id, rows.map((r) => r.id), { seen: Object.fromEntries(rows.map((r) => [r.id, r.actual])) });
      for (const r of rows) delete errors[r.id];
      Object.assign(errors, reasons);
      toast(failed.length ? `已核定 ${done.length} 人，${failed.length} 人沒有完成，原因寫在各人的卡片上` : `已核定 ${done.length} 人`, failed.length ? 7000 : 2400);
    });
  }
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || working) return;
    const r = b.closest('.att') && view(v.rows.find((x) => x.id === b.closest('.att').dataset.pid));
    if (b.matches('[data-save]')) return save(b, [r]);
    if (b.matches('[data-final]')) return finalize(b, [r]);
    if (b.matches('[data-clash]')) return choose(b, r);
    if (b.matches('[data-drop]')) return delete errors[r.id], run(b, '清除中…', () => dropServed(id, r.id));
    if (b.id === 'attSaveAll') {
      const todo = list().filter(inAll);
      if (await confirmBox(`把這 ${todo.length} 人的出勤都記成畫面上的日子？還沒記過的人，會照核准的日子記。`, { ok: '確認出勤' }) && alive()) await save(b, todo);
      return;
    }
    if (b.id === 'attFinalAll') {
      const todo = list().filter((x) => ready(x, v));
      const gap = todo.filter((x) => x.missing?.length).length;
      if (await confirmBox(`核定這 ${todo.length} 人的出勤？${gap ? `其中 ${gap} 人有核准的日子沒有記到場，請先確認他們真的沒到。` : ''}核定後會加積分。之後改了出勤，可以再核定一次。`, { ok: '核定' }) && alive()) await finalize(b, todo);
      return;
    }
    if (b.id === 'attRate') {
      try {
        await run(b, '套用中…', async () => {
          const how = await copyRate(id);
          toast(how === 'none' ? '管理員還沒設定補貼單價，請管理員先到「管理」頁設定' : '已套用單價', how === 'none' ? 6000 : 2400);
        });
      } catch (err) {
        toast(err.message, 7000);
      }
    }
  });
  await load();
}

// ---------- 出勤履歷 ----------
const fullDate = (d) => `${d.slice(0, 4)}/${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
export const historyHtml = (list) => (list.length
  ? `<ul class="member-list">${list.map((a) => {
    const days = servedDays(a.actual);
    const last = days.at(-1)[0];
    return `<li><div style="flex:1;min-width:0"><b>${esc(a.title)}</b> <span class="muted small">${esc(CATEGORIES[a.category] || '')}</span><br><span class="small">${fullDate(days[0][0])}${days.length > 1 ? `～${fullDate(last)}` : ''}・${byGroup(a.actual)}</span></div><b>${days.length} 天</b></li>`;
  }).join('')}</ul>`
  : '<p class="muted">還沒有核定過的出勤。</p>');
// 個人頁的出勤履歷：畫在 el 裡。所有有效搜救員都看得到，沒有金額
export async function showAttendanceHistory(el, pid) {
  const put = (body, n) => (el.innerHTML = `<h2>出勤履歷${n ? ` <span class="chip muted">${n}</span>` : ''}</h2>${body}`);
  put('<p class="muted">讀取中…</p>');
  try {
    const list = await listAttendance(pid);
    put(historyHtml(list), list.length);
  } catch (e) {
    put(`<p class="muted">讀不到出勤履歷：${esc(e.message)}</p>`);
  }
}

// ---------- 補貼單價（管理頁） ----------
export async function rateAdmin(box) {
  const title = '<h2>補貼單價</h2>';
  box.innerHTML = `${title}<p class="muted">讀取中…</p>`;
  let now;
  try {
    now = await getAllowanceRate();
  } catch (e) {
    if (!box.isConnected) return;
    box.innerHTML = `${title}${errBox(e)}<div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="rateRetry">再試一次</button></div>`;
    box.querySelector('#rateRetry').onclick = () => rateAdmin(box);
    return;
  }
  if (!box.isConnected) return;
  const input = (k) => `<input type="text" id="f-${k}" inputmode="numeric" maxlength="7" autocomplete="off" value="${now ? now[k] : ''}">`;
  box.innerHTML = `${title}
    <p class="muted small">用來計算出勤補貼。幹部開案時會抄一份到案件，之後在這裡改，不影響已經開的案件。只有幹部、管理員和該案帶隊官看得到。</p>
    ${now ? '' : '<p style="margin-top:8px"><b>尚未設定單價</b></p>'}
    <form id="rateForm" novalidate style="margin-top:10px">${fld('first', '第一天（元）', input('first'))}${fld('next', '之後每天（元）', input('next'))}
      <div class="form-msg" aria-live="polite"></div>
      <div class="btn-row" style="margin-top:12px"><button type="submit" class="btn primary">儲存單價</button></div></form>`;
  const form = box.querySelector('#rateForm');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const value = (k) => form.querySelector(`#f-${k}`).value.normalize('NFKC').replace(/[,\s]/g, '');
    const wrong = Object.fromEntries(['first', 'next'].filter((k) => !/^\d+$/.test(value(k))).map((k) => [k, '請填 0 以上的整數']));
    if (showErrors(form, wrong)) return;
    const msg = form.querySelector('.form-msg');
    msg.innerHTML = '';
    try {
      await busy(form.querySelector('[type=submit]'), '儲存中…', () => setAllowanceRate({ first: Number(value('first')), next: Number(value('next')) }));
      toast('單價已儲存');
      if (box.isConnected) rateAdmin(box);
    } catch (err) {
      msg.innerHTML = errBox(err);
    }
  };
}
