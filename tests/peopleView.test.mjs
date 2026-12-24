// 人員頁的篩選、欄位檢查與效期狀態。人物都是虛構的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peopleRows, contactErrors, activityErrors, newPersonErrors, myStatus, noticeFor, cohortText, todayTW, validUntilOf, twStamp, CATEGORIES } from '../js/lib/roster.js';
import { RATES } from '../js/lib/points.js';

const people = [
  { id: 'p1', name: '王小明', cohort: 3, note: '三期幹部' },
  { id: 'p2', name: '林小華', cohort: 0, note: '' },
  { id: 'p3', name: 'Amy Chen', cohort: 13, note: '' },
  { id: 'p4', name: '陳阿山', cohort: null, note: '' },
];
const ids = (opts) => peopleRows(people, opts).map((p) => p.id);

test('peopleRows：比對姓名、備註與期別', () => {
  assert.deepEqual(ids(), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(ids({ q: ' 小 ' }), ['p1', 'p2']);
  assert.deepEqual(ids({ q: 'amychen' }), ['p3']);
  assert.deepEqual(ids({ q: '幹部' }), ['p1']);
  for (const q of ['3', '第3期', '第 3 期', '3期']) assert.deepEqual(ids({ q }), ['p1'], q); // 不能連 13 期一起找到
  assert.deepEqual(ids({ q: '0' }), ['p2']);
  assert.deepEqual(ids({ cohort: '0' }), ['p2']);
  assert.deepEqual(ids({ cohort: '3', q: '林' }), []);
  assert.deepEqual(ids({ cohort: 'none' }), ['p4']);
  assert.deepEqual(ids({ q: '沒有這個人' }), []);
});

test('cohortText：沒有期別時說明', () => {
  assert.equal(cohortText(0), '第 0 期');
  assert.equal(cohortText(null), '期別未填');
});

test('contactErrors：手機號碼整理成 10 碼', () => {
  for (const phone of ['0912-345-678', ' 0912 345 678 ', '+886 912-345-678', '886912345678', '０９１２３４５６７８']) {
    const { errors, value } = contactErrors({ phone });
    assert.deepEqual(errors, {}, phone);
    assert.equal(value.phone, '0912345678', phone);
  }
  for (const phone of ['0912345', '', undefined, '0223456789', '09123456789', '0912abc678']) assert.ok(contactErrors({ phone }).errors.phone, String(phone));
});

test('contactErrors：緊急聯絡人可以全部留空；有填就要有名字和電話，市話也可以', () => {
  const phone = '0912345678';
  assert.deepEqual(contactErrors({ phone, emergency: { name: ' ', phone: '', relation: '' } }).errors, {});
  assert.deepEqual(contactErrors({ phone, emergency: { name: '王太太', phone: '(02)2345-6789', relation: '配偶' } }), { errors: {}, value: { phone, emergency: { name: '王太太', phone: '0223456789', relation: '配偶' } } });
  assert.deepEqual(Object.keys(contactErrors({ phone, emergency: { name: '王太太' } }).errors), ['emergencyPhone']);
  assert.deepEqual(Object.keys(contactErrors({ phone, emergency: { phone: '0987654321' } }).errors), ['emergencyName']);
  assert.deepEqual(Object.keys(contactErrors({ phone, emergency: { relation: '配偶' } }).errors), ['emergencyName', 'emergencyPhone']);
});

test('activityErrors：欄位不對時各自說明；每個類別都有名稱與分數', () => {
  const ok = { name: '秋季複訓', date: '2026-10-09', category: 'retrain', days: 2 };
  const bad = (x) => Object.keys(activityErrors({ ...ok, ...x }, '2026-10-10'));
  assert.deepEqual(bad({}), []);
  assert.deepEqual(bad({ date: '2026-10-11' }), ['date']);
  assert.deepEqual(bad({ date: '2026-02-30' }), ['date']);
  assert.deepEqual(bad({ name: '', date: '', category: 'toString', days: NaN }), ['name', 'date', 'category', 'days']);
  assert.deepEqual(bad({ days: 61 }), ['days']);
  assert.deepEqual(Object.keys(CATEGORIES).sort(), Object.keys(RATES).sort());
});

const priv = { base: { start: '2025-01-01', expiry: '2028-01-01' }, start: '2025-01-01', expiry: '2028-01-01' };
const p = (date, points, x = {}) => ({ date, points, ...x });

test('myStatus：這段效期的分數、還差幾分、有沒有過期', () => {
  const s = myStatus({ priv, points: [p('2025-01-01', 3), p('2026-05-01', 2), p('2024-12-31', 5), p('2028-01-01', 5), p('2026-05-01', 9, { voidedAt: 'x' })] }, '2026-06-01');
  assert.deepEqual(s, { start: '2025-01-01', expiry: '2028-01-01', periodPoints: 5, next: null, valid: true, short: 7, notice: null });
  assert.equal(myStatus({ priv, points: [] }, '2028-01-01').valid, true); // 到期日當天仍有效
  assert.equal(myStatus({ priv, points: [] }, '2028-01-02').valid, false);
  assert.equal(myStatus({ priv: null, points: [] }), null);
});

test('myStatus：分數達標但還沒結算時，效期照現在的，另外預告結算後的日期', () => {
  const s = myStatus({ priv, points: [p('2026-05-01', 13)] }, '2026-06-01');
  assert.deepEqual([s.expiry, s.next, s.short, s.notice], ['2028-01-01', '2031-01-01', 0, null]);
});

test('myStatus：過期的人讀不到積分，仍看得到效期', () => {
  const s = myStatus({ priv, points: null }, '2028-02-01');
  assert.deepEqual([s.valid, s.periodPoints, s.short, s.notice, s.next], [false, null, null, null, null]);
});

test('noticeFor：剩 90 天內且分數不夠才提醒；剛展延的 30 天內提醒', () => {
  const now = (d) => Date.parse(`${d}T10:00:00+08:00`);
  assert.deepEqual(noticeFor({ priv, points: [p('2026-01-01', 5)] }, now('2027-12-01')), { key: 'due:2028-01-01', kind: 'due', expiry: '2028-01-01', daysLeft: 31, short: 7 });
  assert.equal(noticeFor({ priv, points: [] }, now('2027-06-01')), null);
  const done = { base: priv.base, start: '2028-01-01', expiry: '2031-01-01', extendedAt: '2026-05-10T00:00:00.000Z' };
  const points = [p('2026-05-01', 12)];
  assert.deepEqual(noticeFor({ priv: done, points }, now('2026-05-20')), { key: 'extended:2031-01-01', kind: 'extended', expiry: '2031-01-01' });
  assert.equal(noticeFor({ priv: done, points }, now('2026-07-20')), null);
  assert.equal(noticeFor({ priv: null, points: [] }), null);
});

test('日期：不管手機在哪個時區，都用台灣時間', () => {
  assert.equal(todayTW(Date.parse('2026-12-24T16:30:00Z')), '2026-12-25');
  assert.equal(validUntilOf('2028-12-31').toISOString(), '2028-12-31T16:00:00.000Z');
  assert.equal(twStamp('2026-10-10T01:30:00.123Z'), '2026-10-10T09:30:00.123+08:00');
  assert.equal(new Date(twStamp('2026-10-10T01:30:00.123Z')).toISOString(), '2026-10-10T01:30:00.123Z');
});

test('activityErrors：最後一天還沒到不能登記', () => {
  const a = { name: '複訓', category: 'retrain', date: '2026-10-09' };
  assert.deepEqual(activityErrors({ ...a, days: 2 }, '2026-10-10'), {});
  assert.deepEqual(Object.keys(activityErrors({ ...a, days: 3 }, '2026-10-10')), ['days']);
});

test('newPersonErrors：期別 0 到 20', () => {
  const p = { name: '王小明', start: '2026-01-01', expiry: '2029-01-01' };
  for (const cohort of [0, 20]) assert.equal(newPersonErrors({ ...p, cohort }).errors.cohort, undefined);
  for (const cohort of [-1, 21, 99, null]) assert.ok(newPersonErrors({ ...p, cohort }).errors.cohort);
});
