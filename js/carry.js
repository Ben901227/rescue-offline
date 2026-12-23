// 等著帶到新雲端專案的照片與握手範圍，存在 kv 的 'carry:<路徑>'。
// 先存進這裡，換專案並登入後由 cloud.js 上傳，成功才刪。
import { db, kv } from './db.js';
import { HELD } from './config.js';
import { combine } from './lib/carry.js';

const PRE = 'carry:';
const plain = (data) => Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v?.toUint8Array ? v.toUint8Array() : v]));

export async function putCarry({ path, data, merge = false, remove = false }) {
  if (remove) return kv.del(PRE + path);
  await kv.set(PRE + path, combine(await kv.get(PRE + path), { data: plain(data), merge }));
}
export async function listCarry() {
  const keys = (await db.keys('kv')).filter((k) => String(k).startsWith(PRE));
  return keys.map((k) => k.slice(PRE.length));
}
export const getCarry = (path) => kv.get(PRE + path);
export const dropCarry = (path) => kv.del(PRE + path);

// 沿用舊專案的期間（HELD），新增或修改的照片、握手範圍也留一份，之後才帶得到新專案
export async function remember(path, data, opts = {}) {
  if (HELD) await putCarry({ path: path.join('/'), data, ...opts });
}
