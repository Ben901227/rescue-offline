// 雲端同步（Firebase）。
//   登入：Google 帳號，只要求 email；登入狀態存在手機，離線也維持。
//   權限：Firestore 規則 + members 名單（見 firestore.rules）。
//   資料：cases/{id}（案件）、cases/{id}/routes/{id}（路線）、cases/{id}/photos/{id}（照片）、
//         cases/{id}/photoFull/{id}（新格式照片的原圖，見 js/lib/photoStore.js）、
//         cases/{id}/tracks/{id}（匯入的 GPX/KML 航跡）、
//         logs/{帳號_手機代號}（使用記錄的清單資訊）、logTexts/{帳號_手機代號}（使用記錄全文）、members/{email}（成員名單）。
//   練習資料：trainingCases/{id}，底下結構和 cases 一樣。學員（role 'trainee'）只能用這份；
//         隊員和管理員打開「練習模式」時也改用這份。用哪一份看 casesRoot()。
//   畫面仍讀本機 IndexedDB 的 cases：雲端有變動時，這裡把案件（含路線）同步寫回本機。
//   離線時的寫入由 Firestore 自動排隊，上線後送出。

import { GOOGLE_CLIENT_ID, FIREBASE, HELD, OWNER_EMAIL, TESTERS_ONLY } from './config.js';
import { isTester } from './lib/site.js';
import { db as local, kv } from './db.js';
import { esc, toast, conflictBox } from './ui.js';
import { validateCase } from './lib/caseSchema.js';
import { encode, decode } from './lib/fsCodec.js';
import { hasPhoneEdits } from './lib/carry.js';
import { keepHidden } from './lib/trackTags.js';
import { listCarry, getCarry, dropCarry, withCarried, remember, STASH } from './carry.js';
import { dropOldCache } from './projectSwitch.js';
import { slimTracks, pointCount } from './lib/gpx.js';
import { planImport, writeEach, MAX_BATCH } from './lib/memberImport.js';
import { pickName } from './lib/people.js';
import { planRoutes } from './lib/route.js';
import { planSave, applyChanges, baseOf, fieldLabels } from './lib/caseDiff.js';
import { isLiveCase, nextLoaded, mirrorRoutes, copyRoutes, phoneCopySync, freshenRoutes, ALL_LOADED } from './lib/liveCase.js';
import { sendLog, TEXT_MAX } from './lib/logUpload.js';
import { APP_VERSION, APP_CHANNEL } from './version.js';
import * as log from './log.js';
import { openLog } from './lib/adminLists.js';
import {
  initializeApp, initializeAuth, indexedDBLocalPersistence, GoogleAuthProvider, signInWithCredential, onAuthStateChanged, signOut as fbSignOut,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED,
  doc, collection, getDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteField, FieldPath, deleteDoc, onSnapshot, serverTimestamp, query, orderBy,
  terminate, clearIndexedDbPersistence, Bytes,
  writeBatch, limit, startAfter, where,
} from '../vendor/firebase/firebase.js';

const fbApp = initializeApp(FIREBASE);
export const auth = initializeAuth(fbApp, { persistence: indexedDBLocalPersistence });
export const fs = initializeFirestore(fbApp, {
  // 照片也存在 Firestore，離線快取不設上限，避免舊照片被清掉
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_UNLIMITED }),
});

// ---------- 狀態 ----------
// authKnown：已經讀到這支手機的登入狀態；tester：測試站才用，null 是還沒確認
export const state = { user: null, role: null, status: 'signed-out', error: null, practice: false, authKnown: false, tester: null };
// 測試站自動登出的原因，顯示在擋頁（js/gate.js）
export let gateMsg = '';
const listeners = new Set();
export function onChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const emit = () => listeners.forEach((fn) => fn(state));
const setState = (patch) => {
  Object.assign(state, patch);
  emit();
};
export const email = () => state.user?.email?.toLowerCase() || null;
export const isAdmin = () => state.role === 'admin';
// 幹部以上：匯出、備份與還原、刪除別人的照片／航跡／握手範圍。名單、刪除案件、使用記錄只有管理員
export const isStaff = () => isAdmin() || state.role === 'staff';
// 自己的名字（存在上傳的照片上，給別人看）：名單上的名字 > Google 名字
let myMember = null;
export const myName = () => pickName(myMember, state.user?.displayName);
// 保險承辦人：管理員在名單上標記（之後的保險資料用）；學員不算
export const isInsurer = () => !!state.role && !isTrainee() && (email() === OWNER_EMAIL || myMember?.insurer === true);
export const isTrainee = () => state.role === 'trainee';
// 現在讀寫哪一份案件：學員一定是練習資料；隊員、管理員在這支手機打開練習模式時也是
export const PRACTICE_ROOT = 'trainingCases';
// 角色還沒讀到（剛開 App、離線）時，沿用上次鏡像的那一份，避免照片、航跡等寫到另一份
let knownRoot = null;
export const casesRoot = () => (state.role ? (isTrainee() || state.practice ? PRACTICE_ROOT : 'cases') : knownRoot || (state.practice ? PRACTICE_ROOT : 'cases'));
export const inPractice = () => casesRoot() === PRACTICE_ROOT;

// ---------- Google 登入（整頁跳到 Google → 帶 token 回來 → Firebase 登入） ----------
// 不用彈出視窗：Android 從主畫面開啟時，彈出視窗會變成另一個瀏覽器分頁，
// token 傳不回 App，只看到空白的 Google 頁面（OPPO、三星等手機都會）。
// 跳轉網址必須加在 Google Cloud OAuth 用戶端的「已授權的重新導向 URI」。
const OAUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const PENDING_KEY = 'loginPending'; // localStorage：{ state, back, at }
const standalone = () => matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
const loginEnv = () => `${log.deviceName()}・${standalone() ? '主畫面' : '瀏覽器'}`;
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

const readPending = () => {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
  } catch {
    return null;
  }
};
const clearPending = () => {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* 存不了就算了 */
  }
};

// 這次開啟是不是從 Google 登入頁跳回來的。模組載入時就處理，避免 token 留在網址上、
// 也避免路由把 #access_token=… 當成頁面。
export let loginMsg = '';
// 擋頁上的登入按鈕名稱不同，提示要跟畫面一致
const LOGIN_BTN = TESTERS_ONLY ? '測試人員登入' : '以 Google 登入';
const redirectResult = (() => {
  const h = location.hash.slice(1);
  if (!/(^|&)(access_token|error)=/.test(h)) return null;
  const p = new URLSearchParams(h);
  const pending = readPending();
  clearPending();
  history.replaceState(null, '', location.pathname + location.search + (pending?.back || '#/cases'));
  if (!pending || p.get('state') !== pending.state) return { error: `登入資料不符，請再按一次「${LOGIN_BTN}」` };
  if (p.get('error')) return { error: p.get('error') === 'access_denied' ? '已取消登入' : `Google 登入失敗：${p.get('error')}` };
  return { token: p.get('access_token'), took: Date.now() - pending.at };
})();

async function finishRedirect() {
  if (!redirectResult) {
    // 按了登入卻沒帶結果回來（在 Google 頁按返回、或卡住後重開 App）
    const pending = readPending();
    if (pending) {
      clearPending();
      log.warn('登入', '登入沒有完成（沒有從 Google 回到 App）', `${Math.round((Date.now() - pending.at) / 1000)} 秒前按登入・${loginEnv()}`);
    }
    return;
  }
  if (redirectResult.error) {
    loginMsg = redirectResult.error;
    log.warn('登入', '登入失敗', `${redirectResult.error}・${loginEnv()}`);
    emit();
    return;
  }
  try {
    const cred = await signInWithCredential(auth, GoogleAuthProvider.credential(null, redirectResult.token));
    log.info('登入', '已登入', `${cred.user.email}・${Math.round(redirectResult.took / 1000)} 秒・${loginEnv()}`);
    kv.set('cloudLast', { email: cred.user.email, at: new Date().toISOString() }).catch(() => {});
  } catch (e) {
    loginMsg = `登入失敗：${e.message}`;
    log.warn('登入', '登入失敗（Firebase）', `${e.code || ''} ${e.message}・${loginEnv()}`);
    emit();
  }
}

// 整頁跳到 Google 登入。成功的話頁面會離開，之後由 finishRedirect 接手。
export async function signIn() {
  if (!navigator.onLine) throw new Error('需要網路才能登入');
  if (HELD) return window.dispatchEvent(new Event('switch-cloud')); // 還在沿用舊專案：先切換（app.js），再登入
  const stateTok = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ state: stateTok, back: location.hash || '#/cases', at: Date.now() }));
  } catch {
    throw new Error('手機無法暫存登入資料（可能是無痕模式），請用一般模式開啟');
  }
  const url = `${OAUTH_URL}?${new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(),
    response_type: 'token',
    scope: 'openid email profile',
    include_granted_scopes: 'false', // 不要把以前（Drive 版）授權過的雲端硬碟權限一起帶進來
    state: stateTok,
    // 測試站常要換帳號；換專案後第一次登入選錯帳號要能重選
    ...(TESTERS_ONLY || (await kv.get('needRelogin')) ? { prompt: 'select_account' } : {}),
  })}`;
  await log.info('登入', '前往 Google 登入頁', loginEnv()); // 先寫完再離開頁面
  loginMsg = '';
  location.assign(url);
}

export async function signOut({ wipe = true, reason = '已登出' } = {}) {
  window.dispatchEvent(new Event('cloud-signout'));
  await kv.del('cloudLast').catch(() => {});
  stopListeners();
  await fbSignOut(auth).catch(() => {});
  if (wipe) await wipeCloudData(reason);
  setState({ user: null, role: null, status: 'signed-out', tester: null });
}

// ---------- 本機鏡像 ----------
let app = null; // App 狀態（app.js 傳入），雲端資料變動時重新載入
// caseId -> { data, routes: Map（伺服器還沒確認過是 null）, seen: 只在手機快取讀到的路線, routesOk, tracksOk, handshakesOk, routesLive: 現在的內容是伺服器確認過的（斷線就不是） }
const caseCache = new Map();
let caseUnsub = null;
const routeUnsubs = new Map();
const trackUnsubs = new Map();
let memberUnsub = null;
let listenRoot = null; // 目前在聽哪一份案件（cases 或 trainingCases）
let refreshTimer = null;

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(async () => {
    await app?.reload();
    window.dispatchEvent(new CustomEvent('cloud-data'));
  }, 300);
}

// root：這筆資料是從哪一份來的。已經切到另一份的話就不寫，避免正式與練習資料混進鏡像
async function writeMirror(caseId, root) {
  if (root !== listenRoot) return;
  const entry = caseCache.get(caseId);
  if (!entry?.data) return;
  const wrote = await local.update('cases', caseId, (cur) => {
    if (root !== listenRoot || caseCache.get(caseId) !== entry) return; // 等待期間切到另一份，或案件被刪了
    if (HELD && cur?._localEdit) return; // 沿用舊專案時改的內容只在手機，不要被舊雲端蓋掉
    // 沒監聽、或還沒讀到（弱訊號時可能中斷）的路線沿用手機上的，不要變成空的
    const loaded = nextLoaded(cur, entry, { trust: !stash.has(caseId) });
    return { ...entry.data, routes: mirrorRoutes(cur, entry), _sync: { source: 'cloud', root, updatedAt: entry.data.updatedAt || null, stamp: Date.now(), loaded } };
  });
  if (wrote) scheduleRefresh();
}

// 航跡、握手範圍第一次向伺服器完整讀過：記下來，畫面才分得出「還沒下載」和「真的沒有」
async function markLoaded(caseId, root, part) {
  const entry = caseCache.get(caseId);
  if (!entry || entry[`${part}Ok`]) return;
  entry[`${part}Ok`] = true;
  if (!(await local.get('cases', caseId))?._sync?.loaded?.[part]) await writeMirror(caseId, root);
}

const HIDDEN = 'hidden:tracks'; // kv：移除前就隱藏的雲端航跡
// 移除本機所有從雲端來的案件（只動 IndexedDB 鏡像，不動 Firestore 快取）。回傳刪了幾個。
// keepLocal：切換練習模式用。自己在地圖上打的點、還沒分享的航跡留著，切回來還在
async function clearMirror({ keepLocal = false } = {}) {
  let n = 0;
  for (const c of await local.all('cases')) {
    if (c._sync?.source !== 'cloud') continue;
    if (keepLocal) {
      const shared = (await local.byCase('tracks', c.id)).filter((t) => t.cloudId);
      if (shared.length) await kv.set(HIDDEN, keepHidden(await kv.get(HIDDEN), shared));
      await Promise.all([local.delete('cases', c.id), ...shared.map((t) => local.delete('tracks', t.id))]);
    } else {
      await Promise.all([local.delete('cases', c.id), local.deleteByCase('tracks', c.id), local.deleteByCase('points', c.id)]);
    }
    n++;
  }
  caseCache.clear();
  return n;
}

// 移除本機所有雲端案件，並清掉 Firestore 離線快取（被移出名單或登出時）
async function wipeCloudData(reason) {
  await clearMirror();
  for (const k of await local.keys('kv')) if (/^(stash|carry|hidden):/.test(k)) await kv.del(k);
  stash.clear();
  try {
    await terminate(fs);
    await clearIndexedDbPersistence(fs);
  } catch {
    /* 下次重新開啟 App 時會清 */
  }
  log.info('同步', `已清除手機上的雲端資料（${reason}）`);
  await app?.reload();
  window.dispatchEvent(new CustomEvent('cloud-data'));
}

function stopCaseListeners() {
  caseUnsub?.();
  caseUnsub = null;
  listenRoot = null;
  casesOk = false;
  routeUnsubs.forEach((u) => u());
  routeUnsubs.clear();
  trackUnsubs.forEach((u) => u());
  trackUnsubs.clear();
  caseCache.clear(); // 停止監聽後就不會再更新，下次不能拿來蓋掉本機
}

function stopListeners() {
  stopCaseListeners();
  memberUnsub?.();
  memberUnsub = null;
  myMember = null;
}

// 依角色與練習模式決定要聽哪一份案件；換了就先清掉手機上另一份的鏡像，避免正式與練習資料混在一起。
// 本機鏡像屬於哪一份記在 kv 'mirrorRoot'（沒記過的是舊版，都是正式案件）。
// 隊員被改成學員時，手機的 Firestore 離線快取裡還有正式資料：整份清掉並重新載入。
let switching = Promise.resolve();
const switchRoot = () => (switching = switching.then(doSwitchRoot).catch((e) => log.warn('同步', '切換案件資料失敗', e.message)));
async function doSwitchRoot() {
  if (!state.user || !state.role) return;
  const root = casesRoot();
  if (root === listenRoot && caseUnsub) return;
  const me = email();
  if (isTrainee() && (await hasUnchecked())) return keepAndSignOut(`${me} 是學員帳號，手機上的正式案件還沒和新雲端核對，已登出，資料都還在。請改用隊員帳號登入，或請管理員確認角色`);
  stopCaseListeners();
  await stashPhone();
  const prev = (await kv.get('mirrorRoot')) || 'cases';
  if (prev !== root) {
    await kv.set('mirrorRoot', root);
    knownRoot = root;
    if (isTrainee() && prev === 'cases') {
      if ((await clearMirror()) > 0) {
        await wipeCloudData('改為學員帳號');
        location.reload();
        return;
      }
    } else {
      await clearMirror({ keepLocal: true });
      log.info('同步', root === PRACTICE_ROOT ? '改用練習資料' : '改回正式案件');
    }
    scheduleRefresh();
  }
  // 等待期間可能已登出、換帳號或被取消資格
  if (!state.role || email() !== me || casesRoot() !== root) return;
  listenRoot = root;
  setState({ status: 'connecting' });
  startCaseListener(root);
}

// 隊員、管理員在這支手機切換練習模式（學員固定是練習資料，不能關）
export async function setPractice(on) {
  if (isTrainee()) return;
  if (HELD || (on && (await notChecked()))) throw new Error(HELD ? '雲端已更換，請先切換並重新登入' : '還在核對手機上的案件，同步完成後再切換練習模式');
  await kv.set('practice', !!on);
  setState({ practice: !!on });
  await switchRoot();
}

// 路線、航跡、握手範圍只對近期案件和目前選定的案件即時同步（js/lib/liveCase.js）。開始後到登出或切換練習模式前不停止。
// 換雲端後還沒核對的案件也要聽：核對要等路線和航跡都向伺服器讀過
const wantsLive = (id, data) => stash.has(id) || isLiveCase({ ...data, id }, { currentId: app?.current?.id });
function listenCase(id) {
  listenRoutes(id);
  listenTracks(id);
}

// 選定案件時呼叫（app.js）。已經在聽、或雲端還沒讀到這個案件就不做事
export function followCase(id) {
  if (id && listenRoot && caseCache.get(id)?.data) listenCase(id);
}

// 匯出前用：開始同步這個案件，等到路線是伺服器現在的內容。等不到（離線、訊號差）回傳 false
export async function freshRoutes(id, ms = 10000) {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    if (!state.user || !navigator.onLine) return false;
    followCase(id);
    const entry = caseCache.get(id);
    if (entry?.routesOk && entry.routesLive) return true;
    if (Date.now() > end) return false;
  }
}

function listenRoutes(caseId) {
  if (routeUnsubs.has(caseId)) return;
  const root = listenRoot;
  const unsub = onSnapshot(
    collection(fs, root, caseId, 'routes'),
    { includeMetadataChanges: true }, // 要知道伺服器確認過了沒
    async (snap) => {
      const entry = caseCache.get(caseId);
      if (!entry || root !== listenRoot) return;
      const cached = snap.metadata.fromCache;
      if (cached) entry.routesLive = false;
      if (cached && !entry.routes) {
        // 快取可能不完整（例如只有剛在離線時畫的那一條）：先疊在手機原有的上面，等伺服器確認才取代
        if (stash.has(caseId) || !snap.docChanges().length) return;
        entry.seen ||= new Map();
        for (const ch of snap.docChanges()) entry.seen.set(ch.doc.id, ch.type === 'removed' ? null : { ...decode(ch.doc.data()), id: ch.doc.id });
        return writeMirror(caseId, root);
      }
      if (!entry.routes || snap.docChanges().length) {
        entry.routes = new Map(snap.docs.map((d) => [d.id, { ...decode(d.data()), id: d.id }]));
        await writeMirror(caseId, root);
      }
      if (!cached) entry.routesOk = entry.routesLive = true; // 手機上的也寫好了才算
      reconcile(caseId, root);
    },
    (err) => log.warn('同步', '路線同步失敗', err.message)
  );
  // 握手範圍：地圖頁自己讀，這裡只負責在背景同步到離線快取（沒開過地圖也能離線看）
  const hsUnsub = onSnapshot(
    collection(fs, root, caseId, 'handshakes'),
    { includeMetadataChanges: true },
    (snap) => {
      if (root === listenRoot && !snap.metadata.fromCache) markLoaded(caseId, root, 'handshakes');
    },
    (err) => log.warn('同步', '握手範圍同步失敗', err.message)
  );
  routeUnsubs.set(caseId, () => {
    unsub();
    hsUnsub();
  });
}

// 航跡：雲端的每一份寫進本機 tracks（id 用雲端文件 id），只在這支手機的那些不動；
// 「隱藏」是各手機自己的顯示設定，同步時保留
function listenTracks(caseId) {
  if (trackUnsubs.has(caseId)) return;
  const root = listenRoot;
  let dirty = true; // 有變動、但還沒經伺服器確認
  const unsub = onSnapshot(
    collection(fs, root, caseId, 'tracks'),
    { includeMetadataChanges: true },
    async (snap) => {
      if (root !== listenRoot) return;
      const cached = snap.metadata.fromCache;
      if (snap.docChanges().length) dirty = true;
      if (!dirty) return;
      dirty = cached;
      const prev = new Map((await local.byCase('tracks', caseId)).filter((t) => t.cloudId).map((t) => [t.cloudId, t]));
      const wasHidden = new Set((await kv.get(HIDDEN)) || []);
      // 還沒送到新雲端的顏色、隊伍、日期修改與刪除先疊上去，不要變回舊的
      const docs = await withCarried(root, caseId, 'tracks', snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      for (const t of docs) {
        await local.put('tracks', { ...decode(t), cloudId: t.id, caseId, hidden: prev.has(t.id) ? !!prev.get(t.id).hidden : wasHidden.has(t.id) });
        prev.delete(t.id);
      }
      // 伺服器確認沒有的才移除；換專案後第一次核對時改成只在這支手機
      // 沿用舊專案時一律不刪：可能是還沒送出、被舊專案拒絕的，切換後再核對
      if (!cached && !HELD) for (const t of prev.values()) await (stash.has(caseId) ? keepTrack(t) : local.delete('tracks', t.id));
      window.dispatchEvent(new CustomEvent('tracks-data', { detail: caseId }));
      if (!cached) await markLoaded(caseId, root, 'tracks');
      reconcile(caseId, root);
    },
    (err) => log.warn('同步', '航跡同步失敗', err.message)
  );
  trackUnsubs.set(caseId, unsub);
}

// ---------- 換雲端專案後第一次同步：核對手機上的案件 ----------
// 登入後、開始同步前，先把手機上的正式案件各存一份（kv 'stash:<id>'）。之後逐案比對：
//   新雲端沒有這個案件 → 改成「只在這支手機」，不刪
//   手機上有新雲端沒有的修改 → 手機的版本另存成一個案件
//   新雲端沒有的航跡 → 改成只在這支手機
// 核對完才刪那一份。中途斷線或關掉 App，下次接著做。
const stash = new Set(); // 還沒核對的案件 ID
let casesOk = false; // 伺服器確認過案件清單
const notChecked = async () => !!(await kv.get('checkMirror')) || (await local.keys('kv')).some((k) => String(k).startsWith(STASH));

// 換專案還沒核對完。只有未登入時改過、等著核對的案件不算：被移出名單、改成學員時照樣要清掉
const switchPending = async () => (await notChecked()) && !!((await kv.get('checkMirror')) || (await kv.get('staleCloudCache')));

// 手機上還有沒核對過的正式案件（登入到學員帳號時不能清）
async function hasUnchecked() {
  if (!(await switchPending())) return false;
  const formal = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases'; // 練習資料、只在這支手機的案件不會被清，不用擋
  if ((await local.all('cases')).some(formal)) return true;
  for (const k of await local.keys('kv')) if (String(k).startsWith(STASH) && formal(await kv.get(k))) return true;
  return false;
}

// 登出但留著手機資料，並在登入頁說明原因
async function keepAndSignOut(msg) {
  log.warn('同步', '還沒核對完，登出並保留手機資料', email());
  await signOut({ wipe: false });
  await kv.set('needRelogin', true);
  loginMsg = msg;
  emit();
}

async function stashPhone() {
  if (HELD) return;
  const first = (await kv.get('checkMirror')) === true;
  const pending = await notChecked();
  for (const c of await local.all('cases')) {
    if ((c._sync?.root || 'cases') !== 'cases') {
      // 練習案件不核對，但舊專案下載過的不算新專案的
      if (first && c._sync.loaded) await local.put('cases', { ...c, _sync: { ...c._sync, loaded: {} } });
      continue;
    }
    // 存過之後、核對完成前又在未登入時改的，也要換成最新的。
    // 平常也一樣：未登入時改過的雲端案件（例如畫了路線）登入後要核對，不同就另存一份，不要直接被雲端蓋掉
    if (first || (c._localEdit && (pending || c._sync?.source === 'cloud'))) await restash(c);
  }
  if (first) await kv.set('checkMirror', 'stashed');
  stash.clear();
  for (const k of await local.keys('kv')) if (String(k).startsWith(STASH)) stash.add(k.slice(STASH.length));
}

async function keepTrack(t) {
  const { cloudId, ...rest } = t;
  await local.put('tracks', rest);
}

const phoneOnly = ({ _sync, _localEdit, _base, _pendingUpload, ...rest }) => rest;

// 換掉備份前：手機上的那份如果已經被雲端的內容重寫過（stamp 不同），備份裡原本的手機修改要先另存，不要被取代。
// stamp 相同代表是在備份那份上繼續改的，新的已經包含舊的
async function keepOld(old, c) {
  if (old && old._sync?.stamp !== c?._sync?.stamp && hasPhoneEdits(old, c)) await saveCopy(old);
}
async function restash(c) {
  await keepOld(await kv.get(STASH + c.id), c);
  await kv.set(STASH + c.id, c);
}

// 手機的版本另存成一個只在這支手機的案件
async function saveCopy(phone) {
  const { id } = phone;
  const name = phone.meta?.name || id;
  let copyId = `${id}-phone`;
  if (await local.get('cases', copyId)) copyId += `-${Date.now().toString(36)}`;
  await local.put('cases', { ...phoneOnly(phone), routes: copyRoutes(phone, caseCache.get(id)?.routes), ...(caseCache.get(id)?.routes ? {} : phoneCopySync({ _sync: { loaded: { routes: phone._sync?.loaded?.routes } } })), id: copyId, meta: { ...phone.meta, name: `${name}（手機上的版本）` } });
  log.warn('同步', '手機上有新雲端沒有的修改，另存一份', id);
  toast(`「${name}」在手機上的修改和雲端不同，已另存成「${name}（手機上的版本）」`, 8000);
  scheduleRefresh();
}

async function release(id) {
  const kept = await kv.get(STASH + id);
  const cur = await local.get('cases', id);
  // 備份之後又改過的話，用比較新的那份
  const c = cur && (cur._localEdit || String(cur.updatedAt || '') > String(kept?.updatedAt || '')) ? cur : kept;
  if (c === cur) await keepOld(kept, cur);
  if (c?._sync || c?._localEdit) {
    await local.put('cases', { ...phoneOnly(c), ...phoneCopySync(c) });
    log.warn('同步', '新的雲端沒有這個案件，改為只在這支手機', id);
    scheduleRefresh();
  }
  for (const t of await local.byCase('tracks', id)) if (t.cloudId) await keepTrack(t);
  await unstash(id);
}

async function unstash(id) {
  await kv.del(STASH + id);
  stash.delete(id);
  await finishCheck();
}

async function finishCheck() {
  if (stash.size || (await kv.get('checkMirror'))) return;
  dropOldCache().catch((e) => log.warn('同步', '清除舊雲端的離線快取失敗', e.message)); // 背景做，不等
}

// 每次收到伺服器確認過的案件清單時呼叫
async function checkPhone(root, ids) {
  if (root !== listenRoot || HELD) return;
  const first = !casesOk;
  casesOk = true;
  if (root === 'cases') {
    for (const id of [...stash]) if (!ids.has(id)) await release(id);
  }
  if (await notChecked()) {
    if (root !== 'cases' && !isTrainee()) return; // 隊員還在練習模式：正式案件的備份留著，關掉練習模式後再核對
    if (root !== 'cases') {
      // 學員：練習資料不用保留，只收掉新雲端沒有的；只在這支手機的案件本來就不動，備份可以刪
      for (const id of [...stash]) await kv.del(STASH + id);
      stash.clear();
      for (const c of await local.all('cases')) if (c._sync?.root === root && !ids.has(c.id)) await local.delete('cases', c.id);
      scheduleRefresh();
    }
    await kv.del('checkMirror');
  }
  for (const id of [...stash]) {
    followCase(id);
    await reconcile(id, root);
  }
  if (first) await finishCheck();
  flushCarry(); // 每次都試：上次可能剛好斷線沒送成
}

const checking = new Set();
async function reconcile(id, root) {
  const entry = caseCache.get(id);
  if (root !== 'cases' || root !== listenRoot || !casesOk || !entry?.routesOk || !entry.tracksOk || !stash.has(id) || checking.has(id)) return;
  checking.add(id);
  try {
    const phone = await kv.get(STASH + id);
    const unsure = !!(await kv.get('keepOldCache'));
    if (phone && hasPhoneEdits(phone, { ...entry.data, routes: [...entry.routes.values()] }, { unsure })) await saveCopy(phone);
    await unstash(id);
  } catch (e) {
    log.warn('同步', '核對手機上的案件失敗', e.message);
  } finally {
    checking.delete(id);
  }
}

// 補傳換專案前還沒上傳的照片、握手範圍與航跡修改。成功才刪手機上的那份
let flushing = null;
let flushAgain = false;
export function flushCarry() {
  if (HELD || !casesOk || !listenRoot) return;
  if (flushing) return void (flushAgain = true);
  flushing = sendCarried(listenRoot)
    .catch((e) => log.warn('同步', '補傳照片或握手範圍失敗', e.message))
    .then(() => {
      flushing = null;
      if (!flushAgain) return;
      flushAgain = false;
      flushCarry();
    });
}

const refused = new Set(); // 被拒絕的這次開 App 不再試（照片重傳很耗流量）；內容改過或換帳號才再試

const toBytes = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v instanceof Uint8Array ? Bytes.fromUint8Array(v) : v]));

async function sendCarried(root) {
  let sent = 0;
  for (const path of await listCarry()) {
    const [r, caseId, sub, id] = path.split('/');
    if (r !== root || !caseCache.has(caseId) || root !== listenRoot) continue;
    const item = await getCarry(path);
    if (!item) continue;
    const { data, merge, remove, patch, v } = item;
    const key = `${email()} ${path} ${v}`;
    if (refused.has(key)) continue;
    const ref = doc(fs, r, caseId, sub, id);
    try {
      const has = (await getDoc(ref)).exists();
      if (remove) {
        if (has) await deleteDoc(ref);
      } else if (!has && !merge) {
        await setDoc(ref, toBytes(data));
        sent++;
      } else if (has && (merge || patch)) {
        await setDoc(ref, toBytes(merge ? data : patch), { merge: true }); // 新雲端已經有整份：只補後來改的欄位
        sent++;
      }
      // 其餘不用送：整份新雲端已經有，或只是修改但新雲端沒有原件
      if (!(await dropCarry(path, v))) flushAgain = true; // 送的期間又改過，再送一次
    } catch (e) {
      if (e.code === 'permission-denied') refused.add(key);
      if (remove && e.code === 'permission-denied') await dropCarry(path, v); // 沒有權限刪，再試也一樣
      log.warn('同步', '照片、握手範圍或航跡修改補傳失敗', `${path}・${e.message}`);
    }
  }
  if (sent) log.info('同步', `已補傳 ${sent} 筆照片、握手範圍或航跡修改`);
}

function startCaseListener(root) {
  caseUnsub = onSnapshot(
    collection(fs, root),
    // 也要收「伺服器確認資料沒變」的通知，否則先讀到手機快取後狀態會一直停在「連線中」
    { includeMetadataChanges: true },
    async (snap) => {
      if (root !== listenRoot) return; // 已經切到另一份，晚到的通知不要寫進鏡像
      for (const ch of snap.docChanges()) {
        if (root !== listenRoot) return; // 處理到一半切換了
        const id = ch.doc.id;
        if (ch.type === 'removed') {
          caseCache.delete(id);
          routeUnsubs.get(id)?.();
          routeUnsubs.delete(id);
          trackUnsubs.get(id)?.();
          trackUnsubs.delete(id);
          const c = await local.get('cases', id);
          if (stash.has(id)) await release(id);
          else if (c?._sync?.source === 'cloud' && !(HELD && c._localEdit)) await Promise.all([local.delete('cases', id), local.deleteByCase('tracks', id)]);
          scheduleRefresh();
          continue;
        }
        const entry = caseCache.get(id) || { routes: null };
        entry.data = decode(ch.doc.data());
        caseCache.set(id, entry);
        if (wantsLive(id, entry.data)) listenCase(id);
        await writeMirror(id, root);
      }
      if (!snap.metadata.fromCache) await checkPhone(root, new Set(snap.docs.map((d) => d.id))).catch((e) => log.warn('同步', '核對手機上的案件失敗', e.message));
      if (!snap.metadata.fromCache && state.status !== 'synced') {
        setState({ status: 'synced', error: null, lastSync: new Date().toISOString() });
        kv.set('cloudLast', { email: email(), at: new Date().toISOString() }).catch(() => {});
        maybeUploadLogs();
      }
    },
    (err) => handleError(err)
  );
}

async function handleError(err) {
  if (err.code === 'permission-denied' && (HELD || (await switchPending()))) {
    // 換專案還沒核對完：可能只是選錯帳號或名單漏了，手機資料都留著
    const mail = email();
    if (!mail) return; // 已經處理過
    if (HELD) {
      log.warn('同步', '舊雲端沒有這個帳號的權限，保留手機資料', mail);
      stopListeners();
      return setState({ status: 'denied', error: '雲端已更換，請按「切換」再重新登入' });
    }
    await keepAndSignOut(`${mail} 不在成員名單內，已登出，手機上的資料都還在。請改用登記過的 Gmail，或請管理員把這個帳號加入名單`);
  } else if (err.code === 'permission-denied' && TESTERS_ONLY) {
    log.warn('同步', '測試站沒有權限，自動登出', email());
    gateMsg = `${email() || '這個帳號'} 不能使用這個網址，已自動登出`;
    signOut({ wipe: false }); // 只擋登入，不清手機資料：可能只是選錯帳號
  } else if (err.code === 'permission-denied') {
    log.warn('同步', '沒有權限讀取案件，可能已被移出成員名單或學員帳號到期', email());
    setState({ status: 'denied', error: isTrainee() ? '學員帳號已到期或已被移除，請洽管理員' : '你的帳號不在成員名單內，請把 Gmail 告訴管理員' });
    stopListeners();
    wipeCloudData('沒有權限');
  } else {
    log.warn('同步', '雲端同步發生問題', err.message);
    setState({ status: 'error', error: err.message });
  }
}

// 把自己的 Google 帳號名字記到成員名單（googleName），管理員沒填名字時就顯示這個；名字沒變就不寫。
// 以畫面上看到的一個字為單位切到 30 字（不會切壞 emoji、國旗），也在規則的 60 字上限內；
// 每次開 App 最多寫一次，萬一被拒或伺服器存的值和這裡不同，也不會一直重寫
let googleNameTried = false;
function saveGoogleName(me, saved) {
  const raw = (state.user?.displayName || '').trim();
  const chars = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(raw), (x) => x.segment) : Array.from(raw);
  let name = '';
  for (const ch of chars) {
    if (Array.from(name + ch).length > 30) break;
    name += ch;
  }
  if (!name || name === saved || googleNameTried || HELD) return;
  googleNameTried = true;
  setDoc(doc(fs, 'members', me), { googleName: name }, { merge: true }).catch((e) => log.warn('成員', '記錄 Google 名字失敗', e.message));
}

function startListeners() {
  stopListeners();
  const me = email();
  setState({ status: 'connecting' });
  if (me === OWNER_EMAIL) setState({ role: 'admin', tester: true });
  memberUnsub = onSnapshot(
    doc(fs, 'members', me),
    // 測試站：手機快取裡沒有測試人員標記時，要等伺服器確認（資料沒變也要通知）才能判斷
    { includeMetadataChanges: TESTERS_ONLY },
    (snap) => {
      const role = me === OWNER_EMAIL ? 'admin' : snap.exists() ? snap.data().role : null;
      if (!role && !snap.metadata.fromCache) return handleError({ code: 'permission-denied' });
      if (TESTERS_ONLY && !isTester(me, snap.data(), OWNER_EMAIL)) {
        // 只擋畫面、停止同步，不清手機資料
        if (role && !snap.metadata.fromCache) {
          stopCaseListeners();
          setState({ role: null, tester: false });
        }
        return;
      }
      if (role) setState({ role, tester: true });
      if (role) switchRoot();
      myMember = snap.exists() ? snap.data() : null;
      if (snap.exists() && !snap.metadata.fromCache) saveGoogleName(me, snap.data().googleName);
    },
    (err) => handleError(err)
  );
}

// App 啟動時呼叫一次
export function start(appState) {
  app = appState;
  let explicitSignOut = false;
  window.addEventListener('cloud-signout', () => (explicitSignOut = true));
  onAuthStateChanged(auth, async (user) => {
    // 之前登入過、這次沒按登出卻變成未登入：記下來方便追查
    const last = await kv.get('cloudLast').catch(() => null);
    if (!user && last?.email && !explicitSignOut) {
      log.warn('登入', '登入狀態遺失，需要重新登入', `上次登入 ${last.email}・${navigator.onLine ? '連線中' : '離線'}`);
      kv.del('cloudLast').catch(() => {});
    }
    knownRoot = (await kv.get('mirrorRoot').catch(() => null)) || null;
    setState({ user, role: null, status: user ? 'connecting' : 'signed-out', error: null, authKnown: true, tester: null, practice: !!(await kv.get('practice').catch(() => false)) });
    if (user) gateMsg = '';
    if (user) kv.del('needRelogin').then(emit).catch(() => {});
    if (user) startListeners();
    else stopListeners();
  });
  window.addEventListener('online', () => {
    flushCarry();
    if (state.user) maybeUploadLogs(true);
  });
  finishRedirect();
  // 在 Google 頁按返回時，手機可能直接還原原本的畫面（不重新載入）
  addEventListener('pageshow', (e) => {
    if (!e.persisted || !readPending()) return;
    const pending = readPending();
    clearPending();
    loginMsg = `登入沒有完成，請再按一次「${LOGIN_BTN}」`;
    log.warn('登入', '登入沒有完成（從 Google 頁返回）', `${Math.round((Date.now() - pending.at) / 1000)} 秒前按登入・${loginEnv()}`);
    emit();
  });
}

// ---------- 寫入 ----------
const stripLocal = (c) => {
  const { _sync, _pendingUpload, _localEdit, _base, routes, ...rest } = c;
  return rest;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 存檔前讀一次雲端最新的案件：回傳內容，null 是已經被刪除，undefined 是沒讀到（離線或訊號太弱，不等太久）
async function readLatest(ref) {
  if (!navigator.onLine) return undefined;
  try {
    const snap = await Promise.race([getDocFromServer(ref), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
    return snap.exists() ? decode(snap.data()) : null;
  } catch {
    return undefined;
  }
}
const DELETED = '雲端已經沒有這個案件（可能被管理員刪除），這次的修改沒有上傳';
// 送出失敗是不是因為案件已被刪除（規則先擋下，錯誤和沒有權限一樣，所以再讀一次確認）。
// 是的話把剛存回手機的那份和航跡也拿掉，不要留下只在這支手機看得到的案件。
// 不能刪的：還在等核對的（stash，核對時會連同航跡改成「只在這支手機」）、已經改成只在這支手機的（release），
// 以及切換練習模式後同代號的另一份
async function gone(e, ref) {
  if (!['permission-denied', 'not-found'].includes(e.code) || (await readLatest(ref)) !== null) return false;
  const sync = (await local.get('cases', ref.id))?._sync;
  const sameRoot = (sync?.root || 'cases') === ref.path.split('/')[0];
  if (sync?.source === 'cloud' && sameRoot && !stash.has(ref.id)) await Promise.all([local.delete('cases', ref.id), local.deleteByCase('tracks', ref.id)]);
  scheduleRefresh();
  return true;
}

// 存案件。已經在雲端的案件只送有改的欄位（js/lib/caseDiff.js），不會蓋掉隊友這段期間改的其他欄位；
// 用 updateDoc，案件已被刪除時會失敗，不會用殘缺的內容重新建立。
//   base：開頁時從手機讀到的案件，用來判斷改了哪些欄位；不給＝剛從手機讀的，null＝不知道。norm：表單對內容做的整理（見 planSave）
//   同一欄位隊友也改過時用 ask 問使用者：'mine' 用自己的、'theirs' 保留對方的、null 先不存
// 路線預設不動：c.routes 可能是開頁時讀的，拿來比對會刪掉隊友剛新增的。
// 要改路線時用 routeChange 指明：{ set: 路線 }、{ remove: id }，或匯入備份用的 'all'（見 planRoutes；案件內容也以備份為準，整份寫入）。
// 還沒上過雲端的案件，第一次上傳會連同路線整份寫上去。
// 回傳 blocked: true 代表沒有存，畫面要留在原地
export async function saveAndUpload(c, routeChange, { base, norm, ask = conflictBox } = {}) {
  let prev = (await local.get('cases', c.id)) || {};
  c = freshenRoutes(c, prev);
  // 還沒上過雲端的案件（只在這支手機、或舊版 Drive 來的）一律整份上傳
  const fromCloud = prev._sync?.source === 'cloud' && prev._sync?.updatedAt;
  const partial = fromCloud && routeChange !== 'all';
  // 路線：雲端只動 routeChange 指明的；存回本機的（包含下面只存手機的情況）以手機目前的為底，不用 c 裡開頁時的舊路線
  const routePlan = () => planRoutes({ current: prev.id ? prev.routes || [] : undefined, next: c.routes, fromCloud, change: routeChange });
  const was = baseOf(base === undefined ? prev : base);
  // 只存手機時：有改的欄位套到手機目前的版本上，並記下改之前的雲端版本，之後上傳才知道改了哪些
  // （手機上已經有只存手機的修改時，要和表單開啟時的那份比，改回原樣才存得進去）
  const from = prev._localEdit ? (base === undefined ? prev : base) : was;
  const mine = { ...(partial ? applyChanges(prev, planSave({ base: from, next: c, current: prev, norm }).changes) : c), routes: routePlan().routes };
  const onPhone = { ...mine, _sync: prev._sync, _localEdit: true, ...(fromCloud ? { _base: prev._localEdit ? prev._base : stripLocal(prev) } : {}) };
  if (!state.user) {
    await local.put('cases', onPhone);
    return { uploaded: false, reason: '尚未登入，只存在這支手機。登入後請重新儲存' };
  }
  // 角色還沒讀到前不知道該寫正式還是練習資料，先只存手機
  if (!state.role) {
    await local.put('cases', onPhone);
    return { uploaded: false, reason: '還在確認帳號權限，已存在手機。連上雲端後請再儲存一次' };
  }
  const errors = validateCase(c);
  if (errors.length) return { uploaded: false, blocked: true, reason: errors.join('；') };
  // 開頁時還在雲端、現在手機上已經沒有，或改成只在這支手機：編輯期間被刪除了，不要整份傳回去
  if (prev._sync?.source !== 'cloud' && base?._sync?.source === 'cloud') return { uploaded: false, blocked: true, reason: DELETED };
  if (HELD) {
    await local.put('cases', { ...onPhone, updatedAt: new Date().toISOString(), updatedBy: email() });
    return { uploaded: false, reason: '雲端已更換，先存在這支手機。連上網路、切換並重新登入後會核對' };
  }
  // 剛換雲端、這個案件還沒從新雲端讀到：先存手機並更新備份，核對時才不會用舊的蓋掉
  const unread = casesRoot() === 'cases' && prev._sync?.source === 'cloud' && (prev._sync.root || 'cases') === 'cases' && !caseCache.get(c.id)?.data;
  if (unread && (await notChecked())) {
    const kept = { ...onPhone, updatedAt: new Date().toISOString(), updatedBy: email() };
    await local.put('cases', kept);
    await restash(kept);
    stash.add(c.id);
    return { uploaded: false, reason: '還在和新雲端核對，先存在這支手機。核對後如果和雲端不同，會另存一份' };
  }
  // 不同一份的案件不上傳：練習模式下，手機上原本就有、還沒上傳的案件（多半是正式案件）不能送進練習資料；
  // 從另一份鏡像來的也一樣（切換中晚到的）
  const root = casesRoot();
  if ((root === PRACTICE_ROOT && prev.id && prev._sync?.source !== 'cloud') || (prev._sync?.root && prev._sync.root !== root)) {
    await local.put('cases', { ...mine, _sync: prev._sync });
    return { uploaded: false, reason: root === PRACTICE_ROOT ? '這是手機上的正式案件，練習模式下不會上傳。請先關掉練習模式再儲存' : '這是練習資料的案件，不會上傳到正式案件' };
  }
  const ref = doc(fs, root, c.id);
  const stamp = { updatedAt: new Date().toISOString(), updatedBy: email() };
  const writes = [];
  let body = stripLocal(c);
  let keptTheirs = false;
  if (!partial) {
    if (!fromCloud || !same(body, stripLocal(prev))) writes.push(setDoc(ref, encode({ ...body, ...stamp })));
  } else {
    // 手機上知道的雲端版本；只存過手機、又不知道改之前的版本時，整份都算有改
    const known = baseOf(prev) || {};
    let latest = null;
    let changes = planSave({ base: was || {}, next: c, current: known, norm }).changes;
    let answer = null;
    let asked = null;
    while (changes.length) {
      const read = await readLatest(ref);
      if (read === null) return { uploaded: false, blocked: true, reason: DELETED };
      latest = read || latest; // 這次沒讀到就用上次讀到的，不要當成對方沒改
      const plan = planSave({ base: was || (latest ? null : {}), next: c, current: latest || known, norm });
      changes = plan.changes;
      if (!plan.conflicts.length) break;
      // 詢問期間對方可能又改了：內容和剛才問的一樣才照回答處理，不一樣就再問
      if (answer && plan.seen === asked) {
        keptTheirs = answer === 'theirs';
        if (keptTheirs) changes = changes.filter((x) => !plan.conflicts.includes(x));
        break;
      }
      answer = await ask(fieldLabels(plan.conflicts));
      if (!answer) return { uploaded: false, blocked: true, reason: '還沒儲存，你填的內容還在這一頁' };
      asked = plan.seen;
    }
    if (changes.length) {
      const fields = changes.flatMap(({ path, value }) => [new FieldPath(...path), value === undefined ? deleteField() : encode(value)]);
      writes.push(updateDoc(ref, ...fields, 'updatedAt', stamp.updatedAt, 'updatedBy', stamp.updatedBy));
    }
    prev = (await local.get('cases', c.id)) || prev; // 等待期間背景同步可能更新過
    const newest = latest && String(latest.updatedAt || '') >= String(prev.updatedAt || '') ? latest : baseOf(prev) || c;
    body = stripLocal(applyChanges(newest, changes));
  }
  const plan = routePlan();
  for (const r of plan.write) writes.push(setDoc(doc(fs, root, c.id, 'routes', r.id), encode({ ...r, created: r.created || new Date().toISOString(), by: r.by || email() })));
  for (const id of plan.remove) writes.push(deleteDoc(doc(fs, root, c.id, 'routes', id)));

  await local.put('cases', { ...body, routes: plan.routes, _sync: { source: 'cloud', root, updatedAt: fromCloud ? prev._sync.updatedAt : null, stamp: prev._sync?.stamp, loaded: prev._sync?.source === 'cloud' ? prev._sync.loaded : ALL_LOADED } });
  const name = c.meta?.name || c.id;
  if (!writes.length) return { uploaded: true, keptTheirs };
  // 離線時 Firestore 會排隊，不等伺服器回應
  if (!navigator.onLine) {
    Promise.all(writes).then(() => log.info('上傳', `「${name}」已在連線後上傳`)).catch(async (e) => {
      const deleted = await gone(e, ref);
      log.warn('上傳', `「${name}」上傳失敗`, deleted ? DELETED : e.message);
      if (deleted) toast(`「${name}」：${DELETED}`, 8000);
    });
    log.info('上傳', `「${name}」先存在手機，連線後自動上傳`);
    return { uploaded: false, keptTheirs, reason: '目前離線，已存在手機，連線後會自動上傳' };
  }
  try {
    await Promise.race([Promise.all(writes), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
    log.info('上傳', `「${name}」已上傳`);
    return { uploaded: true, keptTheirs };
  } catch (e) {
    if (await gone(e, ref)) {
      log.warn('上傳', `「${name}」上傳失敗`, DELETED);
      return { uploaded: false, blocked: true, reason: DELETED };
    }
    const denied = e.code === 'permission-denied';
    log.warn('上傳', `「${name}」${denied ? '沒有權限上傳' : '上傳較慢，連線穩定後會自動完成'}`, e.message);
    return { uploaded: false, keptTheirs, reason: denied ? '沒有權限上傳，請聯絡管理員' : '網路不穩，已存在手機，連線穩定後會自動上傳' };
  }
}

// 等雲端寫入：離線時 Firestore 會排隊，不等伺服器回應
async function settle(write, what) {
  if (!navigator.onLine) {
    write.then(() => log.info('上傳', `${what}已在連線後上傳`)).catch((e) => log.warn('上傳', `${what}上傳失敗`, e.message));
    return { uploaded: false, reason: '目前離線，連線後會自動上傳' };
  }
  try {
    await Promise.race([write, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
    log.info('上傳', `${what}已上傳`);
    return { uploaded: true };
  } catch (e) {
    const denied = e.code === 'permission-denied';
    log.warn('上傳', `${what}${denied ? '沒有權限上傳' : '上傳較慢，連線穩定後會自動完成'}`, e.message);
    return { uploaded: false, denied, reason: denied ? '沒有權限上傳，請聯絡管理員' : '網路不穩，連線穩定後會自動上傳' };
  }
}

// 把本機匯入的航跡分享給全隊（精簡點數後存到 cases/{id}/tracks）
export async function shareTrack(t) {
  if (!state.user) throw new Error('請先登入');
  const data = slimTracks(t.data);
  const body = encode({ name: t.name, data, pointCount: pointCount(data), added: t.added || new Date().toISOString(), by: email(), ...(t.color ? { color: t.color } : {}), ...(t.team ? { team: t.team } : {}), ...(t.date ? { date: t.date } : {}) });
  if (JSON.stringify(body).length > 900 * 1024) throw new Error('航跡太大，無法分享');
  const ref = doc(collection(fs, casesRoot(), t.caseId, 'tracks'));
  const write = setDoc(ref, body);
  // 先換成雲端那份，離線時地圖也會顯示為已分享
  await local.put('tracks', { ...decode(body), id: ref.id, cloudId: ref.id, caseId: t.caseId, hidden: t.hidden || false });
  if (!t.cloudId) await local.delete('tracks', t.id);
  const r = await settle(write, `航跡「${t.name}」`);
  // 被拒絕就換回本機那份，不要顯示成已分享
  if (r.denied) await Promise.all([local.delete('tracks', ref.id), local.put('tracks', t)]);
  return r;
}

// 已分享的航跡在沿用舊專案時不能改也不能刪：舊專案不收，留到之後才送又可能動到別人的
const HELD_TRACK = '雲端已更換，請先切換並登入，再修改或刪除已分享的航跡';
// 換雲端前就改過、還沒補傳的航跡：改在同一份，不要被舊的蓋回去
async function carriedTrack(t, data, opts) {
  if (!(await remember([casesRoot(), t.caseId, 'tracks', t.cloudId], data, opts))) return false;
  flushCarry();
  return true;
}

// 航跡顏色：已分享的改雲端那份（全隊一起換），只在這支手機的改本機
export async function setTrackColor(t, color) {
  if (HELD && t.cloudId) return { uploaded: false, reason: HELD_TRACK };
  await local.put('tracks', { ...t, color });
  if (!t.cloudId || (await carriedTrack(t, { color }, { merge: true }))) return { uploaded: true };
  const r = await settle(setDoc(doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId), { color }, { merge: true }), `航跡「${t.name}」顏色`);
  if (r.denied) await local.put('tracks', t);
  return r;
}

// 航跡的隊伍與日期：已分享的改雲端那份（全隊同步），只在這支手機的改本機
export async function setTrackTags(t, { team, date }) {
  if (HELD && t.cloudId) return { uploaded: false, reason: HELD_TRACK };
  await local.put('tracks', { ...t, team, date });
  if (!t.cloudId || (await carriedTrack(t, { team, date }, { merge: true }))) return { uploaded: true };
  const r = await settle(setDoc(doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId), { team, date }, { merge: true }), `航跡「${t.name}」隊伍與日期`);
  if (r.denied) await local.put('tracks', t);
  return r;
}

export async function deleteTrack(t) {
  if (!t.cloudId) return local.delete('tracks', t.id);
  if (HELD) throw new Error(HELD_TRACK);
  if (await carriedTrack(t, null, { remove: true })) return local.delete('tracks', t.id);
  const write = deleteDoc(doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId));
  await local.delete('tracks', t.id);
  const r = await settle(write, `刪除航跡「${t.name}」`);
  if (r.denied) {
    await local.put('tracks', t);
    throw new Error('只有上傳者、幹部或管理員能刪除這份航跡');
  }
}

// 手動「同步最新資料」：重新向伺服器拿一次，並上傳使用記錄
export async function syncNow() {
  if (!state.user) throw new Error('請先登入');
  if (!navigator.onLine) throw new Error('需要網路才能同步');
  const snap = await getDocsFromServer(collection(fs, casesRoot()));
  setState({ status: 'synced', error: null, lastSync: new Date().toISOString() });
  await maybeUploadLogs(true);
  return snap.size;
}

// ---------- 使用記錄 ----------
let lastLogUpload = 0;
async function deviceId() {
  let id = await kv.get('deviceId');
  if (!id) {
    id = Math.random().toString(36).slice(2, 6);
    await kv.set('deviceId', id);
  }
  return id;
}

export async function maybeUploadLogs(force = false) {
  if (!state.user || HELD || !navigator.onLine || (TESTERS_ONLY && !state.tester)) return;
  if (!force && Date.now() - lastLogUpload < 10 * 60 * 1000) return;
  lastLogUpload = Date.now();
  try {
    const me = email();
    const key = `${me}_${await deviceId()}`;
    const entry = {
      account: me,
      device: log.deviceName(),
      version: APP_CHANNEL ? `${APP_VERSION}（${APP_CHANNEL}）` : APP_VERSION,
      text: (await log.reportText(me)).slice(-TEXT_MAX),
      updatedAt: new Date().toISOString(),
    };
    await sendLog(entry, {
      // 兩份一起成功或一起失敗。logs 整份覆寫（不用 merge），舊格式留下的 text 才會真的移除
      sendSplit: (d) => writeBatch(fs).set(doc(fs, 'logs', key), d.entry).set(doc(fs, 'logTexts', key), d.body).commit(),
      sendLegacy: (d) => setDoc(doc(fs, 'logs', key), d),
      getRefused: () => kv.get('logSplitRefused'),
      setRefused: (t) => kv.set('logSplitRefused', t),
    });
  } catch (e) {
    log.warn('使用記錄', '上傳使用記錄失敗', e.message);
  }
}

// 記錄清單，由最近更新的開始，一次 LOG_BATCH 筆。after 帶上一次的 cursor 就讀接下來的。
// cached：沒有網路，只是這支手機之前讀過的，不一定完整
export const LOG_BATCH = 500;
export async function listLogs(after = null) {
  const q = query(collection(fs, 'logs'), orderBy('updatedAt', 'desc'), ...(after ? [startAfter(after)] : []), limit(LOG_BATCH));
  const snap = await (after ? getDocsFromServer : getDocs)(q);
  const cached = snap.metadata.fromCache;
  return {
    logs: snap.docs.map((d) => ({ ...d.data(), id: d.id })),
    cursor: snap.docs.at(-1) || null,
    more: !cached && snap.size === LOG_BATCH,
    cached,
  };
}

// 更新時間在 since 以後的記錄（含），由新到舊。給「載入更多」補上剛上傳的手機
export async function newerLogs(since) {
  const snap = await getDocsFromServer(query(collection(fs, 'logs'), where('updatedAt', '>=', since), orderBy('updatedAt', 'desc')));
  return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

// 一筆記錄的完整文字：{ text, note }，note 是內容可能不是最新時的提示
export const logText = (l, listCached) => openLog(l, { listCached, read: () => getDoc(doc(fs, 'logTexts', l.id)) });

// ---------- 成員名單（管理員） ----------
// 名單順序：管理員、幹部、隊員、學員
const ROLE_RANK = (m) => ['admin', 'staff', 'member', 'trainee'].indexOf(m.role) + 1 || 9;
// fresh：一定向伺服器要最新名單（離線會丟錯），批次加入前用來避免蓋掉既有成員
export async function listMembers({ fresh = false } = {}) {
  const snap = await (fresh ? getDocsFromServer : getDocs)(collection(fs, 'members'));
  const list = snap.docs.map((d) => ({ email: d.id, ...d.data() }));
  if (!list.some((m) => m.email === OWNER_EMAIL)) list.unshift({ email: OWNER_EMAIL, role: 'admin', name: '第一位管理員', owner: true });
  return list.map((m) => ({ ...m, owner: m.email === OWNER_EMAIL })).sort((a, b) => ROLE_RANK(a) - ROLE_RANK(b) || a.email.localeCompare(b.email));
}

// 加入成員或改角色。只動這裡列出的欄位：名單上其他欄位（人員編號、效期、保險承辦人、測試人員、Google 名字）都保留。
// data.name：有填才寫；data.expiresAt：學員的到期時間（Date），沒給就清掉（不會到期）
export async function setMember(mail, data) {
  const id = mail.trim().toLowerCase();
  const body = { role: data.role, addedBy: email(), addedAt: new Date().toISOString() };
  if (data.name) body.name = data.name;
  body.expiresAt = data.role === 'trainee' && data.expiresAt ? data.expiresAt : deleteField();
  body.via = deleteField(); // 批次加入的標記還在的話，規則不讓改（見 firestore.rules）
  await setDoc(doc(fs, 'members', id), body, { merge: true });
  log.info('成員', `${{ admin: '設為管理員', staff: '設為幹部', member: '設為隊員', trainee: '加入學員' }[data.role] || '更新成員'}：${id}`);
}

// 批次加入：角色是隊員或學員（opts.role，學員可帶 opts.expiresAt）；只寫入伺服器上還不在名單內的帳號（不會改到既有成員的角色與名字），
// 單筆失敗不影響其他筆。回傳 { ok, failed: [{ email, name, error }], skipped: 寫入前才發現已在名單內的 }
// via: 'batch' 是給 firestore.rules 看的：帶這個欄位的寫入只能「建立」、不能「修改」，
// 所以就算比對之後才有人把同一個帳號加進名單，或斷線時排隊的寫入晚幾分鐘才送出，也蓋不掉既有成員。
export async function addMembers(entries, onProgress, { role = 'member', expiresAt = null } = {}) {
  if (!['member', 'trainee'].includes(role)) throw new Error('批次加入只能加隊員或學員');
  const plan = planImport(entries, (await listMembers({ fresh: true })).map((m) => m.email));
  if (plan.add.length > MAX_BATCH) throw new Error(`一次最多加入 ${MAX_BATCH} 位`);
  const stamp = { addedBy: email(), addedAt: new Date().toISOString() };
  const extra = role === 'trainee' && expiresAt ? { expiresAt } : {};
  const r = await writeEach(plan.add, (m) => setDoc(doc(fs, 'members', m.email), { role, name: m.name || '', via: 'batch', ...extra, ...stamp }), { onProgress, isOnline: () => navigator.onLine });
  // 被拒絕的可能是剛好已經在名單內（例如前一次逾時的寫入後來補送成功）：重讀名單，已經在的算略過、不算失敗
  if (r.failed.some((f) => f.error === 'permission-denied')) {
    try {
      const have = new Set((await listMembers({ fresh: true })).map((m) => m.email));
      plan.existing.push(...r.failed.filter((f) => f.error === 'permission-denied' && have.has(f.email)).map(({ email: e, name }) => ({ email: e, name })));
      r.failed = r.failed.filter((f) => !(f.error === 'permission-denied' && have.has(f.email)));
    } catch {
      // 讀不到就照原樣回報失敗
    }
  }
  (r.failed.length ? log.warn : log.info)('成員', `批次加入${role === 'trainee' ? '學員' : ''}：成功 ${r.ok.length} 位、失敗 ${r.failed.length} 位`, [...new Set(r.failed.map((f) => f.error))].join('、'));
  return { ...r, skipped: plan.existing };
}

export async function removeMember(mail) {
  await deleteDoc(doc(fs, 'members', mail));
  log.info('成員', `移除成員：${mail}`);
}

export async function deleteCase(id, root = casesRoot()) {
  for (const sub of ['routes', 'photoFull', 'photos', 'handshakes', 'tracks']) {
    const snap = await getDocs(collection(fs, root, id, sub)).catch((e) => {
      if (sub === 'photoFull' && e.code === 'permission-denied') return { docs: [] }; // 新格式的規則還沒部署，不會有資料
      throw e;
    });
    for (const d of snap.docs) await deleteDoc(d.ref);
  }
  await deleteDoc(doc(fs, root, id));
  log.info('案件', `刪除雲端${root === PRACTICE_ROOT ? '練習' : ''}案件：${id}`);
}

// 管理員：清空所有練習資料（上課結束後用）。回傳刪了幾個案件
export async function clearPractice(onProgress) {
  if (!navigator.onLine) throw new Error('需要網路才能清空練習資料');
  const ids = (await getDocsFromServer(collection(fs, PRACTICE_ROOT))).docs.map((d) => d.id);
  for (const [i, id] of ids.entries()) {
    onProgress?.(i, ids.length);
    await deleteCase(id, PRACTICE_ROOT);
  }
  log.info('案件', `清空練習資料：${ids.length} 個案件`);
  return ids.length;
}

// ---------- 畫面：案件頁的雲端卡片 ----------
export const ROLE_LABEL = { admin: '管理員', staff: '幹部', member: '隊員', trainee: '學員' };
const ROLE_CHIP = { admin: 'warn', staff: 'warn', trainee: 'practice' };
// 角色標籤（雲端卡片、設定頁共用），新增角色時改上面兩行
export const roleChipHtml = (role) => (role ? ` <span class="chip ${ROLE_CHIP[role] || 'muted'}">${ROLE_LABEL[role] || esc(role)}</span>` : '');

export function cloudCardHtml() {
  const s = state;
  if (!s.user) {
    return `<h2>雲端同步</h2>
      <p class="small">用 Google 帳號登入，取得你有權限的案件。登入時只會分享你的 email，<b>不會存取你的雲端硬碟</b>。</p>
      <div class="btn-row" style="margin-top:10px"><button class="btn primary" id="cloudLogin">以 Google 登入</button></div>
      <p class="small" id="cloudMsg" style="margin-top:8px;color:var(--danger)">${esc(loginMsg)}</p>`;
  }
  const statusText = {
    connecting: '連線中…',
    synced: '已同步，資料有變動會自動更新',
    denied: s.error,
    error: `同步有問題：${s.error || ''}`,
  }[s.status] || '';
  return `<h2>雲端同步</h2>
    <p class="small">已登入：<b>${esc(s.user.email)}</b>${roleChipHtml(s.role)}</p>
    <p class="small" style="margin-top:4px;color:${s.status === 'denied' || s.status === 'error' ? 'var(--danger)' : 'var(--muted)'}">${navigator.onLine ? esc(statusText) : '目前離線，使用手機上的資料；修改會在連線後自動上傳'}</p>
    <div class="btn-row" style="margin-top:10px"><button class="btn" id="cloudSync" ${s.status === 'denied' ? 'disabled' : ''}>同步最新資料</button></div>
    <p class="muted small" id="cloudMsg" style="margin-top:8px"></p>
    ${practiceHtml()}`;
}

// 練習模式：學員只看得到說明；隊員、管理員可以切換
function practiceHtml() {
  if (!state.role) return '';
  if (isTrainee()) {
    return `<div class="practice-note" style="margin-top:10px"><b>練習模式</b>：你是學員帳號，看到和修改的都是上課用的練習資料，不會影響正式案件。</div>`;
  }
  return `<label class="check" style="border:0;margin-top:8px"><input type="checkbox" id="practiceToggle" ${state.practice ? 'checked' : ''}><span><b>練習模式</b>（上課用）<br><span class="muted small">打開後這支手機改看練習資料，和學員看到的一樣；正式案件暫時從這支手機收起來，關掉就回來。</span></span></label>`;
}

export function bindCloudCard(card, onDone) {
  const msg = () => card.querySelector('#cloudMsg');
  card.querySelector('#cloudLogin')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    msg().style.color = 'var(--muted)';
    msg().textContent = '前往 Google 登入頁…';
    // 20 秒還沒離開這頁，就是沒跳過去（頁面離開或被暫存時取消計時）
    const timer = setTimeout(() => {
      msg().style.color = 'var(--danger)';
      msg().textContent = '沒有跳到 Google 登入頁，請檢查網路後再按一次';
      log.warn('登入', '按登入 20 秒後仍未跳到 Google', loginEnv());
      btn.disabled = false;
    }, 20000);
    addEventListener('pagehide', () => clearTimeout(timer), { once: true });
    addEventListener('pageshow', () => {
      btn.disabled = false;
      msg().style.color = 'var(--danger)';
      msg().textContent = loginMsg;
    }, { once: true });
    try {
      await signIn();
    } catch (err) {
      clearTimeout(timer);
      msg().style.color = 'var(--danger)';
      msg().textContent = err.message;
      log.warn('登入', '登入失敗', `${err.message}・${loginEnv()}`);
      btn.disabled = false;
    }
  });
  card.querySelector('#practiceToggle')?.addEventListener('change', async (e) => {
    const on = e.currentTarget.checked;
    const box = e.currentTarget;
    box.disabled = true;
    try {
      await setPractice(on);
      toast(on ? '已切換到練習資料' : '已切回正式案件');
    } catch (err) {
      box.checked = !on;
      box.disabled = false;
      toast(err.message, 5000);
    }
  });
  card.querySelector('#cloudSync')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    msg().textContent = '同步中…';
    try {
      const n = await syncNow();
      msg().textContent = `已同步，共 ${n} 個案件`;
      log.info('同步', `手動同步完成，共 ${n} 個案件`);
      toast('已同步');
    } catch (err) {
      msg().textContent = err.code === 'permission-denied' ? '你的帳號不在成員名單內，請把 Gmail 告訴管理員' : err.message;
      if (err.code === 'permission-denied') handleError(err);
      else {
        log.warn('同步', '手動同步失敗', err.message);
        toast(`同步失敗：${err.message}`, 5000); // 卡片隨時可能重畫（例如斷線），只寫在卡片上會看不到
      }
    } finally {
      btn.disabled = false;
    }
  });
}
