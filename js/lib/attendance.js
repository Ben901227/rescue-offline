// 核定出勤的計算。純函式，測試在 tests/attendance.test.mjs。
// actual 是 { 日期: 組別 }，沒到的日子不放，或放 null。
import { RATES } from './points.js';
import { GROUPS, dayIndex } from './callout.js';

export const isGuest = (personId) => personId.startsWith('guest-');

// 實際出勤的日子，依日期排序：[[日期, 組別], …]。日期或組別不對就丟錯，不能默默少算
export function servedDays(actual) {
  const days = Object.entries(actual || {}).filter(([, group]) => group);
  for (const [d, group] of days) if (dayIndex(d) === null || !Object.hasOwn(GROUPS, group)) throw new Error('出勤日期或組別不正確');
  return days.sort(([a], [b]) => (a < b ? -1 : 1));
}

export const attendanceDays = (actual) => servedDays(actual).length;

// 核定後要新增、作廢哪些積分。每人每天一筆，現場、後勤、空拍都算，不看補貼上限。
//   rev：第幾次核定，每次加一；existing：這個人現有的積分，可以傳全部，只會處理這個案件的
// create 的每一筆還要由寫入的人補上 by、at、changedAt
// 編號最後平常固定是 1，所以同一天不會重複加分。那天的積分作廢過、或類別改了，要用 rev 另外補一筆，
// 這時 needsStaff 是 true：規則只讓幹部寫，帶隊官要請幹部核定
export function pointChanges({ caseId, personId, title, category, actual, rev, existing = [] }) {
  if (!caseId || !personId) throw new Error('缺少案件或人員編號');
  if (!['mission', 'official'].includes(category)) throw new Error('類別不是任務或公務協勤');
  if (!Number.isInteger(rev) || rev < 1) throw new Error('核定次數不正確');
  const days = servedDays(actual).map(([d]) => d);
  if (isGuest(personId)) return { create: [], voidIds: [], needsStaff: false };

  // 編號是「mission~案件~日期~數字_人員」，從編號認出這個案件、這個人的積分
  const head = `mission~${caseId}~`;
  const revOf = (p) => {
    const m = p.id.startsWith(head) && /^\d{4}-\d{2}-\d{2}~(\d+)_(.+)$/s.exec(p.id.slice(head.length));
    return m && m[2] === personId ? Number(m[1]) : null;
  };
  const live = existing.filter((p) => !p.voidedAt && revOf(p) !== null).sort((a, b) => revOf(a) - revOf(b));
  const kept = new Set();
  const voidIds = [];
  for (const p of live) {
    const keep = days.includes(p.date) && !kept.has(p.date) && (!p.category || p.category === category);
    if (keep) kept.add(p.date);
    else voidIds.push(p.id);
  }
  const used = new Set(existing.map((p) => p.id));
  let needsStaff = false;
  const create = days.filter((d) => !kept.has(d)).map((date) => {
    const again = used.has(`${head}${date}~1_${personId}`);
    needsStaff ||= again;
    const activityId = `${head}${date}~${again ? rev : 1}`;
    return { id: `${activityId}_${personId}`, personId, activityId, caseId, name: title, date, category, days: 1, points: RATES[category] };
  });
  // 積分不能覆寫：編號用過就要換下一次
  if (create.some((p) => used.has(p.id))) throw new Error('這個核定次數已經用過');
  return { create, voidIds, needsStaff };
}
