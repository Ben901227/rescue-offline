// 測試用的假 Firestore：資料放在記憶體，介面和 vendor/firebase/firebase.js 相同（只做 App 用到的部分）。
// calls 記下這支手機送出的寫入；remote 模擬「別的手機」改了雲端資料（會通知監聽，但不算這支手機送出的）。
const store = new Map(); // 路徑 -> 資料
const listeners = new Set();
export const calls = [];

const parentOf = (path) => path.slice(0, path.lastIndexOf('/'));
const idOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const snapOf = (path, data) => ({ id: idOf(path), ref: { path }, exists: () => data !== undefined, data: () => structuredClone(data), metadata: { fromCache: false } });
const inCollection = (path) => [...store].filter(([p]) => parentOf(p) === path);
const colSnap = (path) => {
  const docs = inCollection(path).map(([p, d]) => snapOf(p, d));
  return { docs, size: docs.length, metadata: { fromCache: false } };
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
  set: (path, data) => write(path, data),
  delete: (path) => write(path, undefined),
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
export const doc = (base, ...segs) => ({ path: join(base, segs.length ? segs : [`auto${++autoId}`]), isDoc: true });
export const query = (ref) => ref;
export const orderBy = () => null;
export const getDoc = async (ref) => snapOf(ref.path, store.get(ref.path));
export const getDocs = async (ref) => colSnap(ref.path);
export const getDocsFromServer = getDocs;
export async function setDoc(ref, data, { merge = false } = {}) {
  calls.push({ op: 'set', path: ref.path, data: structuredClone(data) });
  write(ref.path, merge ? { ...store.get(ref.path), ...data } : data);
}
export async function deleteDoc(ref) {
  calls.push({ op: 'delete', path: ref.path });
  write(ref.path, undefined);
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
