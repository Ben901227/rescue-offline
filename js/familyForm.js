// 家屬表單的雲端讀寫：案件代號（familyLinks）、待審資料（cases/{id}/intake）。誰能讀寫見 firestore.rules。
// 待審資料由後端（gas/家屬表單.js）新增；這裡只標記採用或不採用，內容不能改。
// 使用記錄不寫姓名、內容、代號。
import { fs, email, saveAndUpload } from './cloud.js';
import { db as local } from './db.js';
import { fail, iso, ref, sendOps } from './people.js';
import { FAMILY_CODE_CHARS } from './lib/familyForm.js';
import { applyFamily, adoptedKeys } from './lib/familyReview.js';
import { doc, collection, query, where, onSnapshot, getDocs, serverTimestamp } from '../vendor/firebase/firebase.js';

const intake = (caseId) => collection(fs, 'cases', caseId, 'intake');
const watch = (target, cb, map) => onSnapshot(target, (snap) => cb(map(snap), null), (e) => cb(null, e));
const newest = (a, b) => (b.submittedAt || b.at || '').localeCompare(a.submittedAt || a.at || '');

// 每一個都回傳停止監聽的函式。cb(內容, 錯誤)
export const watchTemplate = (cb) => watch(ref('settings', 'familyForm'), cb, (d) => (d.exists() ? d.data().link : ''));
// 每一個代號 { code, active, at, sent }，包含停用的。sent：產生或停用已經送到伺服器
export const watchCodes = (caseId, cb) => watch(query(collection(fs, 'familyLinks'), where('caseId', '==', caseId)), cb, (snap) => snap.docs
  .map((d) => {
    const x = d.data();
    return { code: d.id, active: x.active === true, at: iso(x.at), sent: !!iso(x.active === true ? x.at : x.offAt) }; // 伺服器確認後才有時間
  })
  .sort((a, b) => (b.at || '9').localeCompare(a.at || '9'))); // 剛產生的還沒有伺服器時間，排最前面
export const watchIntake = (caseId, cb) => watch(intake(caseId), cb, (snap) => snap.docs
  .map((d) => ({ ...d.data(), id: d.id, at: iso(d.data().at), submittedAt: iso(d.data().submittedAt), reviewedAt: iso(d.data().reviewedAt) }))
  .sort(newest));
export const countPending = async (caseId) => (await getDocs(query(intake(caseId), where('status', '==', 'pending')))).size;

// 猜不到的代號：每碼 5 bit，共 120 bit
export function newFamilyCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), (n) => FAMILY_CODE_CHARS[n & 31]).join('');
}

const turnOff = (code) => (b) => b.update(ref('familyLinks', code), { active: false, offAt: serverTimestamp(), offBy: email() });
// 產生新的代號，同一批停用舊的
export async function renewCode(caseId, old = []) {
  const code = newFamilyCode();
  await sendOps([...old.map(turnOff), (b) => b.set(ref('familyLinks', code), { caseId, active: true, at: serverTimestamp(), by: email() })], old.length ? '重新產生家屬表單連結' : '產生家屬表單連結');
  return code;
}
export const stopCodes = (codes) => sendOps(codes.map(turnOff), '停用家屬表單連結');

const mark = (caseId, id, status, picked) => sendOps([(b) => b.update(doc(fs, 'cases', caseId, 'intake', id), { status, picked, reviewedBy: email(), reviewedAt: serverTimestamp() })], status === 'adopted' ? '標記家屬資料已採用' : '標記家屬資料不採用');
const together = (item, keys) => [...new Set([...(item.picked || []), ...keys])];

export const rejectIntake = (caseId, item) => mark(caseId, item.id, 'rejected', []);
// 案件裡已經有這些內容，不用再存一次
export const settleIntake = (caseId, item, keys) => mark(caseId, item.id, 'adopted', together(item, keys));

// 把勾選的欄位寫進案件，走一般的存檔（衝突詢問、修改歷史），成功後才標記。base 是畫面上比對用的那份案件。
// ask：有衝突時怎麼問，測試用。回傳真的寫進去的欄位；空的代表都選了保留案件原本的，這份還在待審
export async function adoptIntake(caseId, item, keys, base, { ask } = {}) {
  if (!navigator.onLine) throw fail('目前離線，沒有存進去。連上網路後再按一次。', 'offline');
  const r = await saveAndUpload(applyFamily(base, item.answers, keys), undefined, { base, mustRead: true, together: ['reporter'], ask });
  if (r.blocked) throw fail(r.reason);
  if (!r.uploaded) throw fail(`${r.reason}。這份還留在待審，確認案件有更新後再處理。`);
  const picked = adoptedKeys((await local.get('cases', caseId)) || {}, item.answers, keys);
  if (!picked.length) return [];
  try {
    await settleIntake(caseId, item, picked);
  } catch (e) {
    throw fail(`案件已經存好，但這份還沒標成已採用：${e.message}`, e.code);
  }
  return picked;
}
