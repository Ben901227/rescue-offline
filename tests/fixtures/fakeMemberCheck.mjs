// 測試用的 js/memberCheck.js：直接看假 Firestore 的名單，不連網路。answer 可以換掉，模擬訊號差（null）
import { remote } from './fakeFirebase.mjs';

export const check = { answer: undefined, count: 0 };
export async function checkAccess(user, mail) {
  check.count++;
  return check.answer !== undefined ? check.answer : !!remote.get(`members/${mail}`)?.role;
}
