// 測試用的假 Firestore：資料放在記憶體，介面和 vendor/firebase/firebase.js 相同（只做 App 用到的部分）。
// calls 記下這支手機送出的寫入；remote 模擬「別的手機」改了雲端資料（會通知監聽，但不算這支手機送出的）。
const store = new Map(); // 路徑 -> 資料
const listeners = new Set();
export const calls = [];
export const cachedCols = new Set(); // 只讀得到手機快取的集合或文件
// 模擬規則：回傳 false 就是 permission-denied。read(ref) 的 ref 有 path、filters；write(path, op, 舊資料, 新資料)
export const rules = { read: null, write: null };
const refuse = () => Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
const mayRead = (ref) => !rules.read || rules.read(ref) !== false;
function mayWrite(path, op, next) {
  if (rules.write && rules.write(path, op, store.get(path), next) === false) throw refuse();
}
// 規則改了之後，重新檢查還開著的監聽
export const recheckRules = () => listeners.forEach((l) => setTimeout(() => fire(l), 0));
export const confirm = (path) => { cachedCols.delete(path); for (const l of listeners) if (l.path === path) setTimeout(() => fire(l), 0); };

const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const snapOf = (path, data) => ({ id: idOf(path), ref: { path }, exists: () => data !== undefined, data: () => structuredClone(data), metadata: { fromCache: false } });
const hit = (d, [k, op, v]) => (op === 'array-contains' ? Array.isArray(d[k]) && d[k].includes(v) : op === '==' ? d[k] === v : op === '>=' ? d[k] >= v : op === 'in' ? v.includes(d[k]) : op === 'array-contains-any' ? Array.isArray(d[k]) && d[k].some((x) => v.includes(x)) : true);
const inCollection = (path, filters = []) => [...store].filter(([p, d]) => parentOf(p) === path && filters.every((f) => hit(d, f)));
const colSnap = ({ path, filters }) => {
  const docs = inCollection(path, filters).map(([p, d]) => snapOf(p, d));
  return { docs, size: docs.length, metadata: { fromCache: cachedCols.has(path) } };
};

function fire(l) {
  if (!listeners.has(l)) return;
  if (!mayRead(l)) {
    listeners.delete(l);
    return l.fail?.(refuse());
  }
  if (l.isDoc) return l.next({ ...snapOf(l.path, store.get(l.path)), metadata: { fromCache: cachedCols.has(l.path) } });
  const now = new Map(inCollection(l.path, l.filters));
  const changes = [];
  for (const [p, d] of now) if (l.seen.get(p) !== d) changes.push({ type: l.seen.has(p) ? 'modified' : 'added', doc: snapOf(p, d) });
  for (const [p, d] of l.seen) if (!now.has(p)) changes.push({ type: 'removed', doc: snapOf(p, d) });
  l.seen = now;
  l.next({ ...colSnap(l), docChanges: () => changes });
}
const notify = (path) => {
  for (const l of listeners) if (l.path === (l.isDoc ? path : parentOf(path))) setTimeout(() => fire(l), 0);
};
const write = (path, data) => {
  if (data === undefined) store.delete(path);
  else store.set(path, structuredClone(data));
  notify(path);
};

export const remote = {
  // 讀雲端最新版；測試可以換掉，模擬手機還沒收到隊友修改或讀取失敗
  read: async (ref) => snapOf(ref.path, store.get(ref.path)),
  set: (path, data) => write(path, data),
  delete: (path) => write(path, undefined),
  // 雲端已經改了，但這支手機還沒收到通知
  setQuiet: (path, data) => void store.set(path, structuredClone(data)),
  deleteQuiet: (path) => void store.delete(path),
  get: (path) => structuredClone(store.get(path)),
  ids: (path) => inCollection(path).map(([p]) => idOf(p)).sort(),
  reset: () => {
    store.clear();
    calls.length = 0;
  },
};

let autoId = 0;
const join = (base, segs) => [base?.path, ...segs].filter(Boolean).join('/');
export const collection = (base, ...segs) => ({ path: join(base, segs), isDoc: false });
export const doc = (base, ...segs) => {
  const path = join(base, segs.length ? segs : [`auto${++autoId}`]);
  return { path, id: idOf(path), isDoc: true };
};
// 篩選放在 filters；排序、筆數、接續只有一次性的查詢（getDocs）會處理
export const query = (ref, ...by) => ({ ...ref, filters: [...(ref.filters || []), ...by.filter(Array.isArray)], page: Object.assign({}, ref.page, ...by.filter((x) => !Array.isArray(x))) });
export const orderBy = (key, dir = 'asc') => ({ key, dir });
export const where = (field, op, value) => [field, op, value];
export const limit = (max) => ({ max });
export const startAfter = (snap) => ({ after: snap });
export const getDoc = async (ref) => {
  if (!mayRead(ref)) throw refuse();
  return snapOf(ref.path, store.get(ref.path));
};
export const getDocFromServer = async (ref) => {
  if (!mayRead(ref)) throw refuse();
  return remote.read(ref);
};
// 和真的一樣：快取裡沒有這份文件時失敗
export const getDocFromCache = async (ref) => {
  if (!store.has(ref.path)) throw Object.assign(new Error('Failed to get document from cache.'), { code: 'unavailable' });
  return snapOf(ref.path, store.get(ref.path));
};
export const queries = []; // 一次性的查詢（getDocs、getDocsFromServer）
export const getDocs = async (ref) => {
  queries.push({ path: ref.path, filters: ref.filters || [] });
  if (!mayRead(ref)) throw refuse();
  const snap = colSnap(ref);
  const { key, dir, max, after } = ref.page || {};
  const val = (d) => String(d.data()[key] ?? '');
  if (key) snap.docs.sort((a, b) => (dir === 'desc' ? -1 : 1) * val(a).localeCompare(val(b)));
  if (after?.id) snap.docs = snap.docs.slice(snap.docs.findIndex((d) => d.id === after.id) + 1);
  if (max) snap.docs = snap.docs.slice(0, max);
  return snap;
};
export const getDocsFromServer = getDocs;
export async function setDoc(ref, data, { merge = false, mergeFields = null } = {}) {
  // 和真的一樣：沒有 merge 時不能用 deleteField；merge 時巢狀物件逐欄合併，陣列整個換掉
  if (!merge && !mergeFields && Object.values(data).includes(DELETE)) throw Object.assign(new Error('deleteField() 只能搭配 merge'), { code: 'invalid-argument' });
  const kept = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== DELETE));
  calls.push({ op: 'set', path: ref.path, data: structuredClone(kept) });
  const next = mergeFields ? replaceFields(store.get(ref.path), data, mergeFields) : merge ? mergeInto(store.get(ref.path), data) : data;
  mayWrite(ref.path, 'set', next);
  write(ref.path, next);
}
// mergeFields：只動列出的欄位，整個換掉，不逐層合併；列出的一定要有值
function replaceFields(old, data, fields) {
  const next = { ...old };
  for (const f of fields) {
    const [k] = f instanceof FieldPath ? f.path : [f];
    if (!(k in data)) throw Object.assign(new Error(`Field '${k}' is specified in your field mask but missing from your input data.`), { code: 'invalid-argument' });
    if (data[k] === DELETE) delete next[k];
    else next[k] = data[k];
  }
  return next;
}
const isMap = (v) => !!v && Object.getPrototypeOf(v) === Object.prototype;
function mergeInto(old, data) {
  const next = { ...(isMap(old) ? old : {}) };
  for (const [k, v] of Object.entries(data)) {
    if (v === DELETE) delete next[k];
    else next[k] = isMap(v) && Object.keys(v).length ? mergeInto(next[k], v) : v;
  }
  return next;
}
const DELETE = Symbol('deleteField');
export const deleteField = () => DELETE;
export class FieldPath {
  constructor(...path) {
    this.path = path;
  }
}
// 和真的一樣：文件不存在時失敗，不會建立；案件規則會先擋下，所以錯誤是 permission-denied（見 rules-tests）
export async function updateDoc(ref, ...args) {
  if (args.length === 1) args = Object.entries(args[0]).flat(); // 也可以給一個物件
  const fields = [];
  for (let i = 0; i < args.length; i += 2) fields.push([args[i] instanceof FieldPath ? args[i].path : args[i].split('.'), args[i + 1]]);
  calls.push({ op: 'update', path: ref.path, fields: fields.map(([p]) => p.join('.')) });
  if (offline.queue && !inBatch) return new Promise((resolve, reject) => offline.queue.push(() => applyUpdate(ref, fields).then(resolve, reject)));
  return applyUpdate(ref, fields);
}
async function applyUpdate(ref, fields) {
  if (!store.has(ref.path)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  const data = structuredClone(store.get(ref.path));
  for (const [path, value] of fields) {
    let o = data;
    for (const k of path.slice(0, -1)) o = o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? o[k] : (o[k] = {});
    if (value === DELETE) delete o[path.at(-1)];
    else if (value instanceof Increment) o[path.at(-1)] = (o[path.at(-1)] || 0) + value.n;
    else o[path.at(-1)] = structuredClone(value);
  }
  mayWrite(ref.path, 'update', data);
  write(ref.path, data);
}
// 模擬離線：updateDoc 先排隊，flush 時才送到雲端
export const offline = {
  queue: null,
  start() {
    this.queue = [];
  },
  async flush() {
    const q = this.queue || [];
    this.queue = null;
    for (const send of q) await send();
  },
};
export async function deleteDoc(ref) {
  calls.push({ op: 'delete', path: ref.path });
  mayWrite(ref.path, 'delete');
  write(ref.path, undefined);
}
// 整批一起成功或一起失敗：有一筆被拒絕就全部不寫
let inBatch = false;
export function writeBatch() {
  const ops = [];
  const add = (fn) => (...args) => (ops.push(() => fn(...args)), batch);
  const send = async () => {
    const before = new Map(store);
    try {
      inBatch = true;
      const all = ops.map((op) => op()); // 同步執行完，中間不會插進別的寫入
      inBatch = false;
      const bad = (await Promise.allSettled(all)).find((r) => r.status === 'rejected');
      if (bad) throw bad.reason;
    } catch (e) {
      store.clear();
      for (const [k, v] of before) store.set(k, v);
      throw e;
    }
  };
  const batch = {
    set: add(setDoc),
    update: add(updateDoc),
    delete: add(deleteDoc),
    commit: () => {
      if (!offline.queue) return send();
      return new Promise((resolve, reject) => offline.queue.push(() => send().then(resolve, reject)));
    },
  };
  return batch;
}
class Increment {
  constructor(n) {
    this.n = n;
  }
}
export const increment = (n) => new Increment(n);
// 交易：讀過的文件在送出前被別人改過就整個重做，最多 5 次；寫入整批成功或整批失敗。
// txn.beforeCommit：送出前先執行（模擬另一支手機搶先寫入）；txn.runs：總共做了幾次；
// beforeRead：每次讀之前；afterCommit(第幾次)：寫好之後、回覆之前，不結束就是回覆沒到，丟出 retry 就是套件自己再做一次
export const txn = { beforeCommit: null, beforeRead: null, afterCommit: null, runs: 0 };
export async function runTransaction(base, body) {
  for (let i = 0; i < 5; i++) {
    txn.runs++;
    const seen = new Map();
    const batch = writeBatch();
    let wrote = false;
    const tx = {
      get: async (ref) => {
        if (wrote) throw new Error('交易裡要先讀完再寫');
        await txn.beforeRead?.();
        if (!mayRead(ref)) throw refuse();
        seen.set(ref.path, store.get(ref.path));
        return snapOf(ref.path, store.get(ref.path));
      },
      set: (...a) => ((wrote = true), batch.set(...a), tx),
      update: (ref, ...a) => ((wrote = true), batch.update(ref, ...(a.length === 1 ? Object.entries(a[0]).flat() : a)), tx),
      delete: (...a) => ((wrote = true), batch.delete(...a), tx),
    };
    const out = await body(tx);
    await txn.beforeCommit?.(i);
    if ([...seen].some(([p, d]) => store.get(p) !== d)) continue;
    await batch.commit();
    try {
      await txn.afterCommit?.(i);
    } catch (e) {
      if (e.retry) continue;
      throw e;
    }
    return out;
  }
  throw Object.assign(new Error('aborted'), { code: 'aborted' });
}
export function onSnapshot(ref, ...args) {
  const [next, fail] = args.filter((a) => typeof a === 'function');
  const l = { path: ref.path, isDoc: ref.isDoc, filters: ref.filters, next, fail, seen: new Map() };
  listeners.add(l);
  setTimeout(() => fire(l), 0);
  return () => listeners.delete(l);
}
// 正在監聽的集合與篩選條件
export const listening = (path) => [...listeners].filter((l) => l.path === path).map((l) => l.filters || []);
export const waitForPendingWrites = async () => {};
export const serverTimestamp = () => new Date().toISOString();
export class Bytes {
  static fromBase64String(s) {
    return Object.assign(new Bytes(), { s });
  }
  static fromUint8Array(a) {
    return Object.assign(new Bytes(), { a });
  }
}

export const initializeApp = () => ({});
export const initializeFirestore = () => ({ path: '' });
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const CACHE_SIZE_UNLIMITED = -1;
// 離線快取：steps 記下關掉、清除的順序，fail 模擬清不掉，onStop 在關掉之後執行
export const cache = { steps: [], fail: null, onStop: null };
export const terminate = async () => {
  cache.steps.push('terminate');
  cache.onStop?.();
};
export const clearIndexedDbPersistence = async () => {
  cache.steps.push('clear');
  if (cache.fail) throw cache.fail;
};
export const indexedDBLocalPersistence = {};
export const initializeAuth = () => ({});
export class GoogleAuthProvider {
  static credential() {
    return {};
  }
}
export const signInWithCredential = async () => {};
export const signOut = async () => {};
// 登入狀態由測試決定：signInAs('a@example.com') 或 signInAs(null)
let authCb = null;
let user = null;
export const signInAs = async (email) => {
  user = email ? { email, displayName: '' } : null;
  await authCb?.(user);
};
export const onAuthStateChanged = (auth, cb) => {
  authCb = cb;
  if (user) cb(user);
};
