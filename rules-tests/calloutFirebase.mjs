// 讓 js/callout.js 用真正的 Firestore SDK 寫進模擬器：把 App 的 Firebase 套件換成 firebase/firestore，
// 每次呼叫都用「目前登入的人」的連線。登入狀態與監聽仍用記憶體版。要在載入 js/cloud.js 之前 import
import { registerHooks } from 'node:module';
import * as sdk from 'firebase/firestore';
export * from '../tests/fixtures/fakeFirebase.mjs';
export { where, orderBy, limit, startAfter, increment, serverTimestamp, deleteField, FieldPath, Bytes, getDoc, getDocs, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteDoc, query, onSnapshot, waitForPendingWrites } from 'firebase/firestore';

export const current = { db: null };
// App 裡的 fs 是假的起點，換成目前的連線；其他（文件、集合）照舊
const base = (x) => (x?.type || x?.firestore ? x : current.db);
export const doc = (b, ...path) => sdk.doc(base(b), ...path);
export const collection = (b, ...path) => sdk.collection(base(b), ...path);
export const writeBatch = () => sdk.writeBatch(current.db);
export const runTransaction = (b, body) => sdk.runTransaction(current.db, body);

const here = import.meta.url;
registerHooks({
  resolve(spec, ctx, next) {
    return /vendor\/firebase\/firebase\.js$/.test(spec) ? { url: here, shortCircuit: true } : next(spec, ctx);
  },
});
