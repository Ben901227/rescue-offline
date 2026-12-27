// App 內導覽：把 js/lib/tours.js 的內容用 driver.js 顯示。
// 「只標出來看」：框住按鈕、白話說明，按「下一步」往下；使用者不用自己按那顆按鈕。
// 需要時導覽自己切頁、打開圖層清單／畫路線工具列／批次加入，結束時全部收回。
import { driver } from '../vendor/driver/driver.js.mjs';
import { tourById, menuGroups, blockedReason, pageName } from './lib/tours.js';
import { showCallout } from './views/callout.js';
import { showAttendance } from './views/attendance.js';
import { hasHistory } from './views/history.js';
import { pushOffered } from './push.js';
import { sheet, closeSheet, toast, esc } from './ui.js';
import * as cloud from './cloud.js';
import * as log from './log.js';

let active = null; // { drv, tour, steps, navigating, onHash, busy, openedRoute }

// 登入狀態要等雲端回報過一次才準（剛打開 App 時還不知道有沒有登入、是不是管理員）
let cloudHeard = false;
cloud.onChange(() => (cloudHeard = true));
const cloudSettled = () => {
  const s = cloud.state;
  if (!cloudHeard || s.status === 'connecting') return false;
  return !(s.user && !s.role && s.status !== 'denied' && s.status !== 'error');
};

const pageNow = () => (location.hash.match(/^#\/(\w+)/) || [])[1] || 'summary';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const visible = (e) => e && e.isConnected && !e.closest('[hidden], .hidden') && e.getClientRects().length > 0;

async function waitFor(sel, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    const e = document.querySelector(sel);
    // 收起來的區塊（例如管理頁的「加入成員」）裡的東西，先展開才看得到
    const fold = e?.isConnected && e.parentElement?.closest('details:not([open])');
    if (fold) fold.open = true;
    if (visible(e)) return e;
    if (Date.now() > end) return null;
    await sleep(80);
  }
}

const context = (app) => ({ hasCase: !!app.current && !cloud.shutOut(app.current), signedIn: !!cloud.state.user, role: cloud.state.role, leads: showCallout(app.current), records: showAttendance(app.current), history: hasHistory(app.current) && !!cloud.state.role && cloud.caps(app.current).read, push: pushOffered() });

// ---- 導覽幫忙打開／收回的東西（重複呼叫也沒關係）----
const routeOn = () => visible(document.getElementById('routeBar'));
async function ensureRoute(on) {
  if (on && !routeOn()) document.getElementById('routeBtn')?.click();
  // 導覽只會打開空白的路線，取消時不會跳「放棄這條路線？」
  if (!on && routeOn()) document.getElementById('routeCancel')?.click();
}
async function ensureSheet(kind) {
  const marker = { layers: '#hsBox', batch: '#bText' }[kind];
  if (marker && document.querySelector(`.sheet ${marker}`)) return;
  if (document.querySelector('.sheet')) closeSheet();
  if (kind === 'layers') document.getElementById('layersBtn')?.click();
  if (kind === 'batch') document.getElementById('batchBtn')?.click();
}

// 第 i 步需要的狀態：頁面＝到這一步為止最後寫的 page；打開的東西＝最後一個 open
function needed(steps, i) {
  let page = null, open = null;
  for (let k = 0; k <= i; k++) {
    if (steps[k].page) page = steps[k].page;
    if (steps[k].open) open = steps[k].open === 'closeSheet' ? null : steps[k].open;
    if (steps[k].page && k > 0) open = null; // 換頁時面板本來就會關
  }
  return { page, open };
}

// 準備第 i 步（切頁、打開或收回面板、等按鈕出現）。中途導覽被結束就停手，免得結束後又把東西打開
async function prepare(i) {
  const me = active;
  const alive = () => active === me;
  const { steps } = me;
  let { page, open } = needed(steps, i);
  // 目錄上的第一則召集；現在沒有召集就留在原本的頁面，用說明卡講完
  if (page?.includes('{callout}')) {
    me.callout ||= new URLSearchParams(document.querySelector('[data-callouts]:not([hidden]) a[href^="#/callout?"]')?.getAttribute('href').split('?')[1]).get('id');
    page = me.callout ? page.replace('{callout}', encodeURIComponent(me.callout)) : null;
  }
  // 剛切頁或剛打開東西時，按鈕要等一下才會出現；畫面沒變時就不用等那麼久（找不到多半是這個案件沒有那項功能）
  let changed = false;
  // 'report?id={case}' 這種要帶目前案件代號
  const target = page && `#/${page.replace('{case}', encodeURIComponent(me.app.current?.id || ''))}`;
  if (page && (pageNow() !== pageName(page) || (page.includes('?') && location.hash !== target))) {
    changed = true;
    me.navigating = true;
    location.hash = target;
    await sleep(50);
    me.navigating = false;
    if (!alive()) return false;
  }
  // 只收回導覽自己打開的路線工具列，不動使用者正在畫的路線
  if (open !== 'route' && me.openedRoute) {
    await ensureRoute(false);
    me.openedRoute = false;
  }
  if (open === 'route') {
    if (!routeOn()) await waitFor('#routeBtn');
    if (!alive()) return false;
    if (!routeOn()) {
      changed = true;
      me.openedRoute = true;
    }
    await ensureRoute(true);
  } else if (open === 'layers' || open === 'batch') {
    if (!document.querySelector(`.sheet ${open === 'layers' ? '#hsBox' : '#bText'}`)) await waitFor(open === 'layers' ? '#layersBtn' : '#batchBtn');
    if (!alive()) return false;
    if (!document.querySelector(`.sheet ${open === 'layers' ? '#hsBox' : '#bText'}`)) changed = true;
    await ensureSheet(open);
  } else if (document.querySelector('.sheet')) {
    closeSheet();
  }
  const sel = steps[i].el;
  const ok = sel ? !!(await waitFor(sel, changed ? 3000 : 500)) || !!steps[i].keep : true;
  return alive() && ok;
}

// 往 dir 方向找下一個畫面上找得到的步驟並顯示；找不到元素的步驟（例如沒有雲端案件時的握手開關）就跳過
async function go(i, dir) {
  const a = active;
  // 準備中（切頁、等面板）再按下一步／上一步就先不理，免得停在錯的步驟
  if (!a || a.busy) return;
  a.busy = true;
  try {
    while (i >= 0 && i < a.steps.length) {
      const ok = await prepare(i);
      if (active !== a) return;
      if (ok) return a.drv.drive(i);
      log.info('導覽', `「${a.tour.title}」第 ${i + 1} 步找不到畫面上的按鈕，已跳過`, a.steps[i].el);
      i += dir;
    }
    if (dir > 0 || i < 0) a.drv.destroy();
  } finally {
    a.busy = false;
  }
}

function cleanup(a) {
  for (const c of a.tour.cleanup || []) {
    if (c === 'cancelRoute' && a.openedRoute) ensureRoute(false);
    if (c === 'closeSheet' && document.querySelector('.sheet')) closeSheet();
  }
}

// fromLink：從教學網頁的連結一打開 App 就開始，要先等登入狀態讀到（最多約 8 秒）
export async function startTour(id, app, { fromLink = false } = {}) {
  const tour = tourById(id);
  if (!tour) return;
  const needsAuth = (tour.needs || []).some((n) => n !== 'case');
  if (fromLink && needsAuth) {
    for (let t = 0; t < 80 && !cloudSettled(); t++) await sleep(100);
  }
  if (routeOn()) return toast('正在畫路線，請先按「完成」或「取消」，再開始導覽。', 6000);
  const why = blockedReason(tour, context(app));
  if (why) return toast(why, 6000);
  if (active) active.drv.destroy();

  const steps = tour.steps.map((s, i, all) => ({
    ...s,
    text: i === all.length - 1 ? `${s.text}<p class="tour-more"><a href="guide.html#${tour.guide}">看完整圖文說明</a></p>` : s.text,
  }));
  const drv = driver({
    steps: steps.map((s) => ({
      element: s.keep ? () => [document.querySelector(s.el)].find(visible) : s.el || undefined,
      popover: { title: s.title, description: s.text, side: s.side },
    })),
    showProgress: true,
    progressText: '第 {{current}} 步，共 {{total}} 步',
    nextBtnText: '下一步',
    prevBtnText: '上一步',
    doneBtnText: '完成',
    closeBtnLabel: '結束導覽',
    popoverClass: 'tour-popover',
    showButtons: ['next', 'previous', 'close'],
    overlayClickBehavior: 'none',
    disableActiveInteraction: true, // 只標出來看，不讓手指誤按到框住的按鈕
    stagePadding: 6,
    stageRadius: 14,
    overlayOpacity: 0.6,
    smoothScroll: true,
    onNextClick: () => {
      const i = drv.getActiveIndex() ?? 0;
      if (i >= steps.length - 1) return drv.destroy();
      go(i + 1, 1);
    },
    onPrevClick: () => {
      const i = drv.getActiveIndex() ?? 0;
      if (i > 0) go(i - 1, -1);
    },
    onDestroyed: () => {
      const a = active;
      active = null;
      window.removeEventListener('hashchange', a?.onHash);
      if (a) cleanup(a);
    },
  });
  // 使用者自己切到別頁（按底部選單、返回鍵）就結束導覽
  const onHash = () => active && !active.navigating && drv.destroy();
  active = { drv, tour, steps, app, navigating: false, onHash, busy: false, openedRoute: false };
  window.addEventListener('hashchange', onHash);
  log.info('導覽', `開始「${tour.title}」`);
  await go(0, 1);
}

// 右上角「?」：導覽選單，照教學目錄分組，只列目前權限可以用的
export function openTourMenu(app) {
  const groups = menuGroups(context(app));
  const s = sheet(`
    <h2>帶我看怎麼用</h2>
    <p class="muted small">選一個功能，App 會把要按的按鈕框出來，一步一步說明。只是帶你看，<b>不會改到任何資料</b>。</p>
    ${groups.map((g) => `<h3 class="tour-group">${esc(g.group)}</h3>
      <div class="tour-list">${g.tours.map((t) => `<button type="button" class="tour-item" data-tour="${esc(t.id)}"><b>${esc(t.title)}</b><span class="small">${esc(t.desc)}</span></button>`).join('')}</div>`).join('')}
    <a class="btn" style="width:100%;margin-top:14px" href="guide.html">看完整圖文教學</a>`);
  s.querySelectorAll('[data-tour]').forEach((b) =>
    b.addEventListener('click', () => {
      closeSheet();
      startTour(b.dataset.tour, app);
    })
  );
}
