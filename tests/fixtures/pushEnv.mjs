// 讓 js/push.js 能在 node 裡跑：推播套件、通知權限、service worker 換成假的，設定檔補上測試用的公開金鑰。
// 要在 import js/push.js 之前載入。phone 是這支手機的狀態，測試直接改
import { registerHooks } from 'node:module';

export const phone = {};
export const resetPhone = () => Object.assign(phone, { fid: 'F'.repeat(22), permission: 'default', answer: 'granted', asked: 0, subscribed: false, stored: false, log: [], failRegister: false, failUnregister: false, loads: phone.loads || 0 });
resetPhone();

registerHooks({
  resolve(spec, ctx, next) {
    if (/\/vendor\/firebase\/messaging\.js$/.test(spec)) return { url: new URL('./fakeMessaging.mjs', import.meta.url).href, shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    const r = next(url, ctx);
    return /\/js\/config\.js$/.test(url) ? { ...r, source: String(r.source).replaceAll("vapid: ''", "vapid: 'TEST-PUBLIC-KEY'") } : r;
  },
});

const subscription = { unsubscribe: async () => { phone.log.push('unsubscribe'); phone.subscribed = false; return true; } };
export const registration = { scope: 'http://localhost/', pushManager: { getSubscription: async () => (phone.subscribed ? subscription : null) } };
const heard = [];
export const fromSw = (data, port) => heard.forEach((fn) => fn({ data, ports: port ? [port] : [] }));
const set = (o, k, v) => Object.defineProperty(o, k, { value: v, configurable: true, writable: true });
set(globalThis, 'Notification', { get permission() { return phone.permission; }, requestPermission: async () => { phone.asked++; phone.permission = phone.answer; return phone.permission; } });
set(globalThis, 'PushManager', class {});
set(navigator, 'serviceWorker', { ready: Promise.resolve(registration), addEventListener: (n, fn) => n === 'message' && heard.push(fn) });

// 推播套件自己的紀錄（7 天內登記過就不再訂閱）。只做 js/push.js 用到的：打開、清空
const asked = (result) => { const r = { result }; queueMicrotask(() => r.onsuccess?.()); return r; };
set(globalThis, 'indexedDB', { open: (name) => asked({
  close() {},
  transaction: () => {
    const tx = { objectStore: () => ({ clear: () => { if (name === 'firebase-messaging-database') phone.stored = false; } }) };
    queueMicrotask(() => tx.oncomplete?.());
    return tx;
  },
}) });
