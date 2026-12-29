// 假 Firestore 加上人員資料測試要的部分：where 真的會篩選；一批寫入要嘛全成功、要嘛全失敗，並檢查 500 筆上限；
// 可以模擬伺服器拒絕、一直等不到回應、讀不到伺服器。
// 不改 fakeFirebase.mjs，用到的測試才 import 這個檔（要在載入 js/cloud.js 之前）
import { registerHooks } from 'node:module';
import * as fake from './fakeFirebase.mjs';
export * from './fakeFirebase.mjs';

export const batches = []; // 每一批送出幾筆
// queue：送出後連線斷了，手機先當成寫好並排隊；之後連上時 'accept' 會送到、'reject' 被規則拒絕、'stuck' 一直連不上
// cache：手機離線，單筆資料只讀得到快取，沒有的會丟錯
// silent：讀伺服器一直沒有回應；unsent：監聽收到的是還沒送到雲端的內容；breakWatch(集合)：監聽中斷
// deny：下一批被拒絕；hang：一直等不到回應；down：讀不到伺服器；onCommit：每一批送出前先執行
export const net = { deny: false, hang: false, down: false, onCommit: null, queue: null, cache: false, silent: false, unsent: false, breakWatch: (name) => [...watching].filter((w) => w.path.startsWith(name)).forEach((w) => (w.stop(), w.fail?.(err('unavailable')))) };
const watching = new Set();
let queued = null; // 排隊中的寫入送出之前，雲端原本的樣子
export const resetNet = () => {
  Object.assign(net, { deny: false, hang: false, down: false, onCommit: null, queue: null, cache: false, silent: false, unsent: false });
  queued = null;
  batches.length = 0;
};
const err = (code) => Object.assign(new Error(code), { code });

// 和真的一樣：terminate 之後，那一個 Firestore 不能再用，它的監聽也停了；要重新 initializeFirestore
const alive = (base) => {
  if (base?.dead) throw err('failed-precondition');
  return base;
};
const mark = (ref, base) => Object.assign(ref, { store: base?.store || base });
export const initializeFirestore = () => ({ path: '' });
export const terminate = async (store) => void (store.dead = true);
export const doc = (base, ...segs) => mark(fake.doc(alive(base), ...segs), base);
export const collection = (base, ...segs) => mark(fake.collection(alive(base), ...segs), base);
export const onSnapshot = (ref, ...args) => {
  const [next, fail] = args.filter((a) => typeof a === 'function');
  const w = { path: ref.path, fail };
  const off = fake.onSnapshot(ref, ...args.filter((a) => typeof a !== 'function'), (x) => {
    if (!ref.store?.dead) next(ref.isDoc && net.unsent ? { ...x, exists: x.exists, data: x.data, metadata: { ...x.metadata, hasPendingWrites: true } } : x);
  }, (e) => !ref.store?.dead && fail?.(e));
  w.stop = () => (watching.delete(w), off());
  watching.add(w);
  return w.stop;
};

export const where = (field, op, value) => ({ field, op, value });
const meets = (v, { op, value }) => (op === 'in' ? value.includes(v) : op === 'array-contains-any' ? Array.isArray(v) && v.some((x) => value.includes(x)) : v === value);
export const query = (ref, ...conds) => ({ ...ref, conds: [...(ref.conds || []), ...conds.filter((c) => c?.field)] });
const all = () => new Map(['people', 'peoplePrivate', 'activities', 'points', 'audit', 'members'].flatMap((c) => fake.remote.ids(c).map((id) => [`${c}/${id}`, fake.remote.get(`${c}/${id}`)])));
const meta = (fromCache) => ({ fromCache, hasPendingWrites: !!queued });
export async function getDocs(ref) {
  const snap = await fake.getDocs(ref);
  const docs = snap.docs.filter((d) => (ref.conds || []).every((c) => meets(d.data()[c.field], c)));
  return { ...snap, docs, size: docs.length, empty: !docs.length, metadata: meta(snap.metadata.fromCache) };
}
export async function getDocsFromServer(ref) {
  if (net.down) throw err('unavailable');
  return getDocs(ref);
}
export async function getDocFromServer(ref) {
  if (net.silent) return new Promise(() => {});
  if (net.down) throw err('unavailable');
  return { ...(await fake.getDocFromServer(ref)), metadata: meta(false) };
}
export async function getDoc(ref) {
  const snap = await fake.getDoc(ref);
  if (net.cache && !snap.exists()) throw err('unavailable'); // 和真的一樣：離線讀沒有快取的文件會失敗
  return { ...snap, metadata: meta(net.cache) };
}
export async function waitForPendingWrites() {
  if (!queued) return;
  if (net.queue === 'stuck') return new Promise(() => {});
  if (net.queue === 'reject') {
    for (const p of all().keys()) if (!queued.has(p)) fake.remote.deleteQuiet(p);
    for (const [p, d] of queued) fake.remote.setQuiet(p, d);
  }
  queued = null;
  net.queue = null;
}
// 假 Firestore 的 updateDoc 只收「欄位, 值, …」，這裡補上物件的寫法
const pairs = (args) => (args.length === 1 ? Object.entries(args[0]).flat() : args);
export const updateDoc = (ref, ...args) => fake.updateDoc(ref, ...pairs(args));
export function writeBatch() {
  const real = fake.writeBatch();
  let n = 0;
  const add = (op) => (...args) => (n++, real[op](...args), batch);
  const batch = {
    set: add('set'),
    update: (ref, ...args) => (n++, real.update(ref, ...pairs(args)), batch),
    delete: add('delete'),
    commit: async () => {
      if (n > 500) throw err('invalid-argument');
      batches.push(n);
      await net.onCommit?.(batches.length);
      if (net.hang) return new Promise(() => {});
      if (net.deny) throw err('permission-denied');
      const before = net.queue && all();
      await real.commit();
      if (before) {
        queued = before;
        return new Promise(() => {});
      }
    },
  };
  return batch;
}

registerHooks({
  resolve(spec, ctx, next) {
    return /\/vendor\/firebase\/firebase\.js$/.test(spec) ? { url: import.meta.url, format: 'module', shortCircuit: true } : next(spec, ctx);
  },
});
