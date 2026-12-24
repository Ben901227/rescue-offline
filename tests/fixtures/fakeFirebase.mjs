// 測試用的假 Firestore：資料放在記憶體，介面和 vendor/firebase/firebase.js 相同（只做 App 用到的部分）。
// calls 記下這支手機送出的寫入；remote 模擬「別的手機」改了雲端資料（會通知監聽，但不算這支手機送出的）。
const store = new Map(); // 路徑 -> 資料
const listeners = new Set();
export const calls = [];
export const cachedCols = new Set(); // 只讀得到手機快取的集合
export const confirm = (path) => { cachedCols.delete(path); for (const l of listeners) if (l.path === path) setTimeout(() => fire(l), 0); };

const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const snapOf = (path, data) => ({ id: idOf(path), ref: { path }, exists: () => data !== undefined, data: () => structuredClone(data), metadata: { fromCache: false } });
const inCollection = (path) => [...store].filter(([p]) => parentOf(p) === path);
const colSnap = (path) => {
  const docs = inCollection(path).map(([p, d]) => snapOf(p, d));
  return { docs, size: docs.length, metadata: { fromCache: cachedCols.has(path) } };
};

function fire(l) {
  if (!listeners.has(l)) return;
  if (l.isDoc) return l.next(snapOf(l.path, store.get(l.path)));
  const now = new Map(inCollection(l.path));
  const changes = [];
  for (const [p, d] of now) if (l.seen.get(p) !== d) changes.push({ type: l.seen.has(p) ? 'modified' : 'added', doc: snapOf(p, d) });
  for (const [p, d] of l.seen) if (!now.has(p)) changes.push({ type: 'removed', doc: snapOf(p, d) });
  l.seen = now;
  l.next({ ...colSnap(l.path), docChanges: () => changes });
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
// 篩選、排序、筆數都不處理（目前的測試用不到）
export const query = (ref) => ref;
export const orderBy = () => null;
export const where = () => null;
export const limit = () => null;
export const startAfter = () => null;
export const getDoc = async (ref) => snapOf(ref.path, store.get(ref.path));
export const getDocFromServer = async (ref) => remote.read(ref);
// 和真的一樣：快取裡沒有這份文件時失敗
export const getDocFromCache = async (ref) => {
  if (!store.has(ref.path)) throw Object.assign(new Error('Failed to get document from cache.'), { code: 'unavailable' });
  return snapOf(ref.path, store.get(ref.path));
};
export const getDocs = async (ref) => colSnap(ref.path);
export const getDocsFromServer = getDocs;
export async function setDoc(ref, data, { merge = false } = {}) {
  // 和真的一樣：沒有 merge 時不能用 deleteField；merge 時巢狀物件逐欄合併，陣列整個換掉
  if (!merge && Object.values(data).includes(DELETE)) throw Object.assign(new Error('deleteField() 只能搭配 merge'), { code: 'invalid-argument' });
  const kept = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== DELETE));
  calls.push({ op: 'set', path: ref.path, data: structuredClone(kept) });
  write(ref.path, merge ? mergeInto(store.get(ref.path), data) : data);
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
  const fields = [];
  for (let i = 0; i < args.length; i += 2) fields.push([args[i] instanceof FieldPath ? args[i].path : args[i].split('.'), args[i + 1]]);
  calls.push({ op: 'update', path: ref.path, fields: fields.map(([p]) => p.join('.')) });
  if (offline.queue) return new Promise((resolve, reject) => offline.queue.push(() => applyUpdate(ref, fields).then(resolve, reject)));
  return applyUpdate(ref, fields);
}
async function applyUpdate(ref, fields) {
  if (!store.has(ref.path)) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  const data = structuredClone(store.get(ref.path));
  for (const [path, value] of fields) {
    let o = data;
    for (const k of path.slice(0, -1)) o = o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? o[k] : (o[k] = {});
    if (value === DELETE) delete o[path.at(-1)];
    else o[path.at(-1)] = structuredClone(value);
  }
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
  write(ref.path, undefined);
}
export function writeBatch() {
  const ops = [];
  const add = (fn) => (...args) => (ops.push(() => fn(...args)), batch);
  const batch = {
    set: add(setDoc),
    update: add(updateDoc),
    delete: add(deleteDoc),
    commit: async () => {
      for (const op of ops) await op();
    },
  };
  return batch;
}
export function onSnapshot(ref, ...args) {
  const next = args.find((a) => typeof a === 'function');
  const l = { path: ref.path, isDoc: ref.isDoc, next, seen: new Map() };
  listeners.add(l);
  setTimeout(() => fire(l), 0);
  return () => listeners.delete(l);
}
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
export const terminate = async () => {};
export const clearIndexedDbPersistence = async () => {};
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
