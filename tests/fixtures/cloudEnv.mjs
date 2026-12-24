// 讓 js/cloud.js、js/caseBackup.js 能在 node 裡跑：Firestore 與 IndexedDB 換成記憶體版，補上瀏覽器才有的全域物件。
// 先 import 這個檔，再用 await import() 載入要測的模組。
import { registerHooks } from 'node:module';

const swap = [
  [/\/vendor\/firebase\/firebase\.js$/, new URL('./fakeFirebase.mjs', import.meta.url).href],
  [/\/js\/memberCheck\.js$/, new URL('./fakeMemberCheck.mjs', import.meta.url).href],
  [/\/js\/db\.js$/, new URL('./memoryDb.mjs', import.meta.url).href],
];
registerHooks({
  resolve(spec, ctx, next) {
    const r = next(spec, ctx);
    const hit = swap.find(([re]) => re.test(r.url));
    return hit ? { ...r, url: hit[1] } : r;
  },
});

const define = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
const bus = new EventTarget();
define('window', globalThis);
for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) define(k, bus[k].bind(bus));
define('location', { hash: '', pathname: '/', search: '', origin: 'http://localhost', reload() {}, assign() {} });
define('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
define('navigator', { onLine: true, userAgent: 'node' });
define('document', { getElementById: () => ({}), querySelector: () => null, querySelectorAll: () => [] }); // toast 會用到
define('matchMedia', () => ({ matches: false }));
// saveAndUpload 的 15 秒逾時計時器不要讓測試程序等到它結束
const realTimeout = globalThis.setTimeout;
define('setTimeout', (fn, ms, ...a) => {
  const t = realTimeout(fn, ms, ...a);
  if (ms > 1000) t.unref();
  return t;
});

// 等背景同步跑完（監聽 → 寫回本機）。電腦忙的時候 20 毫秒不夠，測試會偶爾失敗
export const settle = () => new Promise((res) => realTimeout(res, 100));
