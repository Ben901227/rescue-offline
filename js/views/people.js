// 人員：名單（#/people）、一個人的資料（#/person?id=，沒帶 id 是自己）、登記活動（#/activity）。
// 真正的權限在 firestore.rules；這裡只是不讓沒有權限的人看到操作按鈕。
// 寫入都要連線：按鈕標 data-net，離線時停用。
import { esc, toast, sheet, closeSheet, confirmBox, fmtTime, downloadFile } from '../ui.js';
import { icon } from '../icons.js';
import { kv } from '../db.js';
import { state as cloud, isAdmin, isStaff, isTrainee, email, myName } from '../cloud.js';
import { listPeople, listActivities, getPerson, myPid, staleSince, hasPending, savePerson, addPerson, newPersonId, resetValidity, addActivity, newActivityId, voidPoint, settleAll, exportPeople } from '../people.js';
import { leaveTeam } from '../insurance.js';
import { saveContact as sendContact } from '../callout.js';
import { RATES, addYears, settle } from '../lib/points.js';
import { MIN_COHORT, MAX_COHORT, cohortOk, CATEGORIES, MAX_DAYS, NEED, cohortText, peopleRows, contactErrors, activityErrors, newPersonErrors, myStatus, noticeFor, todayTW } from '../lib/roster.js';

const PAGE = 30; // 名單一次顯示幾位，其餘按「顯示更多」
const H1 = 'style="font-size:1.3rem"';
const personUrl = (pid) => `#/person?id=${encodeURIComponent(pid)}`;
const hashParam = (k) => new URLSearchParams(location.hash.split('?')[1] || '').get(k);
const card = (html) => `<div class="card empty">${html}</div>`;

// ---------- 三頁共用 ----------
let seq = 0; // 離開這一頁或重畫後，晚回來的結果就丟掉
let stopNet = () => {};

// 開始畫一頁：準備容器，並讓 data-net 的按鈕跟著連線狀態停用。回傳 { root, alive, refresh }
function page(el) {
  leave();
  const mine = ++seq;
  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);
  const refresh = () => {
    for (const b of document.querySelectorAll('[data-net]')) b.disabled = !navigator.onLine || b.dataset.busy === '1';
    for (const n of root.querySelectorAll('[data-offline]')) n.hidden = navigator.onLine;
  };
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  stopNet = () => {
    window.removeEventListener('online', refresh);
    window.removeEventListener('offline', refresh);
  };
  return { root, refresh, alive: () => mine === seq && root.isConnected };
}
function leave() {
  seq++;
  stopNet();
  stopNet = () => {};
  closeSheet();
}
const OFFLINE = `<p class="banner" role="status" data-offline hidden>目前離線，只能看，不能登記或修改。</p>`;
// 畫面上是手機裡的舊資料時，說明是什麼時候的
const staleHtml = (what) => (staleSince(what) ? `<p class="muted small" role="status">這是 ${esc(fmtTime(new Date(staleSince(what))))} 讀到的內容，連上網路後重新打開才會更新。</p>` : '')
  + (hasPending(what) ? '<p class="banner note" role="status">有內容還沒送到雲端，不一定會成功。請到訊號好的地方等一下，再重新打開這一頁確認。</p>' : '');

// 沒登入、學員、還在確認身分：畫說明，回傳 false
function allowed(root, staffOnly = false) {
  let msg = '';
  if (!cloud.user) msg = '<p>登入後才能看人員資料。</p><a class="btn" href="#/cases">去登入</a>';
  else if (!cloud.role) msg = `<p>${cloud.status === 'denied' ? '這個帳號不在成員名單內。' : '確認權限中…'}</p>`;
  else if (isTrainee()) msg = '<p>學員帳號看不到人員資料。</p>';
  else if (staffOnly && !isStaff()) msg = '<p>只有幹部和管理員可以登記活動。</p><a class="btn" href="#/people">看人員名單</a>';
  if (msg) root.innerHTML = card(msg);
  return !msg;
}

// 按下去要等雲端的按鈕：等待時停用並換字，結束後復原
async function busy(btn, text, fn) {
  const old = btn.innerHTML;
  btn.dataset.busy = '1';
  btn.disabled = true;
  btn.textContent = text;
  try {
    return await fn();
  } finally {
    delete btn.dataset.busy;
    btn.disabled = !navigator.onLine;
    btn.innerHTML = old;
  }
}
const errBox = (e) => `<p class="banner err" role="alert">${esc(e.message)}</p>`;
// 欄位下面的錯誤說明。errors：{ 欄位: 說明 }，欄位對到 data-fld
function showErrors(form, errors) {
  for (const f of form.querySelectorAll('[data-fld]')) {
    const msg = errors[f.dataset.fld];
    f.classList.toggle('err', !!msg);
    f.querySelector('.err-msg')?.remove();
    const input = f.querySelector('input, select, textarea');
    const id = `f-${f.dataset.fld}`;
    const about = [f.querySelector('small') && `${id}-hint`, msg && `${id}-err`].filter(Boolean).join(' ');
    input.setAttribute('aria-invalid', String(!!msg));
    if (about) input.setAttribute('aria-describedby', about);
    else input.removeAttribute('aria-describedby');
    if (msg) f.insertAdjacentHTML('beforeend', `<span class="err-msg" id="${id}-err" role="alert">${esc(msg)}</span>`);
  }
  form.querySelector('.fld.err input, .fld.err select, .fld.err textarea')?.focus();
  return Object.keys(errors).length > 0;
}
const fld = (key, label, input, hint = '') => `<div class="fld" data-fld="${key}"><label for="f-${key}">${label}</label>${hint ? input.replace(/^<\w+/, `$& aria-describedby="f-${key}-hint"`) : input}${hint ? `<small id="f-${key}-hint">${hint}</small>` : ''}</div>`;
const cohortOptions = (people) => [...new Set(people.map((p) => p.cohort))].filter(Number.isInteger).sort((a, b) => a - b).map((c) => `<option value="${c}">${cohortText(c)}</option>`).join('')
  + (people.some((p) => !Number.isInteger(p.cohort)) ? '<option value="none">期別未填</option>' : '');

export { page, leave, busy, errBox, showErrors, fld, card }; // 綁定的畫面（js/views/bind.js）共用

// 名單讀不到時的說明
async function whyNoRoster(e) {
  if (e.code !== 'permission-denied') return `<p>讀不到名單：${esc(e.message)}</p>`;
  const pid = await myPid().catch(() => null);
  return pid
    ? '<p>名單只給效期內的隊員看。你的效期可能已經過了，請到「我的資料」確認。</p><a class="btn" href="#/person">我的資料</a>'
    : '<p>名冊尚未匯入，或你的帳號還沒有連到名冊。</p><p class="small">如果其他隊員看得到，請先申請綁定。</p><a class="btn" href="#/bind">申請綁定</a>';
}

// ---------- 提醒：剛展延、快到期 ----------
const SEEN = 'peopleNotice'; // kv：{ home, me } 各自按過「知道了」的提醒
async function unseen(where, pid, data) {
  const n = noticeFor(data);
  if (!n) return null;
  const key = `${pid}:${n.key}`;
  return ((await kv.get(SEEN)) || {})[where] === key ? null : { ...n, key };
}
function noticeEl(n, where, onClose = () => {}) {
  const el = document.createElement('section');
  el.className = 'card accent people-notice';
  el.innerHTML = `<p>${n.kind === 'extended'
    ? `<b>你的效期已經展延</b>，新的到期日是 ${esc(n.expiry)}。`
    : `<b>你的效期${n.daysLeft ? `剩 ${n.daysLeft} 天` : '今天到期'}</b>（${esc(n.expiry)}），還差 ${n.short} 分才能展延。`}</p>
    <div class="btn-row" style="margin-top:10px">${where === 'home' ? '<a class="btn small" href="#/person">看我的資料</a>' : ''}<button type="button" class="btn small">知道了</button></div>`;
  el.querySelector('button').onclick = async () => {
    el.remove();
    onClose();
    await kv.set(SEEN, { ...(await kv.get(SEEN)), [where]: n.key });
  };
  return el;
}
// 首頁（摘要、案件目錄）最上面的提醒，由 app.js 在畫好之後呼叫。每次開 App 只查一次，讀不到就下次再試
let home = null; // { who, notice: Promise }
export async function showHomeNotice(view, still) {
  if (!cloud.user || !cloud.role || isTrainee()) return;
  const who = email();
  if (home?.who !== who) {
    home = { who, notice: (async () => {
      const pid = await myPid();
      return pid ? unseen('home', pid, await getPerson(pid)) : null;
    })() };
    home.notice.catch(() => (home = null));
  }
  const n = await home.notice.catch(() => null);
  if (!n || !still() || email() !== who || view.querySelector('.people-notice')) return;
  view.prepend(noticeEl(n, 'home', () => (home = { who, notice: Promise.resolve(null) })));
}

// ---------- 人員名單 ----------
const filter = { q: '', cohort: '' };
export const list = {
  async render(el) {
    const { root, alive, refresh } = page(el);
    if (!allowed(root)) return;
    root.innerHTML = `<h1 ${H1}>人員名單</h1>${OFFLINE}
      <div class="btn-row"><a class="btn" href="#/person">我的資料</a>${isStaff() ? `<a class="btn" href="#/activity">${icon('plus', { size: 18 })}登記活動</a>` : ''}</div>
      ${isAdmin() ? '<div class="btn-row" id="pplAdmin"><button type="button" class="btn" id="pplAdd" data-net>新增人員</button><button type="button" class="btn" id="pplSettle" data-net>結算積分與效期</button><button type="button" class="btn" id="pplExport" data-net>匯出 Excel</button></div>' : ''}
      <div id="pplBody"><p class="muted">讀取中…</p></div>`;
    refresh();
    root.querySelector('#pplSettle')?.addEventListener('click', () => settleSheet(() => alive() && draw()));
    root.querySelector('#pplAdd')?.addEventListener('click', () => addSheet());
    root.querySelector('#pplExport')?.addEventListener('click', (e) => exportExcel(e.currentTarget));
    const body = root.querySelector('#pplBody');

    async function draw() {
      let people;
      try {
        people = await listPeople();
      } catch (e) {
        const html = await whyNoRoster(e);
        if (alive()) body.innerHTML = card(html);
        return;
      }
      if (!alive()) return;
      if (!people.length) {
        body.innerHTML = card(`<p>名冊尚未匯入。</p>${isAdmin() ? '<p class="small">也可以按「新增人員」一位一位加。</p>' : ''}`);
        return;
      }
      let limit = PAGE;
      body.innerHTML = `${staleHtml('people')}
        <div class="list-tools" style="margin-top:0">
          <input type="search" id="pplQ" placeholder="搜尋姓名或期別" aria-label="搜尋姓名或期別" value="${esc(filter.q)}">
          <select id="pplCohort" aria-label="只看哪一期"><option value="">全部期別</option>${cohortOptions(people)}</select>
        </div>
        <p class="muted small" id="pplCount" aria-live="polite" style="margin-top:10px"></p>
        <div class="card person-list" id="pplList"></div>
        <button type="button" class="btn" id="pplMore" style="width:100%;margin-top:12px"></button>`;
      const cohort = body.querySelector('#pplCohort');
      cohort.value = filter.cohort;
      if (cohort.selectedIndex < 0) cohort.value = filter.cohort = '';
      const rows = () => {
        const hit = peopleRows(people, filter);
        body.querySelector('#pplCount').textContent = `${hit.length} 人。總分截至上次結算；點名字看最新的積分紀錄。`;
        body.querySelector('#pplList').innerHTML = hit.length
          ? hit.slice(0, limit).map((p) => `<a class="person-row" href="${esc(personUrl(p.id))}"><span class="who"><b>${esc(p.name)}</b><span class="muted small">${esc([cohortText(p.cohort), p.note].filter(Boolean).join('・'))}</span></span><span class="pts">${p.points} 分</span><span class="muted" aria-hidden="true">›</span></a>`).join('')
          : '<p class="muted">沒有符合的人</p>';
        const more = body.querySelector('#pplMore');
        more.hidden = hit.length <= limit;
        more.textContent = `顯示更多（還有 ${hit.length - limit} 人）`;
      };
      const change = (patch) => {
        Object.assign(filter, patch);
        limit = PAGE;
        rows();
      };
      body.querySelector('#pplQ').oninput = (e) => change({ q: e.target.value });
      cohort.onchange = () => change({ cohort: cohort.value });
      body.querySelector('#pplMore').onclick = () => {
        limit += PAGE;
        rows();
      };
      rows();
    }
    await draw();
  },
  destroy: leave,
};

// 匯出名冊、活動、積分。先提醒檔案裡有個資
async function exportExcel(btn) {
  if (!(await confirmBox('匯出的 Excel 有每個人的電話、Gmail 和緊急聯絡人。請只存在自己的電腦或手機，不要轉傳。這次匯出會留下紀錄。', { ok: '下載 Excel' }))) return;
  try {
    const file = await busy(btn, '準備中…', exportPeople);
    downloadFile(`人員資料_${todayTW().replaceAll('-', '')}.xlsx`, file, file.type);
    toast('已下載');
  } catch (e) {
    toast(`沒有匯出：${e.message}`, 8000);
  }
}

// 結算：先算出誰會改變給管理員看，按下確定才寫入
async function settleSheet(onDone) {
  const s = sheet('<h2>結算積分與效期</h2><div id="setBody" class="stack"><p class="muted">計算中…</p></div>');
  const body = s.querySelector('#setBody');
  const li = (r, text) => `<li><div style="flex:1;min-width:0"><b>${esc(r.name)}</b> <span class="muted small">${esc(cohortText(r.cohort))}</span><br><span class="small">${text}</span></div></li>`;
  const fold = (title, items, open) => (items.length ? `<details class="fold" ${open ? 'open' : ''}><summary>${title}（${items.length} 人）</summary><ul class="member-list">${items.join('')}</ul></details>` : '');
  const show = (rows) => {
    const ok = rows.filter((r) => !r.error);
    const dates = ok.filter((r) => r.before.expiry !== r.after.expiry);
    const rest = ok.filter((r) => r.before.expiry === r.after.expiry);
    const later = dates.filter((r) => !r.before.expiry || r.after.expiry > r.before.expiry);
    const day = (r) => `到期日 ${esc(r.before.expiry || '沒有')} → <b>${esc(r.after.expiry)}</b>`;
    const pts = (r) => (r.before.points === r.after.points ? '效期內的分數或帳號期限會更新' : `總分 ${r.before.points} → <b>${r.after.points}</b>`);
    return `${fold('效期會展延', later.map((r) => li(r, day(r))), true)}
      ${fold('效期會縮短', dates.filter((r) => !later.includes(r)).map((r) => li(r, day(r))), true)}
      ${fold('只更新分數', rest.map((r) => li(r, pts(r))), !dates.length && rest.length <= 10)}
      ${fold('算不出來，會略過', rows.filter((r) => r.error).map((r) => li(r, esc(r.error))), true)}`;
  };
  let rows;
  try {
    rows = await settleAll({ write: false });
  } catch (e) {
    body.innerHTML = `${errBox(e)}<div class="btn-row"><button type="button" class="btn primary" id="setRetry">再試一次</button><button type="button" class="btn" id="setClose">關閉</button></div>`;
    body.querySelector('#setClose').onclick = closeSheet;
    body.querySelector('#setRetry').onclick = () => settleSheet(onDone);
    return;
  }
  if (!s.isConnected) return;
  // 顯示預覽。note：為什麼要重看一次
  function preview(rows, note = '') {
    const n = rows.filter((r) => !r.error).length;
    body.innerHTML = `${note}<p>${n ? `有 <b>${n} 人</b>會改變。看過沒問題，再按最下面的按鈕。` : '沒有人需要更新，現在的分數和效期都是最新的。'}</p>${show(rows)}<div id="setMsg" aria-live="polite"></div>
    <div class="btn-row">${n ? `<button type="button" class="btn primary" id="setGo" data-net>確定結算（${n} 人）</button>` : ''}<button type="button" class="btn" id="setClose">${n ? '先不要' : '關閉'}</button></div>`;
    body.querySelector('#setClose').onclick = closeSheet;
    const go = body.querySelector('#setGo');
    if (go) go.onclick = () => write(go, rows);
  }
  async function write(go, seen) {
    const msg = body.querySelector('#setMsg');
    msg.innerHTML = '';
    try {
      const wrote = await busy(go, '寫入中，請不要關掉…', () => settleAll({ write: true, seen }));
      if (s.isConnected) {
        body.innerHTML = `<p><b>已結算 ${wrote.filter((r) => !r.error).length} 人。</b></p>${show(wrote)}<div class="btn-row"><button type="button" class="btn" id="setClose">關閉</button></div>`;
        body.querySelector('#setClose').onclick = closeSheet;
      } else toast('已結算完成');
    } catch (e) {
      if (e.code === 'changed') {
        preview(e.rows, errBox(e));
        s.scrollTop = 0;
      } else msg.innerHTML = errBox(e);
      if (!s.isConnected) toast(`結算沒有完成：${e.message}`, 8000);
    }
    onDone();
  }
  preview(rows);
}

// ---------- 一個人的資料 ----------
export const person = {
  async render(el) {
    const { root, alive, refresh } = page(el);
    if (!allowed(root)) return;
    root.innerHTML = '<p class="muted">讀取中…</p>';
    const back = '<a class="btn" href="#/people">← 人員名單</a>';

    async function draw() {
      let pid = hashParam('id');
      let mine;
      let data;
      try {
        const me = await myPid().catch((e) => {
          if (pid) return null; // 離線查不到自己的編號，還是可以看別人的
          throw e;
        });
        pid ||= me;
        mine = pid !== null && pid === me;
        data = pid && (await getPerson(pid));
      } catch (e) {
        if (alive()) root.innerHTML = card(e.code === 'permission-denied' ? await whyNoRoster(e) : `<p>${esc(e.message)}</p>`) + back;
        return;
      }
      if (!alive()) return;
      if (!pid) {
        root.innerHTML = `<h1 ${H1}>我的資料</h1>${card('<p>名冊尚未匯入，或你的帳號還沒有連到名冊。</p><p class="small">如果其他隊員看得到自己的資料，請先申請綁定。</p><a class="btn" href="#/bind">申請綁定</a>')}${isStaff() ? back : ''}`;
        return;
      }
      const { person: p, priv, points } = data;
      if (!p && !priv) {
        root.innerHTML = card('<p>名冊上找不到這個人。</p>') + back;
        return;
      }
      const st = myStatus(data);
      const total = (points || []).filter((x) => !x.voidedAt).reduce((n, x) => n + x.points, 0);
      root.innerHTML = `<h1 ${H1}>${mine ? '我的資料' : esc(p?.name)}</h1>${OFFLINE}${staleHtml(pid)}
        <section class="card">
          <h2>${mine ? esc(p?.name || myName()) : '基本資料'}</h2>
          <p class="muted">${esc([p ? cohortText(p.cohort) : '', p?.note].filter(Boolean).join('・'))}</p>
          ${priv ? statusHtml(st, mine) : ''}
          ${points ? `<p style="margin-top:8px">歷年總分 <b>${total} 分</b></p>` : ''}
        </section>
        ${mine ? contactForm(priv) : priv ? contactHtml(priv) : ''}
        ${isAdmin() && p ? `<section class="card"><h2>管理員</h2><div class="btn-row"><button type="button" class="btn" id="pEdit" data-net>修改姓名、期別</button><button type="button" class="btn" id="pReset" data-net>調整效期</button>${mine ? '' : '<button type="button" class="btn danger" id="pLeave" data-net>辦理離隊</button>'}</div></section>` : ''}
        <section class="card" data-tour="points"><h2>積分紀錄${points?.length ? ` <span class="chip muted">${points.length}</span>` : ''}</h2>${pointsHtml(points)}</section>
        <section class="card" id="pAtt"></section>
        ${back}`;
      refresh();
      const att = root.querySelector('#pAtt');
      import('./attendance.js').then((m) => m.showAttendanceHistory(att, pid)).catch(() => (att.hidden = true)); // 出勤頁也用到這個檔案，用到時才載入
      if (mine) {
        const n = await unseen('me', pid, data);
        if (!alive()) return;
        if (n && !root.querySelector('.people-notice')) root.querySelector('h1').after(noticeEl(n, 'me'));
      }
      root.querySelector('#contactForm')?.addEventListener('submit', saveContact);
      root.querySelector('#pEdit')?.addEventListener('click', () => editSheet(pid, p, again));
      root.querySelector('#pReset')?.addEventListener('click', () => resetSheet(pid, p, priv, points || [], again));
      root.querySelector('#pLeave')?.addEventListener('click', (e) => leaving(e.currentTarget, p));
      for (const b of root.querySelectorAll('[data-void]')) b.onclick = () => voidSheet(points.find((x) => x.id === b.dataset.void), again);
    }
    const again = () => alive() && draw();

    async function leaving(btn, who) {
      if (!(await confirmBox(`「${who.name}」要離隊嗎？會刪除保險資料，並解除 Gmail 的綁定，不能復原。名冊、出勤和積分都會留著。`, { ok: '確定離隊' })) || !alive()) return;
      try {
        await busy(btn, '辦理中…', () => leaveTeam(who.id));
        toast('已刪除保險資料並解除綁定。如果成員名單上還有他，請到管理頁移出。', 9000);
        again();
      } catch (err) {
        toast(`離隊沒有辦完：${err.message} 請再按一次。`, 9000);
      }
    }

    async function saveContact(e) {
      e.preventDefault();
      const f = e.currentTarget;
      const v = (k) => f.querySelector(`#f-${k}`).value;
      const input = { phone: v('phone'), emergency: { name: v('emergencyName'), phone: v('emergencyPhone'), relation: v('emergencyRelation') } };
      if (showErrors(f, contactErrors(input).errors)) return;
      const msg = f.querySelector('.form-msg');
      msg.innerHTML = '';
      try {
        await busy(f.querySelector('[type=submit]'), '儲存中…', () => sendContact(input));
        toast('已儲存');
        again();
      } catch (err) {
        msg.innerHTML = errBox(err);
      }
    }

    await draw();
  },
  destroy: leave,
};

function statusHtml(s, mine) {
  if (!s) return '<p style="margin-top:8px">還沒有效期資料。</p>';
  return `<div class="big-status" style="margin-top:10px"><span class="state ${s.valid ? 'found' : 'expired'}">${s.valid ? '效期內' : '已過期'}</span><span>${s.valid ? `可以用到 <b>${esc(s.expiry)}</b>` : `<b>${esc(s.expiry)}</b> 到期`}</span></div>
    <dl class="kv" style="margin-top:8px">
      <dt>這段效期</dt><dd>${esc(s.start)} 到 ${esc(s.expiry)}</dd>
      ${s.periodPoints === null ? '' : `<dt>這段的分數</dt><dd><b>${s.periodPoints} 分</b>${s.next ? '' : s.short ? `，還差 ${s.short} 分` : '，已達標'}</dd>`}
    </dl>
    ${s.next ? `<p class="banner note" style="margin-top:8px">積分有更新，管理員結算後，到期日會變成 ${esc(s.next)}。</p>` : ''}
    ${s.start > todayTW() ? `<p class="banner note" style="margin-top:8px">效期已經提前展延。${esc(s.start)} 以前的活動只加進歷年總分，之後的才算進這一段。</p>` : ''}
    <p class="muted small" style="margin-top:8px">一段效期內滿 ${NEED} 分，就展延三年，分數重新算。${!s.valid && mine ? '效期過了要恢復資格，請聯絡管理員。' : ''}</p>`;
}

const textInput = (key, value, type, extra = '') => `<input type="text" id="f-${key}" value="${esc(value || '')}" ${type === 'tel' ? 'inputmode="tel"' : ''} ${extra}>`;
const emergencyFlds = (relation, e = {}) => `${fld('emergencyName', '緊急聯絡人姓名', textInput('emergencyName', e.name))}
      ${fld('emergencyPhone', '緊急聯絡人電話', textInput('emergencyPhone', e.phone, 'tel'), '市話要加區碼')}
      ${fld('emergencyRelation', relation, textInput('emergencyRelation', e.relation), '例如：配偶、父母')}`;
function contactForm(priv) {
  if (!priv) return '';
  const e = priv.emergency || {};
  return `<form class="card" id="contactForm" novalidate>
      <h2>電話與緊急聯絡人</h2>
      <p class="muted small">只有你自己、幹部和管理員看得到。報名任務後，那次任務的帶隊官和保險承辦人也看得到。</p>
      ${fld('phone', '我的手機', textInput('phone', priv.phone, 'tel', 'autocomplete="tel"'), '例如 0912-345-678')}
      ${emergencyFlds('和你的關係', e)}
      <div class="form-msg" aria-live="polite"></div>
      <div class="btn-row" style="margin-top:12px"><button type="submit" class="btn primary" data-net>儲存</button></div>
    </form>`;
}

function contactHtml(priv) {
  const e = priv.emergency || {};
  const tel = (label, name, phone) => `<div class="tel"><span><span class="muted small">${label}</span><br>${esc([name, phone].filter(Boolean).join('　') || '沒有填')}</span>${phone ? `<a class="btn small primary" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">撥打</a>` : ''}</div>`;
  return `<section class="card"><h2>電話與緊急聯絡人</h2>${tel('手機', '', priv.phone)}${tel(`緊急聯絡人${e.relation ? `（${esc(e.relation)}）` : ''}`, e.name, e.phone)}</section>`;
}

function pointsHtml(points) {
  if (!points) return '<p class="muted">效期過了，看不到積分紀錄。</p>';
  if (!points.length) return '<p class="muted">還沒有積分紀錄。</p>';
  return `<ul class="member-list">${points.map((x) => `<li class="${x.voidedAt ? 'voided' : ''}">
      <div style="flex:1;min-width:0"><b class="pt-name">${esc(x.name)}</b>${x.voidedAt ? ' <span class="chip err">已作廢</span>' : ''}<br><span class="muted small">${esc(x.date)}・${esc(CATEGORIES[x.category] || x.category)}・${x.days} 天</span>
        ${x.voidedAt ? `<br><span class="small">作廢原因：${esc(x.voidReason)}</span>` : ''}</div>
      <span class="pts">${x.points} 分</span>
      ${isStaff() && !x.voidedAt ? `<button type="button" class="btn small danger" data-void="${esc(x.id)}" data-net aria-label="作廢「${esc(x.name)}」">作廢</button>` : ''}</li>`).join('')}</ul>`;
}

// 面板裡的表單：送出失敗時留在面板上並顯示原因，成功才關掉
function formSheet(html, { check, save, done, ok = '儲存', said = '已儲存', kind = 'primary' }) {
  const s = sheet(`${html.title}<form novalidate>${html.body}<div class="form-msg" aria-live="polite"></div>
    <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn ${kind}" data-net>${ok}</button><button type="button" class="btn" data-cancel>取消</button></div></form>`);
  const f = s.querySelector('form');
  s.querySelector('[data-cancel]').onclick = closeSheet;
  f.onsubmit = async (e) => {
    e.preventDefault();
    if (showErrors(f, check(f))) return;
    const msg = f.querySelector('.form-msg');
    msg.innerHTML = '';
    try {
      await busy(f.querySelector('[type=submit]'), `${ok}中…`, () => save(f));
      if (s.isConnected) closeSheet();
      toast(said);
      done();
    } catch (err) {
      msg.innerHTML = errBox(err);
      if (!s.isConnected) toast(`沒有${ok}：${err.message}`, 8000);
    }
  };
  return f;
}

// 作廢一筆積分：原因必填
function voidSheet(pt, done) {
  formSheet(
    {
      title: `<h2>作廢「${esc(pt.name)}」的 ${pt.points} 分？</h2>`,
      body: `<p class="muted">作廢後不能復原，紀錄會留著。登記錯的話，作廢後再重新登記。</p>${fld('reason', '原因（必填）', '<input type="text" id="f-reason" maxlength="200" placeholder="例如：登記錯人">')}`,
    },
    {
      ok: '作廢', said: '已作廢', kind: 'danger-fill',
      check: (f) => (f.querySelector('#f-reason').value.trim() ? {} : { reason: '請填作廢的原因' }),
      save: (f) => voidPoint(pt.id, f.querySelector('#f-reason').value),
      done,
    }
  );
}

// 在名冊新增一個人。姓名和期別都相同時，要勾選「是另一個人」才能再送
function addSheet() {
  const id = newPersonId(); // 重送時用同一個編號，才不會變成兩個人
  const val = (f, k) => f.querySelector(`#f-${k}`).value;
  const get = (f) => ({
    name: val(f, 'name'), cohort: val(f, 'cohort') === '' ? null : Number(val(f, 'cohort')), start: val(f, 'start'), expiry: val(f, 'expiry'), note: val(f, 'note'),
    phone: val(f, 'phone'), emergency: { name: val(f, 'emergencyName'), phone: val(f, 'emergencyPhone'), relation: val(f, 'emergencyRelation') },
  });
  const f = formSheet(
    {
      title: '<h2>新增人員</h2>',
      body: `<p class="muted small">這裡是名冊。要讓他登入 App，還要到管理頁的成員名單加入他的 Gmail。</p>
        ${fld('name', '姓名', '<input type="text" id="f-name" maxlength="60" autocomplete="off">')}
        ${fld('cohort', '第幾期', '<input type="number" id="f-cohort" inputmode="numeric" min="0" step="1">', '填數字，例如 9')}
        ${fld('start', '效期從哪天開始', '<input type="date" id="f-start">')}
        ${fld('expiry', '到期日（當天仍有效）', '<input type="date" id="f-expiry">', '選了開始日，會自動帶入三年後，也可以改')}
        <h3 style="margin-top:18px">下面可以先不填</h3>
        ${fld('phone', '他的手機', textInput('phone', '', 'tel'), '例如 0912-345-678')}
        ${emergencyFlds('和他的關係')}
        ${fld('note', '備註', '<input type="text" id="f-note" maxlength="100">', '所有隊員都看得到，不要寫電話等個人資料')}
        <label class="check" id="sameBox" hidden><input type="checkbox" id="f-same"><span>是另一個同名的人，還是要新增</span></label>`,
    },
    {
      ok: '新增', said: '已新增',
      check: (form) => newPersonErrors(get(form)).errors,
      save: (form) => addPerson({ id, ...get(form) }, { allowSame: form.querySelector('#f-same').checked }).catch((e) => {
        if (e.code === 'same') form.querySelector('#sameBox').hidden = false;
        throw e;
      }),
      done: () => location.hash.startsWith('#/people') && (location.hash = personUrl(id)), // 已經離開名單就不要拉回來
    }
  );
  // 改了姓名或期別，要重新比對有沒有重複
  const again = () => {
    f.querySelector('#f-same').checked = false;
    f.querySelector('#sameBox').hidden = true;
  };
  f.querySelector('#f-name').oninput = again;
  f.querySelector('#f-cohort').oninput = again;
  f.querySelector('#f-start').onchange = (e) => {
    if (e.target.value) f.querySelector('#f-expiry').value = addYears(e.target.value, 3);
  };
}

function editSheet(pid, p, done) {
  const get = (f) => ({ name: f.querySelector('#f-name').value, cohort: f.querySelector('#f-cohort').value === '' ? null : Number(f.querySelector('#f-cohort').value), note: f.querySelector('#f-note').value });
  formSheet(
    {
      title: '<h2>修改姓名、期別</h2>',
      body: `${fld('name', '姓名', `<input type="text" id="f-name" value="${esc(p.name)}" maxlength="60">`)}
        ${fld('cohort', '第幾期', `<input type="number" id="f-cohort" inputmode="numeric" min="0" step="1" value="${p.cohort ?? ''}">`, '不知道可以留空')}
        ${fld('note', '備註', `<input type="text" id="f-note" value="${esc(p.note)}" maxlength="100">`, '所有隊員都看得到，不要寫電話等個人資料')}`,
    },
    {
      check: (f) => {
        const v = get(f);
        return { ...(v.name.trim() ? {} : { name: '請填姓名' }), ...(v.cohort === null || v.cohort === p.cohort || cohortOk(v.cohort) ? {} : { cohort: `請填 ${MIN_COHORT} 到 ${MAX_COHORT} 的數字` }) };
      },
      save: (f) => savePerson(pid, get(f), { name: p.name, cohort: p.cohort, note: p.note }),
      done,
    }
  );
}

function resetSheet(pid, p, priv, points, done) {
  const get = (f) => ({ start: f.querySelector('#f-start').value, expiry: f.querySelector('#f-expiry').value, reason: f.querySelector('#f-reason').value });
  const f = formSheet(
    {
      title: `<h2>調整效期：${esc(p.name)}</h2>`,
      body: `<p class="muted small">之後會從這一段重新計分。這次調整和原因會留下紀錄。</p>
        ${fld('start', '效期從哪天開始', `<input type="date" id="f-start" value="${esc(priv?.start || '')}">`)}
        ${fld('expiry', '到期日（當天仍有效）', `<input type="date" id="f-expiry" value="${esc(priv?.expiry || '')}">`, '改了開始日，會自動帶入三年後')}
        <p class="banner note" id="resetNote" hidden></p>
        ${fld('reason', '原因（必填）', '<input type="text" id="f-reason" maxlength="200" placeholder="例如：完成複訓，恢復資格">')}`,
    },
    {
      check: (form) => {
        const v = get(form);
        return { ...(v.start ? {} : { start: '請選日期' }), ...(v.expiry && v.expiry > v.start ? {} : { expiry: '到期日要比開始日晚' }), ...(v.reason.trim() ? {} : { reason: '請填原因' }) };
      },
      save: (form) => resetValidity(pid, get(form)),
      done,
    }
  );
  // 這段期間的分數已經達標的話，存了會直接再展延，先說清楚
  const note = f.querySelector('#resetNote');
  const preview = () => {
    const { start, expiry } = get(f);
    let s = null;
    try {
      s = settle({ base: { start, expiry }, points });
    } catch {
      /* 日期還沒選好 */
    }
    note.hidden = !s?.extended;
    if (s?.extended) note.textContent = `這段期間已經滿 ${NEED} 分，存檔後會直接展延到 ${s.expiry}。`;
  };
  f.querySelector('#f-start').onchange = (e) => {
    if (e.target.value) f.querySelector('#f-expiry').value = addYears(e.target.value, 3);
    preview();
  };
  f.querySelector('#f-expiry').onchange = preview;
}

// ---------- 登記活動 ----------
export const activity = {
  async render(el) {
    const { root, alive, refresh } = page(el);
    if (!allowed(root, true)) return;
    root.innerHTML = '<p class="muted">讀取中…</p>';
    let people;
    try {
      people = await listPeople();
    } catch (e) {
      const html = await whyNoRoster(e);
      if (alive()) root.innerHTML = card(html);
      return;
    }
    if (!alive()) return;
    if (!people.length) {
      root.innerHTML = card('<p>名冊尚未匯入，還不能登記活動。</p>');
      return;
    }
    const byId = new Map(people.map((p) => [p.id, p]));
    const picked = new Set();
    const pick = { q: '', cohort: '' };
    const id = newActivityId(); // 重送時用同一個編號，才不會登記成兩場
    let sent = false; // 送出過但不確定有沒有成功：內容先鎖住，只能原樣再送一次

    root.innerHTML = `<h1 ${H1}>登記活動</h1>${OFFLINE}${staleHtml('people')}
      <form class="stack" id="actForm" novalidate>
        <fieldset class="card plain-set" id="actFields"><legend class="sr-only">活動內容</legend>
          ${fld('category', '類別', `<select id="f-category"><option value="">請選擇</option>${Object.entries(CATEGORIES).map(([k, label]) => `<option value="${k}">${label}（每天 ${RATES[k]} 分）</option>`).join('')}</select>`)}
          ${fld('name', '活動名稱', '<input type="text" id="f-name" maxlength="100" placeholder="例如：秋季複訓">')}
          ${fld('date', '日期（第一天）', `<input type="date" id="f-date" max="${todayTW()}">`)}
          ${fld('days', '天數', `<input type="number" id="f-days" inputmode="numeric" min="1" max="${MAX_DAYS}" step="1" value="1">`, '算完整的天數。有人天數不同，就分兩次登記')}
        </fieldset>
        <fieldset class="card plain-set" id="actPick"><legend class="sr-only">參加的人</legend>
          <h2>參加的人</h2>
          <div class="list-tools" style="margin-top:0">
            <input type="search" id="pickQ" placeholder="搜尋姓名或期別" aria-label="搜尋姓名或期別">
            <select id="pickCohort" aria-label="只看哪一期"><option value="">全部期別</option>${cohortOptions(people)}</select>
          </div>
          <div id="pickErr" aria-live="polite"></div>
          <div class="pick-list" id="pickList"></div>
        </fieldset>
        <p class="banner plain">App 裡有召集的任務，核定出勤時就會自動加分，<b>不要在這裡再登記一次</b>。</p>
        <section class="card">
          <p id="actSum" aria-live="polite"></p>
          <p class="small muted" id="actNames"></p>
          <div class="form-msg" id="actMsg" aria-live="polite"></div>
          <div class="btn-row" style="margin-top:10px"><button type="submit" class="btn primary" id="actGo" data-net>登記</button></div>
        </section>
      </form>
      <section class="card"><h2>最近登記的活動</h2><div id="actRecent"><p class="muted">讀取中…</p></div></section>`;
    const f = root.querySelector('#actForm');
    const val = (k) => f.querySelector(`#f-${k}`).value;
    const get = () => ({ name: val('name').trim(), date: val('date'), category: val('category'), days: val('days') === '' ? NaN : Number(val('days')) });
    const each = ({ category, days }) => (RATES[category] || 0) * (Number.isInteger(days) && days > 0 ? days : 0);
    const sum = () => {
      const pts = each(get());
      f.querySelector('#actSum').innerHTML = `<b>${picked.size} 人</b>${pts ? `、<b>每人 ${pts} 分</b>` : ''}`;
      f.querySelector('#actNames').textContent = [...picked].map((pid) => byId.get(pid).name).join('、');
    };
    const drawPick = () => {
      const hit = peopleRows(people, pick);
      f.querySelector('#pickList').innerHTML = hit.length
        ? hit.map((p) => `<label class="check"><input type="checkbox" value="${esc(p.id)}" ${picked.has(p.id) ? 'checked' : ''}><span>${esc(p.name)} <span class="muted small">${esc(cohortText(p.cohort))}</span></span></label>`).join('')
        : '<p class="muted">沒有符合的人</p>';
    };
    f.querySelector('#pickList').onchange = (e) => {
      picked[e.target.checked ? 'add' : 'delete'](e.target.value);
      f.querySelector('#pickErr').innerHTML = '';
      sum();
    };
    f.querySelector('#pickQ').oninput = (e) => {
      pick.q = e.target.value;
      drawPick();
    };
    // 在搜尋框按 Enter 不要送出整張表單
    f.querySelector('#pickQ').onkeydown = (e) => e.key === 'Enter' && e.preventDefault();
    f.querySelector('#pickCohort').onchange = (e) => {
      pick.cohort = e.target.value;
      drawPick();
    };
    f.querySelector('#actFields').oninput = sum;
    drawPick();
    sum();
    refresh();

    f.onsubmit = async (e) => {
      e.preventDefault();
      const a = get();
      const msg = f.querySelector('#actMsg');
      msg.innerHTML = '';
      if (showErrors(f, activityErrors(a))) return;
      if (!picked.size) {
        f.querySelector('#pickErr').innerHTML = errBox({ message: '請至少勾選一個人' });
        f.querySelector('#pickList input')?.focus({ preventScroll: true });
        f.querySelector('#actPick').scrollIntoView({ block: 'start' });
        return;
      }
      if (!sent && !(await confirmBox(`登記「${a.name}」？${a.date}，${CATEGORIES[a.category]} ${a.days} 天，${picked.size} 人、每人 ${each(a)} 分。`, { ok: '登記' }))) return;
      const go = f.querySelector('#actGo');
      const sets = f.querySelectorAll('fieldset');
      sets.forEach((x) => (x.disabled = true));
      try {
        await busy(go, '登記中，請不要關掉…', () => addActivity({ ...a, id }, [...picked]));
      } catch (err) {
        // 確定一筆都沒寫進去的才能改內容；其他情況可能已經送到了
        const clean = !err.partial && ['offline', 'invalid', 'permission-denied', 'unavailable', 'unsent'].includes(err.code);
        sent ||= !clean;
        if (!alive()) return toast(`活動登記沒有完成：${err.message}`, 8000);
        msg.innerHTML = errBox(err) + (sent ? '<p class="small">內容先鎖住，按「再送一次」不會重複登記。</p>' : '');
        if (sent) go.textContent = '再送一次';
        else sets.forEach((x) => (x.disabled = false));
        return;
      }
      if (!alive()) return toast('活動已登記');
      f.outerHTML = `<section class="card" id="actDone" tabindex="-1"><h2>${icon('checkCircle')}已登記</h2><p>「${esc(a.name)}」${esc(a.date)}，${picked.size} 人、每人 ${each(a)} 分。</p><p class="muted small">個人頁馬上看得到；名單上的總分和效期，要等結算才會更新。</p>
        <div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="actAgain">再登記一場</button><a class="btn" href="#/people">人員名單</a></div></section>`;
      root.querySelector('#actAgain').onclick = () => activity.render(el);
      root.querySelector('#actDone').focus();
      recent();
    };

    // 最近的活動：登記前先看一眼有沒有人登記過，送出後不確定時也能在這裡確認
    async function recent() {
      const box = root.querySelector('#actRecent');
      try {
        const acts = (await listActivities()).sort((a, b) => (b.at || '').localeCompare(a.at || '')).slice(0, 10);
        if (!alive()) return;
        box.innerHTML = staleHtml('activities') + (acts.length
          ? `<ul class="member-list">${acts.map((a) => `<li><div style="flex:1;min-width:0"><b>${esc(a.name)}</b><br><span class="muted small">${esc(a.date)}・${esc(CATEGORIES[a.category] || a.category)}・${a.days} 天・${esc((a.by || '').split('@')[0])} 登記</span></div></li>`).join('')}</ul>`
          : '<p class="muted">還沒有活動。</p>');
      } catch (e) {
        if (alive()) box.innerHTML = `<p class="muted">${esc(e.message)}</p>`;
      }
    }
    await recent();
  },
  destroy: leave,
};
