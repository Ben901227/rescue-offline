// 某人對某案能做什麼（切換成「只有參與的人看得到」以後，以及切換之前）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseCaps, isShutOut, accessPeople, omitAccess, pickAccess, ACCESS_KEYS, DEBRIEF_MS } from '../js/lib/caseAccess.js';

const NOW = 1_800_000_000_000;
const DAY = 86400000;
const acl = { aclLeaders: ['p1'], aclRecorders: ['p2'], aclPeople: ['p1', 'p2', 'p3'] };
const c = { id: 'demo', meta: { name: '示範山' }, ...acl };
const who = {
  管理員: { role: 'admin', pid: null },
  幹部: { role: 'staff', pid: 'p9' },
  帶隊官: { role: 'member', pid: 'p1' },
  記錄人: { role: 'member', pid: 'p2' },
  參與者: { role: 'member', pid: 'p3' },
  其他隊員: { role: 'member', pid: 'p8' },
  沒有編號的隊員: { role: 'member', pid: null },
};
const KEYS = ['read', 'edit', 'debrief', 'manage', 'close', 'reopen', 'restore', 'remove'];
const caps = (name, rec = c, extra = {}) => caseCaps({ ...who[name], restricted: true, practice: false, ...extra }, rec, NOW);
const list = (x) => KEYS.filter((k) => x[k]);

test('回傳的欄位固定，都是布林值', () => {
  for (const n of Object.keys(who)) assert.deepEqual(Object.entries(caps(n)).map(([k, v]) => [k, typeof v]), KEYS.map((k) => [k, 'boolean']));
});

const TABLE = {
  管理員: ['read', 'edit', 'debrief', 'manage', 'close', 'restore', 'remove'],
  幹部: ['read', 'edit', 'debrief', 'manage', 'close', 'restore'],
  帶隊官: ['read', 'edit', 'debrief', 'manage', 'close', 'restore'],
  記錄人: ['read', 'edit', 'debrief', 'restore'],
  參與者: ['read', 'edit', 'debrief'],
  其他隊員: [],
  沒有編號的隊員: [],
};
for (const [name, want] of Object.entries(TABLE)) test(`切換後，進行中的案件：${name}`, () => assert.deepEqual(list(caps(name)), want));

const CLOSED = {
  管理員: ['read', 'edit', 'debrief', 'manage', 'reopen', 'restore', 'remove'],
  幹部: ['read', 'edit', 'debrief', 'manage', 'reopen', 'restore'],
  帶隊官: ['read', 'debrief'],
  記錄人: ['read', 'debrief'],
  參與者: ['read', 'debrief'],
  其他隊員: [],
  沒有編號的隊員: [],
};
for (const [name, want] of Object.entries(CLOSED)) test(`切換後，剛結案的案件：${name}`, () => assert.deepEqual(list(caps(name, { ...c, closedAtMs: NOW - DAY })), want));

test('行後檢討：結案後 30 天內可以改，滿 30 天就不行；幹部不受限', () => {
  assert.equal(DEBRIEF_MS, 30 * DAY);
  assert.equal(caps('參與者', { ...c, closedAtMs: NOW - DEBRIEF_MS + 1 }).debrief, true);
  assert.equal(caps('參與者', { ...c, closedAtMs: NOW - DEBRIEF_MS }).debrief, false);
  assert.equal(caps('幹部', { ...c, closedAtMs: NOW - 2 * DEBRIEF_MS }).debrief, true);
});

test('還沒設定參與者的案件：只有幹部以上看得到；名單裡混進空值也不會放行', () => {
  const old = { id: 'old', meta: { name: '舊案' } };
  assert.equal(caps('幹部', old).read, true);
  assert.equal(caps('參與者', old).read, false);
  assert.equal(caps('沒有編號的隊員', { ...old, aclPeople: [null] }).read, false);
});

test('還沒切換（open）：讀寫和現在一樣，結案欄位不影響；幹部可以先補參與者', () => {
  for (const n of Object.keys(who)) {
    const x = caps(n, { ...c, closedAtMs: NOW - 99 * DAY }, { restricted: false });
    assert.deepEqual([x.read, x.edit, x.debrief, x.close, x.reopen], [true, true, true, false, false], n);
    assert.equal(x.remove, n === '管理員');
    assert.equal(x.manage, ['管理員', '幹部'].includes(n), n);
  }
});

test('練習資料：和現在一樣，沒有名單、結案、還原', () => {
  for (const u of [...Object.values(who), { role: 'trainee', pid: null }]) {
    const x = caseCaps({ ...u, restricted: true, practice: true }, c, NOW);
    assert.deepEqual(list(x), ['read', 'edit', 'debrief', ...(u.role === 'admin' ? ['remove'] : [])]);
  }
});

test('整理名單：參與者一定包含帶隊官與記錄人，不重複，名字只留名單上的人', () => {
  assert.deepEqual(accessPeople({ leaders: ['p1', 'p1'], recorders: ['p2'], people: ['p3', 'p1', '', null] }, { p1: '甲', p2: '乙', p3: '丙', p9: '別人' }), {
    aclLeaders: ['p1'], aclRecorders: ['p2'], aclPeople: ['p1', 'p2', 'p3'], aclNames: { p1: '甲', p2: '乙', p3: '丙' },
  });
});

test('權限欄位可以拿掉，也可以單獨取出', () => {
  const full = { ...c, aclNames: { p1: '甲' }, closedAtMs: 1, lastRev: 'r' };
  assert.deepEqual(omitAccess(full), { id: 'demo', meta: { name: '示範山' } });
  assert.deepEqual(Object.keys(pickAccess(full)).sort(), [...ACCESS_KEYS].sort());
  assert.deepEqual(pickAccess(undefined), {});
});

test('isShutOut：確定不在名單才收起案情；身分或名單還不知道、還沒切換、練習資料都照常顯示', () => {
  const out = (name, rec = c, extra = {}) => isShutOut({ ...who[name], restricted: true, practice: false, ...extra }, rec, NOW);
  assert.equal(out('其他隊員'), true);
  assert.equal(out('其他隊員', { ...c, closedAtMs: NOW - DAY }), true);
  for (const n of ['管理員', '幹部', '帶隊官', '記錄人', '參與者', '沒有編號的隊員']) assert.equal(out(n), false, n);
  assert.equal(out('其他隊員', { id: 'old' }), false); // 手機上的舊版本還沒有名單
  assert.equal(out('其他隊員', c, { restricted: false }), false);
  assert.equal(out('其他隊員', c, { practice: true }), false); // 還沒確認角色、練習資料、只在手機的案件
});
