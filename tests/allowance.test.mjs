// 補貼計算。單價是假的（第一天 700、之後每天 300），真實單價只在雲端
import test from 'node:test';
import assert from 'node:assert/strict';
import { calcAllowance } from '../js/lib/allowance.js';

const rate = { first: 700, next: 300 };
const on = (group, ...days) => Object.fromEntries(days.map((d) => [d, group]));
const full = (actual, x = {}) => calcAllowance({ actual, capDays: 3, rate, expiry: '2031-01-01', ...x });
const calc = (actual, x) => {
  const r = full(actual, x);
  return r && { days: r.days, amount: r.amount };
};

test('列出補貼算的是哪幾天：由早到晚，只有上限內、效期內、不是後勤的', () => {
  const actual = { ...on('field', '2030-01-05', '2030-01-02', '2030-01-04', '2030-01-03'), ...on('support', '2030-01-01') };
  assert.deepEqual(full(actual).dates, ['2030-01-02', '2030-01-03', '2030-01-04']);
  assert.deepEqual(full({ ...on('drone', '2030-01-02'), ...on('support', '2030-01-01') }).paid, { '2030-01-02': 'drone' });
  assert.deepEqual(full(actual, { validFrom: '2030-01-04' }).dates, ['2030-01-04', '2030-01-05']);
  assert.deepEqual(full(actual, { expiry: null }).dates, []);
});

test('上限只影響補貼', () => {
  assert.deepEqual(calc(on('field', '2030-01-01')), { days: 1, amount: 700 });
  assert.deepEqual(calc(on('field', '2030-01-01', '2030-01-02')), { days: 2, amount: 1000 });
  assert.deepEqual(calc(on('drone', '2030-01-01', '2030-01-02', '2030-01-03')), { days: 3, amount: 1300 });
  assert.deepEqual(calc(on('field', '2030-01-01', '2030-01-02', '2030-01-03', '2030-01-04', '2030-01-05')), { days: 3, amount: 1300 });
  assert.deepEqual(calc(on('field', '2030-01-01'), { capDays: 0 }), { days: 0, amount: 0 });
});

test('中間中斷，第一天的金額也只算一次', () => assert.equal(calc(on('field', '2030-01-01', '2030-01-05')).amount, 1000));

test('後勤的日子不占上限，也不算第一天', () => {
  const actual = { ...on('support', '2030-01-01', '2030-01-02', '2030-01-03'), ...on('field', '2030-01-04') };
  assert.deepEqual(calc(actual), { days: 1, amount: 700 });
});

test('後勤與效期外沒有補貼；到期日當天有', () => {
  assert.deepEqual(calc(on('support', '2030-01-01')), { days: 0, amount: 0 });
  assert.equal(calc(on('field', '2031-01-01', '2031-01-02')).days, 1);
  assert.deepEqual(calc(on('field', '2030-01-01'), { expiry: null }), { days: 0, amount: 0 });
});

test('恢復資格以前的日子沒有補貼，恢復當天有', () => {
  assert.equal(calc(on('field', '2030-01-01', '2030-01-02'), { validFrom: '2030-01-02' }).days, 1);
  assert.equal(calc(on('field', '2030-01-01'), { validFrom: '2030-01-02' }).amount, 0);
});

test('沒有單價或單價不完整就不計算', () => {
  for (const r of [null, undefined, {}, { first: 700 }, { first: '700', next: 300 }, { first: -1, next: 300 }, { first: NaN, next: 300 }]) assert.equal(calc(on('field', '2030-01-01'), { rate: r }), null);
});

test('上限或日期不對就丟錯，不能算出錯的金額', () => {
  for (const capDays of [undefined, null, '3', -1, 1.5]) assert.throws(() => calc(on('field', '2030-01-01'), { capDays }));
  assert.throws(() => calc({ '2030-02-30': 'field' }));
  assert.throws(() => calc(on('field', '2030-01-01'), { expiry: '2031/01/01' }));
});
