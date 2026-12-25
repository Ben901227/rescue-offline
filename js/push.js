// 手機通知的開啟、關閉與登記。收到通知後的顯示在 sw.js，發送在後端 gas/推播.js。
// 每支手機一筆 devices/{編號} = { email, at, label }；編號（FID）由 Firebase 給，只用來發送，不寫進使用記錄。
// 推播套件另外打包（vendor/firebase/messaging.js），要用到時才載入，不拖慢開啟 App。
//
// 停止接收靠兩件事：刪掉雲端的登記、取消手機的訂閱。離線時只做得到後者，但這樣前一個帳號的通知就進不來了；
// 雲端留下的那筆，後端發送時會發現手機已失效而刪除，或由下一個開啟的帳號蓋掉。
import { FIREBASE, HELD, VAPID_KEY } from './config.js';
import { auth, state, email, isTrainee, onChange, beforeSignOut } from './cloud.js';
import { kv } from './db.js';
import * as log from './log.js';
import { commitSensitive } from './sensitive.js';

const KEY = 'pushDevice'; // kv：{ email, uid, fid, at：上次登記的時間, ok：雲端確定有了 }
const REFRESH = 86400000;
const WAIT = 30000;
let mine = null;
export async function reloadPush() {
  mine = (await kv.get(KEY).catch(() => null)) || null;
}
export const pushReady = reloadPush(); // 第一次畫畫面前先等它，pushState() 才知道有沒有開啟過
const remember = async (next) => {
  mine = next;
  await (next ? kv.set(KEY, next) : kv.del(KEY));
};

const supported = () => 'Notification' in globalThis && 'PushManager' in globalThis && !!navigator.serviceWorker;
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const installed = () => matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;

// 這個帳號能不能用通知。還沒設定公開金鑰（js/config.js 的 vapid）時整個功能不顯示
export const pushOffered = () => !!VAPID_KEY && !HELD && !!state.role && !isTrainee();

// 'on' 已開啟、'off' 還沒開啟、'blocked' 被手機封鎖、'needs-install' iPhone 要先加到主畫面、'unsupported' 這個瀏覽器不能用
export function pushState() {
  if (!supported()) return isApple() && !installed() ? 'needs-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && mine?.ok && mine.email === email() ? 'on' : 'off';
}

// 開啟、關閉、登出不能同時做，不然會留下對不起來的登記
let queue = Promise.resolve();
const inOrder = (fn) => {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
};
const within = (p, ms = WAIT) => {
  let timer;
  return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), ms); })]).finally(() => clearTimeout(timer));
};
const changed = () => window.dispatchEvent(new Event('push-changed'));

// 清掉推播套件「登記過」的紀錄（vendor/firebase/messaging.js 13.1.0 的資料庫）。更新套件時要確認名稱沒變
const SDK_DB = 'firebase-messaging-database';
const SDK_STORE = 'firebase-messaging-fid-registration-store';
const forget = () => new Promise((resolve, reject) => {
  const open = indexedDB.open(SDK_DB);
  open.onupgradeneeded = () => open.transaction.abort(); // 本來沒有就不要建立，會擋住套件自己建立
  open.onerror = () => reject(new Error('open'));
  open.onsuccess = () => {
    const done = (then) => () => (open.result.close(), then());
    try {
      const tx = open.result.transaction(SDK_STORE, 'readwrite');
      tx.objectStore(SDK_STORE).clear();
      tx.oncomplete = done(resolve);
      tx.onerror = tx.onabort = done(() => reject(new Error('clear')));
    } catch {
      done(() => reject(new Error('store')))();
    }
  };
});

let messaging = null;
// 向 Firebase 登記這支手機，回傳編號
async function subscribe() {
  const { initializeApp, getMessaging, register, unregister, onRegistered } = await import('../vendor/firebase/messaging.js');
  messaging ??= getMessaging(initializeApp(FIREBASE));
  const reg = await within(navigator.serviceWorker.ready);
  // 套件 7 天內不會重新訂閱，就算訂閱已經不在（登出、使用者清除）。要先取消登記，不然會顯示已開啟卻永遠收不到
  // Firebase 那邊刪不掉（例如後端已經先刪了）時，套件不會清自己的紀錄，只好由這裡清
  if (!(await reg.pushManager.getSubscription())) await within(unregister(messaging)).catch(() => within(forget(), 5000).catch(() => {}));
  const fid = await within(new Promise((resolve, reject) => {
    onRegistered(messaging, resolve);
    register(messaging, { serviceWorkerRegistration: reg, vapidKey: VAPID_KEY }).catch(reject);
  }));
  if (!(await reg.pushManager.getSubscription())) throw new Error('no subscription');
  return fid;
}

async function registerDevice() {
  const who = { email: email(), uid: auth.currentUser?.uid };
  if (!who.email || !who.uid) throw new Error('signed out');
  const fid = await subscribe();
  const old = mine?.email === who.email && mine.fid !== fid ? mine.fid : null;
  await remember({ ...who, fid, at: 0, ok: mine?.ok === true && mine.email === who.email }); // 先記下，之後登出才知道要刪哪一筆
  await commitSensitive([{ path: `devices/${fid}`, set: { email: who.email, label: log.deviceName().slice(0, 200) }, serverTime: ['at'] }], { uid: who.uid });
  await remember({ ...who, fid, at: Date.now(), ok: true });
  if (old) await commitSensitive([{ path: `devices/${old}`, delete: true }], { uid: who.uid }).catch(() => {});
}

// 取消手機的訂閱，這支手機就不再收到通知。做不到回傳 false
async function unsubscribe() {
  try {
    const sub = await (await within(navigator.serviceWorker.ready, 5000)).pushManager.getSubscription();
    return !sub || (await sub.unsubscribe());
  } catch {
    return false;
  }
}

async function release(ms) {
  if (!mine) return;
  const { fid, uid } = mine;
  // 換了人登入時，規則不允許刪前一個帳號的登記，只取消訂閱
  const gone = uid === auth.currentUser?.uid && (await commitSensitive([{ path: `devices/${fid}`, delete: true }], { ms, uid }).then(() => true, () => false));
  const quiet = supported() ? await unsubscribe() : true;
  if (!gone && !quiet) throw new Error('沒有關閉成功，請連上網路再試一次');
  await remember(null);
  changed();
}

// 一定要直接由按鈕呼叫：iPhone 只在按下的當下才會跳出詢問視窗，所以問之前不能等任何東西
export async function enablePush() {
  const answer = await Notification.requestPermission();
  if (answer !== 'granted') throw new Error('沒有允許通知，所以沒有開啟');
  const ok = await inOrder(() => registerDevice().then(() => true, (e) => {
    log.warn('通知', '開啟通知沒有成功', e.kind || e.code || e.name); // 不記訊息，裡面可能有手機編號
    return false;
  }));
  if (!ok) throw new Error('沒有開啟成功，請確認網路後再試一次');
  log.info('通知', '已開啟通知');
  changed();
}

export const disablePush = () => inOrder(() => release(10000));

// 打開 App 時確認登記還在：訂閱不見了、編號換了、或超過一天沒確認才真的去登記。沒開啟過的人什麼都不做
export const refreshDevice = () => inOrder(async () => {
  await reloadPush(); // 可能在另一個分頁關掉了
  if (!mine || !supported() || !email()) return;
  if (mine.email !== email() || isTrainee()) return release(5000);
  if (!pushOffered() || Notification.permission !== 'granted' || !navigator.onLine) return;
  const sub = await (await within(navigator.serviceWorker.ready)).pushManager.getSubscription();
  if (sub && mine.ok && Date.now() - mine.at < REFRESH) return;
  await registerDevice();
  changed();
}).catch((e) => log.warn('通知', '確認通知登記沒有成功', e.kind || e.code || e.name));

beforeSignOut.add(() => inOrder(() => (mine && mine.uid === auth.currentUser?.uid ? release(5000) : null)));

let last = '';
let timer = null;
const soon = () => {
  clearTimeout(timer);
  timer = setTimeout(refreshDevice, 5000); // 讓開啟 App 時的其他事先做
};
onChange((s) => {
  const now = `${s.user?.email}|${s.role}|${s.status}`;
  if (now === last) return;
  last = now;
  // 被移出名單或改成學員：馬上停止接收
  if (mine && mine.email === email() && (s.status === 'denied' || s.role === 'trainee')) inOrder(() => release(5000)).catch(() => {});
  else if (s.role) soon();
});
window.addEventListener('online', soon);

// 點了通知而 App 已經開著：sw.js 請畫面切到那一頁。只接受 App 內的位置
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type !== 'open' || typeof e.data.url !== 'string' || !e.data.url.startsWith('#/')) return;
  location.hash = e.data.url;
  e.ports[0]?.postMessage('ok');
});
