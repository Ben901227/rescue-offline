// 等著帶到新雲端專案的照片、握手範圍與航跡修改，存在 kv 的 'carry:<路徑>'。
// 先存進這裡，換專案並登入後由 cloud.js 上傳，成功才刪。
import { db, kv } from './db.js';
import { HELD } from './config.js';
import { combine, applyCarried } from './lib/carry.js';

const PRE = 'carry:';
export const STASH = 'stash:'; // 換雲端後待核對的案件備份（kv 'stash:<id>'，由 cloud.js 處理）
const plain = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v?.toUint8Array ? v.toUint8Array() : v]));

// 讀了再寫的動作一個一個來，補傳中又修改時才不會互相蓋掉
let queue = Promise.resolve();
const serial = (fn) => {
  const run = queue.then(fn);
  queue = run.catch(() => {});
  return run;
};
const write = async (path, { data, merge = false, remove = false }) => {
  // 刪除也要記：新雲端可能已經搬到一份，之後要跟著刪
  const next = remove ? { remove: true } : combine(await kv.get(PRE + path), { data: plain(data), merge });
  await kv.set(PRE + path, { ...next, v: Math.random() }); // v：補傳後用來確認中間沒有再改過
};
export const putCarry = ({ path, ...x }) => serial(() => write(path, x));
export async function listCarry() {
  const keys = (await db.keys('kv')).filter((k) => String(k).startsWith(PRE));
  return keys.map((k) => k.slice(PRE.length));
}
// 從雲端讀到的清單，疊上手機裡還沒送出的。toBytes：Uint8Array 轉成 Firestore 的 Bytes
export async function withCarried(root, caseId, sub, list, toBytes = (v) => v) {
  const pre = `${root}/${caseId}/${sub}/`;
  const mine = [];
  for (const path of (await listCarry()).filter((p) => p.startsWith(pre))) {
    const c = await getCarry(path);
    if (!c) continue;
    const data = c.data && Object.fromEntries(Object.entries(c.data).map(([k, v]) => [k, v instanceof Uint8Array ? toBytes(v) : v]));
    mine.push([path.slice(pre.length), { ...c, data }]);
  }
  return mine.length ? applyCarried(list, mine) : list;
}
export const getCarry = (path) => kv.get(PRE + path);
// 補傳完刪掉。補傳期間又改過就不刪，回傳 false
export const dropCarry = (path, v) =>
  serial(async () => {
    if ((await kv.get(PRE + path))?.v !== v) return false;
    await kv.del(PRE + path);
    return true;
  });

// 沿用舊專案的期間（HELD），新增、修改或刪除的照片、握手範圍也留一份，之後才帶得到新專案。
// 切換後，還沒補傳的那幾筆又被修改或刪除時，也改在這一份。回傳 true：已記在這裡，由 flushCarry 送出
export const remember = (path, data, opts = {}) =>
  serial(async () => {
    const key = path.join('/');
    if (!HELD && !(await kv.get(PRE + key))) return false;
    await write(key, { data, ...opts });
    return !HELD;
  });
