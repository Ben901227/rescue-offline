// 召集：簡要資訊與報名（#/callout?id=）、帶隊官填寫與發送（#/notice?id=）、案件目錄上的「召集中」。
// 還沒核准的人只看得到召集的簡要資訊，看不到案情。權限以 firestore.rules 為準。
import { esc, sheet, closeSheet, toast, confirmBox, copyText, shareText } from '../ui.js';
import { icon } from '../icons.js';
import { state as cloud, caps, isStaff, isTrainee, email, inPractice, onChange, signIn, redirectUri } from '../cloud.js';
import { getPerson, listPeople } from '../people.js';
import { isInsured, submitSignup, pendingSignups, dropSignup } from '../insurance.js';
import * as co from '../callout.js';
import { caseOf, isTripId, tripNo, tripName, needsCover, wantedGroup, GROUPS, isMapUrl, mapUrlOf, noticeErrors, signupErrors, needsNewSignature, canSelfCancel, seat, shownStatus, lineText, dateRange, periodText } from '../lib/callout.js';
import { dayText, daysText, meetText, leakErrors, newNotice, nextTrip, followNotice, withBatch, leaderNames, subjectNames, joinBlock, signupState, isActive, hasRequest, canSwap, boardNotices } from '../lib/calloutView.js';
import { isClosed } from '../lib/caseAccess.js';
import { CATEGORIES, cohortText, peopleRows, todayTW } from '../lib/roster.js';
import { askSignature } from './insurance.js';
import { page, leave, busy, errBox, showErrors, fld, card } from './people.js';
import { pushCardHtml, bindPushCard, watchPushJob } from './push.js';
import { pushOffered } from '../push.js';

const H1 = 'class="page-title"';
const link = (path, id) => `#/${path}?id=${encodeURIComponent(id)}`;
export const calloutHref = (id) => link('callout', id);
export const signupsHref = (id) => link('signups', id);
const shareUrl = (id) => `${redirectUri()}${calloutHref(id)}`;
export const hashId = () => new URLSearchParams(location.hash.split('?')[1] || '').get('id') || '';

// 能管這個案件的召集：幹部以上，或帶隊官。結案後也算（和 firestore.rules 的 leads 相同）
export const leads = (c) => isStaff() || (!!cloud.personId && (c?.aclLeaders || []).includes(cloud.personId));
// 案件頁要不要放「召集」的入口
export const showCallout = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases' && !!cloud.role && !isTrainee() && leads(c) && !c.id.includes('.'); // 有點的編號會和梯次混在一起（App 自己不會產生）

const STATUS = { draft: ['草稿', 'muted'], open: ['召集中', ''], cancelled: ['已取消', 'muted'], ended: ['已結束', 'muted'] };
export const chip = (text, tone = 'muted') => `<span class="chip ${tone}">${esc(text)}</span>`;
export const noticeChips = (n) => `${chip(...STATUS[n.status])}${n.batch ? ` ${chip(n.batch, 'muted')}` : ''}${n.drill ? ` ${chip('演練', 'warn')}` : ''}`;
export const seatText = (n, g) => {
  const { need, approved, full, over } = seat(n, g);
  return `需要 ${need} 人，已核准 ${approved} 人 ${over ? chip(`超額 ${approved - need} 人`, 'warn') : full ? chip('額滿', 'muted') : chip(`還缺 ${need - approved} 人`)}`;
};

// ---------- 召集的幾頁共用 ----------
let stop = () => {};
export function destroy() {
  stop();
  stop = () => {};
  leave();
}
const NO_TRIP = '<p><b>找不到這個召集</b></p><p class="small">網址可能不完整。請從案件目錄打開，或重新點 LINE 群組裡的報名連結。</p><a class="btn" href="#/list">← 回案件目錄</a>';
const account = () => [cloud.user?.email, cloud.role, cloud.status, cloud.personId, cloud.restricted, cloud.authKnown].join('|');
// 開始一頁。open(p) 在確認身分之後執行，帳號有變動時重來；用 p.keep(停止的函式) 登記監聽，p.paint(html) 更新畫面
export function startPage(el, title, open, app = null) {
  destroy();
  const base = page(el);
  let subs = [];
  let last = null;
  let turn = 0;
  const id = hashId();
  const p = {
    ...base,
    working: false, // 等雲端回應時不重畫，免得按鈕又能按
    paint(html) {
      if (p.working || html === last || !base.alive()) return;
      last = html;
      const focused = base.root.contains(document.activeElement) ? document.activeElement.id : '';
      base.root.innerHTML = html;
      if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
      base.refresh();
    },
    keep: (off) => subs.push(off),
    // 按了要等雲端的按鈕。成功回傳 true；失敗把原因顯示在 .form-msg，沒有這個位置就用提示
    async run(btn, text, fn) {
      if (p.working) return false;
      p.working = true;
      const box = btn.closest('form, .card')?.querySelector('.form-msg') || base.root.querySelector('.form-msg');
      if (box) box.innerHTML = '';
      try {
        await busy(btn, text, fn);
        return true;
      } catch (e) {
        if (box?.isConnected) {
          box.innerHTML = errBox(e);
          box.scrollIntoView({ block: 'center' });
        } else toast(e.message, 8000);
        return false;
      } finally {
        p.working = false;
      }
    },
  };
  const clear = () => {
    subs.forEach((off) => off());
    subs = [];
  };
  const again = () => {
    clear();
    const mine = ++turn;
    const why = whyNot();
    if (why) {
      p.paint(`<h1 ${H1}>${title}</h1>${card(why)}`);
      base.root.querySelector('#coLogin')?.addEventListener('click', login);
      return;
    }
    if (!isTripId(id)) return p.paint(`<h1 ${H1}>${title}</h1>${card(NO_TRIP)}`);
    open({ ...p, alive: () => mine === turn && base.alive(), again, get working() { return p.working; } });
  };
  let who = account();
  const off = onChange(() => {
    if (who === account()) return;
    who = account();
    again();
  });
  // 案件比畫面晚到（剛登入、別人改了帶隊官或結案）：能不能管這個案件有變時重來
  const access = () => {
    const c = app?.cases.find((x) => x.id === caseOf(id));
    return [showCallout(c), leads(c), isClosed(c)].join('|');
  };
  let could = access();
  const onData = async () => {
    await app.reload();
    if (!base.alive() || could === access()) return;
    could = access();
    again();
  };
  if (app) window.addEventListener('cloud-data', onData);
  stop = () => {
    off();
    window.removeEventListener('cloud-data', onData);
    clear();
  };
  again();
}
async function login(e) {
  const btn = e.currentTarget;
  btn.disabled = true;
  try {
    await signIn(); // 登入後會回到現在這一頁
  } catch (err) {
    toast(err.message, 5000);
  }
  btn.disabled = false;
}
function whyNot() {
  if (!cloud.user) return cloud.authKnown ? '<p><b>登入後才能看召集</b></p><p class="small">用隊上登記的 Google 帳號登入，登入後會回到這一頁。</p><button type="button" class="btn primary" id="coLogin">以 Google 登入</button>' : '<p>確認登入狀態中…</p>';
  if (!cloud.role) return cloud.status === 'denied' ? '<p><b>這個帳號不是有效的搜救員，看不到召集。</b></p><p class="small">如果你是隊員，請用這個帳號申請綁定；或換成隊上登記的帳號登入。</p><a class="btn" href="#/bind">申請綁定</a>' : `<p>${navigator.onLine ? '正在確認你的權限…' : '還沒確認你的權限，請連上網路。'}</p>`;
  if (isTrainee()) return '<p>學員帳號不能報名召集。</p>';
  if (inPractice()) return '<p>現在是練習模式，練習資料沒有召集。</p><a class="btn" href="#/cases">去關掉練習模式</a>';
  if (!cloud.personId && !isStaff()) return '<p><b>你的帳號還沒有連到名冊，看不到召集。</b></p><a class="btn" href="#/bind">申請綁定</a>';
  return '';
}

// 同一個案件有好幾梯時，切換要看哪一梯。path 是換過去的頁面
export function tripNav(trips, now, path) {
  if (trips.length < 2) return '';
  return `<nav class="card trip-nav" aria-label="這個案件的每一梯"><h2>這個案件有 ${trips.length} 梯</h2><p class="small">每一梯分開報名。</p>
    ${trips.map((n) => `<a href="${link(path, n.id)}" ${n.id === now ? 'aria-current="page"' : ''}><span><b>${esc(tripName(n))}</b> ${chip(...STATUS[n.status])}${n.id === now ? ' <span class="small">正在看這一梯</span>' : ''}<br><span class="small">${periodText(n) || '還沒填日期'}</span></span>${n.id === now ? '' : '<span aria-hidden="true">›</span>'}</a>`).join('')}</nav>`;
}

// 填原因。回傳文字；按返回、點背景、換頁是 null
export function askReason({ title, hint = '', ok }) {
  return new Promise((resolve) => {
    const s = sheet(`<h2>${esc(title)}</h2>${hint ? `<p class="small">${esc(hint)}</p>` : ''}
      <form novalidate style="margin-top:12px">${fld('reason', '原因', '<input type="text" id="f-reason" maxlength="200" autocomplete="off">')}
        <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn danger-fill">${esc(ok)}</button><button type="button" class="btn" data-back>返回</button></div></form>`);
    const finish = (v) => {
      window.removeEventListener('hashchange', quit);
      if (s.isConnected) closeSheet();
      resolve(v);
    };
    const quit = () => finish(null);
    window.addEventListener('hashchange', quit);
    document.querySelector('.sheet-backdrop').addEventListener('click', quit);
    s.querySelector('[data-back]').onclick = quit;
    s.querySelector('form').onsubmit = (e) => {
      e.preventDefault();
      const v = s.querySelector('#f-reason').value.trim();
      if (!showErrors(e.currentTarget, v ? {} : { reason: '請填原因' })) finish(v);
    };
    s.querySelector('#f-reason').focus();
  });
}

// 選組別與日期的欄位（本人報名、審核、個別加入共用）。locked：已核准、不能自己拿掉的日期
export const groupField = (groups, picked, { label = '組別', fixed = false } = {}) => `<fieldset class="fld" data-fld="group"><legend>${label}</legend>
  ${groups.map(({ g, note, seats }) => `<label class="check"><input type="radio" name="group" id="g-${g}" value="${g}" ${picked === g ? 'checked' : ''} ${fixed && picked !== g ? 'disabled' : ''}><span><b>${GROUPS[g]}</b>${seats ? `<br><span class="small">${seats}</span>` : ''}${note ? `<br><span class="small">工作：${esc(note)}</span>` : ''}</span></label>`).join('')}</fieldset>`;
export const datesField = (dates, picked, { label = '可以出勤的日期', locked = [], hint = '' } = {}) => `<fieldset class="fld" data-fld="dates"><legend>${label}</legend>${hint ? `<small id="f-dates-hint">${hint}</small>` : ''}
  <div class="day-grid">${dates.map((d) => `<label class="check"><input type="checkbox" name="date" id="d-${d}" value="${d}" ${picked.includes(d) ? 'checked' : ''} ${locked.includes(d) ? 'disabled' : ''}><span>${dayText(d)}${locked.includes(d) ? '<br><span class="muted small">已核准</span>' : ''}</span></label>`).join('')}</div></fieldset>`;
// 要全程參加：不用選，日期照樣放在表單裡
const wholeField = (n, dates) => `<fieldset class="fld" data-fld="dates"><legend>2. 出勤日期</legend><p><b>${periodText(n)}</b></p>${dates.length > 1 ? '<small>這次要全程參加。不能全程的話，請先聯絡帶隊官。</small>' : ''}${dates.map((d) => `<input type="checkbox" name="date" value="${d}" checked hidden>`).join('')}</fieldset>`;
export const readPick = (form) => ({
  group: form.querySelector('[name=group]:checked')?.value || '',
  dates: [...form.querySelectorAll('[name=date]:checked')].map((x) => x.value).sort(),
});
export const groupsOf = (n, always = '') => Object.keys(GROUPS).filter((g) => seat(n, g).need || g === always).map((g) => ({ g, note: n.groups[g]?.note, seats: seatText(n, g) }));

const sentChange = new Map(); // 梯次編號 → 這次開 App 期間最後一次「集合變更」通知的 rev，用來看發送結果

// ---------- 簡要資訊與報名（#/callout） ----------
let picking = null; // 選到一半的報名 { id, group, dates, editing }：去填保險資料再回來時還在
export const detail = {
  render: (el, app) => startPage(el, '召集', (p) => openDetail(p, app), app),
  destroy,
};
function openDetail(p, app) {
  const id = hashId();
  const pid = cloud.personId;
  const caseId = caseOf(id);
  const theCase = () => app.cases.find((c) => c.id === caseId);
  const leader = () => leads(theCase());
  const d = { notice: undefined, error: null, mine: undefined, priv: undefined, insured: null, queued: null, waiting: 0, failed: null, trips: [] };
  if (picking?.id !== id || picking.who !== email()) picking = null;

  // 通知卡片與發送結果有自己的狀態：整頁重畫時放回同一個元素，不重做
  const slots = { push: document.createElement('div'), job: document.createElement('div') };
  slots.push.innerHTML = pushCardHtml();
  p.keep(bindPushCard(slots.push, { onlyOff: true }));
  const jobs = { key: '', stop: () => {} };
  p.keep(() => jobs.stop());
  const watchJob = () => {
    const n = d.notice;
    const key = !leader() || !pushOffered() || !n ? '' : n.status === 'cancelled' ? `cancel~${id}` : sentChange.has(id) ? `change~${id}~${sentChange.get(id)}` : n.status === 'open' ? `call~${id}` : '';
    if (key === jobs.key) return;
    jobs.stop();
    slots.job.innerHTML = '';
    jobs.key = key;
    jobs.stop = key ? watchPushJob(slots.job, key) : () => {};
  };
  const draw = () => {
    if (!p.alive()) return;
    watchJob();
    p.paint(html());
    for (const [k, node] of Object.entries(slots)) p.root.querySelector(`[data-slot="${k}"]`)?.replaceWith(node);
  };
  // 帶隊官可以再開一梯：第一梯發送過、案件還沒結案，而且沒有另一梯還是草稿
  const canAdd = () => showCallout(theCase()) && !isClosed(theCase()) && d.trips[0]?.id === caseId && d.trips.every((n) => n.status !== 'draft') && (!d.trips[0].drill || isStaff());
  const html = () => {
    const n = d.notice && co.withShared(d.notice, d.trips.find((x) => x.id === caseId));
    if (n === undefined && !d.error) return `<h1 ${H1}>召集</h1><p class="muted" role="status">讀取中…</p>`;
    if (!n) return missing();
    if (n.status === 'draft') return `<h1 ${H1}>${esc(n.title || '召集')}</h1><p>${noticeChips(n)}</p>${tripNav(d.trips, id, 'callout')}${card('<p>這次召集還是草稿，還沒有發送，隊員看不到。</p>' + (leader() ? `<a class="btn primary" href="${link('notice', id)}">繼續填寫</a>` : ''))}`;
    return `<h1 ${H1}>${esc(n.title)}</h1><p>${noticeChips(n)}</p>
      ${n.status === 'cancelled' ? `<div class="banner err" role="status">${icon('alert')}<span><b>這次召集已取消，請不要前往集合。</b>${n.cancelReason ? `<br>原因：${esc(n.cancelReason)}` : ''}</span></div>` : ''}
      ${n.status === 'ended' ? '<p class="banner plain" role="status">這次召集已結束報名。已核准的人照原本的安排。</p>' : ''}
      ${n.drill ? '<p class="banner note">這是演練，不會有積分與補貼。</p>' : ''}
      ${tripNav(d.trips, id, 'callout')}
      ${leader() ? leaderCard(n) : ''}
      <section class="card"><h2>集合與任務</h2>
        <dl class="kv" data-tour="meet"><dt>集合時間</dt><dd><b>${esc(meetText(n))}</b></dd><dt>集合地點</dt><dd><b>${esc(n.meetPlace)}</b>${isMapUrl(n.mapUrl) ? `<br><a class="btn small map-link" href="${esc(n.mapUrl)}" target="_blank" rel="noopener noreferrer">在 Google 地圖開啟</a>` : ''}</dd><dt>大概地區</dt><dd>${esc(n.area)}</dd><dt>期間</dt><dd>${periodText(n)}${n.whole && n.startDate !== n.endDate ? '<br><b>要全程參加</b>' : ''}</dd>
          <dt>類別</dt><dd>${CATEGORIES[n.category]}</dd><dt>帶隊官</dt><dd>${esc(n.leaderNames.join('、'))}</dd><dt>補貼天數上限</dt><dd>${n.drill || !n.capDays ? '這次沒有補貼' : `${n.capDays} 天${d.trips.length > 1 ? '（各梯加起來算）' : ''}`}</dd></dl></section>
      <section class="card"><h2>需要的人</h2><ul class="acl-list">${groupsOf(n).map(({ g, note, seats }) => `<li><span class="acl-name"><b>${GROUPS[g]}</b><br><span class="small">${seats}</span>${note ? `<br><span class="small">工作：${esc(note)}</span>` : ''}</span></li>`).join('')}</ul></section>
      ${n.info ? `<section class="card"><h2>給大家的說明</h2><p style="white-space:pre-line">${esc(n.info)}</p></section>` : ''}
      ${mineHtml(n)}
      <div data-slot="push"></div>
      <a class="btn" href="#/list">← 回案件目錄</a>`;
  };
  const missing = () => {
    if (leader() && !d.error && id === caseId) {
      return `<h1 ${H1}>召集</h1>${card(`<p><b>「${esc(theCase()?.meta.name || '這個案件')}」還沒有召集</b></p><p class="small">填好集合時間、地點和各組需要幾人，就可以通知隊員報名。</p>${showCallout(theCase()) ? `<a class="btn primary" href="${link('notice', id)}">${icon('plus', { size: 18 })}建立召集</a>` : ''}`)}`;
    }
    const expired = d.priv && !(d.priv.expiry >= todayTW());
    // 效期過了由帶隊官加入、或核准後才過期的人：看不到召集，仍要看得到自己的報名，也能取消
    if (isActive(d.mine) && (!d.error || d.error.code === 'permission-denied')) {
      return `<h1 ${H1}>召集</h1>${card(`<p><b>${expired ? '你的效期已過，看不到召集內容。' : '你看不到這次召集的內容。'}</b></p><p class="small">你的報名還在。集合時間、地點請問帶隊官。</p>`)}${mineHtml(null)}<a class="btn" href="#/list">← 回案件目錄</a>`;
    }
    const text = d.error && d.error.code !== 'permission-denied' ? '<p>現在讀不到這次召集，請到訊號好的地方再打開。</p>'
      : expired ? `<p><b>你的效期已過${d.priv.expiry ? `（${esc(d.priv.expiry)}）` : ''}，看不到召集。</b></p><p class="small">要參加請聯絡帶隊官，由帶隊官把你加入。</p><a class="btn" href="#/person">看我的效期</a>`
      : '<p><b>找不到這次召集</b></p><p class="small">可能已經刪除，或這是演練、你不在這次的名單裡。</p>';
    return `<h1 ${H1}>召集</h1>${card(text)}<a class="btn" href="#/list">← 回案件目錄</a>`;
  };
  const leaderCard = (n) => `<section class="card accent"><h2>帶隊官</h2>
      <div class="stack">${d.waiting ? `<p role="status"><b>${d.waiting} 人在等審核</b></p>` : ''}${n.status === 'open' && isClosed(theCase()) ? '<p class="banner note" role="note">案件已結案，但召集還在讓人報名。請按「結束報名」。</p>' : ''}
      <div data-slot="job"></div>
      <a class="btn primary" href="${signupsHref(id)}">審核報名、加入人員</a>
      <div class="btn-row"><button type="button" class="btn" data-act="copy">複製 LINE 通知</button><button type="button" class="btn" data-act="share">分享</button></div>
      ${n.status === 'cancelled' ? '' : `<div class="btn-row"><a class="btn" href="${link('notice', id)}">修改召集</a>${n.status === 'open' ? '<button type="button" class="btn" id="coEnd" data-act="end" data-net>結束報名</button>' : ''}<button type="button" class="btn danger" id="coCancel" data-act="cancel" data-net>取消召集</button></div>`}
      ${canAdd() ? `<a class="btn" id="coNext" href="${link('notice', nextTrip(caseId, d.trips))}">${icon('plus', { size: 18 })}再開一梯</a><p class="small">人員要換班，或過幾天再出發時用。日期、名額、報名都分開，隊員要另外報名。</p>` : ''}
      <div class="form-msg" aria-live="polite"></div></div></section>`;

  function mineHtml(n) {
    const s = d.mine;
    const st = signupState(s, n, d.queued);
    const open = n && !joinWhy(n);
    const editing = open && picking?.editing; // 改到一半召集結束了：回到可以取消報名的畫面
    const canQuit = isActive(s) && !d.queued && canSelfCancel(s, todayTW());
    const status = st ? `<p style="margin-bottom:6px">${chip(st.label, st.tone)}</p>${st.text ? `<p role="status">${esc(st.text)}</p>` : ''}
      ${(d.queued || isActive(s)) ? `<dl class="kv" style="margin-top:10px"><dt>組別</dt><dd>${GROUPS[(d.queued || s).group] || ''}</dd><dt>報名日期</dt><dd>${daysText((d.queued || s).dates)}</dd></dl>` : ''}
      ${d.queued ? `<div class="btn-row" style="margin-top:12px"><button type="button" class="btn" data-act="drop">${d.queued.error ? '知道了' : '不送了'}</button></div>` : ''}` : '';
    if (d.queued) return box(status);
    if (isActive(s) && !editing) {
      const swap = open && canSwap(s, n);
      const more = open && s.dates.length < dateRange(n.startDate, n.endDate).length; // 全程都報了就沒有日期可以加
      const canEdit = open && (s.status !== 'approved' || swap || more || !n.whole);
      return box(`${status}<div class="btn-row" style="margin-top:12px">${canEdit ? `<button type="button" class="btn" id="coEdit" data-act="edit">${s.status === 'approved' ? (!swap ? '增加日期' : more ? '換組別或增加日期' : '換組別') : n.whole ? '改組別' : '改組別或日期'}</button>` : ''}
        ${canQuit ? '<button type="button" class="btn danger" id="coQuit" data-act="quit" data-net>取消我的報名</button>' : ''}</div>
        ${canQuit || n?.status === 'cancelled' ? '' : '<p class="muted small" style="margin-top:8px">第一個出勤日已經到了，要取消請聯絡帶隊官。</p>'}`);
    }
    const why = joinWhy(n);
    if (d.mine === undefined && pid && !why) return box('<p class="muted">讀取中…</p>');
    if (why) return n.status === 'cancelled' && !st ? '' : box(`${status}<p${st ? ' style="margin-top:10px"' : ''}>${esc(why.text)}</p>${why.href ? `<a class="btn primary" style="margin-top:12px" href="${why.href === '#/insurance' ? `#/insurance?back=${encodeURIComponent(calloutHref(id))}` : why.href}">${esc(why.link)}</a>` : ''}`);
    const approved = s?.status === 'approved' ? s.approvedDates : [];
    const now = picking || (isActive(s) ? { group: wantedGroup(s), dates: s.dates } : { group: groupsOf(n).length === 1 ? groupsOf(n)[0].g : '', dates: [] });
    const dates = dateRange(n.startDate, n.endDate).filter((x) => n.whole || x >= todayTW() || now.dates.includes(x));
    if (!dates.length) return box(`${status}<p>召集期間已經過了，不能報名。</p>`);
    return box(`${isActive(s) ? '' : status}<form id="coForm" novalidate>
      ${groupField([...new Map([...groupsOf(n, now.group), ...(isActive(s) ? groupsOf(n, s.group) : [])].map((x) => [x.g, x])).values()], now.group, { label: '1. 選組別', fixed: approved.length > 0 && !canSwap(s, n) })}${canSwap(s, n) ? '<p class="small">換組要帶隊官核准，核准前仍是後勤。</p>' : ''}
      ${n.whole ? wholeField(n, dates) : datesField(dates, [...new Set([...now.dates, ...approved])], { label: '2. 選可以出勤的日期', locked: approved, hint: '可以只選其中幾天' })}
      <p class="small" style="margin-top:14px"><span id="coStep" role="status">${lastStep(now.group).text}</span><br>${approved.length ? '' : '名額已滿也可以報名，會列為候補。'}${d.insured === null && !navigator.onLine ? '現在離線，報名會先留在手機，連上網路後自動送出。' : ''}</p>
      <div class="form-msg" aria-live="polite">${d.failed ? errBox(d.failed) : ''}</div>
      <div class="btn-row" style="margin-top:12px"><button type="submit" class="btn primary" id="coSend">${lastStep(now.group).go}</button>${isActive(s) ? '<button type="button" class="btn" data-act="unedit">不改了</button>' : ''}</div></form>`, isActive(s) ? '修改報名' : '我要報名');
  }
  // 最後一步跟著組別變：後勤直接送出，其他組要有保險資料並簽名
  const lastStep = (group) => {
    const edit = isActive(d.mine);
    if (!group) return { text: '<b>3. 送出報名</b><br>現場和空拍要投保並簽名，後勤不用。', go: '下一步' };
    if (!needsCover(group)) return { text: '<b>3. 送出報名</b><br>後勤不用保險資料，也不用簽名。', go: edit ? '儲存修改' : '送出報名' };
    if (d.insured === false) return { text: '<b>3. 填保險資料</b><br>這一組要投保。填完會回到這裡，再看內容並簽名。', go: '去填保險資料' };
    return { text: '<b>3. 看投保內容並簽名</b>', go: edit ? '儲存修改' : '下一步：看內容並簽名' };
  };
  const box = (html, title = '我的報名') => `<section class="card" id="coMine"><h2>${title}</h2>${html}</section>`;
  const joinWhy = (n) => (d.priv === undefined && pid ? { text: '讀取你的資料中…' } : joinBlock({ notice: n, closed: isClosed(theCase()), pid, staff: isStaff(), priv: d.priv, insured: d.insured, today: todayTW() }));

  const on = (name, fn) => {
    window.addEventListener(name, fn);
    p.keep(() => window.removeEventListener(name, fn));
  };
  const loadQueue = async () => {
    d.queued = (await pendingSignups().catch(() => [])).find((x) => x.trip === id && x.personId === pid) || null;
    draw();
  };
  const loadMe = async () => {
    if (!pid) return;
    const [priv, insured] = await Promise.all([getPerson(pid).then((x) => x.priv, () => false), navigator.onLine ? isInsured(pid).catch(() => null) : null]);
    d.priv = priv;
    d.insured = insured;
    draw();
  };
  let counting = null;
  const watchWaiting = () => {
    if (counting || !leader() || !d.notice || d.notice.status === 'draft') return;
    counting = co.watchSignups(id, (list) => {
      d.waiting = (list || []).filter((s) => s.status === 'pending' || hasRequest(s)).length;
      draw();
    });
    p.keep(counting);
  };
  p.keep(co.watchNotice(id, (n, error) => {
    d.notice = error ? null : n;
    d.error = error;
    watchWaiting();
    draw();
  }));
  p.keep(co.watchTrips(caseId, leader(), (list) => {
    d.trips = list || [];
    draw();
  }));
  if (pid) p.keep(co.watchMySignup(id, pid, (s, error) => {
    d.mine = error ? d.mine ?? null : s;
    draw();
  }));
  on('signup-outbox', loadQueue);
  on('online', loadMe);
  on('offline', draw);
  on('cloud-data', () => (watchWaiting(), draw()));
  loadQueue();
  loadMe();
  draw();

  const remember = () => {
    const f = p.root.querySelector('#coForm');
    if (!f) return;
    const v = readPick(f);
    picking = { who: email(), id, editing: picking?.editing, group: v.group, dates: v.dates };
  };
  p.root.onchange = () => {
    d.failed = null;
    remember();
    const step = p.root.querySelector('#coStep');
    if (!step || !picking) return;
    const { text, go } = lastStep(picking.group);
    if (step.innerHTML !== text) step.innerHTML = text;
    p.root.querySelector('#coSend').textContent = go;
  };
  p.root.onsubmit = async (e) => {
    e.preventDefault();
    remember();
    const n = d.notice;
    const prev = d.mine;
    const dates = [...new Set([...picking.dates, ...(prev?.status === 'approved' ? prev.approvedDates : [])])].sort();
    const { group } = picking;
    const { group: g, dates: dd } = signupErrors({ group, dates, signature: 'x' }, n, { valid: true, insured: true });
    if (showErrors(e.target, { ...(g ? { group: g } : {}), ...(dd ? { dates: dd } : {}) })) return;
    if (needsCover(group) && d.insured === false) {
      location.hash = `#/insurance?back=${encodeURIComponent(calloutHref(id))}`;
      return;
    }
    let signature = null;
    if (needsNewSignature(prev, dates, group)) {
      signature = await askSignature({ title: n.title, dates, group, name: (await getPerson(pid).catch(() => null))?.person?.name || prev?.name || '本人' });
      if (!signature || !p.alive()) return;
    }
    const send = p.root.querySelector('#coSend');
    if (!send) return toast('這次召集剛有變動，還沒有送出，請重新確認。', 6000);
    let result;
    d.failed = null;
    const ok = await p.run(send, '送出中…', async () => {
      try {
        result = await submitSignup({ trip: id, personId: pid, group, dates, signature, kind: 'self', prev: prev === undefined ? undefined : prev || null });
      } catch (err) {
        d.failed = err; // 失敗後會重畫，原因要跟著畫面留下來
        throw err;
      }
    });
    if (ok) {
      picking = null;
      toast(result === 'queued' ? '還沒送達：報名先留在這支手機，連上網路後打開 App 會自動送出' : prev?.status === 'approved' ? (group !== prev.group ? `已送出，等帶隊官審核。核准前仍是${GROUPS[prev.group]}` : dates.some((x) => !prev.approvedDates.includes(x)) ? '已送出。原本核准的日期不變，新日期等帶隊官審核' : '已儲存，維持原本核准的內容') : '報名已送達，等帶隊官審核', 6000);
      await loadQueue();
    } else {
      await loadQueue();
      if (p.alive() && d.failed && !p.root.querySelector('#coForm')) toast(d.failed.message, 8000); // 召集剛結束等情況，表單已經不在
    }
  };
  p.root.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const n = d.notice;
    const act = b.dataset.act;
    if (act === 'copy') return copyText(lineText(n, shareUrl(id)));
    if (act === 'share') return shareText(lineText(n, shareUrl(id)));
    if (act === 'edit' || act === 'unedit') {
      picking = act === 'edit' ? { who: email(), id, editing: true, group: wantedGroup(d.mine), dates: d.mine.dates } : null;
      draw();
      return p.root.querySelector(act === 'edit' ? '#coMine input:not(:disabled)' : '#coEdit')?.focus();
    }
    if (act === 'drop') {
      if (!d.queued.error && !(await confirmBox('要放棄這筆還沒送達的報名嗎？放棄後要重新報名。', { ok: '放棄' }))) return;
      return dropSignup(id, pid);
    }
    if (act === 'end') {
      if (!(await confirmBox('要結束報名嗎？之後隊員不能再報名，已核准的人不受影響。你還是可以審核和個別加人。', { ok: '結束報名' }))) return;
      if (await p.run(p.root.querySelector('#coEnd'), '處理中…', () => co.endCallout(id))) toast('已結束報名');
      return draw();
    }
    const quit = act === 'quit';
    const reason = await askReason(quit ? { title: '取消我的報名？', hint: d.mine.status === 'approved' ? '取消後就看不到案情（還有參加別梯的話，仍看得到）。要再參加得重新報名、等審核。' : '要再參加得重新報名。', ok: '取消報名' }
      : { title: d.trips.length > 1 ? `取消${tripName(n)}的召集？` : '取消這次召集？', hint: `${d.trips.length > 1 ? '只取消這一梯，其他梯不受影響。' : ''}會通知收到召集的人。取消後不能復原，也不能再報名。原因大家都看得到，請不要寫失蹤者的姓名、電話。`, ok: '取消召集' });
    if (!reason || !p.alive()) return;
    const leak = !quit && leakErrors({ title: reason }, subjectNames(theCase())).title;
    if (leak) return toast(`沒有取消：原因${leak}`, 7000);
    if (await p.run(p.root.querySelector(quit ? '#coQuit' : '#coCancel'), '處理中…', () => (quit ? co.cancelMySignup(id, reason) : co.cancelCallout(id, reason)))) toast(quit ? '已取消報名' : '召集已取消');
    draw();
  };
}

// ---------- 帶隊官填寫與發送（#/notice） ----------
const lateText = (r) => `剛才的修改已經存好，${r.notified ? '會通知已核准的人' : '這次修改不會發通知'}。`;
const NOT_SAVED = '剛才的修改沒有存進去，也沒有發通知。';
const unsaved = new Map(); // 填到一半離開的內容，每一梯一份：梯次編號 → { who, values, base, cap }
export const editor = {
  render: (el, app) => startPage(el, '召集內容', (p) => openEditor(p, app), app),
  destroy,
};
async function openEditor(p, app) {
  const id = hashId();
  const caseId = caseOf(id);
  const later = id !== caseId; // 第二梯以後
  const c = app.cases.find((x) => x.id === caseId);
  const title = `<h1 ${H1}>召集內容</h1>`;
  if (!showCallout(c)) {
    return p.paint(`${title}${card(`<p>${c && c._sync?.source !== 'cloud' ? '這個案件只在這支手機，上傳到雲端後才能召集。' : '只有這個案件的帶隊官和幹部可以發送召集。'}</p><a class="btn" href="#/list">回案件目錄</a>`)}`);
  }
  p.paint(`${title}<p class="muted" role="status">讀取中…</p>`);
  // 上次按了儲存、還不知道結果就離開：先問清楚，自己存的才不會說成別人改的
  const late = unsaved.get(id)?.who === email() ? await co.updateResult(id, { wait: 3000 }).catch(() => 'unsure') : null;
  if (!p.alive()) return;
  if (late?.notified) sentChange.set(id, late.rev);
  const [[own, error], trips] = await Promise.all([new Promise((done) => {
    let off = null;
    off = co.watchNotice(id, (...got) => (done(got), off?.()));
    p.keep(() => (off(), done([null, new Error('已離開')])));
  }), co.listTrips(caseId).catch(() => null)]);
  if (!p.alive()) return;
  if (error) return p.paint(`${title}${errBox(new Error('現在讀不到召集內容，請連上網路後重新打開這一頁。'))}`);
  const main = later ? trips?.find((n) => n.id === caseId) : null;
  if (later && (!main || main.status === 'draft')) return p.paint(`${title}${card(`<p>${trips ? '第一梯還沒有發送，請先完成第一梯的召集，再開下一梯。' : '現在讀不到第一梯的召集，請連上網路後重新打開這一頁。'}</p><a class="btn" href="${calloutHref(caseId)}">看第一梯</a>`)}`);
  const notice = own && co.withShared(own, main);
  const several = later || trips?.length > 1;
  if (notice?.status === 'cancelled') return p.paint(`${title}${card(`<p>這次召集已經取消，不能再改。</p><a class="btn" href="${calloutHref(id)}">看召集</a>`)}`);
  if ((notice?.status === 'draft' ? notice : notice ? null : main)?.drill && !isStaff()) return p.paint(`${title}${card(`<p><b>這是幹部準備的演練，還沒有發送。</b></p><p class="small">只有幹部能改和發送演練。要發正式召集，請先和幹部確認。</p><a class="btn" href="${calloutHref(later && !notice ? caseId : id)}">← 回召集</a>`)}`);
  const mine = unsaved.get(id)?.who === email() ? unsaved.get(id) : null;
  const kept = late?.saved && notice && co.sameNotice(mine.values, notice) ? null : mine; // 已經存好了
  unsaved.delete(id);
  const sent = !!notice && notice.status !== 'draft';
  let base = kept && !notice ? kept.base : notice;
  let cap = kept?.cap ?? main?.capDays; // 打開時第一梯的補貼上限，用來分辨是不是這次改的
  const changed = kept && (late?.saved ? late.rev : kept.base?.rev ?? null) !== (notice?.rev ?? null); // 填到一半時，別人存了別的內容
  const names = leaderNames(c);
  const v = { ...(kept?.values || (notice && withBatch(notice)) || (later ? followNotice(co.withShared(trips.filter((n) => n.status !== 'draft').at(-1), main), id, todayTW()) : newNotice(c, todayTW()))), leaderNames: names.length ? names : notice?.leaderNames || [] };
  const audience = new Set(v.drill ? v.audience : []);
  let dirty = !!kept;
  const closed = isClosed(c);
  const text = (key, max) => `<input type="text" id="f-${key}" maxlength="${max}" value="${esc(v[key] || '')}" autocomplete="off">`;
  p.paint(`${title}<p class="muted">${esc(c.meta.name)}${notice ? ` ${noticeChips(notice)}` : ''}</p>
    ${later && !notice ? `<p class="banner plain" role="note"><span><b>再開一梯：${tripName({ id })}</b><br>已經先帶入上一梯的內容，請改好日期、集合時間和各組人數。報過上一梯的人，這一梯也要另外報名。</span></p>` : ''}
    ${late?.saved ? `<p class="banner plain" role="status">${lateText(late)}</p>` : ''}
    ${kept ? `<p class="banner note" role="status">${late?.saved === false ? NOT_SAVED : ''}上次填到一半、還沒儲存的內容還在。</p>` : ''}
    ${changed ? '<div class="banner note" role="alert"><span><b>別人也改過這次召集。</b>下面是你填的，儲存後會蓋掉對方改的。<br><button type="button" class="btn" id="noTheirs" style="margin-top:8px">改用對方的內容</button></span></div>' : ''}
    ${!sent && !cloud.restricted ? `<p class="banner note" role="note">${esc(co.NOT_RESTRICTED)}</p>` : ''}
    ${!sent && closed ? '<p class="banner note" role="note">案件已結案，不能發送召集。</p>' : ''}
    <p class="banner plain">${icon('alert')}<span>召集會通知全隊，也會貼到 LINE。<b>不要寫失蹤者的姓名、電話和位置座標。</b></span></p>
    <form id="noForm" class="stack" novalidate>
      <section class="card"><h2>任務</h2>
        ${fld('title', '案名', text('title', 60), '隊員會看到這個名稱，不要寫失蹤者的姓名')}
        ${fld('batch', later ? '第幾梯' : '第幾梯（可不填）', text('batch', 20), v.batch === tripName({ id }) && !sent ? '已自動填好，可以改' : later ? `不填就是「${tripName({ id })}」` : '例如「第一梯」')}
        ${fld('area', '大概地區', text('area', 60), '例如「花蓮秀林山區」，不要寫精確座標')}
        ${fld('category', '類別', `<select id="f-category" ${later ? 'disabled' : ''}><option value="">請選擇</option>${['mission', 'official'].map((k) => `<option value="${k}" ${v.category === k ? 'selected' : ''}>${CATEGORIES[k]}</option>`).join('')}</select>`, later ? '和第一梯相同，要改請到第一梯改' : '')}
        ${fld('startDate', '開始日期', `<input type="date" id="f-startDate" value="${esc(v.startDate)}">`)}
        ${fld('endDate', '結束日期', `<input type="date" id="f-endDate" value="${esc(v.endDate)}">`, '最多 30 天')}
        <p id="noTrip" role="status" style="font-weight:700"></p>
        <label class="check"><input type="checkbox" id="f-whole" ${v.whole ? 'checked' : ''}><span><b>要全程參加</b><br><span class="small">隊員報名就是全部日期。可以只去其中幾天的話，請把勾拿掉。${sent ? '已經報名的人不會自動改。' : ''}</span></span></label>
        ${fld('leaderNames', '帶隊官', `<input type="text" id="f-leaderNames" readonly value="${esc(v.leaderNames.join('、'))}">`, `從「<a href="#/access?id=${encodeURIComponent(caseId)}">參與的人</a>」帶入，要換人請到那裡改`)}</section>
      <section class="card"><h2>集合</h2>
        ${fld('meetAt', '集合時間', `<input type="datetime-local" id="f-meetAt" value="${esc(v.meetAt)}">`)}
        ${fld('meetPlace', '集合地點', text('meetPlace', 100), '寫清楚停車場、路標或里程，不要寫座標')}
        ${fld('mapUrl', 'Google 地圖網址（可不填）', '<input type="text" id="f-mapUrl" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false">', '在 Google 地圖找到集合地點，按「分享」複製後貼在這裡。全隊和 LINE 群組都看得到這個位置，請不要貼失蹤者的位置')}</section>
      <section class="card"><h2>需要的人</h2><fieldset class="fld" data-fld="groups"><legend>各組需要幾人</legend><small id="f-groups-hint">不需要的組填 0</small>
        ${Object.entries(GROUPS).map(([g, name]) => `<div class="need-row"><label for="n-${g}">${name}</label><input type="number" id="n-${g}" min="0" max="999" inputmode="numeric" value="${v.groups[g]?.need || 0}"><input type="text" id="w-${g}" maxlength="200" value="${esc(v.groups[g]?.note || '')}" placeholder="工作說明（可不填）" aria-label="${name}的工作說明" autocomplete="off"></div>`).join('')}</fieldset>
        ${fld('capDays', '補貼天數上限', `<input type="number" id="f-capDays" min="0" max="30" inputmode="numeric" value="${v.capDays ?? ''}">`, several ? '每人在這個案件最多補貼幾天，各梯加起來算。改了，每一梯都會跟著改' : '每人最多補貼幾天；這次沒有補貼就填 0')}</section>
      <section class="card"><h2>說明</h2>${fld('info', '給大家的說明（可不填）', '<textarea id="f-info" rows="4" maxlength="300"></textarea>', `${notice ? '' : later ? '已經先帶入上一梯的說明，可以直接改或刪掉。' : '已經先寫好常用的，可以直接改或刪掉。'}例如要帶的裝備、有沒有訊號、外地來的人住哪裡。也會寫進 LINE 通知${sent ? '；發送後才改，不會另外通知' : ''}`)}</section>
      ${!sent && isStaff() && (!later || v.drill) ? `<section class="card"><h2>演練</h2><div data-fld="audience" class="fld"><label class="check"><input type="checkbox" id="f-drill" ${v.drill ? 'checked' : ''} ${later ? 'disabled' : ''}><span><b>這是演練</b><br><span class="small">只通知下面選的人，不會有積分與補貼</span></span></label>
        <div id="noWho" ${v.drill ? '' : 'hidden'}><label for="noFind" class="small" style="display:block;margin-top:8px"><b>收到通知的人</b>（已選 <span id="noCount">${audience.size}</span> 人）</label><input type="search" id="noFind" placeholder="搜尋姓名或期別" autocomplete="off" style="margin-top:4px"><div id="noPick" class="acl-pick"></div></div></div></section>` : ''}
      <div class="form-msg" aria-live="polite"></div>
      <div class="btn-row">${sent ? '<button type="submit" class="btn primary" id="noSave" data-net>儲存修改</button>'
        : `<button type="submit" class="btn primary" id="noSend" data-net>預覽並發送</button><button type="button" class="btn" id="noSave" data-net>存草稿</button>`}</div>
      <p class="muted small" data-offline hidden>現在離線，連上網路才能儲存和發送。</p>
      <a class="btn" href="${calloutHref(id)}">← 回召集</a></form>`);
  const f = p.root.querySelector('#noForm');
  const $ = (k) => f.querySelector(k);
  $('#f-mapUrl').value = v.mapUrl || '';
  $('#f-info').value = v.info || '';
  // 選好日期就說出是幾天幾夜
  const showTrip = () => ($('#noTrip').textContent = periodText({ startDate: $('#f-startDate').value, endDate: $('#f-endDate').value }).split('，')[1] || '');
  showTrip();
  const num = (s) => (s.trim() === '' ? null : Number(s));
  const values = () => {
    const drill = sent ? v.drill : !!$('#f-drill')?.checked;
    return {
      title: $('#f-title').value, batch: $('#f-batch').value.trim() || (later ? tripName({ id }) : ''), info: $('#f-info').value, area: $('#f-area').value, category: $('#f-category').value, startDate: $('#f-startDate').value, endDate: $('#f-endDate').value,
      meetAt: $('#f-meetAt').value.slice(0, 16), meetPlace: $('#f-meetPlace').value, mapUrl: mapUrlOf($('#f-mapUrl').value), capDays: num($('#f-capDays').value),
      groups: Object.fromEntries(Object.keys(GROUPS).map((g) => [g, { need: num($(`#n-${g}`).value) ?? 0, note: $(`#w-${g}`).value }])),
      leaderNames: v.leaderNames, whole: $('#f-whole').checked, drill, audience: sent ? v.audience : drill ? [...audience] : ['all'],
    };
  };
  const noSend = !sent && (!cloud.restricted || closed);
  if (noSend) {
    delete $('#noSend').dataset.net;
    $('#noSend').disabled = true;
  }

  // 演練：挑收到的人
  let roster = [];
  const pickList = () => {
    $('#noCount').textContent = audience.size;
    $('#noPick').innerHTML = peopleRows(roster, { q: $('#noFind').value.trim() }).map((x) => `<label class="check"><input type="checkbox" name="who" value="${esc(x.id)}" ${audience.has(x.id) ? 'checked' : ''}><span>${esc(x.name)} <span class="muted small">${esc(cohortText(x.cohort))}</span></span></label>`).join('') || '<p class="muted">找不到符合的人</p>';
  };
  if ($('#noFind')) {
    listPeople().then((list) => {
      roster = list;
      if (p.alive()) pickList();
    }, () => p.alive() && ($('#noPick').innerHTML = '<p class="small">讀不到名冊，請連上網路後重新打開這一頁。</p>'));
    $('#noFind').oninput = pickList;
  }
  f.addEventListener('input', (e) => {
    if (e.target.id !== 'noFind') dirty = true;
    if (e.target.name === 'who') {
      e.target.checked ? audience.add(e.target.value) : audience.delete(e.target.value);
      $('#noCount').textContent = audience.size;
    }
    if (['f-startDate', 'f-endDate'].includes(e.target.id)) showTrip();
    if (e.target.id === 'f-drill') $('#noWho').hidden = !e.target.checked;
  });
  p.keep(() => {
    if (dirty) unsaved.set(id, { who: email(), values: values(), base, cap });
  });
  const save = async (next) => {
    const rev = await co.saveNotice(id, next, { base, cap });
    const shared = later && next.capDays !== cap;
    base = { ...next, rev };
    cap = next.capDays;
    dirty = false;
    return shared;
  };
  p.root.querySelector('#noTheirs')?.addEventListener('click', () => {
    dirty = false;
    p.again();
  });
  const go = (msg) => {
    toast(msg, 5000);
    if (p.alive()) location.hash = calloutHref(id);
  };
  // 更新召集時沒收到回覆：繼續問雲端，直到知道有沒有存好。又按了一次儲存就由那一次接手
  let round = 0;
  const saved = (r) => {
    dirty = false;
    unsaved.delete(id);
    if (r.notified) sentChange.set(id, r.rev);
  };
  const follow = async () => {
    const turn = ++round;
    const say = (html) => (f.querySelector('.form-msg').innerHTML = html);
    say(`<p class="banner note" role="status">${co.UPDATE_UNSURE}</p>`);
    for (;;) {
      const r = await co.updateResult(id).catch(() => 'unsure');
      if (turn !== round || !r) return;
      if (r === 'unsure') {
        if (!p.alive()) return; // 再打開這一頁時會重新確認
        await new Promise((done) => {
          const timer = setTimeout(done, 10000);
          window.addEventListener('online', () => (clearTimeout(timer), done()), { once: true });
        });
        if (turn !== round) return;
      } else if (!r.saved) {
        if (p.alive()) return say(errBox(new Error(`${NOT_SAVED}請再按一次「儲存修改」。`)));
        return toast(`${NOT_SAVED}內容還留著，請打開「修改召集」再存一次。`, 9000);
      } else if (!p.alive() && unsaved.has(id) && !co.sameNotice(unsaved.get(id).values, r.next)) { // 等的時候又改了別的才離開：那些還沒存
        const later = unsaved.get(id);
        saved(r);
        unsaved.set(id, { ...later, base: { ...r.next, rev: r.rev } });
        return toast(`${lateText(r)}後來改的還沒有存，請打開「修改召集」再存一次。`, 9000);
      } else if (p.alive() && !co.sameNotice(values(), r.next)) {
        saved(r);
        dirty = true;
        base = { ...r.next, rev: r.rev };
        return say(`<p class="banner note" role="status">${lateText(r)}後來改的還沒有存，請再按一次「儲存修改」。</p>`);
      } else {
        saved(r);
        return go(lateText(r));
      }
    }
  };
  if (late === 'unsure' && kept) follow();
  $('#noSave').onclick = async (e) => {
    if (sent) return;
    const next = values();
    if (showErrors(f, leakErrors(next, subjectNames(c)))) return;
    let shared;
    if (await p.run(e.currentTarget, '儲存中…', async () => { shared = await save(next); })) toast(`草稿已儲存，還沒有通知任何人${shared ? '。補貼天數上限是整個案件共用的，每一梯都已經改了' : ''}`, shared ? 6000 : undefined);
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (noSend) return;
    const next = values();
    if (showErrors(f, { ...noticeErrors(next), ...leakErrors(next, subjectNames(c)) })) return;
    if (sent) {
      const people = Object.values(notice.approved).reduce((a, b) => a + b, 0);
      const moved = people > 0 && (next.meetAt !== base.meetAt || next.meetPlace.trim() !== base.meetPlace.trim() || next.mapUrl !== (base.mapUrl || ''));
      if (moved && !(await confirmBox(`集合時間或地點改了，會通知已核准的 ${people} 人。要儲存嗎？`, { ok: '儲存並通知' }))) return;
      let r;
      round++;
      let unsure = false;
      const ok = await p.run($('#noSave'), '儲存中…', async () => {
        r = await co.updateNotice(id, next, { base }).catch((err) => {
          unsure = !!err.unsure;
          throw err;
        });
      });
      if (unsure) follow();
      if (ok) {
        saved(r);
        go(r.notified ? '已儲存，會通知已核准的人' : '已儲存，這次修改不會發通知');
      }
      return;
    }
    let count;
    if (!(await p.run($('#noSend'), '儲存中…', async () => {
      await save(next);
      count = next.drill ? next.audience.length : await co.countValid().catch(() => null);
    })) || !p.alive()) return;
    preview(next, count);
  };
  function preview(next, count) {
    const s = sheet(`<h2>發送前再看一次</h2><p>隊員會看到這些內容${next.drill ? '（演練）' : ''}：</p>
      <pre class="callout-text">${esc(lineText({ ...next, approved: {} }, shareUrl(id)))}</pre>
      <dl class="kv"><dt>補貼天數上限</dt><dd>${next.drill || !next.capDays ? '沒有補貼' : `${next.capDays} 天`}</dd><dt>將通知</dt><dd><b>${count === null ? '全部有效搜救員' : `${count} 人`}</b>${next.drill ? '（只有選的人）' : ''}</dd></dl>
      <p class="small" style="margin-top:8px">發送後不能收回，只能修改或取消。有開啟手機通知的人才會收到推播，記得也把通知貼到 LINE 群組。</p>
      <div class="form-msg" aria-live="polite"></div>
      <div class="btn-row" style="margin-top:12px"><button type="button" class="btn primary" id="noGo" data-net>發送召集</button><button type="button" class="btn" id="noBack">回去修改</button></div>`);
    p.refresh();
    s.querySelector('#noBack').onclick = closeSheet;
    s.querySelector('#noGo').onclick = async (e) => {
      const back = s.querySelector('#noBack');
      back.disabled = true;
      try {
        await busy(e.currentTarget, '發送中…', () => co.sendCallout(id, { seen: next }));
        closeSheet();
        go('召集已發送。請按「複製 LINE 通知」貼到群組');
      } catch (err) {
        if (err.code === 'clash' && p.alive()) { // 自己的已經存好了；重新讀進合在一起的內容再看一次
          closeSheet();
          toast(err.message, 7000);
          return p.again();
        }
        s.querySelector('.form-msg').innerHTML = errBox(err);
      }
      back.disabled = false;
    };
  }
}

// ---------- 案件目錄上的「召集中」 ----------
// 監聽只有一份，換頁或重畫時沿用，才不會每次都閃一下
const board = { who: '', list: null, closed: new Set(), mine: new Map(), subs: [], boxes: new Set() };
function boardReset() {
  const ok = cloud.user && cloud.role && !isTrainee() && !inPractice() && (cloud.personId || isStaff());
  const who = ok ? [email(), cloud.role, cloud.personId].join('|') : '';
  if (who === board.who) return;
  board.subs.forEach((off) => off());
  Object.assign(board, { who, list: null, subs: [] });
  board.mine.clear();
  if (who) {
    const watching = new Map();
    board.subs.push(() => watching.forEach((off) => off()));
    board.subs.push(co.watchNotices((list) => {
      const today = todayTW();
      board.list = (list || []).filter((n) => n.endDate >= today);
      for (const n of board.list) if (cloud.personId && !watching.has(n.id)) {
        watching.set(n.id, co.watchMySignup(n.id, cloud.personId, (s) => {
          board.mine.set(n.id, s);
          boardDraw();
        }));
      }
      boardDraw();
    }));
  }
  boardDraw();
}
const boardHtml = (list = boardNotices(board.list, { today: todayTW(), closed: board.closed, mine: board.mine })) => (list.length ? `<h2>召集</h2>${list.map((n) => {
  const s = board.mine.get(n.id);
  const mine = s && n.status !== 'cancelled' ? shownStatus(s, n) : '';
  return `<a class="card callout-card ${n.status === 'open' ? 'accent' : ''}" href="${calloutHref(n.id)}"><span><b>${esc(n.title)}</b> ${noticeChips(n)}${mine ? ` ${chip(`我：${mine}`, mine === '已核准' ? 'ok' : mine === '等待審核' || mine === '候補' ? 'warn' : 'muted')}` : ''}<br><span class="small">${n.status === 'cancelled' ? '請不要前往集合' : `集合：${esc(meetText(n))} ${esc(n.meetPlace)}`}</span><br><span class="muted small">${esc(n.area)}・${periodText(n)}</span></span><span aria-hidden="true">›</span></a>`;
}).join('')}` : '');
function boardDraw() {
  const html = boardHtml();
  for (const box of board.boxes) {
    if (!box.isConnected) board.boxes.delete(box);
    else if (box.dataset.shown !== html) {
      box.innerHTML = html;
      box.dataset.shown = html;
      box.hidden = !html;
    }
  }
}
let watchingBoard = false;
// 放在頁面裡的 <section class="stack" data-callouts hidden>
export function showCallouts(root, cases = []) {
  const box = root.querySelector('[data-callouts]');
  if (!box) return;
  board.closed = new Set(cases.filter(isClosed).map((c) => c.id));
  if (!watchingBoard) onChange(boardReset);
  watchingBoard = true;
  board.boxes.add(box);
  boardReset();
  boardDraw();
}
