// 保險資料的檢查與同意內容。純函式，測試在 tests/insurance.test.mjs。
// 錯誤訊息不能帶出傳入的內容：本人與受益人的姓名、身分證字號、生日都是個資，訊息可能進使用記錄。
import { dayIndex } from './callout.js';

// purpose：第一次填保險資料前顯示；insure：每次報名簽名前顯示。
// 文字有任何改動，version 都要加一：簽名會記下當時的版本與全文
export const CONSENT = Object.freeze({
  version: 2,
  purpose: `【個人資料怎麼使用】
東搜為了替你辦理這次任務的登山險，會使用你的姓名、身分證字號、出生年月日、聯絡電話、緊急聯絡親友的姓名與電話，以及保險受益人的姓名與身分證字號。

・誰會看到：東搜的保險承辦人，以及承保的保險公司。帶隊官和幹部可以看到你的電話與緊急聯絡親友，但看不到身分證字號、生日與受益人資料。
・使用期間與地區：在台灣使用。資料保存到你離隊，或搜救員效期過期滿一年為止。
・你的權利：你可以隨時在 App 查看、修改或刪除這些資料，也可以要求東搜停止使用。
・不提供的影響：沒有完整資料就無法投保，也就不能報名現場和空拍（後勤不用投保）。`,
  insure: `【我同意】
1. 我填寫的資料正確。我已告知緊急聯絡親友與保險受益人，他們的資料會用來辦理保險。
2. 我同意由東搜以我為被保險人，為我在上列任務與日期投保登山險，並指定上列受益人。
3. 我了解這個簽名只用於這次任務。增加出勤日期時需要重新簽名。
4. 簽名圖檔保存到案件結案為止，之後刪除；東搜仍保留我同意的時間與內容版本。`,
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

const NAME_LIMIT = 60;
const filled = (s) => typeof s === 'string' && s.trim() !== '';
const isBirthday = (s) => dayIndex(s) !== null && s >= '1900-01-01';

// 保險資料要本人填的四項：{ 欄位: 錯誤 }，空物件就是可以儲存。today 選填，用來擋未來的生日
export function insuranceErrors({ idNo, birthday, beneficiary, beneficiaryId } = {}, today = null) {
  const errors = {};
  const mine = idError(idNo);
  if (mine) errors.idNo = mine;
  if (!isBirthday(birthday) || (today && birthday > today)) errors.birthday = '請填正確的出生年月日';
  if (!filled(beneficiary)) errors.beneficiary = '請填保險受益人姓名';
  else if (beneficiary.trim().length > NAME_LIMIT) errors.beneficiary = `姓名最多 ${NAME_LIMIT} 字`;
  const theirs = idError(beneficiaryId);
  if (theirs) errors.beneficiaryId = theirs;
  else if (normId(beneficiaryId) === normId(idNo)) errors.beneficiaryId = '受益人不能是本人';
  return errors;
}

// 投保的八個欄位還缺哪些，全部齊全是空陣列。
// insurance 可以是完整資料（idNo、beneficiaryId），也可以是本人讀得到的那份（last4、beneficiaryLast4）
export function missingFields({ name, phone, emergency, insurance }) {
  const ins = insurance || {};
  const hasId = (id, tail) => (filled(id) ? !idError(id) : /^\d{4}$/.test(tail ?? ''));
  const has = {
    name: filled(name),
    idNo: hasId(ins.idNo, ins.last4),
    birthday: isBirthday(ins.birthday),
    phone: filled(phone),
    emergencyName: filled(emergency?.name),
    emergencyPhone: filled(emergency?.phone),
    beneficiary: filled(ins.beneficiary),
    beneficiaryId: hasId(ins.beneficiaryId, ins.beneficiaryLast4),
  };
  return Object.keys(has).filter((k) => !has[k]);
}
