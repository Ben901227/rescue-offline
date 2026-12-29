// 核定出勤時要新增、作廢的積分
import test from 'node:test';
import assert from 'node:assert/strict';
import { attendanceDays, servedDays, pointChanges } from '../js/lib/attendance.js';

const on = (group, ...days) => Object.fromEntries(days.map((d) => [d, group]));
const change = (x) => pointChanges({ caseId: 'c1', personId: 'p1', title: '甲案', category: 'mission', rev: 1, existing: [], ...x });
const D = ['2030-01-01', '2030-01-02', '2030-01-03', '2030-01-04', '2030-01-05'];

test('天數：三組都算，沒到的日子不算，順序照日期', () => {
  const actual = { [D[2]]: 'drone', [D[0]]: 'field', [D[1]]: 'support', [D[3]]: null };
  assert.equal(attendanceDays(actual), 3);
  assert.deepEqual(servedDays(actual), [[D[0], 'field'], [D[1], 'support'], [D[2], 'drone']]);
  assert.equal(attendanceDays({}), 0);
  assert.equal(attendanceDays(undefined), 0);
});

test('日期或組別不對就丟錯，不能默默少算', () => {
  assert.throws(() => attendanceDays({ '2030-02-30': 'field' }));
  assert.throws(() => attendanceDays({ '2030/01/01': 'field' }));
  assert.throws(() => attendanceDays({ [D[0]]: 'toString' }));
});

test('每天一筆 2 分，不受補貼上限影響', () => {
  const r = change({ actual: on('field', ...D) });
  assert.equal(r.create.reduce((n, p) => n + p.points, 0), 10);
  assert.deepEqual(r.voidIds, []);
  assert.deepEqual(r.create[0], {
    id: 'mission~c1~2030-01-01~1_p1', personId: 'p1', activityId: 'mission~c1~2030-01-01~1', caseId: 'c1', name: '甲案', date: D[0], category: 'mission', days: 1, points: 2,
  });
});

test('後勤也有積分；公務協勤也是 2 分', () => {
  const [p] = change({ actual: on('support', D[0]), category: 'official' }).create;
  assert.deepEqual([p.points, p.category], [2, 'official']);
});

test('改天數：只作廢拿掉的，只補新增的', () => {
  const old = { id: 'mission~c1~2030-01-01~1_p1', date: '2030-01-01' };
  const r = change({ rev: 2, actual: on('support', '2030-01-02'), existing: [old] });
  assert.deepEqual(r.voidIds, [old.id]);
  assert.deepEqual(r.create.map((p) => [p.activityId, p.date, p.days, p.points]), [['mission~c1~2030-01-02~1', '2030-01-02', 1, 2]]);
  assert.equal(r.needsStaff, false);
});

test('同樣內容再核定一次，什麼都不變；換組別也不變', () => {
  const existing = change({ actual: on('field', D[0], D[1]) }).create;
  for (const group of ['field', 'support']) assert.deepEqual(change({ rev: 2, actual: on(group, D[0], D[1]), existing }), { create: [], voidIds: [], needsStaff: false });
});

test('已作廢的不再作廢一次；作廢過的日子可以再加回來', () => {
  const [p] = change({ actual: on('field', D[0]) }).create;
  const existing = [{ ...p, voidedAt: 'x' }];
  assert.deepEqual(change({ rev: 3, actual: {}, existing }), { create: [], voidIds: [], needsStaff: false });
  assert.deepEqual(change({ rev: 3, actual: on('field', D[0]), existing }).create.map((x) => x.id), ['mission~c1~2030-01-01~3_p1']);
  assert.equal(change({ rev: 3, actual: on('field', D[0]), existing }).needsStaff, true); // 規則只讓幹部補回來
  assert.throws(() => change({ rev: 1, actual: on('field', D[0]), existing }), /次數/); // 編號會和作廢的那筆相同
});

test('同一天已經有兩筆有效的：留一筆，其餘作廢', () => {
  const [a] = change({ actual: on('field', D[0]) }).create;
  const [b] = change({ rev: 2, actual: on('field', D[0]), existing: [{ ...a, voidedAt: 'x' }] }).create;
  assert.deepEqual(change({ rev: 3, actual: on('field', D[0]), existing: [b, a] }), { create: [], voidIds: [b.id], needsStaff: false });
});

test('類別改了：舊的作廢，照新的類別補', () => {
  const [old] = change({ actual: on('field', D[0]) }).create;
  const r = change({ rev: 2, category: 'official', actual: on('field', D[0]), existing: [old] });
  assert.deepEqual([r.voidIds, r.create.map((p) => [p.activityId, p.category]), r.needsStaff], [[old.id], [['mission~c1~2030-01-01~2', 'official']], true]);
});

test('傳入這個人的全部積分也不會動到別案、別人和其他活動', () => {
  const existing = [
    { id: 'mission~c2~2030-01-01~1_p1', date: D[0] },
    { id: 'mission~c1~x~2030-01-01~1_p1', date: D[0] },
    { id: 'mission~c1~2030-01-01~1_p2', date: D[0] },
    { id: 'retrain-1_p1', date: D[0] },
  ];
  const r = change({ actual: on('field', D[0]), existing });
  assert.deepEqual([r.voidIds, r.create.length], [[], 1]);
});

test('非搜救員沒有積分', () => {
  assert.deepEqual(change({ personId: 'guest-1', actual: on('field', D[0]) }), { create: [], voidIds: [], needsStaff: false });
});

test('缺編號、類別不是任務、次數不對都丟錯', () => {
  for (const x of [{ caseId: '' }, { personId: undefined }, { category: 'coach' }, { category: undefined }, { rev: 0 }, { rev: '2' }]) assert.throws(() => change({ actual: {}, ...x }), JSON.stringify(x));
});
