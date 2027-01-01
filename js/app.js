import * as log from './log.js'; // 最先載入，才能接到之後的程式錯誤
import { db, kv } from './db.js';
import { APP_VERSION } from './version.js';
import { normalizeCase, caseStatus } from './lib/caseSchema.js';
import * as summary from './views/summary.js';
import * as map from './views/map.js';
import * as gps from './views/gps.js';
import * as tasks from './views/tasks.js';
import * as cases from './views/cases.js';
import * as settings from './views/settings.js';
import * as edit from './views/editor.js';
import * as admin from './views/admin.js';
import * as casesettings from './views/casesettings.js';
import * as caseaccess from './views/caseaccess.js';
import * as caseHistory from './views/history.js';
import * as directory from './views/directory.js';
import * as report from './views/report.js';
import * as backup from './views/backup.js';
import * as people from './views/people.js';
import * as bind from './views/bind.js';
import * as insurance from './views/insurance.js';
import * as callout from './views/callout.js';
import * as signups from './views/signups.js';
import { staysWithoutCase } from './lib/calloutView.js';
import { noCaseWords } from './lib/statusWords.js';
import { refreshSave, drawUnsent } from './saveStatus.js';
import * as attendance from './views/attendance.js';
import * as linechat from './views/linechat.js';
import * as familyform from './views/familyform.js';
import { flushSignups, pendingSignups } from './insurance.js';
import { flushServed, pendingServed } from './servedOutbox.js';
import { startUpdateUi, mustUpdate, pageChanged } from './updateUi.js';
import * as cloud from './cloud.js';
import { HELD } from './config.js';
import { cloudReachable, prepareSwitch, startSwitch, switchFailed } from './projectSwitch.js';
import { gated, renderGate } from './gate.js';
import { startTour, openTourMenu } from './tour.js';
import { toast, confirmBox } from './ui.js';
import { holdUrls } from './photos.js';

const views = { summary, map, gps, tasks, cases, settings, edit, admin, case: casesettings, list: directory, report, backup, access: caseaccess, history: caseHistory, people: people.list, person: people.person, activity: people.activity, bind, insurance: insurance.mine, insured: insurance.list, callout: callout.detail, notice: callout.editor, signups, attendance, linechat, family: familyform };
const viewEl = document.getElementById('view');

const app = {
  cases: [],
  current: null,
  async reload() {
    this.cases = (await db.all('cases')).map(normalizeCase).sort((a, b) => (b.meta.reportDate || '').localeCompare(a.meta.reportDate || ''));
    const id = await kv.get('currentCase');
    this.current = this.cases.find((c) => c.id === id) || this.cases[0] || null;
    renderHeader();
    cloud.followCase(this.current?.id); // 選定的案件開始同步路線、航跡、握手範圍
  },
  async select(id) {
    await kv.set('currentCase', id);
    await this.reload();
  },
  go(tab) {
    location.hash = `#/${tab}`;
  },
};

let active = null;

function renderHeader() {
  const c = app.current;
  document.getElementById('caseName').textContent = c ? c.meta.name : '搜救資訊';
  const chip = document.getElementById('caseStatus');
  if (c) {
    const s = caseStatus(c);
    chip.textContent = s;
    chip.className = `chip ${s === '已尋獲' ? 'ok' : s === '搜索中' ? '' : 'muted'}`;
    chip.hidden = false;
  } else {
    chip.hidden = true;
  }
}

// 原地重畫時照片要重新讀才畫得出來，會消失一下：先沿用舊畫面的照片區塊，讀到新的再換。
// 只沿用同一個帳號、同一份資料的；摘要與任務頁還要是同一個案件，不能把別人的照片放到這個案件上
const PHOTO_BOXES = '[data-photo-for], #subjectPhotos, #scenePhotos, #routePhotos';
const boxKey = (b) => (b.dataset.photoFor ? `for:${b.dataset.photoFor}` : b.id);
const photoSource = () => ({ from: cloud.email() && `${cloud.email()}|${cloud.casesRoot()}`, id: app.current?.id });
// 每個照片區塊是用哪一份資料、哪個案件畫的。記在區塊上：任務頁要等讀完資料才換掉舊畫面，這時目前案件可能已經換了
const drawnFrom = new WeakMap();
const photoBoxes = () => [...viewEl.querySelectorAll(PHOTO_BOXES)];
const hasPhoto = (b) => !!b.querySelector('img, .sens-cover');
function takePhotos(src) {
  const same = (b) => {
    const was = drawnFrom.get(b);
    return !!src.from && was?.from === src.from && (!!b.dataset.photoFor || was.id === src.id);
  };
  return new Map(photoBoxes().filter((b) => same(b) && hasPhoto(b)).map((b) => [boxKey(b), b]));
}
const sansSrc = (box) => box.innerHTML.replace(/ src="[^"]*"/g, '');
// before：這次重畫之前就在畫面上的區塊，不是這次畫的
function putPhotos(photos, before, src) {
  for (const b of photoBoxes()) {
    if (before.has(b)) continue;
    if (!drawnFrom.has(b)) drawnFrom.set(b, src);
    const old = photos.get(boxKey(b));
    // 還沒放照片，或放的和舊的一樣（只差圖片網址）：用舊的，已經載入的圖不會閃
    if (old && old !== b && (!hasPhoto(b) || sansSrc(b) === sansSrc(old))) b.replaceWith(old);
  }
}

let routeSeq = 0;
let shownCase = null; // 目前畫面是哪個案件的
async function route({ keepScroll = false } = {}) {
  if (gated()) return; // 測試站的擋頁還在，確認是測試人員後才畫
  if (!keepScroll) pageChanged();
  if (mustUpdate()) return; // 版本太舊，更新後才畫
  const seq = ++routeSeq;
  const y = window.scrollY; // 要在清空畫面前記下，清空後高度變小會被歸零
  const tab = (location.hash.match(/^#\/(\w+)/) || [])[1];
  const name = views[tab] ? tab : 'summary';
  // 背景更新重畫同一頁時不先清空：有些頁面要等讀完資料才畫，先清空會閃一下空白（切換練習模式時會連閃好幾次）。
  // 舊內容留到新內容畫好時一次換掉，所以每一頁的 render 都要整個取代 el 的內容，不能只往後加
  const inPlace = keepScroll && active === views[name];
  if (inPlace) holdUrls(() => active.destroy?.());
  else active?.destroy?.();
  const src = photoSource();
  const photos = inPlace ? takePhotos(src) : new Map();
  if (!inPlace) {
    viewEl.innerHTML = '';
    viewEl.className = '';
  }
  // 同步頁從案件目錄進去，底部仍亮「案件」
  const tabName = name === 'cases' ? 'list' : name;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tabName));
  active = views[name];
  if (!inPlace) window.scrollTo(0, 0);
  shownCase = ['summary', 'map', 'tasks', 'case', 'gps'].includes(name) ? app.current?.id : null;
  if (!app.current && !['cases', 'gps', 'settings', 'edit', 'admin', 'list', 'report', 'backup', 'access', 'history', 'people', 'person', 'activity', 'bind', 'insurance', 'insured', 'callout', 'notice', 'signups', 'attendance', 'linechat', 'family'].includes(name)) {
    const w = noCaseWords({ tab: name, signedIn: !!cloud.state.user, canCreate: cloud.canCreate() });
    viewEl.innerHTML = `<div class="card empty" data-nocase><h1 style="font-size:1.2rem;color:var(--text)">${w.title}</h1><p style="margin:8px 0 16px">${w.text}</p><div class="btn-row">${w.links.map((l, i) => `<a class="btn ${i ? '' : 'primary'}" href="${l.href}">${l.label}</a>`).join('')}</div></div>`;
    return;
  }
  // 確定不在參與名單：不顯示案情，定位頁當作沒有選案件
  const locked = cloud.shutOut(app.current);
  if (locked && ['summary', 'map', 'tasks', 'case'].includes(name)) {
    active = null; // 沒有畫那一頁，換頁時不用收拾
    viewEl.className = '';
    viewEl.innerHTML = caseaccess.lockedHtml();
    return;
  }
  const before = new Set(photoBoxes());
  const done = active.render(viewEl, locked && name === 'gps' ? { ...app, current: null } : app);
  putPhotos(photos, before, src); // 馬上畫好的頁面；要等資料的頁面在下面再放一次
  await done;
  if (seq === routeSeq) putPhotos(photos, before, src);
  peopleNotice();
  if (keepScroll && seq === routeSeq) window.scrollTo(0, y); // 等待期間換頁或又重畫了，就不要動捲動位置
}

// 效期展延或快到期的提醒，放在首頁（摘要、案件目錄）最上面。重畫會清掉，所以每次畫好都放一次
function peopleNotice() {
  const seq = routeSeq;
  if (active !== summary && active !== directory) return;
  people.showHomeNotice(viewEl, () => seq === routeSeq).catch((e) => log.warn('人員', '讀取效期提醒失敗', e.code || e.message));
}

function updateNet() {
  const el = document.getElementById('netStatus');
  el.textContent = navigator.onLine ? '連線中' : '離線';
  el.classList.toggle('offline', !navigator.onLine);
}

document.getElementById('caseSwitch').addEventListener('click', () => app.go('list'));
document.getElementById('settingsBtn').addEventListener('click', () => app.go('settings'));
document.getElementById('helpBtn').addEventListener('click', () => openTourMenu(app));
window.addEventListener('hashchange', route);
window.addEventListener('online', () => {
  updateNet();
  log.info('網路', '已連線');
});
window.addEventListener('offline', () => {
  updateNet();
  log.info('網路', '已離線');
});
updateNet();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch((e) => log.error('離線功能', '背景程式註冊失敗，離線可能無法使用', e.message));
}

// 有網路時檢查是否有新版：平常在上方提示，版本太舊就請對方先更新。
// 放在讀資料之前：後面出錯、App 沒開完時，還是可以更新到修好的版本
startUpdateUi({ onBlock: clearView, onOpen: () => route().then(intro) });

// 版本有變（更新完成或第一次開啟）時記一筆
const lastVersion = await kv.get('lastVersion').catch(() => null);
if (lastVersion !== APP_VERSION) {
  log.info('更新', lastVersion ? `已更新到 ${APP_VERSION}` : `開始記錄（${APP_VERSION}）`, lastVersion ? `原本 ${lastVersion}` : '');
  kv.set('lastVersion', APP_VERSION).catch(() => {});
}

await app.reload();

// 雲端：登入狀態與資料變動時，重畫不會打斷操作的頁面（地圖、編輯中的頁面不重畫）
let currentTab = () => (location.hash.match(/^#\/(\w+)/) || [])[1] || 'summary';
const SAFE_RERENDER = ['summary', 'tasks', 'cases', 'list'];
// 背景更新時保持捲動位置，不要把正在看的人跳回頂端
const noCase = () => !!viewEl.querySelector('[data-nocase]'); // 「還沒有案件」的說明頁，登入或拿到案件後就要換掉
window.addEventListener('cloud-data', () => (SAFE_RERENDER.includes(currentTab()) || noCase()) && route({ keepScroll: true }));
// 正在看的案件因為不再參與而從手機移除：回目錄並說明，不要默默換成別的案件
window.addEventListener('case-dropped', async (e) => {
  if (e.detail !== shownCase) return;
  shownCase = null;
  await app.reload();
  app.go('list');
  toast('你已不在這個案件的參與名單，手機上的資料已移除', 7000);
});
// 換過雲端專案、還沒重新登入：上方一直提示（同步頁本身就有登入按鈕，不用再提示）
// 離線沿用舊專案（HELD）時，等真的連得上網路才提示切換
let cloudBarLater = false;
let canSwitch = false;
async function showCloudBar() {
  const relogin = (await kv.get('needRelogin').catch(() => false)) === true && cloud.state.authKnown && !cloud.state.user && currentTab() !== 'cases';
  const show = !cloudBarLater && (HELD ? canSwitch : relogin);
  document.getElementById('cloudText').textContent = HELD ? '雲端已更換，請切換後重新登入' : '雲端已更換，請先重新登入再編輯';
  document.getElementById('cloudGo').textContent = HELD ? '切換' : '去登入';
  document.getElementById('cloudBar').hidden = !show;
  document.body.classList.toggle('has-cloudbar', show);
}
window.addEventListener('hashchange', showCloudBar);
// 換到新雲端專案。還沒上傳的內容讀不出來時，先說清楚再讓使用者決定
async function switchCloud() {
  toast('準備切換中…', 15000);
  const r = await prepareSwitch();
  if (r === 'offline') return toast('現在連不上網路，請到訊號好的地方再切換', 5000);
  if (r === 'unread' && !(await confirmBox('手機上可能有還沒上傳的照片或握手範圍讀不出來，切換後會看不到，也不會自動補傳。建議先聯絡管理員。仍要切換？', { ok: '仍要切換' }))) return;
  await startSwitch();
}
window.addEventListener('switch-cloud', switchCloud); // 沿用舊專案時按「以 Google 登入」
document.getElementById('cloudGo').addEventListener('click', () => (HELD ? switchCloud() : app.go('cases')));
document.getElementById('cloudLater').addEventListener('click', () => {
  cloudBarLater = true;
  showCloudBar();
});
if (switchFailed) toast('切換沒有完成，先沿用原本的雲端，資料都還在。請確認手機還有空間，再按一次「切換」', 8000);
if (HELD) {
  const check = async () => {
    canSwitch = await cloudReachable();
    showCloudBar();
  };
  check();
  window.addEventListener('online', check);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
}
let introDone = false;
// 擋頁下面不留案件內容，也停掉地圖、定位
function clearView() {
  routeSeq++;
  active?.destroy?.();
  active = null;
  viewEl.innerHTML = '';
}
const updateGate = () => renderGate({ onOpen: () => route().then(intro), onClose: clearView });
window.addEventListener('online', updateGate);
window.addEventListener('offline', updateGate);
// 停在同步頁時斷線或連上，卡片上的說明要馬上跟著改
const redrawSync = () => currentTab() === 'cases' && route({ keepScroll: true });
window.addEventListener('online', redrawSync);
window.addEventListener('offline', redrawSync);
let lastCloud = '';
let lastRole = cloud.state.role;
let lastRights = '';
let lastLost = 0;
cloud.onChange((s) => {
  updateGate();
  showCloudBar();
  // 練習模式（學員、或隊員打開練習模式）：上方一直顯示「練習」
  document.getElementById('practiceChip').hidden = !(s.user && s.role && cloud.inPractice());
  const key = `${s.authKnown}|${s.user?.email}|${s.role}|${s.status}|${s.practice}|${cloud.loginMsg}|${s.restricted}|${s.personId}|${s.lost.length}`;
  if (key === lastCloud) return;
  lastCloud = key;
  gps.claimWaiting();
  refreshSave();
  const unsent = document.getElementById('unsent');
  if (unsent && app.current?.id === shownCase) drawUnsent(unsent, app.current, app);
  // 能看、能改的範圍變了，或有沒上傳的修改要提醒：案件目錄、摘要、任務頁跟著更新（角色確定後才算，免得剛開 App 多畫一次）
  const rights = s.role && s.restricted ? `${s.role}|${s.personId}` : '';
  const rightsChanged = rights !== lastRights || s.lost.length !== lastLost;
  lastRights = rights;
  lastLost = s.lost.length;
  // 管理員頁面在角色讀到之前會先顯示沒有權限，角色確定後重畫
  const roleChanged = s.role !== lastRole;
  lastRole = s.role;
  if (currentTab() === 'cases' || noCase() || (rightsChanged && SAFE_RERENDER.includes(currentTab())) || (roleChanged && ['report', 'admin', 'backup', 'settings', 'people', 'person', 'activity', 'insurance', 'insured', 'attendance'].includes(currentTab()))) route({ keepScroll: true });
  else if (roleChanged) peopleNotice();
});
// 還沒送達的報名和離線記的出勤：確認身分後、連上網路、回到 App 時各試一次。
// 訊號弱時手機不一定會通知「連上了」，所以還有待送的就每隔一段時間再試，間隔從 30 秒拉長到 5 分鐘
let signupTimer = null;
let signupWait = 0;
async function sendSignups() {
  clearTimeout(signupTimer);
  signupTimer = null;
  await flushSignups().catch((e) => log.warn('報名', '補送報名時發生問題', e.code || e.name));
  await flushServed().catch((e) => log.warn('出勤', '補送出勤時發生問題', e.code || e.name));
  await retrySignups();
}
async function retrySignups() {
  if (signupTimer) return;
  const waiting = [...(await pendingSignups().catch(() => [])).filter((x) => !x.error), ...(await pendingServed().catch(() => [])).filter((x) => !x.clash)];
  if (!waiting.length) return void (signupWait = 0);
  if (signupTimer || document.visibilityState !== 'visible') return;
  signupWait = Math.min(signupWait * 2 || 30, 300);
  signupTimer = setTimeout(sendSignups, signupWait * 1000);
}
window.addEventListener('signup-outbox', retrySignups);
window.addEventListener('served-outbox', retrySignups);
let signupsFor = null;
cloud.onChange((s) => {
  const who = s.role ? s.user?.email : null;
  if (who && who !== signupsFor) sendSignups();
  signupsFor = who;
});
window.addEventListener('online', sendSignups);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sendSignups());
updateGate();
cloud.start(app);

// 診斷：從主畫面開啟時，畫面比螢幕矮很多（iOS 下方出現空白）就記一筆，方便之後找原因
{
  const seen = new Set();
  const check = () => {
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const portrait = matchMedia('(orientation: portrait)').matches;
    const gap = Math.round(screen.height - window.innerHeight);
    // 狀態列樣式是 default 時，畫面本來就從狀態列下面開始，扣掉狀態列（最高約 62px）再判斷
    const barStyle = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.content;
    const allowance = barStyle === 'default' ? 70 : 0;
    if (!standalone || !portrait || gap - allowance < 20 || seen.has(gap)) return;
    seen.add(gap);
    const vv = window.visualViewport;
    log.warn('畫面', `畫面比螢幕矮 ${gap}px`, `screen ${screen.width}x${screen.height}・inner ${window.innerWidth}x${window.innerHeight}・visual ${Math.round(vv?.width || 0)}x${Math.round(vv?.height || 0)} offsetTop ${Math.round(vv?.offsetTop || 0)}・scrollY ${Math.round(window.scrollY)}・${location.hash}`);
  };
  let t;
  const later = () => {
    clearTimeout(t);
    t = setTimeout(check, 800);
  };
  window.visualViewport?.addEventListener('resize', later);
  window.addEventListener('resize', later);
  window.addEventListener('hashchange', later);
  later();
}

if (!app.current && !staysWithoutCase(location.hash)) app.go(app.cases.length ? 'list' : 'cases');
else await route();

// 從教學網頁的「在 App 裡帶我看一次」進來（./?tour=route#/map）：開始那段導覽，並把參數從網址拿掉
// 測試站的擋頁還在、或版本太舊被擋住時先不開，等確認是測試人員、進了 App 再開
async function intro() {
  if (introDone || gated() || mustUpdate()) return;
  introDone = true;
  const tourParam = new URLSearchParams(location.search).get('tour');
  if (tourParam) {
    history.replaceState(null, '', location.pathname + location.hash);
    startTour(tourParam, app, { fromLink: true });
  } else if (!(await kv.get('tourHint').catch(() => true))) {
    // 第一次打開：只提示一次右上角 ? 可以看導覽
    kv.set('tourHint', 1).catch(() => {});
    setTimeout(() => toast('第一次用嗎？按右上角的 ? ，App 會帶你看每個功能怎麼用', 7000, { top: true }), 1200);
  }
}
await intro();
