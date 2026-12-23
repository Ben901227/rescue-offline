// 等著帶到新雲端專案的照片、握手範圍與航跡修改，存在 kv 的 'carry:<路徑>'。
// 先存進這裡，換專案並登入後由 cloud.js 上傳，成功才刪。
import { db, kv } from './db.js';
import { HELD } from './config.js';
import { combine, applyCarried } from './lib/carry.js';

const PRE = 'carry:';
const plain = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v?.toUint8Array ? v.toUint8Array() : v]));

export async function putCarry({ path, data, merge = false, remove = false }) {
  if (remove) return kv.set(PRE + path, { remove: true }); // 新雲端可能已經搬到一份，之後要跟著刪
  await kv.set(PRE + path, combine(await kv.get(PRE + path), { data: plain(data), merge }));
}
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
export const dropCarry = (path) => kv.del(PRE + path);

// 沿用舊專案的期間（HELD），新增、修改或刪除的照片、握手範圍、航跡也留一份，之後才帶得到新專案
export async function remember(path, data, opts = {}) {
  if (HELD) await putCarry({ path: path.join('/'), data, ...opts });
}
