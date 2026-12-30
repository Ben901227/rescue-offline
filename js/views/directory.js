// 案件目錄：列出這支手機上所有案件，可搜尋、依狀態篩選，點一下打開摘要。
// 底部「案件」分頁或頂部案件名稱進入；登入與離線準備在「同步與登入」頁（cases.js）。
import { esc, sheet, closeSheet, toast, ask, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { deleteLocalPoints } from '../markers.js';
import { db, kv } from '../db.js';
import { caseStatus, foundDays } from '../lib/caseSchema.js';
import { isLoaded } from '../lib/liveCase.js';
import { isAdmin, isStaff, deleteCase, saveAndUpload, caps, canCreate, inPractice, lostCardHtml, bindLostCard, state as cloud, shutOut } from '../cloud.js';
import { hasPeople } from '../lib/caseAccess.js';
import { hasHistory, historyHref } from './history.js';
import { showAccess, accessHref } from './caseaccess.js';
import { showCallout, calloutHref, showCallouts } from './callout.js';
import { showStuck } from './attendance.js';
import { coverPhoto, photoImg, releaseUrls } from '../photos.js';

const FILTERS = [
  ['all', '全部'],
  ['active', '搜索中'],
  ['found', '已尋獲'],
  ['other', '其他'],
];
let filter = 'all';
let keyword = '';
let noPeople = false; // 幹部：只列還沒設定參與者的正式案件
const lacksPeople = (c) => c._sync?.source === 'cloud' && !hasPeople(c);
const PAGE = 20; // 一次顯示的案件數，其餘按「顯示更多」
let limit = PAGE;

function daysSince(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  return Number.isNaN(+d) ? null : Math.floor((Date.now() - d) / 86400000) + 1;
}

const matches = (c) => {
  const s = caseStatus(c);
  if (noPeople && isStaff() && !inPractice() && !lacksPeople(c)) return false;
  if (filter === 'active' && s !== '搜索中') return false;
  if (filter === 'found' && s !== '已尋獲') return false;
  if (filter === 'other' && (s === '搜索中' || s === '已尋獲')) return false;
  if (!keyword) return true;
  const hay = [c.meta.name, c.meta.title, c.meta.location, c.subject?.name, c.meta.reportDate].join(' ').toLowerCase();
  return hay.includes(keyword.toLowerCase());
};

const NO_COVER = icon('list', { size: 26 });
// 封面沒變就不重放，照片才不會閃一下
const covers = new WeakMap();
function setCover(box, p) {
  const html = p ? photoImg(p) : NO_COVER;
  if ((covers.get(box) || NO_COVER) === html) return;
  covers.set(box, html);
  box.innerHTML = html;
}

function cardHtml(c, current) {
  const s = caseStatus(c);
  const days = s === '搜索中' && c.meta.reportDate ? daysSince(c.meta.reportDate) : null;
  return `<article class="card dir-card ${current ? 'current' : ''}">
    <button type="button" class="dir-main" data-open="${esc(c.id)}" aria-label="打開「${esc(c.meta.name)}」">
      <span class="dir-photo" data-photo-for="${esc(c.id)}">${NO_COVER}</span>
      <span class="dir-text">
        <span class="dir-title"><b>${esc(c.meta.name)}</b> <span class="chip ${s === '已尋獲' ? 'ok' : s === '搜索中' ? '' : 'muted'}">${esc(s)}</span>${current ? ' <span class="chip muted">目前</span>' : ''}</span>
        ${c.meta.title && c.meta.title !== c.meta.name ? `<span class="small">${esc(c.meta.title)}</span>` : ''}
        <span class="muted small">${esc([c.meta.reportDate, c.meta.location, days ? `搜索第 ${days} 天` : foundDays(c)].filter(Boolean).join('・'))}</span>
        <span class="muted small">${c._sync?.source === 'cloud' ? `雲端・${cloud.restricted && !inPractice() ? '參與的人共用' : '全隊共用'}${isLoaded(c, 'routes') ? '' : c.routes.length ? '・路線可能不是全部，打開後自動更新' : '・路線還沒下載，打開後自動下載'}` : '只在這支手機'}</span>
      </span>
    </button>
    <button type="button" class="btn small dir-more" data-more="${esc(c.id)}" aria-label="「${esc(c.meta.name)}」更多操作">${icon('more')}</button>
  </article>`;
}

export async function render(el, app) {
  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);

  root.innerHTML = `
    <h1 style="font-size:1.3rem">案件目錄</h1>
    ${lostCardHtml()}
    <section data-stuck hidden aria-label="還沒存進去的出勤"></section>
    <section class="stack" data-callouts hidden aria-label="召集"></section>
    <input type="search" id="dirSearch" placeholder="搜尋案件名稱、地點、失聯者" value="${esc(keyword)}" aria-label="搜尋案件">
    <div class="seg" role="group" aria-label="依狀態篩選">${FILTERS.map(([k, label]) => `<button type="button" class="btn small" data-filter="${k}" aria-pressed="${k === filter}">${label}</button>`).join('')}</div>
    <button type="button" class="btn small hidden" id="dirNoPeople" style="width:100%"></button>
    <div id="dirList" class="stack"></div>
    <button type="button" class="btn hidden" id="dirMore" style="width:100%"></button>
    <div class="btn-row">${canCreate() ? `<a class="btn" href="#/edit">${icon('plus', { size: 18 })}新增案件</a>` : ''}<a class="btn" href="#/cases">${icon('cloud', { size: 18 })}同步與登入</a></div>`;

  bindLostCard(root);
  showStuck(root, app);
  showCallouts(root, app.cases);
  const list = root.querySelector('#dirList');
  const pick = root.querySelector('#dirNoPeople');
  const emptyText = () => {
    if (!cloud.user) return '按下方「同步與登入」用 Google 帳號登入，就會取得案件。';
    if (canCreate()) return '雲端上沒有你能看到的案件，可以按「新增案件」建立。';
    return cloud.personId ? '目前沒有你參與的案件。要加入案件，請找那個案件的帶隊官或幹部。' : '你的帳號還沒有對應到人員名冊，所以看不到案件。請找管理員設定。';
  };
  const more = root.querySelector('#dirMore');
  const draw = () => {
    const all = app.cases.filter((c) => !shutOut(c)); // 確定不在名單、還沒從手機移除的不列
    const lacking = isStaff() && !inPractice() ? app.cases.filter(lacksPeople).length : 0;
    if (!lacking) noPeople = false;
    pick.classList.toggle('hidden', !lacking);
    pick.setAttribute('aria-pressed', String(noPeople));
    pick.textContent = noPeople ? '顯示全部案件' : `還沒設定參與者（${lacking}）`;
    const matched = all.filter(matches);
    const shown = matched.slice(0, limit);
    const rest = matched.length - shown.length;
    more.classList.toggle('hidden', rest <= 0);
    more.textContent = `顯示更多（還有 ${rest} 個案件）`;
    list.innerHTML = all.length
      ? shown.length
        ? shown.map((c) => cardHtml(c, app.current?.id === c.id)).join('') + (matched.length > PAGE ? `<p class="muted small" style="text-align:center">顯示 ${shown.length} / ${matched.length} 個案件</p>` : '')
        : '<p class="muted" style="text-align:center">沒有符合的案件</p>'
      : `<div class="card empty"><p style="font-size:1.1rem;color:var(--text);font-weight:700">還沒有案件</p><p style="margin-top:6px">${emptyText()}</p></div>`;
    loadPhotos(shown);
  };

  // 有失蹤者照片的案件用照片當封面（只讀手機上的快取或雲端，讀不到就用圖示）
  let drawn = 0;
  async function loadPhotos(shown) {
    const mine = ++drawn;
    if (!cloud.user) return;
    for (const c of shown) {
      if (c._sync?.source !== 'cloud') continue;
      const p = await coverPhoto(c.id);
      if (mine !== drawn || !root.isConnected) return; // 又重畫過或離開了，剩下的不用查
      const box = list.querySelector(`[data-photo-for="${CSS.escape(c.id)}"]`);
      if (box) setCover(box, p);
    }
  }

  pick.onclick = () => {
    noPeople = !noPeople;
    limit = PAGE;
    draw();
  };
  more.onclick = () => {
    limit += PAGE;
    draw();
  };
  draw();
  root.querySelector('#dirSearch').addEventListener('input', (e) => {
    keyword = e.target.value.trim();
    limit = PAGE;
    draw();
  });
  root.querySelectorAll('[data-filter]').forEach((b) => {
    b.onclick = () => {
      filter = b.dataset.filter;
      limit = PAGE;
      root.querySelectorAll('[data-filter]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    };
  });

  list.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-open],[data-more]');
    if (!t) return;
    if (t.dataset.open) {
      await app.select(t.dataset.open);
      return app.go('summary');
    }
    const c = app.cases.find((x) => x.id === t.dataset.more);
    const can = caps(c);
    const s = sheet(`
      <h2>${esc(c.meta.name)}</h2>
      <div class="stack">
        ${can.edit ? `<a class="btn" style="width:100%" href="#/edit?id=${encodeURIComponent(c.id)}">編輯案件資料</a>
        <a class="btn" style="width:100%" href="#/case?id=${encodeURIComponent(c.id)}">案件設定（裝備清單、無線電）</a>` : `<p class="muted">已結案，只能看</p>${can.debrief ? `<a class="btn" style="width:100%" href="#/edit?id=${encodeURIComponent(c.id)}&sec=debrief">補寫行後檢討</a>` : ''}${can.read && hasHistory(c) ? `<a class="btn" style="width:100%" href="${historyHref(c)}">修改歷史</a>` : ''}`}
        ${showCallout(c) ? `<a class="btn" style="width:100%" href="${calloutHref(c.id)}">召集</a>` : ''}
        ${showAccess(c) ? `<a class="btn" style="width:100%" href="${accessHref(c)}">參與的人${can.close ? '、結案' : ''}</a>` : ''}
        ${isStaff() ? `<a class="btn" style="width:100%" href="#/report?id=${encodeURIComponent(c.id)}">${icon('download', { size: 18 })}匯出（協勤紀錄／存檔）</a>
        <a class="btn" style="width:100%" href="#/backup?id=${encodeURIComponent(c.id)}">${icon('download', { size: 18 })}匯出備份檔（可匯回的 JSON）</a>` : ''}
        ${c._sync?.source !== 'cloud' && cloud.user && canCreate() ? '<button class="btn primary" style="width:100%" id="up">上傳到雲端，給全隊使用</button>' : ''}
        ${c._sync?.source === 'cloud' ? (isAdmin() ? '<button class="btn danger" style="width:100%" id="delCloud">從雲端刪除（全隊都會移除）</button>' : '') : '<button class="btn danger" style="width:100%" id="del">從這支手機刪除</button>'}
      </div>`);
    s.querySelector('#up')?.addEventListener('click', async () => {
      if (!isLoaded(c, 'routes') && !(await confirmBox(`「${c.meta.name}」的路線可能不完整：當時還沒從雲端下載完。上傳後全隊會以為這就是全部，確定要上傳？`))) return;
      const r = await saveAndUpload({ ...(await db.get('cases', c.id)), _sync: undefined });
      closeSheet();
      toast(r.uploaded ? '已上傳到雲端' : r.reason, 5000);
      await app.reload();
      draw();
    });
    s.querySelector('#delCloud')?.addEventListener('click', async () => {
      if (!(await confirmBox(`從雲端刪除「${c.meta.name}」？全隊的手機都會移除這個案件、路線與照片，無法復原。`))) return;
      if ((await ask(`請輸入案件名稱「${c.meta.name}」確認刪除`, { ok: '刪除', hint: '刪除後全隊都會移除，無法復原' })) !== c.meta.name) return toast('名稱不符，已取消');
      try {
        await deleteCase(c.id);
        toast('已從雲端刪除');
      } catch (err) {
        toast(`刪除失敗：${err.message}`, 5000);
      }
    });
    s.querySelector('#del')?.addEventListener('click', async () => {
      if (!(await confirmBox(`刪除「${c.meta.name}」以及本機的打點、航跡、勾選？`))) return;
      await Promise.all([db.delete('cases', c.id), db.deleteByCase('tracks', c.id), deleteLocalPoints(c), kv.del(`checklist:${c.id}`), kv.del(`coords:${c.id}`)]);
      if ((await kv.get('currentCase')) === c.id) await kv.del('currentCase');
      await app.reload();
      draw();
      toast('已從這支手機刪除');
    });
  });
}

export function destroy() {
  closeSheet();
  releaseUrls();
}
