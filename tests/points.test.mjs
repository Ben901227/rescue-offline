import test from 'node:test';
import assert from 'node:assert/strict';
import { RATES, addYears, settle, isValid, expiryNotice, importBase } from '../js/lib/points.js';

const base = { start: '2024-05-01', expiry: '2027-05-01' };
const p = (date, points, x = {}) => ({ date, points, ...x });

test('RATES：每天分數照細則', () => {
  assert.deepEqual(RATES, { mission: 2, official: 2, coach: 3, assistant: 2, follow: 1, retrain: 1, support: 1 });
});

test('addYears：2/29 遇到平年退到 2/28', () => {
  assert.equal(addYears('2024-05-01', 3), '2027-05-01');
  assert.equal(addYears('2024-02-29', 3), '2027-02-28');
  assert.equal(addYears('2027-02-28', -3), '2024-02-28');
  assert.equal(addYears('2024-02-29', 4), '2028-02-29');
});

test('settle：剛好 12 分展延三年，11 分不展延', () => {
  assert.deepEqual(settle({ base, points: [p('2025-01-01', 12)] }), { start: '2027-05-01', expiry: '2030-05-01', total: 12, periodPoints: 0, extended: 1 });
  assert.deepEqual(settle({ base, points: [p('2025-01-01', 11)] }), { ...base, total: 11, periodPoints: 11, extended: 0 });
  assert.equal(settle({ base, points: [p('2025-01-01', 6), p('2026-01-01', 6)] }).extended, 1);
});

test('settle：沒有積分', () => {
  assert.deepEqual(settle({ base, points: [] }), { ...base, total: 0, periodPoints: 0, extended: 0 });
});

test('settle：起日算在內，到期日當天不算', () => {
  assert.equal(settle({ base, points: [p('2024-05-01', 12)] }).extended, 1);
  assert.equal(settle({ base, points: [p('2024-04-30', 12)] }).extended, 0);
  assert.equal(settle({ base, points: [p('2027-04-30', 12)] }).extended, 1);
  assert.equal(settle({ base, points: [p('2027-05-01', 12)] }).extended, 0);
});

test('settle：多的分數不帶到下一段；起日前的分數只算進總分', () => {
  const r = settle({ base, points: [p('2020-01-01', 5), p('2025-01-01', 30)] });
  assert.equal(r.periodPoints, 0);
  assert.equal(r.extended, 1);
  assert.equal(r.total, 35);
});

test('settle：兩段都達標就展延兩次', () => {
  const r = settle({ base, points: [p('2025-01-01', 12), p('2028-01-01', 12), p('2031-01-01', 4)] });
  assert.deepEqual(r, { start: '2030-05-01', expiry: '2033-05-01', total: 28, periodPoints: 4, extended: 2 });
});

test('settle：前一段沒達標，之後的分數救不回來', () => {
  assert.deepEqual(settle({ base, points: [p('2028-01-01', 20)] }), { ...base, total: 20, periodPoints: 0, extended: 0 });
});

test('settle：作廢的不算，展延會縮回來；不改動傳入的資料', () => {
  const points = [p('2025-01-01', 12, { voidedAt: '2026-01-01T00:00:00Z' }), p('2025-02-01', 3)];
  const copy = structuredClone(points);
  assert.deepEqual(settle({ base, points }), { ...base, total: 3, periodPoints: 3, extended: 0 });
  assert.deepEqual(points, copy);
});

test('settle：分數或日期壞掉就丟錯，不要默默算成 0 分', () => {
  assert.throws(() => settle({ base, points: [p('2025-01-01', NaN)] }), /分數/);
  assert.throws(() => settle({ base, points: [p('2025-01-01', '12')] }), /分數/);
  assert.throws(() => settle({ base, points: [p('2025/01/01', 1)] }), /日期/);
  assert.throws(() => settle({ base, points: [p('2025-02-30', 1)] }), /日期/);
  assert.throws(() => settle({ base: { start: '2027-05-01', expiry: '2027-05-01' }, points: [] }), /效期/);
});

test('isValid：到期日當天有效，隔天無效', () => {
  assert.equal(isValid('2027-05-01', '2027-05-01'), true);
  assert.equal(isValid('2027-05-01', '2027-05-02'), false);
  assert.equal(isValid(null, '2027-05-02'), false);
  // 格式不對時字串比大小會把過期的人當成有效，所以要丟錯
  assert.throws(() => isValid('2026/08/01', '2026-12-24'), /日期/);
  assert.throws(() => isValid('2026-08-01', '2026/12/24'), /日期/);
});

test('expiryNotice：剩 90 天內而且分數不足才提醒', () => {
  assert.deepEqual(expiryNotice({ expiry: '2027-05-01', periodPoints: 10 }, '2027-01-31'), { daysLeft: 90, short: 2 });
  assert.equal(expiryNotice({ expiry: '2027-05-01', periodPoints: 10 }, '2027-01-30'), null);
  assert.deepEqual(expiryNotice({ expiry: '2027-05-01', periodPoints: 0 }, '2027-05-01'), { daysLeft: 0, short: 12 });
  assert.equal(expiryNotice({ expiry: '2027-05-01', periodPoints: 0 }, '2027-05-02'), null);
  assert.equal(expiryNotice({ expiry: '2027-05-01', periodPoints: 12 }, '2027-04-01'), null);
  assert.throws(() => expiryNotice({ expiry: '2027-05-01' }, '2027-04-01'), /分數/);
});

test('importBase：匯入時這段效期從哪天起算', () => {
  // 第 5 期以後，已展延：從原到期日
  assert.deepEqual(importBase({ cohort: 6, before: '2026-08-01', after: '2029-08-01' }), { start: '2026-08-01', expiry: '2029-08-01' });
  // 第 0–4 期，已展延：2027-01-01 與原到期日較晚的一天
  assert.deepEqual(importBase({ cohort: 2, before: '2025-03-01', after: '2028-03-01' }), { start: '2027-01-01', expiry: '2028-03-01' });
  assert.deepEqual(importBase({ cohort: 3, before: '2027-06-01', after: '2030-06-01' }), { start: '2027-06-01', expiry: '2030-06-01' });
  assert.deepEqual(importBase({ cohort: 0, before: '2025-03-01', after: '2028-03-01' }), { start: '2027-01-01', expiry: '2028-03-01' });
  // 沒展延：到期日往前三年
  assert.deepEqual(importBase({ cohort: 2, before: '2025-03-01', after: '2025-03-01' }), { start: '2022-03-01', expiry: '2025-03-01' });
  assert.deepEqual(importBase({ cohort: 7, before: '2028-02-29', after: '2028-02-29' }), { start: '2025-02-28', expiry: '2028-02-29' });
});

test('importBase：展延過卻沒有期別、或算出來的起日晚於到期日，就丟錯', () => {
  for (const cohort of ['', null, undefined, '3', NaN]) assert.throws(() => importBase({ cohort, before: '2025-03-01', after: '2028-03-01' }), /期別/);
  assert.throws(() => importBase({ cohort: 2, before: '2023-06-01', after: '2026-06-01' }), /效期/);
  // 沒展延的用不到期別
  assert.deepEqual(importBase({ cohort: null, before: '2025-03-01', after: '2025-03-01' }), { start: '2022-03-01', expiry: '2025-03-01' });
});
