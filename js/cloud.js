// 雲端同步（Firebase）。
//   登入：Google 帳號，只要求 email；登入狀態存在手機，離線也維持。
//   權限：Firestore 規則 + members 名單（見 firestore.rules）。
//   資料：cases/{id}（案件）、cases/{id}/routes/{id}（路線）、cases/{id}/photos/{id}（照片）、
//         cases/{id}/photoFull/{id}（新格式照片的原圖，見 js/lib/photoStore.js）、
//         cases/{id}/tracks/{id}（匯入的 GPX/KML 航跡）、cases/{id}/history/{id}（修改歷史，只有正式案件，見 js/lib/caseHistory.js）、
//         logs/{帳號_手機代號}（使用記錄的清單資訊）、logTexts/{帳號_手機代號}（使用記錄全文）、members/{email}（成員名單）。
//   練習資料：trainingCases/{id}，底下結構和 cases 一樣。學員（role 'trainee'）只能用這份；
//         隊員和管理員打開「練習模式」時也改用這份。用哪一份看 casesRoot()。
//   畫面仍讀本機 IndexedDB 的 cases：雲端有變動時，這裡把案件（含路線）同步寫回本機。
//   離線時的寫入由 Firestore 自動排隊，上線後送出。

import { GOOGLE_CLIENT_ID, FIREBASE, HELD, OWNER_EMAIL, TESTERS_ONLY } from './config.js';
import { isTester } from './lib/site.js';
import { localPoints, deleteLocalPoints } from './markers.js';
import { db as local, kv } from './db.js';
import { esc, toast, conflictBox, restoreBox } from './ui.js';
import { validateCase } from './lib/caseSchema.js';
import { encode, decode } from './lib/fsCodec.js';
import { hasPhoneEdits } from './lib/carry.js';
import { keepHidden, cleanTrackName, cleanTeam, cleanDate } from './lib/trackTags.js';
import { listCarry, getCarry, dropCarry, withCarried, remember, STASH } from './carry.js';
import { dropOldCache, hasUnsent } from './projectSwitch.js';
import { slimTracks, pointCount } from './lib/gpx.js';
import { planImport, writeEach, MAX_BATCH } from './lib/memberImport.js';
import { pickName } from './lib/people.js';
import { planRoutes } from './lib/route.js';
import { planSave, applyChanges, changedFields, sameValue, baseOf, fieldLabels } from './lib/caseDiff.js';
import { buildRev, isEmptyRev, tidyRev, restoreChanges, restoreRoutes, TooBig } from './lib/caseHistory.js';
import { caseCaps, isShutOut, accessPeople, omitAccess, pickAccess, isClosed } from './lib/caseAccess.js';
import { DRAFT_KEYS, draftRevoked } from './lib/drafts.js';
import { isLiveCase, nextLoaded, mirrorRoutes, copyRoutes, phoneCopySync, freshenRoutes, ALL_LOADED } from './lib/liveCase.js';
import { sendLog, TEXT_MAX } from './lib/logUpload.js';
import { checkAccess } from './memberCheck.js';
import { RETRY_MS } from './lib/memberAccess.js';
import { APP_VERSION, APP_CHANNEL } from './version.js';
import * as log from './log.js';
import { openLog } from './lib/adminLists.js';
import {
  initializeApp, initializeAuth, indexedDBLocalPersistence, GoogleAuthProvider, signInWithCredential, onAuthStateChanged, signOut as fbSignOut,
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED,
  doc, collection, getDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteField, FieldPath, deleteDoc, onSnapshot, serverTimestamp, query, orderBy,
  terminate, clearIndexedDbPersistence, waitForPendingWrites, Bytes,
  writeBatch, limit, startAfter, where,
} from '../vendor/firebase/firebase.js';

const fbApp = initializeApp(FIREBASE);
export const auth = initializeAuth(fbApp, { persistence: indexedDBLocalPersistence });
const openStore = () => initializeFirestore(fbApp, {
  // 照片也存在 Firestore，離線快取不設上限，避免舊照片被清掉
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager(), cacheSizeBytes: CACHE_SIZE_UNLIMITED }),
});
export let fs = openStore(); // 清掉離線快取後會換一個新的（wipeCloudData），不要另外存起來用

// ---------- 狀態 ----------
// authKnown：已經讀到這支手機的登入狀態；tester：測試站才用，null 是還沒確認
// restricted：正式案件只有參與的人看得到（雲端 settings/access）；personId：自己在名冊上的編號；lost：沒有上傳成功、要告訴使用者的修改
export const state = { user: null, role: null, status: 'signed-out', error: null, practice: false, authKnown: false, tester: null, restricted: false, personId: null, lost: [] };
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
// 只能看自己參與的案件：已經切換成 restricted 的隊員
const mineOnly = (root = casesRoot()) => root === 'cases' && state.restricted && !!state.role && !isStaff();
// 自己對這個案件能做什麼（js/lib/caseAccess.js）。角色還沒讀到、練習資料、只在這支手機的案件：和以前一樣
const meFor = (c) => ({ role: state.role, pid: state.personId, restricted: state.restricted, practice: !state.role || c?._sync?.source !== 'cloud' || (c._sync.root || 'cases') !== 'cases' });
export const caps = (c) => caseCaps(meFor(c), c);
export const shutOut = (c) => isShutOut(meFor(c), c);
// 隊員在切換成 restricted 之後不能新增正式案件
export const canCreate = () => !mineOnly();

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
    kv.set('cloudLast', { email: cred.user.email, at: new Date().toISOString(), confirmed: false }).catch(() => {});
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

// 登出前要先做完的事（登入的人還在時執行）：(wipe) => Promise。失敗不擋登出
export const beforeSignOut = new Set();
export async function signOut({ wipe = true, reason = '已登出' } = {}) {
  for (const fn of beforeSignOut) await fn(wipe).catch(() => {});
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
let listenKeyNow = null; // 目前的查詢範圍（見 listenKey）
let listenRun = null; // 每次重新監聽換一個，晚到的通知才分得出是舊的
let confirmed = null; // 伺服器確認過的案件清單（Set）
let accessUnsub = null;
let accessOk = false; // 這次開 App 已向伺服器確認過 settings/access、自己的成員資料：沒確認前不刪手機上的案件
let memberOk = false;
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
      await Promise.all([local.delete('cases', c.id), local.deleteByCase('tracks', c.id), deleteLocalPoints(c)]);
    }
    n++;
  }
  caseCache.clear();
  return n;
}

// kv：手機上的雲端案件是哪個帳號下載的（最後一個向伺服器完整讀過案件的帳號）。
// 沒有權限時用來分辨：別的帳號＝選錯帳號，資料留著；同一個帳號＝真的被移出名單，要清掉。
// 不知道是誰下載的（舊版留下的）當作同一個帳號，照樣清掉
const OWNER = 'mirrorOwner';
async function ownedByOther(mail) {
  const owner = await kv.get(OWNER);
  return !!(owner && mail && owner !== mail);
}

// 從雲端案件另存、或改成只在這支手機的案件（saveCopy、release），裡面有雲端案件的完整內容。
// v0.0.85 以前另存的沒有來源記號，用代號認；以前 release 改的分不出來，不動。回傳是哪一份的：cases、trainingCases，不是的話 null
function copyOf(c) {
  if (c._sync?.source === 'cloud') return null;
  if (c._sync?.from === 'cloud' || /-phone(-[a-z0-9]+)?$/.test(c.id)) return c._sync?.root || 'cases';
  return null;
}
// 清過幾次手機上的雲端資料。儲存要等雲端回應，等待期間清過的話就不能再把案件寫回手機（見 saveAndUpload）
let clears = 0;
const drops = new Map(); // 案件 → 因為不再參與而從手機移除過幾次，用途同上
// 被移出名單（或改成學員）時清掉上面那些。自己新增、沒上過雲端的案件不動。root 不給＝正式和練習都清。
// 確定是同一個帳號才清：不知道是誰下載的（舊版留下的）可能只是選錯帳號，而這可能是唯一一份修改。回傳清了幾個
async function clearCopies(mail, root) {
  if (!mail || (await kv.get(OWNER)) !== mail) return 0;
  const all = await local.all('cases');
  const gone = all.filter((c) => copyOf(c) && (!root || copyOf(c) === root)).map((c) => c.id);
  const mirrored = all.filter((c) => c._sync?.source === 'cloud' && (!root || (c._sync.root || 'cases') === root)).map((c) => c.id);
  if (gone.length) clears++;
  const what = { ids: [...gone, ...mirrored], root, known: all.map((c) => c.id) };
  window.dispatchEvent(new CustomEvent('drafts-revoked', { detail: what })); // 編輯頁開著的話先停下來，才不會把清掉的草稿寫回去
  for (const id of gone) await Promise.all([local.delete('cases', id), local.deleteByCase('tracks', id), deleteLocalPoints(all.find((item) => item.id === id))]);
  for (const key of DRAFT_KEYS) if (draftRevoked(await kv.get(key), what)) await kv.del(key); // 編輯頁沒存完的草稿
  return gone.length;
}

// 記下案件是誰下載的。例外：學員（或只能看自己案件的隊員）登入時手機上有別人另存的正式案件，就維持不知道，不然下次會當成學員自己的清掉
async function recordOwner(me, root) {
  if ((isTrainee() || mineOnly(root)) && (await kv.get(OWNER)) !== me && (await local.all('cases')).some((c) => copyOf(c) === 'cases')) return false;
  if (root === listenRoot && email() === me) await kv.set(OWNER, me);
}

// 移除本機所有雲端案件，並清掉 Firestore 離線快取（被移出名單或登出時）
async function wipeCloudData(reason) {
  clears++;
  await clearMirror();
  for (const k of await local.keys('kv')) if (/^(stash|practiceStash|carry|hidden|queued):/.test(k)) await kv.del(k);
  setState({ lost: [] });
  await kv.del(LOST);
  stash.clear();
  practiceStash.clear();
  // 自己登出時另存的版本還在：記得是誰的，之後那個帳號被移出名單才清得掉
  if (!(await local.all('cases')).some(copyOf)) await kv.del(OWNER);
  try {
    await terminate(fs);
    await clearIndexedDbPersistence(fs);
    await kv.set(CACHE, 'empty');
  } catch {
    /* 下次重新開啟 App 時會清 */
  }
  fs = openStore(); // 舊的已經關掉；名單外的帳號還要送綁定申請（js/bind.js）
  log.info('同步', `已清除手機上的雲端資料（${reason}）`);
  await app?.reload();
  window.dispatchEvent(new CustomEvent('cloud-data'));
}

function stopCaseListeners() {
  caseUnsub?.();
  caseUnsub = null;
  listenRoot = null;
  listenKeyNow = null;
  listenRun = null;
  confirmed = null;
  casesOk = false;
  routeUnsubs.forEach((u) => u());
  routeUnsubs.clear();
  trackUnsubs.forEach((u) => u());
  trackUnsubs.clear();
  caseCache.clear(); // 停止監聽後就不會再更新，下次不能拿來蓋掉本機
}

function stopListeners() {
  clearTimeout(retryTimer);
  stopCaseListeners();
  memberUnsub?.();
  memberUnsub = null;
  accessUnsub?.();
  accessUnsub = null;
  accessOk = memberOk = false;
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
  const key = listenKey(root);
  if (key === listenKeyNow && caseUnsub) return;
  const me = email();
  if (isTrainee() && (await hasUnchecked())) return keepAndSignOut(`${me} 是學員帳號，手機上的正式案件還沒和新雲端核對，已登出，資料都還在。請改用隊員帳號登入，或請管理員確認角色`);
  if (isTrainee() && (await ownedByOther(me)) && (await hasFormalEdits())) return keepAndSignOut(`${me} 是學員帳號，手機上有還沒上傳的正式案件修改，已登出，資料都還在。請改用原本的隊員帳號登入`, { why: '選到別的帳號', relogin: 'account' });
  // 只能看自己參與的案件時，手機上別人留下的修改會被清掉：先登出，讓原本的帳號處理
  if (mineOnly(root) && (await ownedByOther(me)) && (await hasFormalEdits({ copies: false }))) return keepAndSignOut(`手機上有別的帳號還沒上傳的案件修改，${me} 已登出，資料都還在。請先用原本的帳號登入，讓修改上傳`, { why: '選到別的帳號', relogin: 'account' });
  stopCaseListeners();
  await stashPhone();
  const prev = (await kv.get('mirrorRoot')) || 'cases';
  const copies = isTrainee() ? await clearCopies(me, 'cases') : 0; // 隊員被改成學員：另存的正式案件也不能留
  if (copies) scheduleRefresh();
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
  if (!state.role || email() !== me || listenKey(casesRoot()) !== key) return;
  foreign = await ownedByOther(me);
  if (email() !== me) return;
  listenRoot = root;
  listenKeyNow = key;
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
const wantsLive = (id, data) => pendingOf(listenRoot).ids.has(id) || isLiveCase({ ...data, id }, { currentId: app?.current?.id });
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
  const stopMarks = onSnapshot(collection(fs, root, caseId, 'marks'), { includeMetadataChanges: true }, (snap) => {
    if (root === listenRoot && !snap.metadata.fromCache) markLoaded(caseId, root, 'marks');
  }, (err) => log.warn('同步', '標記同步失敗', err.message));
  routeUnsubs.set(caseId, () => {
    stopMarks();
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
      if (root !== listenRoot || !caseCache.has(caseId)) return;
      const cached = snap.metadata.fromCache;
      if (snap.docChanges().length) dirty = true;
      if (!dirty) return;
      dirty = cached;
      const prev = new Map((await local.byCase('tracks', caseId)).filter((t) => t.cloudId).map((t) => [t.cloudId, t]));
      const wasHidden = new Set((await kv.get(HIDDEN)) || []);
      // 還沒送到新雲端的顏色、隊伍、日期修改與刪除先疊上去，不要變回舊的
      const docs = await withCarried(root, caseId, 'tracks', snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      for (const t of docs) {
        if (!caseCache.has(caseId)) return; // 讀取期間案件從手機移除了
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
// 練習案件只核對未登入時改過的，另外放：正式和練習的案件代號可能一樣，換雲端的核對也不等它們
const PRACTICE_STASH = 'practiceStash:';
const practiceStash = new Set();
const pendingOf = (root) => (root === PRACTICE_ROOT ? { ids: practiceStash, key: PRACTICE_STASH } : { ids: stash, key: STASH });
let casesOk = false; // 伺服器確認過案件清單
const notChecked = async () => !!(await kv.get('checkMirror')) || (await local.keys('kv')).some((k) => String(k).startsWith(STASH));

// 換專案還沒核對完。只有未登入時改過、等著核對的案件不算：被移出名單、改成學員時照樣要清掉
const switchPending = async () => (await notChecked()) && !!((await kv.get('checkMirror')) || (await kv.get('staleCloudCache')));

// 手機上還有沒核對過的正式案件（登入到學員帳號時不能清）
const formal = (c) => c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases'; // 練習資料、只在這支手機的案件不會被清，不用擋
async function hasUnchecked() {
  if (!(await switchPending())) return false;
  if ((await local.all('cases')).some(formal)) return true;
  for (const k of await local.keys('kv')) if (String(k).startsWith(STASH) && formal(await kv.get(k))) return true;
  return false;
}

// 手機上有未登入時改過、還沒和雲端核對的正式案件，或已經另存的版本
async function hasFormalEdits({ copies = true } = {}) {
  if ((await local.all('cases')).some((c) => (c._localEdit && formal(c)) || (copies && copyOf(c) === 'cases'))) return true;
  for (const k of await local.keys('kv')) if (String(k).startsWith(STASH) && formal(await kv.get(k))) return true;
  return false;
}

// 登出但留著手機資料，並在登入頁說明原因。
// needRelogin 有值時下次登入可以重選帳號；true 還會在上方提示「雲端已更換」（app.js），選錯帳號時用 'account'，不提示
async function keepAndSignOut(msg, { why = '還沒核對完', relogin = true } = {}) {
  log.warn('同步', `${why}，登出並保留手機資料`, email());
  await signOut({ wipe: false });
  await kv.set('needRelogin', relogin);
  loginMsg = msg;
  emit();
}

async function stashPhone() {
  if (HELD) return;
  const first = (await kv.get('checkMirror')) === true;
  const pending = await notChecked();
  for (const c of await local.all('cases')) {
    if ((c._sync?.root || 'cases') !== 'cases') {
      // 練習案件不整批核對，但舊專案下載過的不算新專案的
      const fresh = first && c._sync.loaded ? { ...c, _sync: { ...c._sync, loaded: {} } } : c;
      if (fresh !== c) await local.put('cases', fresh);
      // 未登入時改過的例外：登入後會被雲端蓋掉，先留一份
      if (c._localEdit && c._sync.source === 'cloud') await restash(c, PRACTICE_STASH);
      continue;
    }
    // 存過之後、核對完成前又在未登入時改的，也要換成最新的。
    // 平常也一樣：未登入時改過的雲端案件（例如畫了路線）登入後要核對，不同就另存一份，不要直接被雲端蓋掉
    if (first || (c._localEdit && (pending || c._sync?.source === 'cloud'))) await restash(c);
  }
  if (first) await kv.set('checkMirror', 'stashed');
  for (const { ids, key } of [pendingOf('cases'), pendingOf(PRACTICE_ROOT)]) {
    ids.clear();
    for (const k of await local.keys('kv')) if (String(k).startsWith(key)) ids.add(k.slice(key.length));
  }
}

async function keepTrack(t) {
  const { cloudId, ...rest } = t;
  await local.put('tracks', rest);
}

const phoneOnly = ({ _sync, _localEdit, _base, _pendingUpload, ...rest }) => omitAccess(rest);

// 換掉備份前：手機上的那份如果已經被雲端的內容重寫過（stamp 不同），備份裡原本的手機修改要先另存，不要被取代。
// stamp 相同代表是在備份那份上繼續改的，新的已經包含舊的
async function keepOld(old, c) {
  if (old && old._sync?.stamp !== c?._sync?.stamp && hasPhoneEdits(old, c)) await saveCopy(old);
}
async function restash(c, key = STASH) {
  const old = await kv.get(key + c.id);
  await keepOld(old, c);
  // 練習的先取好副本的代號：核對到一半關掉 App，重做時才不會又多一份
  if (key === PRACTICE_STASH) c = { ...c, _sync: { ...c._sync, copyId: (old?._sync?.stamp === c._sync.stamp && old?._sync?.copyId) || practiceCopyId(c.id) } };
  await kv.set(key + c.id, c);
}

// 改成只在這支手機的案件要記的：內容從雲端來的（被移出名單時才清得掉，見 clearCopies）、是不是練習資料（不能傳到正式案件）、
// 沒下載完整的部分（lack）。_sync 不會上傳也不會匯出
function copySync(c, lack = c) {
  const sync = phoneCopySync(lack)._sync;
  // updatedAt、stamp 都沒有：離線新增、還沒真的上過雲端的案件，是自己的
  const from = c._sync?.from || (c._sync?.source === 'cloud' && (c._sync.updatedAt || c._sync.stamp)) ? { from: 'cloud' } : null;
  const root = c._sync?.root === PRACTICE_ROOT ? { root: PRACTICE_ROOT } : null;
  return sync || from || root ? { _sync: { source: 'phone', ...sync, ...from, ...root } } : {};
}
// 練習版本的代號另外取：同代號的正式案件才不會蓋掉它；全班一起上課，傳回練習資料時也不會互相蓋掉
const practiceCopyId = (id) => `${id}-practice-phone-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const isPractice = (c) => c?._sync?.root === PRACTICE_ROOT;
const copyLabel = (c) => (c._sync?.root === PRACTICE_ROOT ? '（練習，手機上的版本）' : '（手機上的版本）');

// 手機的版本另存成一個只在這支手機的案件
async function saveCopy(phone) {
  const { id } = phone;
  const name = phone.meta?.name || id;
  let copyId = isPractice(phone) ? phone._sync.copyId || practiceCopyId(id) : `${id}-phone`;
  if (isPractice(phone) && (await local.get('cases', copyId))) return; // 上次已經存好了
  if (await local.get('cases', copyId)) copyId += `-${Date.now().toString(36)}`;
  const cloudRoutes = caseCache.get(id)?.routes;
  const lack = cloudRoutes ? null : { _sync: { loaded: { routes: phone._sync?.loaded?.routes } } };
  await local.put('cases', { ...phoneOnly(phone), routes: copyRoutes(phone, cloudRoutes), ...copySync(phone, lack), id: copyId, meta: { ...phone.meta, name: name + copyLabel(phone) } });
  log.warn('同步', '手機上有新雲端沒有的修改，另存一份', id);
  toast(`「${name}」在手機上的修改和雲端不同，已另存成「${name}${copyLabel(phone)}」`, 8000);
  scheduleRefresh();
}

// 練習案件改成只在這支手機：換代號並標明是練習（正式模式的目錄也看得到）。
// 做到一半關掉 App 會重做：代號用備份裡記的那個，已經有的不再存一次
async function releasePractice(c, id) {
  const old = c.id;
  // 舊版沒有記模式的點只保留離線副本，不可跨模式公開。
  const body = ({ id: _id, cloudId, caseId, ...x }) => x;
  for (const store of ['tracks', 'points']) {
    const have = new Set((await local.byCase(store, id)).map((x) => JSON.stringify(body(x))));
    for (const x of await local.byCase(store, old)) {
      if (store === 'points' && x.root && x.root !== PRACTICE_ROOT) continue;
      if (!have.has(JSON.stringify(body(x)))) await local.put(store, { ...body(x), caseId: id });
    }
  }
  for (const k of ['checklist', 'coords']) {
    const v = await kv.get(`${k}:${old}`); // 裝備清單的勾選、自己補的座標
    if (v !== undefined && (await kv.get(`${k}:${id}`)) === undefined) await kv.set(`${k}:${id}`, v);
  }
  if (!(await local.get('cases', id))) await local.put('cases', { ...phoneOnly(c), ...copySync(c), id, meta: { ...c.meta, name: (c.meta?.name || old) + copyLabel(c) } });
  if (isPractice(await local.get('cases', old))) await local.delete('cases', old);
}

const releasing = new Set(); // 通知連續到時，同一個案件不要同時處理兩次
async function release(id, root = 'cases') {
  const busy = `${root}/${id}`;
  if (releasing.has(busy)) return;
  releasing.add(busy);
  try {
    await doRelease(id, root);
  } finally {
    releasing.delete(busy);
  }
}
async function doRelease(id, root) {
  const kept = await kv.get(pendingOf(root).key + id);
  let cur = await local.get('cases', id);
  if (root === PRACTICE_ROOT && !isPractice(cur)) cur = undefined; // 同代號的正式案件，不能動
  // 備份之後又改過的話，用比較新的那份
  const c = cur && (cur._localEdit || String(cur.updatedAt || '') > String(kept?.updatedAt || '')) ? cur : kept;
  if (c === cur) await keepOld(kept, cur);
  if (c?._sync || c?._localEdit) {
    if (root === PRACTICE_ROOT) await releasePractice(c, kept?._sync?.copyId || practiceCopyId(id));
    else await local.put('cases', { ...phoneOnly(c), ...copySync(c) });
    log.warn('同步', '新的雲端沒有這個案件，改為只在這支手機', id);
    scheduleRefresh();
  }
  for (const t of await local.byCase('tracks', id)) if (t.cloudId) await (root === PRACTICE_ROOT ? local.delete('tracks', t.id) : keepTrack(t));
  await unstash(id, root);
}

async function unstash(id, root = 'cases') {
  const { ids, key } = pendingOf(root);
  await kv.del(key + id);
  ids.delete(id);
  if (root === 'cases') await finishCheck();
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
  const pending = pendingOf(root).ids;
  if (!mineOnly(root)) for (const id of [...pending]) if (!ids.has(id)) await release(id, root); // 只看得到自己的案件時，不在清單裡的由 purge 處理
  if (root === PRACTICE_ROOT) await reconcileAll(root); // 不等正式案件的核對
  if (await notChecked()) {
    if (root !== 'cases' && !isTrainee()) return; // 隊員還在練習模式：正式案件的備份留著，關掉練習模式後再核對
    if (root !== 'cases') {
      // 學員：練習資料不用保留，只收掉新雲端沒有的；只在這支手機的案件本來就不動，備份可以刪
      for (const id of [...stash]) await kv.del(STASH + id);
      stash.clear();
      for (const c of await local.all('cases')) if (c._sync?.root === root && c._sync.source === 'cloud' && !ids.has(c.id)) await local.delete('cases', c.id);
      scheduleRefresh();
    }
    await kv.del('checkMirror');
  }
  if (root === 'cases') await reconcileAll(root);
  if (first) await finishCheck();
  flushCarry(); // 每次都試：上次可能剛好斷線沒送成
}

async function reconcileAll(root) {
  for (const id of [...pendingOf(root).ids]) {
    followCase(id);
    await reconcile(id, root);
  }
}

const checking = new Set();
async function reconcile(id, root) {
  const entry = caseCache.get(id);
  const { ids, key } = pendingOf(root);
  if (root !== listenRoot || !casesOk || !entry?.routesOk || !entry.tracksOk || !ids.has(id) || checking.has(id)) return;
  checking.add(id);
  try {
    const phone = await kv.get(key + id);
    const unsure = !!(await kv.get('keepOldCache'));
    if (phone && hasPhoneEdits(phone, { ...entry.data, routes: [...entry.routes.values()] }, { unsure })) await saveCopy(phone);
    await unstash(id, root);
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
      const snap = await getDoc(ref);
      const has = snap.exists();
      if (!has && merge && ['marks', 'photos'].includes(sub)) {
        if (snap.metadata.fromCache) continue;
        await addLost({ id: caseId, name: caseCache.get(caseId)?.data?.meta?.name || caseId,
          what: [sub === 'marks' ? '編輯標記' : '編輯照片'], why: '原資料已刪除，無法補傳修改' });
      }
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

// 這個帳號要查哪些案件。沒有對應到名冊的隊員在 restricted 時沒有案件可查，回傳 null
const listenKey = (root) => (mineOnly(root) ? `${root}|${state.personId || ''}` : root);
function casesQuery(root) {
  if (!mineOnly(root)) return collection(fs, root);
  return state.personId ? query(collection(fs, root), where('aclPeople', 'array-contains', state.personId)) : null;
}

function startCaseListener(root) {
  if (mineOnly(root)) noteCache();
  const me = email();
  const run = (listenRun = {});
  let owned = null;
  // 伺服器確認過的案件清單
  const onServer = async (ids) => {
    await checkPhone(root, ids).catch((e) => log.warn('同步', '核對手機上的案件失敗', e.message));
    if (run !== listenRun) return;
    await purge().catch((e) => log.warn('同步', '移除沒有參與的案件失敗，下次再試', e.message));
    if (run !== listenRun) return;
    // 不看 status：手動同步（syncNow）會先把它設成 synced。處理期間可能已登出、換帳號：那時不能再記
    if (!owned && run === listenRun && email() === me) {
      owned = recordOwner(me, root).catch(() => {});
      retries = 0;
    }
    if (state.status !== 'synced') {
      setState({ status: 'synced', error: null, lastSync: new Date().toISOString() });
      // 沒記成下載的人時，登入狀態遺失後也不能拿這筆補記
      const last = { email: email(), at: new Date().toISOString(), ...((await owned) === false ? { confirmed: false } : {}) };
      if (email() === me) kv.set('cloudLast', last).catch(() => {});
      maybeUploadLogs();
      window.dispatchEvent(new Event('cloud-synced'));
    }
    checkQueued().catch((e) => log.warn('同步', '檢查還沒上傳的修改失敗', e.message));
  };
  const target = casesQuery(root);
  if (!target) {
    // 沒有案件可查：等設定與成員資料都向伺服器確認過，才當作清單是空的
    let done = false;
    onRights = () => {
      if (done || run !== listenRun || !accessOk || !memberOk) return;
      done = true;
      onServer((confirmed = new Set()));
    };
    caseUnsub = () => (onRights = null);
    return onRights();
  }
  caseUnsub = onSnapshot(
    target,
    // 也要收「伺服器確認資料沒變」的通知，否則先讀到手機快取後狀態會一直停在「連線中」
    { includeMetadataChanges: true },
    async (snap) => {
      if (run !== listenRun) return; // 已經切到另一份，晚到的通知不要寫進鏡像
      // 伺服器的清單一收到就記下，不等寫進手機：剛被加入的案件才不會被舊清單當成沒有參與而刪掉
      const ids = snap.metadata.fromCache ? null : new Set(snap.docs.map((d) => d.id));
      if (ids) confirmed = ids;
      if (snap.docs.length && !mineOnly(root)) noteCache();
      run.busy = (run.busy || 0) + 1;
      try {
        await mirrorChanges(snap);
      } finally {
        run.busy--;
      }
      if (ids && run === listenRun) await onServer(ids);
      else if (run === listenRun) rightsChanged(); // 寫入期間暫停的移除，這時補做
    },
    (err) => caseListError(err, root, run)
  );
  async function mirrorChanges(snap) {
    for (const ch of snap.docChanges()) {
      if (run !== listenRun) return; // 處理到一半切換了
      const id = ch.doc.id;
      if (ch.type === 'removed') {
        stopCase(id);
        if (mineOnly(root)) continue; // 可能是被移出案件，由 purge 處理
        if (await neverUploaded(id)) {
          await keepOnPhone(id); // 新案件被伺服器拒絕
          continue;
        }
        const c = await local.get('cases', id);
        if (pendingOf(root).ids.has(id)) await release(id, root).catch((e) => log.warn('同步', '保留手機上的案件失敗，下次再試', e.message));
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
  }
}

// 不再同步這個案件
function stopCase(id) {
  caseCache.delete(id);
  routeUnsubs.get(id)?.();
  routeUnsubs.delete(id);
  trackUnsubs.get(id)?.();
  trackUnsubs.delete(id);
}

// 案件清單被拒：可能只是剛切換成 restricted、還在用舊的查法。先重讀設定，查法變了就重新監聽，不能當成被移出名單
async function caseListError(err, root, run) {
  if (run !== listenRun) return;
  if (err.code === 'permission-denied' && root === 'cases' && !HELD) {
    const key = listenKeyNow;
    await refreshAccess();
    if (run !== listenRun) return;
    if (listenKey(casesRoot()) !== key) return switchRoot();
  }
  return handleError(err);
}

// ---------- 案件權限（settings/access） ----------
// restricted 之後，隊員只能讀自己參與的案件。設定存在手機，離線開啟時沿用上次的
let onRights = null; // 在等設定與成員資料確認的人
const ACCESS = 'caseAccess';
function applyAccess(restricted) {
  accessOk = true;
  kv.set(ACCESS, { restricted }).catch(() => {});
  if (restricted === state.restricted) return rightsChanged();
  log.info('同步', restricted ? '案件改為只有參與的人看得到' : '案件改回全部隊員都看得到');
  setState({ restricted });
  noteCache(); // 練習模式不會重新監聽，也要記
  switchRoot();
}
const isRestricted = (snap) => snap.exists() && snap.data().cases === 'restricted';
function rightsChanged() {
  onRights?.();
  if (confirmed) purge().catch((e) => log.warn('同步', '移除沒有參與的案件失敗，下次再試', e.message));
}
function listenAccess() {
  if (HELD) return; // 舊專案沒有這個設定
  accessUnsub = onSnapshot(
    doc(fs, 'settings', 'access'),
    { includeMetadataChanges: true },
    (snap) => !snap.metadata.fromCache && applyAccess(isRestricted(snap)),
    (err) => log.warn('同步', '讀取案件權限設定失敗，沿用上次的', err.message)
  );
}
// 直接向伺服器重讀。讀不到就維持原樣
async function refreshAccess() {
  if (HELD) return false;
  const who = email();
  try {
    const snap = await within(getDocFromServer(doc(fs, 'settings', 'access')), 8000);
    if (email() !== who) return false;
    applyAccess(isRestricted(snap));
    return true;
  } catch (e) {
    log.warn('同步', '讀取案件權限設定失敗，沿用上次的', e.message);
    return false;
  }
}
const within = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

// 從手機移除自己沒有參與的正式案件。設定、成員資料、案件清單都向伺服器確認過才做
const aclBusy = new Set(); // 正在改名單的案件：伺服器確認前先不移除
let foreign = false; // 手機上的案件是別的帳號下載的
const othersDraft = (d) => !!d?.me && d.me !== email(); // 別的帳號沒存完的草稿：留著，等他登入
let purging = Promise.resolve();
const purge = () => (purging = purging.catch(() => {}).then(doPurge));
async function doPurge() {
  const run = listenRun;
  const ids = confirmed;
  const ready = () => run && !run.busy && run === listenRun && ids === confirmed && accessOk && memberOk && !HELD && mineOnly(listenRoot) && listenKey(listenRoot) === listenKeyNow;
  if (!ready()) return;
  const me = email();
  const hide = (id) => !ids.has(id) && !aclBusy.has(id);
  const gone = new Set((await local.all('cases')).filter((c) => formal(c) && hide(c.id)).map((c) => c.id));
  for (const id of stash) if (hide(id)) gone.add(id);
  for (const key of DRAFT_KEYS) {
    const draft = await kv.get(key);
    if (formal(draft?.base) && !othersDraft(draft) && hide(draft.base.id)) gone.add(draft.base.id);
  }
  // 另存的版本裡有案件的完整內容。不確定是自己下載的就留著
  if ((await kv.get(OWNER)) === me) for (const c of await local.all('cases')) if (copyOf(c) === 'cases' && hide(c.id.replace(/-phone(-[a-z0-9]+)?$/, ''))) gone.add(c.id);
  for (const id of gone) {
    if (!ready()) return;
    await dropCase(id);
  }
}

// ---------- 清掉 Firestore 離線快取裡不能看的案件 ----------
// dropCase 只清 App 自己的資料；Firestore 另外存了一份案件、照片和航跡，只能整份清掉再重新下載。
// 使用中清掉會弄丟還沒送出的修改、讓各頁的監聽斷掉，所以只記下來，等下次打開 App、登入狀態還沒交給畫面之前才清。
// kv 'cacheState'：all 是有全部案件；stale 是有不能看的案件，要清；empty 是空的；clean:帳號 是只有那個帳號能看的案件
const CACHE = 'cacheState';
const TAB_LOCK = 'app-tab'; // 每個開著的分頁各拿一份，用來知道有沒有別的分頁也在用快取
const PHOTOS_AGAIN = 'photosAgain'; // 清掉後要重新抓照片的案件（js/photos.js），路線、航跡、握手範圍會自己同步
let signingIn = null; // 正在清快取、確認登入狀態
async function markCache() {
  const me = email();
  if (HELD || !state.role || !me) return;
  const limited = state.restricted && !isStaff() && !isTrainee(); // 練習模式中也算
  if (!limited && casesRoot() !== 'cases') return;
  const used = (await kv.get(OWNER)) || (await kv.get('cloudLast')); // 沒有記過狀態的舊版手機，用有沒有同步過來分
  await local.update('kv', CACHE, (now = used ? 'all' : 'empty') => (!limited ? 'all' : now === 'empty' || now === `clean:${me}` ? `clean:${me}` : 'stale'));
}
const noteCache = () => markCache().catch((e) => log.warn('同步', '記錄離線快取狀態失敗', e.message));
async function otherTabs() {
  const { held = [] } = (await navigator.locks?.query?.()) || {};
  return held.filter((l) => l.name === TAB_LOCK).length > 1;
}
async function cleanCache(user) {
  if (HELD || !navigator.onLine || (await kv.get(CACHE)) !== 'stale') return;
  const me = user.email?.toLowerCase();
  const busy = async () => {
    const why = (await otherTabs()) ? '另一個分頁也開著 App' : (await hasUnsent()) ? '還有修改沒送到雲端（也可能是別的帳號的）' : ''; // 別的帳號沒送出的也要留給他送
    if (why) log.info('同步', '這次不清除離線快取，下次打開再試', why);
    return !!why;
  };
  // 清掉後要重新下載：真的連得到伺服器、也還在名單上才清
  if ((await busy()) || (await checkAccess(user, me, 4000)) !== true) return;
  try {
    await within(terminate(fs), 3000);
    if (await busy()) return;
    // 路線與航跡另有本機副本；標記和握手範圍只在 Firestore。先撤下「已下載」，避免清完就斷線時誤報。
    for (const id of await local.keys('cases')) {
      await local.update('cases', id, (c) => {
        if (c?._sync?.source !== 'cloud' || !c._sync.loaded) return;
        return { ...c, _sync: { ...c._sync, loaded: { ...c._sync.loaded, marks: false, handshakes: false } } };
      });
    }
    await app?.reload();
    if (await busy()) return;
    const mine = (await local.all('cases')).filter((c) => formal(c) && isLiveCase(c, { currentId: app?.current?.id })).map((c) => c.id);
    await kv.set(PHOTOS_AGAIN, mine);
    await within(clearIndexedDbPersistence(fs), 5000);
    await kv.set(CACHE, `clean:${me}`);
    log.info('同步', '已清除離線快取裡不能看的案件，重新下載自己的案件');
  } finally {
    fs = openStore();
  }
}

// 移除一個案件和它在手機上的所有東西。還沒上傳的不能無聲消失：記下來提醒使用者
// 手機上是別的帳號留下的資料（foreign）時只移除案件：那個人的標記點、航跡、草稿和還沒送出的紀錄都留著，等他登入再處理，也不拿去提醒現在這個人
async function dropCase(id) {
  drops.set(id, (drops.get(id) || 0) + 1);
  await kv.set(CACHE, 'stale');
  stopCase(id);
  if (foreign) {
    await local.delete('cases', id);
    if (stash.has(id)) await unstash(id);
    log.info('同步', '已從手機移除別的帳號留下的案件，只存在手機的內容保留', id);
    return scheduleRefresh();
  }
  const c = await local.get('cases', id);
  const mine = c && (formal(c) || copyOf(c) === 'cases') ? c : null;
  const kept = await kv.get(STASH + id);
  const queued = (await listQueued()).filter(([, q]) => q.id === id && q.me === email());
  // 自己新增、還沒上傳成功的：是自己的東西，改成只在這支手機
  if (mine && formal(mine) && ((!mine._sync.updatedAt && !mine._sync.stamp) || queued.some(([, q]) => q.created))) {
    await local.put('cases', phoneOnly(mine));
    for (const [k] of queued) await kv.del(k);
    // 跟著案件一起排隊的照片、握手範圍不在案件裡，被退回就沒了：要說出來
    const what = [...new Set(queued.filter(([, q]) => !q.created).flatMap(([, q]) => q.what))];
    const carried = (await listCarry()).filter((p) => p.startsWith(`cases/${id}/`));
    if (carried.length) what.push(`還沒上傳的照片或握手範圍 ${carried.length} 筆`);
    await addLost({ id, name: mine.meta?.name || id, what, why: what.length ? NOT_CREATED_MORE : NOT_CREATED });
    return scheduleRefresh();
  }
  const what = new Set();
  let onlyHere = true; // 只有本來就不上傳的東西（標記點、還沒分享的航跡）
  for (const x of [mine, kept]) if (x?._localEdit) editedLabels(x).forEach((l) => what.add(l));
  if (mine && copyOf(mine)) what.add('另存在手機上的版本');
  for (const [, q] of queued) q.what.forEach((l) => what.add(l));
  const count = (n, label, unit) => n && what.add(`${label} ${n} ${unit}`);
  const revoked = { ids: [id], only: true, me: email() };
  const drafts = [];
  for (const key of DRAFT_KEYS) {
    const draft = await kv.get(key);
    if (draftRevoked(draft, revoked)) drafts.push([key, draft]);
  }
  if (drafts.length) what.add('編輯到一半、還沒儲存的內容');
  const carried = (await listCarry()).filter((p) => p.startsWith(`cases/${id}/`));
  count(carried.length, '還沒上傳的照片或握手範圍', '筆');
  if (what.size) onlyHere = false;
  if (mine || kept) {
    count((await local.byCase('tracks', id)).filter((t) => !t.cloudId).length, '還沒分享的航跡', '份');
    count((await localPoints({ id })).length, '標記點', '個');
  }
  const name = (mine || kept || drafts.find(([, d]) => d.base)?.[1].base)?.meta?.name || queued[0]?.[1].name || id;
  if (what.size) await addLost({ id, name, what: [...what], why: onlyHere ? OUT_LOCAL : OUT });
  if (mine || (kept && !c)) await Promise.all([local.delete('cases', id), local.deleteByCase('tracks', id), deleteLocalPoints({ id }), kv.del(`checklist:${id}`), kv.del(`coords:${id}`)]);
  for (const p of carried) await kv.del(`carry:${p}`);
  for (const [k] of queued) await kv.del(k);
  window.dispatchEvent(new CustomEvent('drafts-revoked', { detail: revoked })); // 編輯頁開著的話先停下來，才不會把清掉的草稿寫回去
  for (const [key] of drafts) await kv.del(key);
  if (kept) await unstash(id);
  log.info('同步', '已從手機移除沒有參與的案件', id);
  window.dispatchEvent(new CustomEvent('case-dropped', { detail: id }));
  scheduleRefresh();
}
// 只存在手機的修改改了哪些欄位
function editedLabels(c) {
  const labels = fieldLabels(planSave({ base: c._base || {}, next: c, current: c._base || {} }).changes);
  return c._base && labels.length ? labels : ['路線或案件內容'];
}

// ---------- 沒有上傳成功的修改：一定要讓使用者知道 ----------
const OUT = '你已不在這個案件，這次修改沒有上傳';
const OUT_LOCAL = '你已不在這個案件，只存在這支手機的內容已移除';
const CLOSED = '這個案件已結案，這次修改沒有上傳';
const ONLY_STAFF = '只有幹部能新增案件';
const NOT_CREATED = `${ONLY_STAFF}，已改成只存在這支手機`;
const NOT_CREATED_MORE = `${NOT_CREATED}。這些內容沒有上傳，請重新加入`;
const LOST = 'lostEdits';
async function addLost(x) {
  const item = { ...x, me: email(), at: new Date().toISOString() };
  setState({ lost: [...state.lost, item].slice(-30) });
  await kv.set(LOST, [...((await kv.get(LOST)) || []), item].slice(-60));
  log.warn('上傳', `「${x.name}」：${x.why}`, x.what.join('、'));
  toast(`「${x.name}」：${x.why}`, 8000);
}
// 只收掉自己的；同一支手機上別的帳號的要留給他看
const lostOf = (list, me) => (list || []).filter((x) => x.me === me);
export async function clearLost() {
  setState({ lost: [] });
  const rest = ((await kv.get(LOST)) || []).filter((x) => x.me !== email());
  await (rest.length ? kv.set(LOST, rest) : kv.del(LOST));
}

// 已經交給 Firestore、還沒確認送達的修改（kv 'queued:…'）。離線時改的可能過很久才被拒絕，甚至是下次開 App 的事，
// 靠這份才說得出是哪個案件的什麼內容。waiting：畫面還在等結果，由畫面自己說明。
// check：之後怎麼確認有沒有送達，{ path } 文件要在、{ path, gone } 文件要不在、{ path, fields } 這些欄位要一樣
const QUEUED = 'queued:';
const sending = new Set(); // 這次開 App 送出的，結果由下面的 write 通知
export function trackWrite(write, { id, name, what, check = null, created = false }) {
  const q = { waiting: navigator.onLine };
  if (casesRoot() !== 'cases' || HELD) return q;
  const key = `${QUEUED}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  sending.add(key);
  const saved = (async () => kv.set(key, { id, root: 'cases', me: email(), name: name || (await local.get('cases', id))?.meta?.name || id, what, check, created }))().catch(() => {});
  write.then(
    async () => {
      await saved;
      await kv.del(key);
    },
    async (e) => {
      await saved;
      const rec = await kv.get(key);
      if (e.code !== 'permission-denied' || !rec) return; // 不確定的留著，下次開 App 再確認
      if (q.waiting) return kv.del(key);
      if (rec.me !== email()) return; // 已經換人登入：留給原本的帳號
      // 可能剛切換成 restricted、這支手機還不知道：先問清楚，問不到就留著紀錄，不能當作沒事
      if (!mineOnly('cases') && !(await refreshAccess())) return;
      if (!mineOnly('cases')) return kv.del(key); // 沒有切換：原因由各自的畫面或 log 說明
      const why = await whyRefused(id);
      if (!(await kv.get(key))) return; // 等待期間案件已經移除，提醒過了
      await kv.del(key);
      if (why === OUT && (await kv.get(LOST))?.some((x) => x.id === id && x.why === OUT && what.every((w) => x.what.includes(w)))) return;
      await addLost({ id, name: rec.name, what, why: why || '沒有權限，這次修改沒有上傳' });
      if (why === CLOSED) await restoreServer(id);
    }
  ).catch(() => {}).finally(() => sending.delete(key));
  return q;
}
async function listQueued() {
  const out = [];
  for (const k of await local.keys('kv')) if (String(k).startsWith(QUEUED)) out.push([k, await kv.get(k)]);
  return out.filter(([, q]) => q);
}
const MAYBE = '離線時的修改可能沒有上傳，請打開案件確認';
// 向伺服器確認有沒有送達。送達了回傳 null，不然回傳要給使用者看的說明
async function notArrived({ check }) {
  if (!check) return null;
  const read = async (path) => within(getDocFromServer(doc(fs, ...path.split('/'))), 8000);
  const snap = await read(check.path);
  if (check.gone) return snap.exists() ? '離線時的刪除沒有上傳' : null;
  if (!snap.exists()) return '離線時的修改沒有上傳';
  return Object.entries(check.fields || {}).every(([k, v]) => same(snap.data()[k] ?? null, v ?? null)) ? null : MAYBE;
}
// 以前開 App 時送出、結果沒等到的：Firestore 都送完後，看伺服器上有沒有
let checkingQueued = false;
async function checkQueued() {
  if (checkingQueued || casesRoot() !== 'cases' || !navigator.onLine) return;
  const me = email();
  const old = (await listQueued()).filter(([k, q]) => q.me === me && !sending.has(k));
  if (!old.length) return;
  checkingQueued = true;
  try {
    await waitForPendingWrites(fs);
    for (const [k, q] of old) {
      if (email() !== me) return;
      const checkItem = /^cases\/[^/]+\/(marks|photos)\//.test(q.check?.path || '');
      if ((mineOnly('cases') || checkItem) && (await kv.get(k))) {
        let why = null;
        try {
          why = await notArrived(q);
        } catch (e) {
          if (e.code !== 'permission-denied') {
            log.warn('同步', '還不能確認修改有沒有上傳，下次再試', e.message);
            continue;
          }
          why = (await whyRefused(q.id)) || MAYBE;
        }
        if (why) await addLost({ id: q.id, name: q.name, what: q.what, why });
      } else if (q.created) {
        const back = await readLatest(doc(fs, 'cases', q.id));
        if (back === undefined) continue; // 還不能確認，下次再試
        if (back === null) await keepOnPhone(q.id);
      }
      await kv.del(k);
    }
  } finally {
    checkingQueued = false;
  }
}

// 照片、握手範圍送出失敗時給使用者看的原因
export const deniedText = async (e, id) => (e.code === 'permission-denied' && (await whyRefused(id))) || e.message;

// 自己現在參與的案件：Map（代號 → 內容），直接問伺服器。null＝沒問到，不能當成已經被移出
async function myCases() {
  if (!state.personId) return memberOk ? new Map() : null;
  try {
    const snap = await within(getDocsFromServer(casesQuery('cases')), 8000);
    return new Map(snap.docs.map((d) => [d.id, decode(d.data())]));
  } catch {
    return null;
  }
}
// 修改被拒絕的原因：不在案件裡、已結案，或不知道（null）
async function whyRefused(id) {
  if (!mineOnly()) return null;
  const mine = await myCases();
  if (!mine) return null;
  if (!mine.has(id)) {
    const c = await local.get('cases', id);
    return c && c._sync?.source !== 'cloud' ? NOT_CREATED_MORE : OUT; // 自己新增、被退回的案件，不是被移出名單
  }
  return isClosed(mine.get(id)) ? CLOSED : null;
}
// 修改被退回後，手機上的內容換回伺服器的
async function restoreServer(id) {
  const data = (await myCases())?.get(id);
  if (!data) return;
  await local.update('cases', id, (cur) => (formal(cur) ? { ...data, routes: mirrorRoutes(cur, caseCache.get(id) || {}), _sync: { ...cur._sync, updatedAt: data.updatedAt || null } } : undefined));
  scheduleRefresh();
}

// 收到「沒有權限」不一定是真的：同一個瀏覽器開兩個 App 分頁時，另一個還沒登入的分頁會害這個分頁也被拒（js/memberCheck.js）。
// 先直接向伺服器確認，確定不在名單才往下處理；還在名單或查不到時不清資料、不登出，隔一下重新連線
let verifying = null;
let retryTimer = null;
let retries = 0;
async function reallyDenied(who) {
  if (!who || verifying === who) return false; // 已經登出，或正在確認
  verifying = who;
  const ok = await checkAccess(state.user, who);
  if (verifying === who) verifying = null;
  if (email() !== who) return false; // 確認的期間登出或換帳號了
  if (ok === false && who !== OWNER_EMAIL) return true;
  stopListeners();
  if (retries < RETRY_MS.length) {
    log.warn('同步', ok === null ? '暫時無法確認帳號權限，稍後重試' : '帳號在名單上卻被拒絕（可能同時開了兩個 App 分頁），稍後重試', who);
    setState({ status: 'connecting', error: null });
    retryTimer = setTimeout(startListeners, RETRY_MS[retries++]);
  } else {
    log.warn('同步', '重試多次仍連不上，資料保留在手機', who);
    setState({ status: 'error', error: '暫時無法確認帳號權限，手機上的資料都還在。請關掉其他開著 App 的分頁，再重新打開' });
  }
  return false;
}

// 名單外的帳號綁定成功後，不必重新登入就開始同步（js/bind.js）。要等手機資料清完才能重新連
let clearing = null;
export async function recheckAccess() {
  await clearing;
  if (!state.user || state.status !== 'denied') return;
  retries = 0;
  startListeners();
}

async function handleError(err) {
  const who = email();
  if (err.code === 'permission-denied' && !HELD && !(await reallyDenied(who))) return;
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
  } else if (err.code === 'permission-denied' && (await ownedByOther(who))) {
    if (email() !== who) return; // 已經處理過
    await keepAndSignOut(`${who} 不在成員名單內，已登出，手機上的資料都還在。請改用登記過的 Gmail，或請管理員把這個帳號加入名單`, { why: '選到別的帳號', relogin: 'account' });
  } else if (err.code === 'permission-denied') {
    log.warn('同步', '沒有權限讀取案件，可能已被移出成員名單或學員帳號到期', email());
    stopListeners();
    clearing = clearCopies(who).then(() => wipeCloudData('沒有權限'));
    setState({ status: 'denied', error: isTrainee() ? '學員帳號已到期或已被移除，請洽管理員' : '你的帳號不在成員名單內，請把 Gmail 告訴管理員' });
    await clearing;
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
    // 一律要收：只能看自己的案件時，要伺服器確認過編號才能移除手機上的案件
    { includeMetadataChanges: true },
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
      myMember = snap.exists() ? snap.data() : null;
      if (!snap.metadata.fromCache) memberOk = true;
      if (role) {
        setState({ role, tester: true, personId: myMember?.personId || null });
        switchRoot();
        rightsChanged();
      }
      if (snap.exists() && !snap.metadata.fromCache) saveGoogleName(me, snap.data().googleName);
    },
    (err) => handleError(err)
  );
  listenAccess();
}

// App 啟動時呼叫一次
export function start(appState) {
  app = appState;
  let explicitSignOut = false;
  window.addEventListener('cloud-signout', () => (explicitSignOut = true));
  navigator.locks?.request?.(TAB_LOCK, { mode: 'shared' }, () => new Promise(() => {}))?.catch(() => {});
  let turn = 0;
  onAuthStateChanged(auth, async (user) => {
    const mine = ++turn;
    let done;
    const now = (signingIn = user ? new Promise((r) => (done = r)) : null);
    if (user) await cleanCache(user).catch((e) => log.warn('同步', '這次不能清除離線快取，下次打開再試', e.message));
    if (mine !== turn) return done?.(); // 等待期間登出或換帳號了
    // 之前登入過、這次沒按登出卻變成未登入：記下來方便追查
    const last = await kv.get('cloudLast').catch(() => null);
    if (!user && last?.email && !explicitSignOut) {
      log.warn('登入', '登入狀態遺失，需要重新登入', `上次登入 ${last.email}・${navigator.onLine ? '連線中' : '離線'}`);
      kv.del('cloudLast').catch(() => {});
    }
    // 舊版升級上來還沒記過是誰下載的：登入狀態遺失時，上次同步的就是。只登入過、還沒讀到案件的（confirmed: false）不算
    if (!user && last?.email && last.confirmed !== false && !(await kv.get(OWNER).catch(() => null))) await kv.set(OWNER, last.email.toLowerCase()).catch(() => {});
    const access = await kv.get(ACCESS).catch(() => null);
    const lost = await kv.get(LOST).catch(() => null);
    knownRoot = (await kv.get('mirrorRoot').catch(() => null)) || null;
    const practice = !!(await kv.get('practice').catch(() => false));
    if (mine !== turn) return done?.();
    setState({ user, role: null, personId: null, restricted: !!access?.restricted, lost: lostOf(lost, user?.email?.toLowerCase()), status: user ? 'connecting' : 'signed-out', error: null, authKnown: true, tester: null, practice });
    retries = 0;
    if (user) gateMsg = '';
    if (user) kv.del('needRelogin').then(emit).catch(() => {});
    if (user) startListeners();
    else stopListeners();
    done?.();
    if (signingIn === now) signingIn = null;
  });
  window.addEventListener('online', () => {
    flushCarry();
    if (state.user && !HELD && retries && !listenRoot) {
      retries = 0; // 剛才因為訊號差確認不了權限：有網路了就再試
      startListeners();
    }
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
const REFUSED = '沒有上傳成功，還存在這支手機。請聯絡管理員';
const ROUTE_MAX = 2000; // firestore.rules 的路線點數上限
const DELETED = '雲端已經沒有這個案件（可能被管理員刪除），這次的修改沒有上傳';
// 送出失敗是不是因為案件已被刪除（規則先擋下，錯誤和沒有權限一樣，所以再讀一次確認）。
// 是的話把剛存回手機的那份和航跡也拿掉，不要留下只在這支手機看得到的案件。
// 不能刪的：還在等核對的（stash，核對時會連同航跡改成「只在這支手機」）、已經改成只在這支手機的（release），
// 以及切換練習模式後同代號的另一份
// 雲端從來沒有過的新案件（第一次上傳就被拒）不是被刪除：這支手機的是唯一一份，改回只存在手機
const newCases = new Set(); // 這次開 App 送出、伺服器還沒接受的新案件
const neverUploaded = async (id) => newCases.has(id) || (await listQueued()).some(([, q]) => q.id === id && q.created);
async function keepOnPhone(id) {
  const c = await local.get('cases', id);
  if (c?._sync?.source !== 'cloud') return;
  await local.put('cases', { ...phoneOnly(c), ...(isPractice(c) ? copySync(c) : {}) });
  log.warn('上傳', `「${c.meta?.name || id}」沒有上傳成功，改回只存在這支手機`);
  scheduleRefresh();
}
async function gone(e, ref) {
  if (!['permission-denied', 'not-found'].includes(e.code)) return false;
  const latest = await readLatest(ref);
  if (!latest && (await neverUploaded(ref.id))) {
    await keepOnPhone(ref.id);
    return false;
  }
  if (latest !== null) return false;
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
// 正式案件每次送出都在同一批附上修改歷史（js/lib/caseHistory.js），一起成功或一起失敗。kind：'edit'，還原時是 'restore'
//   together：一起保留或一起蓋掉的最上層欄位，見 planSave
//   mustRead：一定要讀到雲端最新的內容才存（還原用），讀不到就不存
//   cloudRoutes：手機上沒有這個案件時，雲端現有的路線（匯入備份用），才知道要刪哪些、改之前是什麼
export async function saveAndUpload(c, routeChange, { base, norm, ask = conflictBox, kind = 'edit', cloudRoutes, mustRead = false, together } = {}) {
  // 儲存要等雲端回應。等待期間雲端資料被清掉（失去權限、登出）或不再參與這個案件，就不寫回手機、也不送出
  const mark = () => clears + (drops.get(c.id) || 0);
  const started = mark();
  const dropsAtStart = drops.get(c.id);
  const cut = () => ({ uploaded: false, blocked: true, reason: drops.get(c.id) !== dropsAtStart ? OUT : '儲存時帳號的登入或權限有變動，這次沒有存進去' });
  const keep = async (rec) => {
    if (mark() !== started) return false;
    await local.put('cases', rec);
    return true;
  };
  // 剛打開 App、還在清離線快取：等登入狀態和角色確認好，不要當成沒登入
  if (signingIn) {
    const pendingUser = auth.currentUser;
    await signingIn;
    for (const end = Date.now() + 8000; state.user && !state.role && state.status === 'connecting' && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
    if (pendingUser && auth.currentUser !== pendingUser) return cut();
  }
  let prev = (await local.get('cases', c.id)) || {};
  c = { ...omitAccess(freshenRoutes(c, prev)), ...pickAccess(prev) }; // 參與者名單、結案時間不從這裡改
  // 還沒上過雲端的案件（只在這支手機、或舊版 Drive 來的）一律整份上傳
  const fromCloud = prev._sync?.source === 'cloud' && prev._sync?.updatedAt;
  const partial = fromCloud && routeChange !== 'all';
  // 路線：雲端只動 routeChange 指明的；存回本機的（包含下面只存手機的情況）以手機目前的為底，不用 c 裡開頁時的舊路線
  const routePlan = () => planRoutes({ current: routeChange === 'all' && !fromCloud ? cloudRoutes : prev.id ? prev.routes || [] : undefined, next: c.routes, fromCloud, change: routeChange });
  const was = baseOf(base === undefined ? prev : base);
  // 只存手機時：有改的欄位套到手機目前的版本上，並記下改之前的雲端版本，之後上傳才知道改了哪些
  // （手機上已經有只存手機的修改時，要和表單開啟時的那份比，改回原樣才存得進去）
  const from = prev._localEdit ? (base === undefined ? prev : base) : was;
  const mine = { ...(partial ? applyChanges(prev, planSave({ base: from, next: c, current: prev, norm }).changes) : c), routes: routePlan().routes };
  const onPhone = { ...mine, _sync: prev._sync, _localEdit: true, ...(fromCloud ? { _base: prev._localEdit ? prev._base : stripLocal(prev) } : {}) };
  if (!state.user) {
    if (!(await keep(onPhone))) return cut();
    return { uploaded: false, reason: fromCloud ? '尚未登入，只存在這支手機。登入後請重新儲存' : '尚未登入，只存在這支手機。登入後可以從摘要上傳' };
  }
  // 角色還沒讀到前不知道該寫正式還是練習資料，先只存手機
  if (!state.role) {
    if (!(await keep(onPhone))) return cut();
    return { uploaded: false, reason: '還在確認帳號權限，已存在手機。連上雲端後請再儲存一次' };
  }
  const errors = validateCase(c);
  if (errors.length) return { uploaded: false, blocked: true, reason: errors.join('；') };
  // 開頁時還在雲端、現在手機上已經沒有，或改成只在這支手機：編輯期間被刪除了，不要整份傳回去
  if (prev._sync?.source !== 'cloud' && base?._sync?.source === 'cloud') return { uploaded: false, blocked: true, reason: mineOnly() ? OUT : DELETED };
  if (HELD) {
    if (!(await keep({ ...onPhone, updatedAt: new Date().toISOString(), updatedBy: email() }))) return cut();
    return { uploaded: false, reason: '雲端已更換，先存在這支手機。連上網路、切換並重新登入後會核對' };
  }
  // 剛換雲端、這個案件還沒從新雲端讀到：先存手機並更新備份，核對時才不會用舊的蓋掉
  const unread = casesRoot() === 'cases' && prev._sync?.source === 'cloud' && (prev._sync.root || 'cases') === 'cases' && !caseCache.get(c.id)?.data;
  if (unread && (await notChecked())) {
    const kept = { ...onPhone, updatedAt: new Date().toISOString(), updatedBy: email() };
    if (!(await keep(kept))) return cut();
    await restash(kept);
    stash.add(c.id);
    return { uploaded: false, reason: '還在和新雲端核對，先存在這支手機。核對後如果和雲端不同，會另存一份' };
  }
  // 不同一份的案件不上傳：練習模式下，手機上原本就有、還沒上傳的案件（多半是正式案件）不能送進練習資料；
  // 從另一份鏡像來的也一樣（切換中晚到的）
  const root = casesRoot();
  // （練習案件另存的版本有記 root，可以再傳回練習資料）
  if ((root === PRACTICE_ROOT && prev.id && prev._sync?.source !== 'cloud' && prev._sync?.root !== root) || (prev._sync?.root && prev._sync.root !== root)) {
    if (!(await keep({ ...mine, _sync: prev._sync }))) return cut();
    return { uploaded: false, reason: root === PRACTICE_ROOT ? '這是手機上的正式案件，練習模式下不會上傳。請先關掉練習模式再儲存' : '這是練習資料的案件，不會上傳到正式案件' };
  }
  if (mineOnly(root) && !fromCloud) {
    if (!(await keep({ ...mine, _sync: prev._sync?.source === 'cloud' ? undefined : prev._sync }))) return cut();
    return { uploaded: false, reason: `${ONLY_STAFF}，這份只存在這支手機` };
  }
  // 結案後隊員只能補檢討報告。rec：目前知道的最新版本
  const locked = (rec) => root === 'cases' && !!fromCloud && !caps({ ...rec, _sync: prev._sync }).edit;
  const refuse = (rec) => ({ uploaded: false, blocked: true, reason: caps({ ...rec, _sync: prev._sync }).read ? CLOSED : OUT });
  if (locked(prev) && (!partial || routeChange || !caps(prev).debrief)) return refuse(prev);
  const ref = doc(fs, root, c.id);
  const stamp = { updatedAt: new Date().toISOString(), updatedBy: email() };
  const batch = writeBatch(fs);
  const done = { before: {}, changes: [] }; // 給修改歷史：改之前的案件、送出的欄位
  let caseWrite = false; // 有沒有要改案件內容，或只有路線
  let body = stripLocal(c);
  let keptTheirs = false;
  let labels = [];
  let lead = null; // 寫案件本身；extra 是要一起寫的欄位
  if (!partial) {
    // 整份寫入。雲端可能已經有這個案件（匯入備份、手機上不知道的）：參與者名單、結案時間沿用雲端的，
    // 所以只列出要寫的欄位，不整份蓋掉；備份裡沒有的欄位要明講刪除
    const now = prev.id || routeChange === 'all' ? await readLatest(ref) : undefined;
    // 匯入備份會整份蓋掉：不知道雲端現在的內容就留不下「修改前」，以後救不回來
    if (now === undefined && routeChange === 'all' && !fromCloud && root === 'cases') return { uploaded: false, blocked: true, reason: '要先確認雲端有沒有這個案件才能匯入，請到訊號好的地方再試一次' };
    body = omitAccess(body);
    const had = omitAccess(now || (fromCloud && now !== null ? stripLocal(prev) : {}));
    done.before = had;
    done.changes = changedFields(had, body);
    if (!had.id || done.changes.length) {
      const data = Object.fromEntries(Object.entries(encode({ ...body, ...stamp })).filter(([, v]) => v !== undefined));
      for (const k of Object.keys(had)) if (!(k in data)) data[k] = deleteField();
      lead = (extra) => batch.set(ref, { ...data, ...extra }, { mergeFields: Object.keys({ ...data, ...extra }).map((k) => new FieldPath(k)) });
      caseWrite = true;
      labels = ['整份案件內容'];
    }
    if (now !== null) body = { ...body, ...pickAccess(now || (fromCloud ? prev : null)) };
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
      if (!read && mustRead) return { uploaded: false, blocked: true, reason: typeof mustRead === 'string' ? mustRead : RESTORE_ONLINE }; // 可以給自己的說明
      latest = read || latest; // 這次沒讀到就用上次讀到的，不要當成對方沒改
      const plan = planSave({ base: was || (latest ? null : {}), next: c, current: latest || known, norm, together });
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
    if (mark() !== started) return cut(); // 還沒送出就先停
    if (locked(latest || prev) || locked(prev)) {
      const rec = locked(latest || prev) ? latest || prev : prev;
      const other = changes.filter((x) => x.path[0] !== 'debrief' && x.path.join('.') !== 'meta.updated');
      if (other.length || routeChange || !caps({ ...rec, _sync: prev._sync }).debrief) return refuse(rec);
      changes = changes.filter((x) => x.path[0] === 'debrief');
    }
    if (changes.length) {
      labels = fieldLabels(changes);
      const fields = changes.flatMap(({ path, value }) => [new FieldPath(...path), value === undefined ? deleteField() : encode(value)]);
      lead = (extra) => batch.update(ref, ...fields, ...Object.entries({ ...stamp, ...extra }).flat());
      caseWrite = true;
      done.before = latest || known;
      done.changes = changes;
    }
    prev = (await local.get('cases', c.id)) || prev; // 等待期間背景同步可能更新過
    const newest = latest && String(latest.updatedAt || '') >= String(prev.updatedAt || '') ? latest : baseOf(prev) || c;
    body = stripLocal(applyChanges(newest, changes));
  }
  if (mark() !== started) return cut();
  const plan = routePlan();
  const long = plan.write.find((r) => r.points?.length > ROUTE_MAX);
  if (long) return { uploaded: false, blocked: true, reason: `路線「${long.name || '未命名'}」有 ${long.points.length} 個點，超過雲端上限 ${ROUTE_MAX} 個，沒有儲存。請先刪掉或縮短這條路線` };
  let changed = caseWrite || plan.write.length > 0 || plan.remove.length > 0;
  const write = plan.write.map((r) => ({ ...r, created: r.created || new Date().toISOString(), by: r.by || email() }));
  let check = null;
  if (changed) {
    try {
      // 還沒上過雲端的，手機上的路線不是「修改前」；雲端有沒有要看 cloudRoutes
      const before = fromCloud ? prev.routes : cloudRoutes;
      const rev = buildRev({ ...done, routes: { before, write, remove: plan.remove }, kind, by: email(), byName: myName() });
      if (isEmptyRev(rev)) changed = false; // 只有自動更新的日期不同，或重送雲端已經有的路線
      else check = addHistory(batch, ref, rev, lead);
    } catch (e) {
      if (!(e instanceof TooBig)) throw e;
      return { uploaded: false, blocked: true, reason: routeChange === 'all' ? '這次匯入會換掉的內容太多，沒辦法留下修改紀錄，所以沒有匯入。請先到地圖頁把不要的路線一條一條刪掉，再匯入一次' : e.message };
    }
  }
  for (const r of write) batch.set(doc(fs, root, c.id, 'routes', r.id), encode(r));
  for (const id of plan.remove) batch.delete(doc(fs, root, c.id, 'routes', id));

  const saved = await keep({ ...body, routes: plan.routes, _sync: { source: 'cloud', root, updatedAt: fromCloud ? prev._sync.updatedAt : null, stamp: prev._sync?.stamp, loaded: prev._sync?.source === 'cloud' ? prev._sync.loaded : ALL_LOADED } });
  if (!saved) return cut();
  const name = c.meta?.name || c.id;
  if (!changed) return { uploaded: true, keptTheirs, unchanged: true };
  if (plan.write.length || plan.remove.length) labels = [...labels, '搜救路線'];
  if (!fromCloud) newCases.add(c.id);
  const all = batch.commit();
  if (!fromCloud) all.then(() => newCases.delete(c.id), () => {});
  const q = trackWrite(all, { id: c.id, name, what: labels, check, created: !fromCloud });
  // 離線時 Firestore 會排隊，不等伺服器回應
  if (!navigator.onLine) {
    all.then(() => log.info('上傳', `「${name}」已在連線後上傳`)).catch(async (e) => {
      const deleted = !mineOnly(root) && (await gone(e, ref)); // 只能看自己的案件時由 trackWrite 說明
      log.warn('上傳', `「${name}」上傳失敗`, deleted ? DELETED : e.message);
      if (deleted) toast(`「${name}」：${DELETED}`, 8000);
      else if (!fromCloud && e.code === 'permission-denied') toast(`「${name}」${REFUSED}`, 8000);
    });
    log.info('上傳', `「${name}」先存在手機，連線後自動上傳`);
    return { uploaded: false, keptTheirs, reason: '目前離線，已存在手機，連線後會自動上傳' };
  }
  try {
    await within(all, 15000);
    log.info('上傳', `「${name}」已上傳`);
    return { uploaded: true, keptTheirs };
  } catch (e) {
    const why = e.code === 'permission-denied' && mineOnly(root) ? await whyRefused(c.id) : null;
    if (why) {
      log.warn('上傳', `「${name}」上傳失敗`, why);
      if (why === CLOSED) await restoreServer(c.id);
      else if (accessOk && memberOk) await dropCase(c.id);
      return { uploaded: false, blocked: true, reason: why };
    }
    if (e.message === 'timeout') q.waiting = false; // 之後才被拒絕的話，另外提醒
    if (await gone(e, ref)) {
      log.warn('上傳', `「${name}」上傳失敗`, DELETED);
      return { uploaded: false, blocked: true, reason: DELETED };
    }
    const denied = e.code === 'permission-denied';
    log.warn('上傳', `「${name}」${denied ? '沒有權限上傳' : '上傳較慢，連線穩定後會自動完成'}`, e.message);
    return { uploaded: false, keptTheirs, reason: denied ? (fromCloud ? '沒有權限上傳，請聯絡管理員' : `這個案件${REFUSED}`) : '網路不穩，已存在手機，連線穩定後會自動上傳' };
  }
}

// 等雲端寫入：離線時 Firestore 會排隊，不等伺服器回應
async function settle(write, what, id, check) {
  const q = trackWrite(write, { id, what: [what], check });
  if (!navigator.onLine) {
    write.then(() => log.info('上傳', `${what}已在連線後上傳`)).catch((e) => log.warn('上傳', `${what}上傳失敗`, e.message));
    return { uploaded: false, reason: '目前離線，連線後會自動上傳' };
  }
  try {
    await within(write, 15000);
    log.info('上傳', `${what}已上傳`);
    return { uploaded: true };
  } catch (e) {
    const denied = e.code === 'permission-denied';
    if (e.message === 'timeout') q.waiting = false;
    const why = denied ? await whyRefused(id) : null;
    log.warn('上傳', `${what}${denied ? '沒有權限上傳' : '上傳較慢，連線穩定後會自動完成'}`, e.message);
    return { uploaded: false, denied, reason: why || (denied ? '沒有權限上傳，請聯絡管理員' : '網路不穩，連線穩定後會自動上傳') };
  }
}

// ---------- 修改歷史（cases/{id}/history） ----------
// 把紀錄加進同一批，並讓案件的 lastRev 指到它（規則靠這個確認每次修改都有留紀錄）。練習資料沒有歷史。
// lead(欄位)：寫案件本身，連同要多寫的欄位；沒有改案件內容時不給。回傳之後怎麼確認有沒有送達
function addHistory(batch, ref, rev, lead) {
  if (!ref.path.startsWith('cases/')) {
    lead?.({});
    return null;
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  const at = doc(ref, 'history', id);
  lead ? lead({ lastRev: id }) : batch.update(ref, 'lastRev', id);
  batch.set(at, { ...encode(rev), at: serverTimestamp() });
  return { path: at.path };
}
const getIn = (o, path) => path.reduce((x, k) => x?.[k], o);

const RESTORE_ONLINE = '要連上網路、讀到雲端最新的內容才能還原，請到訊號好的地方再試一次';
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export const HISTORY_PAGE = 20;
// 新的在前，一次一頁。after：上一頁的最後一筆。離線時只有手機快取裡的
export async function listHistory(id, after = null) {
  const snap = await getDocs(query(collection(fs, 'cases', id, 'history'), orderBy('at', 'desc'), ...(after ? [startAfter(after.snap)] : []), limit(HISTORY_PAGE)));
  const list = snap.docs.map((d) => ({ ...tidyRev(decode(d.data({ serverTimestamps: 'estimate' }))), id: d.id, pending: !!d.metadata.hasPendingWrites, snap: d }));
  return Object.assign(list, { fromCache: !!snap.metadata.fromCache }); // fromCache：只有手機裡的，可能不完整
}

// 還原一筆紀錄裡選的欄位（paths：'subject.age'）與路線（routeIds），走一般的存檔：後來有人又改過就先問，並留下一筆 restore 紀錄。
// 回傳和 saveAndUpload 一樣；nothing: true 代表目前的內容已經和修改前一樣
export async function restoreRev(id, rev, { paths = [], routeIds = [], ask = restoreBox } = {}) {
  if (!(await local.get('cases', id))) return { uploaded: false, blocked: true, reason: '找不到這個案件' };
  // 還原是寫回舊內容，一定要先知道雲端現在的樣子，才不會悄悄蓋掉別人後來的修改
  const latest = await readLatest(doc(fs, 'cases', id));
  if (!latest) return { uploaded: false, blocked: true, reason: latest === null ? DELETED : RESTORE_ONLINE };
  const lost = restoreChanges(rev, paths).find((x) => x.path.length > 1 && !isPlain(getIn(latest, x.path.slice(0, -1))));
  if (lost) return { uploaded: false, blocked: true, reason: '這個項目所在的整區資料後來被清掉了，只還原其中一欄會不完整。請先找到清掉它的那一筆紀錄還原' };
  // 手機上的路線可能是舊的，先讀到最新的才知道有沒有人又改過
  if (routeIds.length && !(await freshRoutes(id))) return { uploaded: false, blocked: true, reason: RESTORE_ONLINE };
  const c = await local.get('cases', id);
  if (!caps(c).restore) return { uploaded: false, blocked: true, reason: isClosed(c) ? CLOSED : '只有帶隊官、記錄人和幹部能還原' };
  // 路線：和這筆紀錄修改後的內容不同，就是後來又改過
  const now = new Map((c.routes || []).map((r) => [r.id, r]));
  let routes = restoreRoutes(rev, routeIds).filter((x) => (x.set ? !sameValue(x.set, now.get(x.set.id)) : now.has(x.remove)));
  const idOf = (x) => x.set?.id || x.remove;
  const after = new Map(rev.routes.map((r) => [r.id, r.after]));
  const later = rev.truncated ? [] : routes.filter((x) => !sameValue(after.get(idOf(x)), now.get(idOf(x))));
  let keptTheirs = false;
  if (later.length) {
    const answer = await ask(later.map((x) => `路線「${(now.get(idOf(x)) || x.set).name || '未命名'}」`));
    if (!answer) return { uploaded: false, blocked: true, reason: '沒有還原' };
    keptTheirs = answer === 'theirs';
    if (keptTheirs) routes = routes.filter((x) => !later.includes(x));
  }
  // 欄位：以「這筆紀錄修改後的內容」當作開頁時的版本，存檔時就會發現後來又改過的
  const back = restoreChanges(rev, paths);
  const asAfter = (x) => (rev.truncated ? x : applyChanges(x, rev.changes.filter((r) => paths.includes(r.path.join('.'))).map((r) => ({ path: r.path, value: r.after }))));
  const base = c._localEdit ? { ...c, _base: c._base && asAfter(c._base) } : asAfter(c);
  const r = await saveAndUpload(applyChanges(c, back), routes.length ? routes : undefined, { base, ask, kind: 'restore', mustRead: true });
  return { ...r, keptTheirs: keptTheirs || !!r.keptTheirs, nothing: !!r.unchanged && !keptTheirs && !r.keptTheirs };
}

// ---------- 參與的人、結案（要連線，等伺服器確認） ----------
// also(batch)：把要一起寫的其他文件加進同一批
async function changeCase(id, kind, build, also = null) {
  if (!state.user) throw new Error('請先登入');
  if (!navigator.onLine) throw new Error('要連上網路才能修改，請到訊號好的地方再試一次');
  if (HELD || casesRoot() !== 'cases') throw new Error(HELD ? '雲端已更換，請先切換並重新登入' : '練習資料沒有這個功能');
  const ref = doc(fs, 'cases', id);
  const latest = await readLatest(ref);
  if (latest === null) throw new Error('雲端已經沒有這個案件');
  if (!latest) throw new Error('讀不到雲端上的案件，請到訊號好的地方再試一次');
  const may = caps({ ...latest, _sync: { source: 'cloud' } });
  const fields = build(latest, may);
  const batch = writeBatch(fs);
  await also?.(batch);
  const all = Object.entries(fields).filter(([k]) => !k.startsWith('updated')).map(([k, v]) => ({ path: k.split('.'), value: v }));
  const changes = all.filter((x) => !sameValue(getIn(latest, x.path), x.value));
  if (!changes.length) return; // 改了又改回來：雲端已經是這樣
  const rev = buildRev({ before: latest, changes, kind, by: email(), byName: myName() });
  addHistory(batch, ref, rev, (extra) => batch.update(ref, ...Object.entries({ ...fields, ...extra }).flatMap(([k, v]) => [k, v === undefined ? deleteField() : v])));
  aclBusy.add(id);
  try {
    await within(batch.commit(), 15000);
  } catch (e) {
    if (e.message === 'timeout') throw new Error('網路不穩，還不確定有沒有存好，請稍後再打開這一頁確認', { cause: e });
    throw new Error(e.code === 'permission-denied' ? '雲端沒有接受。請確認手機的日期與時間是自動設定，或請幹部幫忙' : e.message, { cause: e });
  } finally {
    aclBusy.delete(id);
    rightsChanged();
  }
  scheduleRefresh();
}

const aclOf = ({ aclLeaders = [], aclRecorders = [], aclPeople = [] } = {}) => JSON.stringify([aclLeaders, [...aclRecorders].sort(), [...aclPeople].sort()]);
// 設定參與的人。只寫名單的欄位，不算案件內容有更新。
// names：{ 人員編號: 姓名 }；base：打開頁面時的案件，和雲端現在的名單不同就不存，免得蓋掉別人剛改的
export async function setCaseAccess(id, picked, { names = {}, base = null } = {}) {
  if (!picked.leaders?.length) throw new Error('至少要有一位帶隊官');
  await changeCase(id, 'access', (latest, may) => {
    if (!may.manage) throw new Error('只有幹部和帶隊官能修改參與的人');
    if (base && aclOf(base) !== aclOf(latest)) throw new Error('名單剛剛被別人改過，請重新打開這一頁再修改');
    return accessPeople(picked, { ...latest.aclNames, ...names });
  });
  log.info('案件', '已更新參與的人', id);
}
// 一個案件的每一梯召集：第一梯的編號就是案件編號，之後的用 caseId 查
async function noticesOf(id, one = getDoc, many = getDocs) {
  const [first, later] = await Promise.all([one(doc(fs, 'notices', id)), many(query(collection(fs, 'notices'), where('caseId', '==', id)))]);
  return [...(first.exists() ? [first] : []), ...later.docs];
}
// 結案。還在讓人報名的召集一起結束，不另外通知
export async function closeCase(id) {
  // 還開著的每一梯。沒有召集、或規則還沒部署就是空的；其他原因讀不到就不結案，免得召集還開著
  const read = () => within(noticesOf(id, getDocFromServer, getDocsFromServer), 15000).then((list) => list.filter((d) => d.data().status === 'open'), (e) => {
    if (e.code === 'permission-denied') return [];
    throw new Error('讀不到這個案件的召集，沒有結案。請到訊號好的地方再試一次', { cause: e });
  });
  const end = (d) => ({ status: 'ended', rev: d.data().rev + 1, updatedAt: serverTimestamp(), by: email() });
  const revs = (list) => list.map((d) => `${d.id}:${d.data().rev}`).join();
  for (let turn = 1; ; turn++) {
    let seen = null;
    try {
      await changeCase(id, 'close', (latest, may) => {
        if (!may.close) throw new Error(isClosed(latest) ? '這個案件已經結案' : '只有幹部和帶隊官能結案');
        return { 'meta.status': '結案', closedAtMs: Date.now(), updatedAt: new Date().toISOString(), updatedBy: email() };
      }, async (batch) => {
        seen = await read();
        for (const d of seen) batch.update(d.ref, end(d));
      });
      // 結案的同時別人剛好按下發送：再看一次
      for (const d of await read().catch(() => [])) await updateDoc(d.ref, end(d)).catch((e) => log.warn('案件', '結案後召集沒有結束', e.message));
      break;
    } catch (e) {
      // 剛好有人報名審核，召集的 rev 變了：重讀再做
      const moved = e.cause?.code === 'permission-denied' && seen && turn < 4 && revs(await read().catch(() => [])) !== revs(seen);
      if (!moved) throw e;
    }
  }
  log.info('案件', '結案', id);
}
export async function reopenCase(id) {
  await changeCase(id, 'reopen', (latest, may) => {
    if (!may.reopen) throw new Error(isClosed(latest) ? '只有幹部能重新開案' : '這個案件沒有結案');
    return { 'meta.status': latest.found ? '已尋獲' : '搜索中', closedAtMs: undefined, updatedAt: new Date().toISOString(), updatedBy: email() };
  });
  log.info('案件', '重新開案', id);
}

// 把本機匯入的航跡分享給全隊（精簡點數後存到 cases/{id}/tracks）
export async function shareTrack(t) {
  if (!state.user) throw new Error('請先登入');
  if (!(await mayEdit(t.caseId))) return { uploaded: false, reason: '這個案件已結案，航跡只存在這支手機' };
  const data = slimTracks(t.data);
  const body = encode({ name: t.name, data, pointCount: pointCount(data), added: t.added || new Date().toISOString(), by: email(), ...(t.color ? { color: t.color } : {}), ...(t.team ? { team: t.team } : {}), ...(t.date ? { date: t.date } : {}) });
  if (JSON.stringify(body).length > 900 * 1024) throw new Error('航跡太大，無法分享');
  const ref = doc(collection(fs, casesRoot(), t.caseId, 'tracks'));
  const write = setDoc(ref, body);
  // 先換成雲端那份，離線時地圖也會顯示為已分享
  await local.put('tracks', { ...decode(body), id: ref.id, cloudId: ref.id, caseId: t.caseId, hidden: t.hidden || false });
  if (!t.cloudId) await local.delete('tracks', t.id);
  const r = await settle(write, `航跡「${t.name}」`, t.caseId, { path: ref.path });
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

// 已結案（只能看）的案件：雲端上的航跡不能改
const mayEdit = async (id) => caps(await local.get('cases', id)).edit;
const VIEW_ONLY = '這個案件已結案，只能看';

// 航跡顏色：已分享的改雲端那份（全隊一起換），只在這支手機的改本機
export async function setTrackColor(t, color) {
  if (HELD && t.cloudId) return { uploaded: false, reason: HELD_TRACK };
  if (t.cloudId && !(await mayEdit(t.caseId))) return { uploaded: false, reason: VIEW_ONLY };
  await local.put('tracks', { ...t, color });
  if (!t.cloudId || (await carriedTrack(t, { color }, { merge: true }))) return { uploaded: true };
  const ref = doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId);
  const r = await settle(setDoc(ref, { color }, { merge: true }), `航跡「${t.name}」顏色`, t.caseId, { path: ref.path, fields: { color } });
  if (r.denied) await local.put('tracks', t);
  return r;
}

export async function resetTrackColor(t) {
  if (t.cloudId && HELD) return { uploaded: false, reason: HELD_TRACK };
  if (t.cloudId && !(await mayEdit(t.caseId))) return { uploaded: false, reason: VIEW_ONLY };
  const path = [casesRoot(), t.caseId, 'tracks', t.cloudId];
  if (t.cloudId && await getCarry(path.join('/'))) {
    return { uploaded: false, reason: '這份航跡還沒補傳，請連線同步後再試' };
  }
  let previous;
  const changed = await local.update('tracks', t.id, (current) => {
    if (!current || current.cloudId !== t.cloudId) return;
    previous = current.color;
    delete current.color;
    return current;
  });
  if (!changed) return { uploaded: false, reason: '航跡已變更，請重新開啟清單' };
  if (!t.cloudId) return { uploaded: true };
  const ref = doc(fs, ...path);
  const write = updateDoc(ref, { color: deleteField() });
  write.catch(() => local.update('tracks', t.id, (cur) =>
    cur && cur.cloudId === t.cloudId && !cur.color && previous ? { ...cur, color: previous } : undefined));
  return settle(write, '恢復航跡預設顏色', t.caseId, { path: ref.path, fields: { color: null } });
}

// 編輯時只送出實際改過的欄位，避免用舊表單蓋掉隊友剛改的資料。
export async function updateTrackMeta(t, patch) {
  if (HELD && t.cloudId) return { uploaded: false, reason: HELD_TRACK };
  if (t.cloudId && !(await mayEdit(t.caseId))) return { uploaded: false, reason: VIEW_ONLY };
  const fields = {};
  for (const [key, clean] of Object.entries({ name: cleanTrackName, team: cleanTeam, date: cleanDate })) {
    if (!(key in patch)) continue;
    const value = clean(patch[key]);
    if (key === 'name' && !value) return { uploaded: false, reason: '請輸入名稱' };
    if (value !== (t[key] ?? '')) fields[key] = value;
  }
  if (!Object.keys(fields).length) return { uploaded: true };
  let old;
  const changed = await local.update('tracks', t.id, (cur) => {
    if (!cur || cur.cloudId !== t.cloudId || cur.caseId !== t.caseId) return;
    old = cur;
    return { ...cur, ...fields };
  });
  if (!changed) return { uploaded: false, reason: '這份航跡已不存在' };
  if (!t.cloudId || (await carriedTrack(t, fields, { merge: true }))) return { uploaded: true };
  const ref = doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId);
  const write = updateDoc(ref, fields).catch(async (err) => {
    await local.update('tracks', t.id, (cur) => {
      if (!cur || cur.cloudId !== t.cloudId || cur.caseId !== t.caseId) return;
      for (const [key, value] of Object.entries(fields)) {
        if (cur[key] !== value) continue;
        if (key in old) cur[key] = old[key];
        else delete cur[key];
      }
      return cur;
    });
    throw err;
  });
  return settle(write, '編輯航跡', t.caseId, { path: ref.path, fields });
}

export async function deleteTrack(t) {
  if (!t.cloudId) return local.delete('tracks', t.id);
  if (HELD) throw new Error(HELD_TRACK);
  if (!(await mayEdit(t.caseId))) throw new Error(VIEW_ONLY);
  if (await carriedTrack(t, null, { remove: true })) return local.delete('tracks', t.id);
  const ref = doc(fs, casesRoot(), t.caseId, 'tracks', t.cloudId);
  const write = deleteDoc(ref);
  await local.delete('tracks', t.id);
  const r = await settle(write, `刪除航跡「${t.name}」`, t.caseId, { path: ref.path, gone: true });
  if (r.denied) {
    await local.put('tracks', t);
    throw new Error('只有上傳者、幹部或管理員能刪除這份航跡');
  }
}

// 手動「同步最新資料」：重新向伺服器拿一次，並上傳使用記錄
export async function syncNow() {
  if (!state.user) throw new Error('請先登入');
  if (!navigator.onLine) throw new Error('需要網路才能同步');
  await refreshAccess(); // 設定剛改過的話，先換成新的查法
  await switching;
  const target = casesQuery(casesRoot());
  const n = target ? (await getDocsFromServer(target)).size : 0;
  if (!listenRoot && state.status === 'error' && !HELD) {
    retries = 0; // 確認權限失敗太多次、監聽已停（reallyDenied）：重新開始，由監聽決定是不是已同步
    startListeners();
  } else {
    setState({ status: 'synced', error: null, lastSync: new Date().toISOString() });
    window.dispatchEvent(new Event('cloud-synced'));
  }
  await maybeUploadLogs(true);
  return n;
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
// 改名單時同一批寫一筆操作紀錄。只記帳號與身分，不記姓名
const memberLog = (batch, action, target, detail) =>
  batch.set(doc(collection(fs, 'audit')), { at: serverTimestamp(), by: email(), action: `member.${action}`, target, detail });

// from：改之前的身分，沒有就是新加入
export async function setMember(mail, data, { from = null } = {}) {
  if (!navigator.onLine) throw new Error('目前離線，沒有改。連上網路後再試一次。');
  const id = mail.trim().toLowerCase();
  const body = { role: data.role, addedBy: email(), addedAt: new Date().toISOString() };
  if (data.name) body.name = data.name;
  body.expiresAt = data.role === 'trainee' && data.expiresAt ? data.expiresAt : deleteField();
  body.via = deleteField(); // 批次加入的標記還在的話，規則不讓改（見 firestore.rules）
  const batch = writeBatch(fs);
  batch.set(doc(fs, 'members', id), body, { merge: true });
  memberLog(batch, from ? 'role' : 'add', id, { ...(from ? { from } : {}), role: data.role });
  await within(batch.commit(), 15000).catch((e) => {
    throw e.message === 'timeout' ? new Error('訊號太弱，還沒收到雲端的確認。訊號恢復後可能會自己送出，請等一下重新整理名單確認。') : e;
  });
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
  const r = await writeEach(plan.add, (m) => {
    const batch = writeBatch(fs); // 一人一批：名單和紀錄一起成功，單筆失敗不影響其他人
    batch.set(doc(fs, 'members', m.email), { role, name: m.name || '', via: 'batch', ...extra, ...stamp });
    memberLog(batch, 'add', m.email, { role, via: 'batch' });
    return batch.commit();
  }, { onProgress, isOnline: () => navigator.onLine });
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

export async function deleteCase(id, root = casesRoot()) {
  // 舊規則還沒有 marks 讀權時，先中止，避免其他子集合已經刪了一半。
  for (const sub of ['marks', 'routes', 'photoFull', 'photos', 'handshakes', 'tracks']) {
    const snap = await getDocs(collection(fs, root, id, sub)).catch((e) => {
      if (sub === 'photoFull' && e.code === 'permission-denied') return { docs: [] }; // 新格式的規則還沒部署，不會有資料
      throw e;
    });
    for (const d of snap.docs) await deleteDoc(d.ref);
  }
  // 修改歷史、報名只能和案件一起刪，或案件刪掉之後再刪：一批最多 500 筆，其餘分批清。
  // 召集和報名底下的聯絡資料、名單、補貼、家屬表單的待審資料也一起刪；出勤、積分、簽名是另外的集合，保留
  const subs = root === 'cases' ? ['history', 'signups', 'contacts', 'team', 'served', 'allowances', 'finance', 'intake'].map((sub) => query(collection(fs, root, id, sub), limit(499))) : [];
  if (root === 'cases') subs.push(query(collection(fs, 'familyLinks'), where('caseId', '==', id), limit(499))); // 家屬表單的案件代號
  if (root === 'cases') subs.push(query(collection(fs, 'pushJobs'), where('caseId', '==', id), limit(499))); // 編號固定，留著的話還原後就不能再發送
  const noRules = (e) => { // 有這些資料的規則還沒部署，不會有資料
    if (e.code === 'permission-denied') return { docs: [] };
    throw e;
  };
  const rest = async (max) => {
    const refs = [];
    for (const q of subs) if (refs.length < max) refs.push(...(await getDocs(q).catch(noRules)).docs.map((d) => d.ref));
    return refs.slice(0, max);
  };
  const first = writeBatch(fs).delete(doc(fs, root, id));
  const notices = root === 'cases' ? await noticesOf(id).catch((e) => noRules(e).docs) : [];
  for (const d of notices) first.delete(d.ref);
  for (const r of await rest(499 - notices.length)) first.delete(r);
  await first.commit();
  try {
    for (let left = await rest(499); left.length; left = await rest(499)) {
      const batch = writeBatch(fs);
      left.forEach((r) => batch.delete(r));
      await batch.commit();
    }
  } catch (e) {
    log.warn('案件', '案件已刪除，但底下的資料沒有清完', `${id}・${e.message}`);
    toast('案件已刪除，但部分報名或修改歷史還留在雲端，請告訴管理員這個案件代號：' + id, 10000);
  }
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
  if (!s.user && !s.authKnown) return '<h2>雲端同步</h2><p class="small" role="status">正在確認登入狀態…</p>';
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

// 沒有上傳成功的修改：留在案件目錄和同步頁，看過按「知道了」才收起來
export function lostCardHtml() {
  if (!state.lost.length) return '';
  return `<section class="card lost-card" id="lostCard" role="alert"><h2>有內容沒有上傳</h2>
    <ul>${state.lost.map((x) => `<li><b>${esc(x.name)}</b><br>${esc(x.why)}${x.what.length ? `<br><span class="small">內容：${esc(x.what.join('、'))}</span>` : ''}</li>`).join('')}</ul>
    <p class="small">需要的話，請告訴這個案件的帶隊官或幹部，請他們幫忙補上。</p>
    <button type="button" class="btn" style="width:100%;margin-top:10px" id="lostOk">知道了</button></section>`;
}
export function bindLostCard(el) {
  el.querySelector('#lostOk')?.addEventListener('click', async () => {
    await clearLost();
    el.querySelector('#lostCard')?.remove();
  });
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
      msg().textContent = err.code !== 'permission-denied' ? err.message : mineOnly() ? '暫時讀不到案件，正在重新確認權限' : '你的帳號不在成員名單內，請把 Gmail 告訴管理員';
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
