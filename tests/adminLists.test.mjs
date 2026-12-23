import test from 'node:test';
import assert from 'node:assert/strict';
import { memberMatches, countByRole, logErrorCount, logMatches, countLogs } from '../js/lib/adminLists.js';

const members = [
  { email: 'a@x.com', role: 'admin', name: '王小明' },
  { email: 'b@x.com', role: 'member', googleName: 'Bee Lin' },
  { email: 'c@x.com', role: 'trainee' },
];

test('memberMatches：名字、Google 名字、email 都能搜，大小寫不拘；角色篩選', () => {
  assert.equal(members.filter((m) => memberMatches(m, { q: '小明' })).length, 1);
  assert.equal(members.filter((m) => memberMatches(m, { q: 'bee' })).length, 1);
  assert.equal(members.filter((m) => memberMatches(m, { q: 'C@X' })).length, 1);
  assert.equal(members.filter((m) => memberMatches(m, { q: '  ' })).length, 3);
  assert.equal(members.filter((m) => memberMatches(m, { role: 'trainee' })).length, 1);
  assert.equal(members.filter((m) => memberMatches(m, { q: 'x.com', role: 'admin' })).length, 1);
  assert.equal(memberMatches(null, { q: 'a' }), false);
});

test('countByRole', () => {
  assert.deepEqual(countByRole(members), { all: 3, admin: 1, member: 1, trainee: 1 });
  assert.deepEqual(countByRole(null), { all: 0, admin: 0, member: 0, trainee: 0 });
});

test('logErrorCount', () => {
  assert.equal(logErrorCount('[錯誤] a\n[資訊] b\n[錯誤] c'), 2);
  assert.equal(logErrorCount(undefined), 0);
});

test('logMatches / countLogs：有錯誤、7 天內、關鍵字', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const logs = [
    { account: 'a@x.com', device: 'iPhone', text: '[錯誤] x', updatedAt: new Date('2026-12-20T00:00:00Z') },
    { account: 'b@x.com', device: 'Android', text: 'ok', updatedAt: { toMillis: () => Date.parse('2026-12-01T00:00:00Z') } },
    { account: 'c@x.com', device: 'Mac', text: '', updatedAt: null },
  ];
  assert.equal(logs.filter((l) => logMatches(l, { filter: 'errors', now })).length, 1);
  assert.equal(logs.filter((l) => logMatches(l, { filter: 'week', now })).length, 1);
  assert.equal(logs.filter((l) => logMatches(l, { q: 'android', now })).length, 1);
  assert.deepEqual(countLogs(logs, now), { all: 3, errors: 1, week: 1 });
});
