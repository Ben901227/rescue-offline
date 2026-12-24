// 修改歷史的純函式：產生紀錄、算大小、算出還原要送的內容
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields, applyChanges } from '../js/lib/caseDiff.js';
import { buildRev, docSize, REV_LIMIT, restoreChanges, restoreRoutes, isCreation, TooBig } from '../js/lib/caseHistory.js';

const who = { by: 'a@example.com', byName: '陳小溪' };
const rev = (before, after, more = {}) => buildRev({ before, changes: changedFields(before, after), kind: 'edit', ...who, ...more });
const plain = (v) => JSON.parse(JSON.stringify(v));

test('改兩個欄位：修改前後都記下來', () => {
  const before = { id: 'x', meta: { name: '示範山', updated: '1' }, subject: { age: 40, hair: '短髮' }, report: '舊' };
  const after = { id: 'x', meta: { name: '示範山', updated: '2' }, subject: { age: 41, hair: '短髮' }, report: '新' };
  const r = rev(before, after);
  assert.deepEqual(plain(r), { ...who, kind: 'edit', changes: [{ path: ['subject', 'age'], before: 40, after: 41 }, { path: ['report'], before: '舊', after: '新' }], routes: [] });
  assert.deepEqual(applyChanges(after, restoreChanges(r)).subject, before.subject);
  assert.deepEqual(restoreChanges(r, ['report']), [{ path: ['report'], value: '舊' }]);
});

test('新增的欄位沒有 before，還原時刪掉該欄', () => {
  const before = { meta: { name: 'x' } };
  const after = { meta: { name: 'x' }, subject: { age: 41 } };
  const r = rev(before, after);
  assert.ok(!('before' in r.changes[0]));
  assert.deepEqual(applyChanges(after, restoreChanges(r)), before);
});

test('清掉的欄位沒有 after，還原時補回來', () => {
  const r = rev({ report: '舊' }, {});
  assert.ok(!('after' in r.changes[0]));
  assert.deepEqual(applyChanges({}, restoreChanges(r)), { report: '舊' });
});

test('路線新增、修改、刪除都有紀錄；還原刪除會補回同一個 ID', () => {
  const [a, b, b2, c] = [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }, { id: 'b', name: '乙改' }, { id: 'c', name: '丙' }];
  const r = buildRev({ before: {}, changes: [], routes: { before: [a, b], write: [b2, c], remove: ['a'] }, kind: 'edit', ...who });
  assert.deepEqual(plain(r.routes), [{ id: 'b', before: b, after: b2 }, { id: 'c', after: c }, { id: 'a', before: a }]);
  assert.deepEqual(restoreRoutes(r), [{ set: b }, { remove: 'c' }, { set: a }]);
  assert.deepEqual(restoreRoutes(r, ['a']), [{ set: a }]);
});

test('重送一樣的路線不列入', () => {
  const a = { id: 'a', name: '甲' };
  assert.deepEqual(buildRev({ before: {}, changes: [], routes: { before: [a], write: [{ ...a }], remove: [] }, kind: 'edit', ...who }).routes, []);
});

test('新建立的案件認得出來，不能還原', () => {
  assert.equal(isCreation(rev({}, { meta: { name: 'x' }, report: 'a' })), true);
  assert.equal(isCreation(rev({ meta: { name: 'x' } }, { meta: { name: 'x' }, report: 'a' })), false);
});

test('大小以 Firestore 的算法估：中文 3 位元組，數字 8 位元組', () => {
  assert.equal(docSize('山山'), 7);
  assert.equal(docSize(1), 8);
  assert.equal(docSize({ ab: [1, true] }), 3 + 9);
});

test('超過上限：拿掉 after 並標 truncated；還是太大就拒絕', () => {
  const big = '山'.repeat(REV_LIMIT / 6);
  const r = rev({ report: `${big}a` }, { report: `${big}b` });
  assert.equal(r.truncated, true);
  assert.ok(!('after' in r.changes[0]));
  assert.equal(r.changes[0].before, `${big}a`);
  assert.ok(docSize(r) <= REV_LIMIT);
  assert.throws(() => rev({ report: big + big + big }, { report: 'x' }), TooBig);
});
