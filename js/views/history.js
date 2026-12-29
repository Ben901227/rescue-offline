// 修改歷史（#/history?id=…）：誰、什麼時候、改了哪些欄位，點開看修改前後。帶隊官、記錄人、幹部可以還原。
// 紀錄存在雲端 cases/{id}/history，每次 20 筆；離線時只看得到以前載入過的。
import { esc, toast, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { caps, listHistory, restoreRev, onChange, state as cloud } from '../cloud.js';
import { isCreation, pathKey } from '../lib/caseHistory.js';
import { valueText, onlyChanged, groupChanges } from '../lib/historyText.js';
import { routeLength } from '../lib/route.js';
import { fieldName, partName } from './editor.js';

const KIND = { edit: ['修改', ''], restore: ['還原', 'warn'], access: ['參與的人', 'muted'], close: ['結案', 'muted'], reopen: ['重新開案', 'muted'] };
const PAGE = 20;
export const hasHistory = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases';
export const historyHref = (c) => `#/history?id=${encodeURIComponent(c.id)}`;

const ACL = { aclLeaders: '帶隊官', aclRecorders: '記錄人', aclPeople: '參與的人' };
const HIDE = new Set(['aclNames', 'closedAtMs', 'schemaVersion', 'updatedAt', 'updatedBy']);
const when = (at) => {
  const d = at?.toDate ? at.toDate() : at ? new Date(at) : null;
  return d && !Number.isNaN(+d) ? d.toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }) : '還沒上傳';
};
const routeText = (r) => (r ? [r.name, r.team, `${r.points?.length || 0} 點，約 ${(routeLength(r.points || []) / 1000).toFixed(1)} 公里`].filter(Boolean).join('\n') : '');

// 一筆紀錄 → 要列出的項目：[{ name, before, after, same, paths | routeId }]，before、after 是文字
function itemsOf(rev, names) {
  const list = groupChanges(rev.changes.filter((c) => !HIDE.has(c.path[0]))).map((g) => {
    const top = g.path[0];
    if (ACL[top]) {
      const who = (v) => (Array.isArray(v) ? v : []).map((id) => names[id] || '名冊上找不到的人');
      const d = onlyChanged(who(g.before), who(g.after));
      return { name: ACL[top], ...d, before: valueText(d.before), after: valueText(d.after) };
    }
    const label = partName(g.path);
    const d = g.coord ? { before: g.before, after: g.after, same: 0 } : onlyChanged(g.before, g.after);
    return { name: fieldName(g.path, g.coord), before: valueText(d.before, label), after: valueText(d.after, label), same: d.same, paths: g.paths.map(pathKey) };
  });
  return [...list, ...rev.routes.map((r) => ({ name: `路線「${(r.after || r.before)?.name || '未命名'}」`, before: routeText(r.before), after: routeText(r.after), same: 0, routeId: r.id, removed: !r.after && !rev.truncated }))];
}

let stop = null;
let renderToken = 0;
export function destroy() {
  renderToken++;
  stop?.();
  stop = null;
}

export async function render(el, app) {
  destroy();
  const token = renderToken;
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id') || app.current?.id;
  const find = () => app.cases.find((x) => x.id === id);
  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);
  let revs = null; // null：讀取中
  let more = false;
  let error = '';
  let partial = false; // 只有手機裡的紀錄，可能不完整
  let busy = false;
  const open = new Set();
  const picked = new Map(); // 紀錄 id → 勾選的項目序號

  const block = (title, text, empty) => `<div class="hist-side"><span class="muted small">${title}</span><div class="hist-val">${text ? esc(text) : `<span class="muted">${empty}</span>`}</div></div>`;
  function safeHtml(rev, can, names) {
    try {
      return revHtml(rev, can, names);
    } catch {
      return `<div class="card hist"><b>${esc(String(rev.by || ''))}</b><p class="small">這筆紀錄的格式不對，沒辦法顯示。</p></div>`;
    }
  }
  function revHtml(rev, can, names) {
    const [kind, tone] = isCreation(rev) ? ['建立案件', 'ok'] : KIND[rev.kind] || KIND.edit;
    const items = itemsOf(rev, names);
    const mayRestore = can.restore && ['edit', 'restore'].includes(rev.kind) && !isCreation(rev) && items.length > 0;
    const chosen = picked.get(rev.id) || new Set();
    const noAfter = rev.truncated ? '內容太大，沒有留下修改後的內容' : '（空白）';
    return `<details class="card fold hist" data-rev="${esc(rev.id)}" ${open.has(rev.id) ? 'open' : ''}>
      <summary><span class="hist-head"><b>${esc(rev.byName || rev.by)}</b> <span class="chip ${tone}">${kind}</span><span class="muted small hist-time">${esc(when(rev.at))}</span>
        <span class="small hist-what">${esc([...new Set(items.map((x) => x.name))].join('、') || '沒有可以列出的內容')}</span></span></summary>
      ${rev.byName ? `<p class="muted small hist-by">帳號：${esc(rev.by)}</p>` : ''}
      ${items.map((x, i) => `<section class="hist-item">
        ${mayRestore ? `<label class="check"><input type="checkbox" data-pick="${i}" ${chosen.has(i) ? 'checked' : ''}><span><b>${esc(x.name)}</b></span></label>` : `<h3>${esc(x.name)}</h3>`}
        ${isCreation(rev) ? block('內容', x.after, noAfter) : `${block('修改前', x.before, '（空白）')}${block('修改後', x.after, x.removed ? '（已刪除）' : noAfter)}`}
        ${x.same ? `<p class="muted small">另外 ${x.same} 筆沒有變，沒有列出來。</p>` : ''}
      </section>`).join('')}
      ${mayRestore ? `<button type="button" class="btn" style="width:100%;margin-top:12px" data-restore ${chosen.size && !busy ? '' : 'disabled'}>${icon('undo', { size: 18 })}${chosen.size ? `還原勾選的 ${chosen.size} 項` : '先勾選要還原的項目'}</button>
        <p class="muted small" style="margin-top:6px">勾選的項目會變回「修改前」的內容。這筆紀錄會留著，並多一筆還原紀錄。</p>` : ''}
    </details>`;
  }

  function draw() {
    const c = find();
    const back = `<div class="btn-row"><a class="btn" href="${c && app.current?.id === c.id ? '#/case' : `#/case?id=${encodeURIComponent(id || '')}`}">回案件設定</a></div>`;
    if (cloud.authKnown && !cloud.user) {
      root.innerHTML = '<h1 class="page-title">修改歷史</h1><div class="card empty"><p>登入後才能看修改歷史。</p><a class="btn" href="#/cases">去登入</a></div>';
      return;
    }
    if (!c || !hasHistory(c) || !caps(c).read) {
      root.innerHTML = `<h1 class="page-title">修改歷史</h1><div class="card empty"><p>${!c ? '找不到這個案件，或你不在參與名單裡。' : !hasHistory(c) ? '練習資料和只在這支手機的案件沒有修改歷史。' : '你不在這個案件的參與名單，看不到修改歷史。'}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
      return;
    }
    const can = caps(c);
    const names = Object.assign({}, ...(revs || []).toReversed().flatMap((r) => r.changes.filter((x) => x.path[0] === 'aclNames').flatMap((x) => [x.before, x.after])), c.aclNames);
    root.innerHTML = `
      <h1 class="page-title">修改歷史</h1>
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      <p class="small">點一筆可以看修改前後的內容。${can.restore ? '要改回舊的內容，點開後勾選再按還原。' : ''}照片、航跡、握手範圍不在這裡。</p>
      ${partial || !navigator.onLine ? '<p class="small" role="status">現在連不上雲端，只列出這支手機以前載入過的紀錄，可能不完整。</p>' : ''}
      ${error ? `<div class="card" role="alert"><p>${esc(error)}</p><button type="button" class="btn" style="width:100%;margin-top:10px" id="histRetry">再試一次</button></div>` : ''}
      ${revs === null && !error ? '<p class="muted" role="status">讀取中…</p>' : ''}
      ${revs && !revs.length && !error && !partial ? '<div class="card empty"><p>還沒有修改紀錄。</p><p class="small">更新到有這個功能的版本後，之後的每次修改才會記下來。</p></div>' : ''}
      ${(revs || []).map((r) => safeHtml(r, can, names)).join('')}
      ${more ? `<button type="button" class="btn" style="width:100%" id="histMore" ${busy ? 'disabled' : ''}>${busy ? '讀取中…' : '載入更早的紀錄'}</button>` : ''}
      ${back}`;
  }

  async function load({ fresh = partial } = {}) {
    if (!cloud.role) return; // 登入確認後再讀
    busy = true;
    error = '';
    if (!fresh) draw();
    try {
      const list = await listHistory(id, fresh ? null : revs?.findLast((r) => !r.pending)); // 還沒上傳的沒有伺服器時間，不能拿來接下一頁
      if (token !== renderToken) return;
      const known = new Set(fresh ? [] : (revs || []).map((r) => r.id));
      revs = [...(fresh ? [] : revs || []), ...list.filter((r) => !known.has(r.id))];
      more = list.length === PAGE;
      partial = list.fromCache;
    } catch (e) {
      if (token !== renderToken) return;
      if (fresh) revs = null; // 重試時從最新的一頁重讀
      error = e.code === 'permission-denied' ? '你沒有權限看這個案件的修改歷史。' : '讀不到修改歷史，請到訊號好的地方再試一次。';
    }
    busy = false;
    draw();
  }

  root.addEventListener('toggle', (e) => {
    const r = e.target.closest?.('[data-rev]');
    if (r) r.open ? open.add(r.dataset.rev) : open.delete(r.dataset.rev);
  }, true);
  root.addEventListener('change', (e) => {
    if (e.target.dataset.pick == null) return;
    const card = e.target.closest('[data-rev]');
    const set = picked.get(card.dataset.rev) || new Set();
    e.target.checked ? set.add(+e.target.dataset.pick) : set.delete(+e.target.dataset.pick);
    picked.set(card.dataset.rev, set);
    // 只換按鈕，不整頁重畫：焦點和捲動位置才不會跑掉
    const b = card.querySelector('[data-restore]');
    b.disabled = !set.size || busy;
    b.innerHTML = `${icon('undo', { size: 18 })}${set.size ? `還原勾選的 ${set.size} 項` : '先勾選要還原的項目'}`;
  });
  root.addEventListener('click', async (e) => {
    if (e.target.closest('#histMore') || e.target.closest('#histRetry')) return load();
    const b = e.target.closest('[data-restore]');
    if (!b || busy) return;
    const rev = revs.find((r) => r.id === b.closest('[data-rev]').dataset.rev);
    const items = itemsOf(rev, {}).filter((x, i) => picked.get(rev.id)?.has(i));
    const list = items.map((x) => x.name).join('、');
    if (!(await confirmBox(`把「${list}」改回修改前的內容？${rev.truncated ? '這筆紀錄太大，沒辦法檢查後來有沒有人再改過，會直接換成舊的內容。' : ''}`, { ok: '還原' }))) return;
    busy = true;
    draw();
    let r;
    try {
      r = await restoreRev(id, rev, { paths: items.flatMap((x) => x.paths || []), routeIds: items.filter((x) => x.routeId).map((x) => x.routeId) });
    } catch (err) {
      r = { reason: err.message };
    }
    await app.reload();
    toast(r.nothing ? '目前的內容已經和修改前一樣，不用還原' : r.uploaded ? (r.keptTheirs ? '有些項目保留目前的內容，其他已還原' : '已還原') : r.reason, 6000);
    busy = false;
    if (token !== renderToken) return;
    if (!r.blocked) picked.delete(rev.id);
    await load({ fresh: true });
    root.querySelector('.hist > summary')?.focus({ preventScroll: true }); // 整頁重畫過，焦點移到最新一筆
  });

  // 權限或網路改變時更新；正在勾選時不重畫
  const refresh = () => {
    if (busy || [...picked.values()].some((x) => x.size) || document.querySelector('.sheet')) return;
    if ((revs === null && !error) || (navigator.onLine && (partial || error))) return load({ fresh: true });
    draw();
  };
  const off = onChange(refresh);
  const events = ['online', 'offline'];
  events.forEach((n) => window.addEventListener(n, refresh));
  stop = () => {
    off();
    events.forEach((n) => window.removeEventListener(n, refresh));
  };
  draw();
  await load();
}
