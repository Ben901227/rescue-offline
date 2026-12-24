import test from 'node:test';
import assert from 'node:assert/strict';
import { addBlocked, memberMatches, countByRole, logErrorCount, logErrors, logScope, loadMoreLogs, openLog, logMatches, countLogs, paginate } from '../js/lib/adminLists.js';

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
  assert.deepEqual(countByRole(members), { all: 3, admin: 1, staff: 0, member: 1, trainee: 1 });
  assert.deepEqual(countByRole(null), { all: 0, admin: 0, staff: 0, member: 0, trainee: 0 });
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

test('新舊格式的記錄混在一起：錯誤數與篩選都正確', () => {
  const logs = [
    { account: 'a@x.com', split: true, errorCount: 3 },
    { account: 'b@x.com', split: true, errorCount: 0 },
    { account: 'c@x.com', split: true, errorCount: '<b>' },
    { account: 'd@x.com', text: '[錯誤] x' },
  ];
  assert.deepEqual(logs.map(logErrors), [3, 0, 0, 1]);
  assert.equal(logErrors(undefined), 0);
  assert.equal(countLogs(logs).errors, 2);
});

test('logScope：說明搜尋範圍', () => {
  assert.match(logScope({ total: 500, more: true }), /最近更新的 500 筆.*載入更多/);
  assert.match(logScope({ total: 12, more: false }), /全部 12 筆/);
  assert.match(logScope({ total: 3, more: false, cached: true }), /不完整/);
  assert.equal(logScope({ total: 0, more: false }), '');
});

test('paginate：切頁、頁數、超出範圍退回最近一頁', () => {
  const list = Array.from({ length: 23 }, (_, i) => i);
  assert.deepEqual(paginate(list, 1), { items: list.slice(0, 10), page: 1, pages: 3, total: 23 });
  assert.deepEqual(paginate(list, 3).items, [20, 21, 22]);
  assert.equal(paginate(list, 9).page, 3);
  assert.equal(paginate(list, 0).page, 1);
  assert.equal(paginate(list.slice(0, 20), 3).page, 2, '最後一頁被移光時退回前一頁');
  assert.equal(paginate(list.slice(0, 10), 1).pages, 1);
  assert.deepEqual(paginate([], 1), { items: [], page: 1, pages: 1, total: 0 });
});

// 假的雲端：依更新時間由新到舊，一次 3 筆，和 cloud.js 的查詢一樣
const fakeLogs = () => {
  const t = new Map(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => [id, 100 - i]));
  const rows = () => [...t].map(([id, updatedAt]) => ({ id, updatedAt })).sort((x, y) => y.updatedAt - x.updatedAt);
  const older = async (after) => {
    const logs = rows().filter((l) => after === null || l.updatedAt < after).slice(0, 3);
    return { logs, cursor: logs.at(-1)?.updatedAt ?? null, more: logs.length === 3 };
  };
  return { t, older, newer: async (since) => rows().filter((l) => l.updatedAt >= since) };
};

test('載入更多：途中剛上傳的手機不會漏掉', async () => {
  const { t, older, newer } = fakeLogs();
  let s = await older(null);
  t.set('g', 200); // 還沒讀到的手機剛上傳，跳到最前面
  while (s.more) s = { ...s, ...(await loadMoreLogs(s, { older, newer })) };
  assert.deepEqual(s.logs.map((l) => l.id), ['g', 'a', 'b', 'c', 'd', 'e', 'f']);
});

test('載入更多：讀下一批的同時上傳、已列出的手機又上傳，都換成最新的且不重複', async () => {
  const { t, older, newer } = fakeLogs();
  let s = await older(null);
  let first = true;
  const racing = async (after) => {
    if (first) t.set('g', 200).set('b', 201);
    first = false;
    return older(after);
  };
  while (s.more) s = { ...s, ...(await loadMoreLogs(s, { older: racing, newer })) };
  assert.deepEqual(s.logs.map((l) => l.id), ['b', 'g', 'a', 'c', 'd', 'e', 'f']);
  assert.equal(s.logs[0].updatedAt, 201);
});

test('載入更多：自己的記錄還沒有雲端時間時，用下一筆的時間往前找', async () => {
  let since;
  const s = { logs: [{ id: 'me', updatedAt: null }, { id: 'a', updatedAt: 9 }], cursor: 'c' };
  const r = await loadMoreLogs(s, { older: async () => ({ logs: [], cursor: null, more: false }), newer: async (t) => ((since = t), []) });
  assert.equal(since, 9);
  assert.equal(r.cursor, 'c');
  assert.deepEqual(r.logs, s.logs);
});

test('查看：內容來自手機快取時要提示可能是舊的', async () => {
  const snap = (fromCache, text) => async () => ({ exists: () => text !== undefined, data: () => ({ text }), metadata: { fromCache } });
  const l = { id: 'x', split: true };
  assert.deepEqual(await openLog(l, { read: snap(false, 'new') }), { text: 'new', note: '' });
  const old = await openLog(l, { read: snap(true, 'old') });
  assert.equal(old.text, 'old');
  assert.match(old.note, /連不到雲端.*可能是舊的/);
  // 清單是快取、全文是剛讀到的：不用提示
  assert.equal((await openLog(l, { listCached: true, read: snap(false, 'new') })).note, '');
  // 舊格式的全文跟著清單來
  assert.equal((await openLog({ text: 't' }, { listCached: false })).note, '');
  assert.match((await openLog({ text: 't' }, { listCached: true })).note, /可能是舊的/);
  await assert.rejects(openLog(l, { read: snap(false) }), /雲端沒有這份記錄/);
  await assert.rejects(openLog(l, { read: snap(true) }), /連不到雲端/);
});

test('addBlocked：「加入成員」不能把已在名單上的人降級，同角色或升級可以', () => {
  const who = (role) => ({ email: 'a@x.com', role });
  assert.equal(addBlocked(undefined, 'member'), null);
  assert.equal(addBlocked(who('member'), 'member'), null);
  assert.equal(addBlocked(who('member'), 'staff'), null);
  assert.equal(addBlocked(who('trainee'), 'member'), null);
  assert.equal(addBlocked(who('trainee'), 'trainee'), null);
  assert.match(addBlocked(who('staff'), 'member'), /已經是幹部.*名單/);
  assert.match(addBlocked(who('admin'), 'staff'), /已經是管理員.*名單/);
  assert.match(addBlocked(who('admin'), 'member'), /已經是管理員/);
  for (const r of ['member', 'staff', 'admin']) assert.match(addBlocked(who(r), 'trainee'), /先移除再加入/);
});
