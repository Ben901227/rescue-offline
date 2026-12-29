// 名冊、積分與效期的純邏輯：分類名稱、篩選、欄位檢查、效期狀態、匯出成表格。不碰雲端與畫面。
// 測試在 tests/peopleView.test.mjs 與 tests/xlsx.test.mjs
import { RATES, isValid, expiryNotice, settle } from './points.js';

// 活動類別。順序就是登記畫面的順序；每天分數在 js/lib/points.js 的 RATES
export const CATEGORIES = { retrain: '複訓', follow: '新訓跟課', support: '協助活動', assistant: '課程助教', coach: '主課教練', official: '公務協勤', mission: '搜救任務' };
// 目前有第 0 到 9 期。有新的一期時改 MAX_COHORT 就好；firestore.rules 收到 20，超過才要一起改
export const MIN_COHORT = 0;
export const MAX_COHORT = 9;
export const cohortOk = (n) => Number.isInteger(n) && n >= MIN_COHORT && n <= MAX_COHORT;
export const cohortText = (n) => (Number.isInteger(n) ? `第 ${n} 期` : '期別未填');
export const MAX_DAYS = 60; // 和 firestore.rules 相同

// 台灣時間的今天。手機設成其他時區也一樣
export const todayTW = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
// 雲端時間換成台灣時間的文字，例如 2026-10-10T09:30:00.000+08:00。看得懂，也能完整換回來
export const twStamp = (iso) => `${new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(0, -1)}+08:00`;
// 帳號的使用期限：到期日當天仍有效，所以是隔天 00:00（台灣時間）
export const validUntilOf = (expiry) => new Date(Date.parse(`${expiry}T00:00:00+08:00`) + 86400000);
const realDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// 依期別、姓名排序；沒有期別的排最後
export const byCohort = (a, b) => (a.cohort ?? 999) - (b.cohort ?? 999) || a.name.localeCompare(b.name, 'zh-Hant');

// 名單的搜尋與篩選。q：姓名、備註，或期別（3、第3期）；cohort：'' 是全部，'none' 是沒填期別
const squash = (s) => String(s ?? '').replace(/\s/g, '').toLowerCase();
export function peopleRows(people, { q = '', cohort = '' } = {}) {
  const key = squash(q);
  const nth = /^第?(\d+)期?$/.exec(key)?.[1];
  return people.filter((p) => {
    if (cohort === 'none' ? Number.isInteger(p.cohort) : cohort !== '' && p.cohort !== Number(cohort)) return false;
    return !key || squash(p.name).includes(key) || squash(p.note).includes(key) || (nth !== undefined && p.cohort === Number(nth));
  });
}

// 電話整理成只有數字，09 開頭；+886912… 也接受
const cleanPhone = (s) => String(s ?? '').normalize('NFKC').replace(/[\s()-]/g, '').replace(/^\+?886/, '0').replace(/^00/, '0');

// 電話與緊急聯絡人的檢查。回傳 { errors: { 欄位: 說明 }, value: 整理好、可以存的內容 }
export function contactErrors({ phone, emergency = {} } = {}) {
  const text = (s) => String(s ?? '').trim();
  const value = { phone: cleanPhone(phone), emergency: { name: text(emergency.name), phone: cleanPhone(emergency.phone), relation: text(emergency.relation) } };
  const errors = {};
  if (!/^09\d{8}$/.test(value.phone)) errors.phone = '手機號碼要 10 碼，09 開頭，例如 0912-345-678';
  const e = value.emergency;
  if (e.name || e.phone || e.relation) {
    if (!e.name) errors.emergencyName = '請填緊急聯絡人的名字';
    if (!/^0\d{8,9}$/.test(e.phone)) errors.emergencyPhone = '請填緊急聯絡人的電話；市話要加區碼，例如 02-2345-6789';
  }
  for (const [k, v] of [['emergencyName', e.name], ['emergencyRelation', e.relation]]) if (v.length > 60) errors[k] = '太長了，請縮短一點';
  return { errors, value };
}

// 新增人員：姓名、期別、效期必填；電話、緊急聯絡人、備註可以留空。回傳 { errors, value }
export function newPersonErrors({ name, cohort, start, expiry, phone, emergency, note } = {}) {
  const { errors, value: contact } = contactErrors({ phone, emergency });
  if (!contact.phone) delete errors.phone;
  const value = { name: String(name ?? '').trim(), cohort, start, expiry, note: String(note ?? '').trim(), ...contact };
  if (!value.name || value.name.length > 60) errors.name = value.name ? '姓名太長了，最多 60 個字' : '請填姓名';
  if (!cohortOk(cohort)) errors.cohort = `請填第幾期，${MIN_COHORT} 到 ${MAX_COHORT}`;
  if (!realDate(start)) errors.start = '請選日期';
  if (!realDate(expiry)) errors.expiry = '請選到期日';
  else if (realDate(start) && expiry <= start) errors.expiry = '到期日要比開始日晚';
  if (value.note.length > 100) errors.note = '太長了，請縮短一點';
  return { errors, value };
}
// 登記活動的檢查。回傳 { 欄位: 說明 }，沒有問題就是空的
export function activityErrors({ name, date, category, days }, today = todayTW()) {
  const errors = {};
  if (!String(name ?? '').trim()) errors.name = '請填活動名稱';
  else if (String(name).trim().length > 100) errors.name = '活動名稱太長了，請縮短一點';
  if (!realDate(date)) errors.date = '請選活動日期';
  else if (date > today) errors.date = '活動結束後才能登記，日期不能是以後';
  if (!Object.hasOwn(RATES, category)) errors.category = '請選類別';
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAYS) errors.days = `天數要是 1 到 ${MAX_DAYS} 的整數`;
  else if (!errors.date && new Date(Date.parse(date) + (days - 1) * 86400000).toISOString().slice(0, 10) > today) errors.days = '最後一天還沒到，活動結束後再登記';
  return errors;
}

// 一個人現在的效期狀態。priv：peoplePrivate 那一份；points：全部積分（null 是讀不到）
// 效期以雲端存的為準（帳號能不能用看的就是它）；next 是「照現在的積分，結算後到期日會變成哪天」，不會變就是 null
export function myStatus({ priv, points }, today = todayTW()) {
  const { start, expiry } = priv || {};
  if (!start || !expiry) return null;
  const list = (points || []).filter((p) => !p.voidedAt);
  const periodPoints = points ? list.reduce((n, p) => (p.date >= start && p.date < expiry ? n + p.points : n), 0) : null;
  let next = null;
  try {
    const s = points && priv.base ? settle({ base: priv.base, points }) : null;
    if (s && s.expiry !== expiry) next = s.expiry;
  } catch {
    /* 資料不完整就不預告，結算時會列出來 */
  }
  return {
    start, expiry, periodPoints, next,
    valid: isValid(expiry, today),
    short: periodPoints === null ? null : Math.max(0, NEED - periodPoints),
    notice: periodPoints === null || next ? null : expiryNotice({ expiry, periodPoints }, today),
  };
}
export const NEED = 12; // 展延要的分數，只用來顯示「還差幾分」；有沒有展延由 points.js 的 settle 決定

// 要提醒本人的事：剛展延（30 天內），或 90 天內到期而且分數不夠。沒有就是 null。key 用來記住看過了沒
const RECENT_MS = 30 * 86400000;
export function noticeFor({ priv, points }, now = Date.now()) {
  const s = myStatus({ priv, points }, todayTW(now));
  if (!s) return null;
  if (priv.extendedAt && now - Date.parse(priv.extendedAt) < RECENT_MS) return { key: `extended:${s.expiry}`, kind: 'extended', expiry: s.expiry };
  if (s.notice) return { key: `due:${s.expiry}`, kind: 'due', expiry: s.expiry, ...s.notice };
  return null;
}

// 匯出 Excel 的三張表。所有欄位都在，之後可以只靠這個檔還原名冊、活動和積分（tests/xlsx.test.mjs）。
// people 的每一位附上 priv；時間是台灣時間
export function exportSheets({ people, activities, points }) {
  const at = (iso) => (iso ? twStamp(iso) : '');
  const cat = (k) => CATEGORIES[k] || k;
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  return [
    {
      name: '名冊',
      rows: [
        ['人員編號', '姓名', '期別', '備註', '總分', '這段分數', '效期開始', '到期日', 'Gmail', '電話', '緊急聯絡人', '緊急聯絡人電話', '緊急聯絡人關係', '計分起始日', '計分到期日', '調整原因', '展延時間', '更新時間', '恢復資格日'],
        ...people.map(({ priv, ...p }) => {
          const { emergency: e = {}, base = {}, ...v } = priv || {};
          return [p.id, p.name, p.cohort ?? '', p.note, p.points, p.periodPoints, v.start, v.expiry, v.email, v.phone, e.name, e.phone, e.relation, base.start, base.expiry, base.reason, at(v.extendedAt), at(p.updatedAt), v.validFrom];
        }),
      ],
    },
    {
      name: '活動',
      rows: [
        ['活動編號', '活動名稱', '日期', '類別', '天數', '登記人', '登記時間'],
        ...activities.map((a) => [a.id, a.name, a.date, cat(a.category), a.days, a.by, at(a.at)]),
      ],
    },
    {
      name: '積分',
      rows: [
        ['積分編號', '人員編號', '姓名', '活動編號', '活動名稱', '日期', '類別', '天數', '分數', '登記人', '登記時間', '異動時間', '作廢時間', '作廢人', '作廢原因', '案件編號'],
        ...points.map((x) => [x.id, x.personId, nameOf.get(x.personId), x.activityId, x.name, x.date, cat(x.category), x.days, x.points, x.by, at(x.at), at(x.changedAt), at(x.voidedAt), x.voidedBy, x.voidReason, x.caseId]),
      ],
    },
  ].map((s) => ({ ...s, rows: s.rows.map((r) => r.map((v) => v ?? '')) }));
}
