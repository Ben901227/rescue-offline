// 參與的人與結案（#/access?id=…）。參與的人都看得到名單，只有幹部和帶隊官能改；修改要連線。
// 人員從名冊（js/people.js）挑選，案件裡只存人員編號和姓名。
import { esc, sheet, closeSheet, toast, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { state as cloud, caps, shutOut, isStaff, email, setCaseAccess, closeCase, reopenCase, onChange } from '../cloud.js';
import { listPeople } from '../people.js';
import { watchTeam, watchCaseSignups } from '../callout.js';
import { teamTexts, isActive } from '../lib/calloutView.js';
import { peopleRows, cohortText } from '../lib/roster.js';
import { isClosed, accessPeople, DEBRIEF_MS } from '../lib/caseAccess.js';

// 案件頁要不要放「參與的人」的入口。還沒切換成只有參與的人看得到時，只有幹部看得到（先把名單補好）
export const showAccess = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases' && !!cloud.role && (cloud.restricted || isStaff()) && !shutOut(c);
export const accessHref = (c) => `#/access?id=${encodeURIComponent(c.id)}`;

// 不在參與名單的人看到的畫面，不含任何案情
export const lockedHtml = () => `<div class="card empty"><p><b>你不在這個案件的參與名單，看不到內容</b></p><p class="small">連上網路後，這個案件會從手機移除。如果你應該要參與，請找帶隊官或幹部。</p><a class="btn primary" href="#/list">回案件目錄</a></div>`;

// 結案後只能看的說明；還能改就回傳空字串
export function readOnlyBanner(c) {
  const can = caps(c);
  if (can.edit) return '';
  if (!can.read) return `<div class="banner plain" role="note">${icon('alert')}<span><b>你不在這個案件的參與名單</b>。</span></div>`;
  const until = new Date(c.closedAtMs + DEBRIEF_MS);
  return `<div class="banner plain" role="note">${icon('alert')}<span><b>已結案，只能看</b>${can.debrief ? `。行後檢討可以補寫到 ${until.getMonth() + 1} 月 ${until.getDate()} 日。` : '。要修改請找幹部。'}</span></div>`;
}

const GROUPS = [
  ['leaders', '帶隊官', '可以改這份名單，也可以結案。至少要有一位。'],
  ['recorders', '記錄人', '負責整理這個案件的紀錄。'],
  ['people', '其他參與的人', '看得到這個案件，也可以補資料、畫路線、傳照片。'],
];
const listOf = (c, k) => (Array.isArray(c[k]) ? c[k] : []);
// 案件 → 畫面用的三份名單：帶隊官和記錄人本來就算參與，不重複列在「其他參與的人」
function toPicked(c) {
  const leaders = [...listOf(c, 'aclLeaders')];
  const recorders = [...listOf(c, 'aclRecorders')];
  return { leaders, recorders, people: listOf(c, 'aclPeople').filter((id) => !leaders.includes(id) && !recorders.includes(id)) };
}

let stop = null;
let renderToken = 0;
let unsaved = null; // 改到一半離開的名單 { who, id, picked, base }：回到這一頁時接著改
let keep = () => {};
export function destroy() {
  keep();
  keep = () => {};
  renderToken++;
  stop?.();
  stop = null;
  closeSheet();
}

export async function render(el, app) {
  destroy();
  const token = renderToken;
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || app.current?.id;
  const find = () => app.cases.find((x) => x.id === id);
  let c = find();
  let picked = c && toPicked(c);
  let base = c; // 開始改名單時的版本：儲存時用來發現別人也改過
  const adopt = () => {
    base = c;
    picked = c && toPicked(c);
  };
  let dirty = false;
  let resumed = false;
  if (c && unsaved?.id === id && unsaved.who === email()) {
    ({ picked, base } = unsaved);
    dirty = resumed = true;
  }
  unsaved = null;
  keep = () => {
    if (!dirty || busy) return;
    unsaved = { who: email(), id, picked, base };
    toast('名單還沒儲存。回到「參與的人」可以接著改', 5000);
  };
  let busy = false;
  let roster = null; // null：讀取中；false：讀不到
  let team = []; // 召集核准的人：[{ id, name, trips }]。沒有召集過的案件是空的
  const inTeam = (pid) => team.find((t) => t.id === pid);
  // 有出勤紀錄的人被移除後仍留在名單：這時可以在這裡收回檢視權，其他人要到審核頁移除
  let left = new Set();
  const seated = (pid) => !!inTeam(pid) && !left.has(pid);
  const teamText = (t) => teamTexts(t.trips).map((x) => `<br><span class="small">${esc(x)}</span>`).join('');
  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);

  const nameOf = (pid) => (roster || []).find((p) => p.id === pid)?.name || c.aclNames?.[pid] || '名冊上找不到這個人';
  const cohortOf = (pid) => {
    const p = (roster || []).find((x) => x.id === pid);
    return p ? ` <span class="muted small">${esc(cohortText(p.cohort))}</span>` : '';
  };
  const row = (key, pid, i, edit) => `<li>
      <span class="acl-name"><b>${esc(nameOf(pid))}</b>${cohortOf(pid)}${key === 'leaders' ? ` <span class="chip ${i ? 'muted' : ''}">${i ? '副' : '主'}</span>` : ''}${inTeam(pid) ? teamText(inTeam(pid)) : ''}</span>
      ${edit && key === 'leaders' && i ? `<button type="button" class="btn small" data-main="${esc(pid)}" aria-label="把「${esc(nameOf(pid))}」改為主帶隊官">改為主</button>` : ''}
      ${edit && !(key === 'people' && seated(pid)) ? `<button type="button" class="btn small danger" data-out="${key}" data-id="${esc(pid)}" aria-label="把「${esc(nameOf(pid))}」移出${key === 'people' ? '參與的人' : GROUPS.find(([k]) => k === key)[1]}">${icon('x')}</button>` : ''}</li>`;

  function draw() {
    if (!c || shutOut(c)) {
      root.innerHTML = `<div class="card empty"><p>找不到這個案件，或你不在參與名單裡。</p><a class="btn" href="#/list">回案件目錄</a></div>`;
      return;
    }
    if (!showAccess(c)) {
      root.innerHTML = `<h1 class="page-title">參與的人</h1><div class="card empty"><p>${!cloud.user ? '請先登入。' : c._sync?.source !== 'cloud' ? '這個案件只在這支手機，上傳到雲端後才能設定參與的人。' : !cloud.role ? '正在確認你的權限…' : '現在所有隊員都看得到全部案件，不用設定。'}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
      return;
    }
    const can = caps(c);
    const edit = can.manage;
    const online = navigator.onLine;
    const guests = team.filter((t) => t.id.startsWith('guest-'));
    const none = !picked.leaders.length && !picked.recorders.length && !picked.people.length;
    root.innerHTML = `
      <h1 class="page-title">參與的人</h1>
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      ${isClosed(c) ? `<div class="banner plain" role="note">${icon('alert')}<span><b>這個案件已結案</b>${isStaff() ? '，幹部仍然可以修改。' : '，只能看。'}</span></div>` : ''}
      ${resumed && dirty ? '<p class="small" role="status"><b>上次改到一半、還沒儲存的名單還在</b>，確認後請按「儲存名單」。</p>' : ''}
      ${cloud.restricted ? '' : `<div class="banner plain" role="note">${icon('alert')}<span>現在所有隊員都看得到全部案件。請先把參與的人設定好，之後改成「只有參與的人看得到」時才不會漏掉人。</span></div>`}
      ${edit && roster === false ? '<p class="small" role="alert">讀不到名冊，暫時不能加人。請連上網路後重新打開這一頁。</p>' : ''}
      ${edit && roster && !roster.length ? '<p class="small" role="note"><b>名冊尚未匯入</b>，現在還不能加人。請管理員先匯入人員名冊。</p>' : ''}
      ${none && !edit ? '<section class="card"><p class="muted">還沒有設定參與的人。</p></section>' : ''}
      ${none && !edit ? '' : GROUPS.map(([key, title, hint]) => `<section class="card">
        <h2>${title}<span class="muted small" style="margin-left:auto">${picked[key].length} 人</span></h2>
        <p class="muted small">${hint}</p>
        <ul class="acl-list">${picked[key].map((pid, i) => row(key, pid, i, edit)).join('') || '<li class="muted">還沒有人</li>'}</ul>
        ${edit ? `<button type="button" class="btn" style="width:100%;margin-top:8px" data-add="${key}" ${roster?.length ? '' : 'disabled'}>${icon('plus', { size: 18 })}加入${title}</button>` : ''}
      </section>`).join('')}
      ${guests.length ? `<section class="card"><h2>非搜救員<span class="muted small" style="margin-left:auto">${guests.length} 人</span></h2><p class="muted small">一起出勤，但沒有 App 權限，看不到案情。</p><ul class="acl-list">${guests.map((t) => `<li><span class="acl-name"><b>${esc(t.name)}</b>${teamText(t)}</span></li>`).join('')}</ul></section>` : ''}
      ${edit && team.length ? `<p class="small">報名核准的人要到<a href="#/signups?id=${encodeURIComponent(c.id)}">審核報名</a>移除，人數才會正確。</p>` : ''}
      ${edit ? `<div class="btn-row"><button type="button" class="btn primary" id="aclSave" ${dirty && online && !busy ? '' : 'disabled'}>${busy ? '儲存中…' : '儲存名單'}</button></div>
        <p class="muted small" style="text-align:center">${online ? (dirty ? '名單改過了，記得按「儲存名單」。' : '改了名單，按「儲存名單」才算數。') : '現在離線，要連上網路才能儲存名單。'}</p>` : ''}
      ${can.close ? `<section class="card">
        <h2>結案</h2>
        <p class="small">任務結束、資料補齊後再結案。結案後大家只能看，不能再改；行後檢討還可以補寫 30 天。</p>
        <button type="button" class="btn danger" style="width:100%;margin-top:10px" id="caseClose" ${online && !busy ? '' : 'disabled'}>結案</button>
        ${online ? '' : '<p class="muted small" style="margin-top:6px">要連上網路才能結案。</p>'}
      </section>` : ''}
      ${can.reopen ? `<section class="card">
        <h2>重新開案</h2>
        <p class="small">重新開案後，參與的人又可以修改案件資料。</p>
        <button type="button" class="btn" style="width:100%;margin-top:10px" id="caseReopen" ${online && !busy ? '' : 'disabled'}>重新開案</button>
        ${online ? '' : '<p class="muted small" style="margin-top:6px">要連上網路才能重新開案。</p>'}
      </section>` : ''}
      <div class="btn-row"><a class="btn" href="#/summary" id="aclBack">回案件摘要</a></div>`;
  }

  // 重畫後按過的按鈕不在了，把焦點放回那一組的「加入」按鈕（鍵盤和報讀使用者才不會跳回最上面）
  const refocus = (key) => root.querySelector(`[data-add="${key}"]`)?.focus({ preventScroll: true });

  // 從名冊挑人，可一次勾好幾位
  function pick(key) {
    const title = GROUPS.find(([k]) => k === key)[1];
    const chosen = new Set();
    const already = new Set(key === 'people' ? [...picked.leaders, ...picked.recorders, ...picked.people] : picked[key]);
    const s = sheet(`<h2>加入${title}</h2>
      <input type="search" id="aclFind" placeholder="搜尋姓名或期別" aria-label="搜尋姓名或期別" autocomplete="off">
      <div id="aclPick" class="acl-pick"></div>
      <div class="btn-row" style="margin-top:12px"><button type="button" class="btn primary" id="aclOk" disabled>加入</button><button type="button" class="btn" id="aclNo">取消</button></div>`);
    const list = () => {
      const q = s.querySelector('#aclFind').value.trim();
      const hit = peopleRows(roster.filter((p) => !already.has(p.id)), { q });
      s.querySelector('#aclPick').innerHTML = hit.map((p) => `<label class="check"><input type="checkbox" value="${esc(p.id)}" ${chosen.has(p.id) ? 'checked' : ''}><span>${esc(p.name)} <span class="muted small">${esc(cohortText(p.cohort))}</span></span></label>`).join('') || `<p class="muted" style="padding:12px 0">${q ? '找不到符合的人' : '名冊上的人都已經加入了'}</p>`;
    };
    list();
    s.querySelector('#aclFind').addEventListener('input', list);
    s.querySelector('#aclPick').addEventListener('change', (e) => {
      e.target.checked ? chosen.add(e.target.value) : chosen.delete(e.target.value);
      const ok = s.querySelector('#aclOk');
      ok.disabled = !chosen.size;
      ok.textContent = chosen.size ? `加入 ${chosen.size} 人` : '加入';
    });
    s.querySelector('#aclNo').onclick = closeSheet;
    s.querySelector('#aclOk').onclick = () => {
      picked[key].push(...chosen);
      if (key !== 'people') picked.people = picked.people.filter((x) => !chosen.has(x));
      dirty = true;
      closeSheet();
      draw();
      refocus(key);
    };
  }

  // 送出期間不重畫，結果出來再一起更新
  async function run(fn, done) {
    busy = true;
    draw();
    try {
      await fn();
      dirty = false;
      await app.reload();
      toast(done, 3000);
    } catch (e) {
      toast(e.message, 7000);
    }
    busy = false;
    if (token !== renderToken) return;
    c = find();
    if (c && !dirty) adopt();
    draw();
  }

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button, #aclBack');
    if (!b) return;
    if (b.id === 'aclBack') {
      e.preventDefault();
      if (dirty && !(await confirmBox('名單還沒儲存，要放棄修改嗎？', { ok: '放棄修改' }))) return;
      dirty = false;
      if (c && app.current?.id !== c.id) await app.select(c.id);
      return app.go('summary');
    }
    if (b.dataset.add) return pick(b.dataset.add);
    if (b.dataset.main) {
      picked.leaders = [b.dataset.main, ...picked.leaders.filter((x) => x !== b.dataset.main)];
      dirty = true;
      draw();
      return refocus('leaders');
    }
    if (b.dataset.out) {
      const key = b.dataset.out;
      const pid = b.dataset.id;
      picked[key] = picked[key].filter((x) => x !== pid);
      // 不當帶隊官或記錄人，仍然是參與的人；要整個移出就再從「其他參與的人」移掉
      if (key !== 'people' && !picked.leaders.includes(pid) && !picked.recorders.includes(pid)) picked.people.push(pid);
      dirty = true;
      draw();
      return refocus(key);
    }
    if (b.id === 'aclSave') {
      if (!picked.leaders.length) return toast('至少要有一位帶隊官', 4000);
      const names = Object.fromEntries((roster || []).map((p) => [p.id, p.name]));
      const next = accessPeople(picked, names);
      if (!isStaff() && !next.aclPeople.includes(cloud.personId) && !(await confirmBox('你把自己移出這個案件了。儲存後你的手機就看不到這個案件，確定？'))) return;
      return run(() => setCaseAccess(c.id, picked, { names, base }), '名單已儲存');
    }
    if (b.id === 'caseClose') {
      if (dirty) return toast('名單改過還沒儲存，請先按「儲存名單」', 5000);
      if (await confirmBox(`「${c.meta.name}」要結案嗎？結案後大家只能看，不能再改。還在收報名的召集會一起結束。有召集報名的案件，簽名圖檔會在一天內刪除，請先確認保險已辦好。`, { ok: '結案' })) await run(() => closeCase(c.id), '已結案');
      return;
    }
    if (b.id === 'caseReopen' && (await confirmBox(`「${c.meta.name}」要重新開案嗎？已經結束的召集不會重新開放報名，要加人請在審核頁個別加入。`, { ok: '重新開案' }))) await run(() => reopenCase(c.id), '已重新開案');
  });

  // 名單改到一半時不換內容，免得剛選的人不見；按儲存時會再和雲端核對
  const refresh = () => {
    if (busy || document.querySelector('.sheet')) return;
    if (!dirty) {
      c = find();
      adopt();
    }
    draw();
  };
  const off = onChange(refresh);
  const events = ['cloud-data', 'online', 'offline'];
  events.forEach((n) => window.addEventListener(n, refresh));
  stop = () => {
    off();
    events.forEach((n) => window.removeEventListener(n, refresh));
  };

  // 名單上的組別與日期。讀不到（還沒切換、規則還沒部署）就照沒有召集過的樣子顯示
  let offTeam = null;
  const loadTeam = () => {
    if (offTeam || !cloud.role || !c || !showAccess(c)) return;
    const show = () => !busy && !document.querySelector('.sheet') && draw();
    const offs = [watchTeam(c.id, (list) => {
      team = list || [];
      show();
    })];
    if (caps(c).manage) offs.push(watchCaseSignups(c.id, (list) => {
      const active = new Set((list || []).filter(isActive).map((s) => s.id));
      left = new Set((list || []).map((s) => s.id).filter((pid) => !active.has(pid)));
      show();
    }));
    offTeam = () => offs.forEach((stopOne) => stopOne());
  };

  draw();
  // 登入狀態比畫面晚到時，等讀得到再讀名冊
  const load = async () => {
    loadTeam();
    if (roster || !cloud.role) return;
    const who = email();
    const list = await listPeople().catch(() => false);
    if (token !== renderToken || who !== email()) return;
    roster = list;
    if (!document.querySelector('.sheet')) draw();
  };
  const offLoad = onChange(load);
  const prevStop = stop;
  stop = () => {
    prevStop();
    offLoad();
    offTeam?.();
  };
  await load();
}
