// Gmail 綁定的畫面邏輯：欄位檢查、狀態說明、管理頁的分組與比對。純函式，測試在 tests/bindView.test.mjs。
// 誰能綁誰、算不算相符的規則在 js/lib/bindMatch.js（後端也用同一份）
import { MIN_COHORT, MAX_COHORT, cohortOk } from './roster.js';
import { MAX_ATTEMPTS, normName, normPhone } from './bindMatch.js';

export { MIN_COHORT, MAX_COHORT };
const lower = (s) => String(s ?? '').trim().toLowerCase();
const realDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;

// 申請表的檢查。回傳 { errors: { 欄位: 說明 }, value: 整理好、可以送出的內容 }
export function formErrors(input, today) {
  const value = {
    name: String(input.name ?? '').trim(),
    cohort: /^\d{1,2}$/.test(String(input.cohort ?? '')) ? Number(input.cohort) : null,
    phone: normPhone(input.phone),
    birthday: String(input.birthday ?? ''),
  };
  const errors = {};
  if (!normName(value.name)) errors.name = '請填姓名';
  else if (value.name.length > 60) errors.name = '姓名太長了，請縮短一點';
  if (!cohortOk(value.cohort)) errors.cohort = '請選第幾期';
  if (!/^09\d{8}$/.test(value.phone)) errors.phone = '手機號碼要 10 碼，09 開頭，例如 0912-345-678';
  if (!realDate(value.birthday) || value.birthday < '1900-01-01' || value.birthday > today) errors.birthday = '請選你的出生年月日';
  return { errors, value };
}

// 申請人看到的說明。只看狀態與次數：不能透露哪一項不符，也不能透露名冊上有沒有這個人。form：能不能填表送出
export function requestView(r) {
  if (!r) return { form: true, title: '', text: '' };
  switch (r.status) {
    case 'pending': return { form: false, title: '核對中', text: '已經送出，核對完這裡會自動更新，可以先離開這一頁。超過一天還沒有結果，請告訴管理員。' };
    case 'linked': return { form: false, title: '已綁定', text: '你的帳號已經連到名冊。' };
    case 'mismatch': return { form: true, title: '資料不符', text: `請確認四個欄位都和入隊時填的一樣，再送一次。還可以再試 ${Math.max(0, MAX_ATTEMPTS - (r.attempts || 0))} 次，之後會轉給管理員處理。` };
    case 'manual': return { form: false, title: '已轉給管理員', text: '管理員會核對後處理，不用再送一次。急著用的話，請直接聯絡管理員。' };
    default: return { form: false, title: '沒有通過', text: '不能自己再申請，請聯絡管理員。' };
  }
}

// ---------- 管理頁 ----------
// 沒有自動綁定的原因，只給管理員看
export const REASONS = {
  wrong: '有資料填錯',
  notFound: '名冊上找不到這個人',
  incomplete: '名冊缺手機、生日或期別，沒辦法自動核對',
  many: '符合的人不只一個',
  taken: '填的都對，但這個人已經綁定別的 Gmail',
  accountLinked: '這個 Gmail 已經綁定名冊上的另一個人',
  removed: '這個帳號或這個人被移出過名單',
  guessed: '這個人被填錯太多次，先停止自動綁定',
  trainee: '學員帳號',
  notOpen: '案件還沒改成只有參與的人看得到，新帳號要由管理員核准',
  attempts: '已經填錯 5 次',
};
// 本人重填也沒用、要管理員處理的原因：還沒錯滿 5 次就先列出來
export const needsHelp = (reason) => ['incomplete', 'many', 'taken', 'accountLinked', 'removed', 'guessed'].includes(reason);

// 申請和名冊上一個人逐欄比對。
//   result：same 相同、diff 不同、none 名冊沒有資料、gone 申請的資料已刪除、hidden 看不到（生日只有保險承辦人能看，undefined）
export function compareFields(req, p) {
  const rows = [
    ['name', '姓名', req.name, p.name, normName],
    ['cohort', '期別', req.cohort, p.cohort, (v) => v],
    ['phone', '手機', req.phone, p.phone, normPhone],
    ['birthday', '生日', req.birthday, p.birthday, (v) => v],
  ];
  const empty = (v) => v === undefined || v === null || v === '';
  return rows.map(([key, label, given, roster, norm]) => ({
    key, label, given, roster,
    result: empty(given) ? 'gone' : roster === undefined && key === 'birthday' ? 'hidden' : empty(roster) ? 'none' : norm(given) === norm(roster) ? 'same' : 'diff',
  }));
}

// 分成四組。requests：[{ email, status, at, … }]；privs：[{ id, email }]；reasons：{ email: 原因 }
export function bindRows({ requests, members, people, privs, reasons = {} }) {
  const byTime = (a, b) => String(a.at || '').localeCompare(String(b.at || '')) || a.email.localeCompare(b.email);
  const pick = (...status) => requests.filter((r) => status.includes(r.status)).sort(byTime);
  const nameOf = new Map(people.map((p) => [p.id, p]));
  const linked = new Map();
  const add = (mail, personId, more) => linked.set(mail, { email: mail, personId, name: nameOf.get(personId)?.name || '', cohort: nameOf.get(personId)?.cohort ?? null, ...more });
  // 移出名單的人，人員檔還記著他的 Gmail：也要列出來才能解除
  for (const p of privs) if (lower(p.email)) add(lower(p.email), p.id, { inList: false });
  for (const m of members) if (m.personId) add(lower(m.email), m.personId, { inList: true, role: m.role, via: m.via });
  return {
    todo: pick('pending', 'manual'),
    help: pick('mismatch').filter((r) => needsHelp(reasons[r.email])),
    rejected: pick('rejected').reverse(),
    linked: [...linked.values()].sort((a, b) => a.email.localeCompare(b.email)),
  };
}

// 不能把這個帳號綁到這個人的原因，可以就是空字串。
//   role、accountPid：這個帳號在名單上的身分與已綁的人；holders：已經綁這個人的 Gmail；boundPids：人員檔上記著這個帳號的人
export function approveBlocked({ email, owner, role, accountPid, personId, holders, boundPids }) {
  if (!personId) return '請先選名冊上的人';
  if (owner) return '第一位管理員的帳號不能在這裡核准，要由後端或匯入工具綁定';
  if (role === 'trainee') return '這是學員帳號。請先在上面的成員名單把學員移除，再核准';
  if ((accountPid && accountPid !== personId) || boundPids.some((p) => p !== personId)) return '這個帳號已經綁定名冊上的別人，請先解除';
  const other = holders.map(lower).find((e) => e && e !== lower(email));
  return other ? `這個人已經綁定 ${other}，請先解除` : '';
}

const STALE = 30 * 60000;
// 後端的狀態提醒，正常時是 null。backend：{ lastRunAt（ISO）, failed }，還沒設定過是 null
export function backendNote(backend, now = Date.now()) {
  const byHand = '請改用手動核准，並到人員名單按「結算積分與效期」。';
  if (!backend?.lastRunAt) return { level: 'warn', text: `自動核對還沒有啟用。${byHand}` };
  if (now - Date.parse(backend.lastRunAt) > STALE) return { level: 'warn', text: `後端沒有在執行，申請不會自動核對。${byHand}` };
  if (backend.failed) return { level: 'info', text: `後端上次有 ${backend.failed} 筆沒處理完，會自動再試。一直沒有減少時，請手動核准與結算。` };
  return null;
}
