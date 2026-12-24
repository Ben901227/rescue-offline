// 假 Firestore 加上人員資料測試要的部分：where 真的會篩選；一批寫入要嘛全成功、要嘛全失敗，並檢查 500 筆上限；
// 可以模擬伺服器拒絕、一直等不到回應、讀不到伺服器。
// 不改 fakeFirebase.mjs，用到的測試才 import 這個檔（要在載入 js/cloud.js 之前）
import { registerHooks } from 'node:module';
import * as fake from './fakeFirebase.mjs';
export * from './fakeFirebase.mjs';

export const batches = []; // 每一批送出幾筆
// deny：下一批被拒絕；hang：一直等不到回應；down：讀不到伺服器；onCommit：每一批送出前先執行
export const net = { deny: false, hang: false, down: false, onCommit: null };
export const resetNet = () => {
  Object.assign(net, { deny: false, hang: false, down: false, onCommit: null });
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
export const onSnapshot = (ref, ...args) => fake.onSnapshot(ref, ...args.map((a) => (typeof a === 'function' ? (x) => !ref.store?.dead && a(x) : a)));

export const where = (field, op, value) => ({ field, op, value });
export const query = (ref, ...conds) => ({ ...ref, conds: [...(ref.conds || []), ...conds.filter((c) => c?.field)] });
export async function getDocs(ref) {
  const snap = await fake.getDocs(ref);
  const docs = snap.docs.filter((d) => (ref.conds || []).every((c) => d.data()[c.field] === c.value));
  return { ...snap, docs, size: docs.length, empty: !docs.length };
}
export async function getDocsFromServer(ref) {
  if (net.down) throw err('unavailable');
  return getDocs(ref);
}
export async function getDocFromServer(ref) {
  if (net.down) throw err('unavailable');
  return fake.getDocFromServer(ref);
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
      await real.commit();
    },
  };
  return batch;
}

registerHooks({
  resolve(spec, ctx, next) {
    return /\/vendor\/firebase\/firebase\.js$/.test(spec) ? { url: import.meta.url, format: 'module', shortCircuit: true } : next(spec, ctx);
  },
});
