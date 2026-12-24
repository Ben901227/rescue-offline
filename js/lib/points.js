// 積分與效期的計算。純函式，App 和後端共用同一份，測試在 tests/points.test.mjs。
// 日期一律是 YYYY-MM-DD 字串，可以直接比大小。

// 每天分數（2025/9/21 通過的細則）：搜救任務、公務協勤、主課教練、課程助教、新訓跟課、複訓、協助活動
export const RATES = { mission: 2, official: 2, coach: 3, assistant: 2, follow: 1, retrain: 1, support: 1 };

const NEED = 12; // 該段效期內累計幾分（含）就展延
const YEARS = 3;
const NOTICE_DAYS = 90;

const pad = (n, len = 2) => String(n).padStart(len, '0');
// 日期轉成從 1970 起算的天數；格式不對或沒有這一天就丟錯
function dayOf(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const t = m && new Date(Date.UTC(m[1], m[2] - 1, m[3]));
  if (!t || t.toISOString().slice(0, 10) !== ymd) throw new Error(`日期不正確：${ymd}`);
  return t.getTime() / 86400000;
}

// 加 n 年（可以是負的）。2/29 遇到平年退到 2/28，和試算表的 EDATE 一樣
export function addYears(ymd, n) {
  dayOf(ymd);
  const [y, m, d] = ymd.split('-').map(Number);
  const last = new Date(Date.UTC(y + n, m, 0)).getUTCDate();
  return `${pad(y + n, 4)}-${pad(m)}-${pad(Math.min(d, last))}`;
}

// 效期起日一定早於到期日
function checkPeriod({ start, expiry }) {
  if (dayOf(start) >= dayOf(expiry)) throw new Error(`效期起日要早於到期日：${start}～${expiry}`);
  return { start, expiry };
}

// 從 base（匯入或管理員設定的那一段效期）和全部積分，算出現在的效期。
// 每次都從 base 重算，不從上次的結果往後加：積分更正或作廢後，展延才會跟著縮回來。
//   points: [{ date, points, voidedAt? }]，作廢的不算
// 回傳 { start, expiry：目前這一段；total：全部分數；periodPoints：這一段的分數；extended：展延了幾次 }
export function settle({ base, points }) {
  let { start, expiry } = checkPeriod(base);
  const list = points.filter((p) => !p.voidedAt);
  for (const p of list) {
    dayOf(p.date);
    if (!Number.isFinite(p.points)) throw new Error(`分數不正確：${p.date}`);
  }
  // 起日算在內，到期日當天不算（和試算表的公式一樣）
  const sum = (from, to) => list.reduce((n, p) => (p.date >= from && p.date < to ? n + p.points : n), 0);
  let extended = 0;
  let periodPoints = sum(start, expiry);
  while (periodPoints >= NEED) {
    [start, expiry] = [expiry, addYears(expiry, YEARS)];
    extended++;
    periodPoints = sum(start, expiry);
  }
  return { start, expiry, total: list.reduce((n, p) => n + p.points, 0), periodPoints, extended };
}

// 到期日當天仍有效；沒有到期日就是無效
export const isValid = (expiry, today) => !!expiry && dayOf(today) <= dayOf(expiry);

// 90 天內到期而且分數還不夠：{ daysLeft, short：還差幾分 }；不用提醒回傳 null
export function expiryNotice({ expiry, periodPoints }, today) {
  if (!Number.isFinite(periodPoints)) throw new Error(`分數不正確：${periodPoints}`);
  const daysLeft = dayOf(expiry) - dayOf(today);
  const short = NEED - periodPoints;
  return daysLeft >= 0 && daysLeft <= NOTICE_DAYS && short > 0 ? { daysLeft, short } : null;
}

// 從試算表匯入時，目前這段效期從哪天起算。before：展延前的到期日；after：最新的到期日（沒展延就和 before 相同）。
// 第 0–4 期這次用 6 分的特例展延，2027 年以前的分數已經用掉，下一段從 2027-01-01 或原到期日起算，取較晚的一天
const SPECIAL_UNTIL = '2027-01-01';
export function importBase({ cohort, before, after }) {
  if (after === before) return { start: addYears(before, -YEARS), expiry: before };
  if (!Number.isInteger(cohort)) throw new Error(`展延過的人要有期別：${cohort}`);
  return checkPeriod({ start: cohort <= 4 && before < SPECIAL_UNTIL ? SPECIAL_UNTIL : before, expiry: after });
}
