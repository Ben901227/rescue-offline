// 保險資料的檢查與同意內容。純函式，測試在 tests/insurance.test.mjs。
// 錯誤訊息不能帶出傳入的號碼。

// 【草稿】等保險承辦人確認後改成正式文字。文字有任何改動，version 都要加一：簽名會記下當時的版本與全文
export const CONSENT = Object.freeze({
  version: 1,
  purpose: '【草稿，待保險承辦人確認】本隊蒐集你的身分證字號與生日，用來替你投保任務期間的保險；生日也用來核對帳號綁定。只有你本人和保險承辦人看得到，你自己查看時身分證字號只顯示末四碼。你可以隨時修改或刪除，刪除後不能報名任務，已經送出的簽名會保留。離隊，或效期過期滿一年仍未展延時，會刪除這些資料。',
  insure: '【草稿，待保險承辦人確認】我同意本隊用我的身分證字號與生日，為我投保上列案件、上列日期的保險，並同意保存這次的簽名作為投保同意的紀錄。',
});

// 全形轉半形、轉大寫，去掉空白、連字號和看不見的字元
export const normId = (s) => (typeof s === 'string' ? s.normalize('NFKC').replace(/[\s\p{Cf}\p{Pd}]/gu, '').toUpperCase() : '');

// 字母依序代表 10、11、12…（內政部的對照表，I、O、W、Z 不照字母順序）
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVXYWZIO';

// 本國身分證字號（第二碼 1、2）與新式居留證號（第二碼 8、9）。沒有錯誤是 null
export function idError(s) {
  const id = normId(s);
  if (!id) return '請填身分證字號';
  if (!/^[A-Z][1289]\d{8}$/.test(id)) return '身分證字號格式不對：要一個英文字母加 9 個數字';
  const letter = LETTERS.indexOf(id[0]) + 10;
  const digits = [...id.slice(1)].map(Number);
  const sum = Math.floor(letter / 10) + (letter % 10) * 9 + digits.reduce((n, d, i) => n + d * (i < 8 ? 8 - i : 1), 0);
  return sum % 10 ? '身分證字號不正確，請再檢查一次' : null;
}

// 末四碼。號碼不完整或不正確時是空字串，避免把打到一半的內容整串露出來
export const last4 = (s) => (idError(s) ? '' : normId(s).slice(-4));
