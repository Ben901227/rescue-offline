// 離線記的出勤：先留在手機，連上網路後和雲端比對，別人也改過同一天就請使用者選。人物、案件都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, rules, txn, calls } from './fixtures/fakeFirebase.mjs';
import { net, resetNet } from './fixtures/peopleFirebase.mjs';
import { resetRest } from './fixtures/restFirestore.mjs';
import { resetDb, kv, db } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const att = await import('../js/attendance.js');
cloud.start({ current: null, reload: async () => {} });

const ME = 'leader@example.com';
const OTHER = 'recorder@example.com';
const [D1, D2, D3] = ['2026-11-01', '2026-11-02', '2026-11-03'];
const on = (group, ...days) => Object.fromEntries(days.map((d) => [d, group]));
const PATH = 'cases/c1/served/p1';
const CASE = { id: 'c1', aclLeaders: ['p9'], aclRecorders: [] };
const served = (actual, actualBy = null, pid = 'p1') => remote.set(`cases/c1/served/${pid}`, { name: `虛構${pid}`, actual, ...(actualBy ? { actualBy } : {}) });
const now = () => remote.get(PATH);
const row = async () => (await att.loadAttendance(CASE)).rows.find((r) => r.id === 'p1');
const signIn = async (mail) => {
  cloud.auth.currentUser = { uid: mail, email: mail, getIdToken: async () => 't' };
  await signInAs(mail);
  await wait();
};
const offline = () => void (navigator.onLine = false);
const online = () => ((navigator.onLine = true), att.flushServed());
const waiting = async () => (await db.keys('kv')).filter((k) => String(k).startsWith('servedOutbox:')).length;

beforeEach(async () => {
  navigator.onLine = true;
  Object.assign(txn, { beforeCommit: null, beforeRead: null, afterCommit: null });
  rules.read = rules.write = null;
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  resetRest();
  remote.set(`members/${ME}`, { role: 'member', personId: 'p9' });
  remote.set(`members/${OTHER}`, { role: 'member', personId: 'p9' });
  remote.set('notices/c1', { title: '示範山', category: 'mission', startDate: D1, endDate: D3, capDays: 3, drill: false, status: 'open' });
  remote.set('cases/c1/signups/p1', { personId: 'p1', name: '虛構p1', group: 'field', dates: [D1], approvedDates: [D1], status: 'approved', kind: 'self' });
  served({});
  await signIn(ME);
});

test('兩個人離線記同一個人：後送出的不會蓋掉先送出的，請他選', async () => {
  offline();
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2), { was: {} }), 'queued');
  served(on('support', D1), OTHER); // 另一個人先送達
  await online();
  assert.deepEqual([now().actual, now().actualBy], [on('support', D1), OTHER]);
  const r = await row();
  assert.deepEqual([r.clash, r.pending, r.actual], [true, true, on('support', D1)]);
  assert.deepEqual(await att.clashOf('c1', 'p1'), { first: true, more: false, dates: [D1, D2], mine: on('field', D1, D2), theirs: on('support', D1) });
});

test('選我的：整份換成我記的；選對方的：我記的不送了', async () => {
  for (const [keep, want, by] of [['mine', on('field', D2), ME], ['theirs', on('support', D1), OTHER]]) {
    served({});
    offline();
    await att.setActual('c1', 'p1', on('field', D2), { was: {} });
    served(on('support', D1), OTHER);
    await online();
    assert.equal(await att.resolveServed('c1', 'p1', keep), 'sent');
    assert.deepEqual([now().actual, now().actualBy, await waiting()], [want, by, 0], keep);
    assert.equal((await row()).clash, false);
  }
});

test('改過的日子才比對：別人改別天就一起留著；同一天才要選，選對方的時其他天照存', async () => {
  const was = on('field', D1, D2);
  served(was, OTHER);
  offline();
  await att.setActual('c1', 'p1', on('drone', D1), { was, recorded: true }); // D1 改空拍、D2 沒到
  served({ ...was, [D3]: 'support' }, OTHER);
  await online();
  assert.deepEqual(now().actual, { [D1]: 'drone', [D3]: 'support' });

  served(was, OTHER);
  offline();
  await att.setActual('c1', 'p1', on('drone', D1), { was, recorded: true });
  served({ [D1]: 'support', [D2]: 'field' }, OTHER);
  await online();
  assert.deepEqual(await att.clashOf('c1', 'p1'), { first: false, more: true, dates: [D1], mine: on('drone', D1), theirs: on('support', D1) });
  assert.equal(await att.resolveServed('c1', 'p1', 'theirs'), 'sent');
  assert.deepEqual(now().actual, on('support', D1));
});

test('有連線時儲存撞到別人的修改，也是請他選，不會蓋掉', async () => {
  served(on('field', D1), OTHER);
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2), { was: {} }), 'conflict');
  assert.deepEqual(now().actual, on('field', D1));
  assert.equal((await row()).clash, true);
});

test('讀完到寫入之間別人搶先存了：重讀再比，不會蓋掉', async () => {
  txn.beforeCommit = (i) => i === 0 && served(on('support', D1), OTHER);
  assert.equal(await att.setActual('c1', 'p1', on('field', D1), { was: {} }), 'conflict');
  assert.deepEqual(now().actual, on('support', D1));
});

test('按了用我的，這時別人又改了一次：再問一次，不直接蓋掉', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  served(on('drone', D1), OTHER);
  assert.equal(await att.resolveServed('c1', 'p1', 'mine'), 'conflict');
  assert.deepEqual([now().actual, (await att.clashOf('c1', 'p1')).theirs], [on('drone', D1), on('drone', D1)]);
  assert.equal(await att.resolveServed('c1', 'p1', 'mine'), 'sent');
  assert.deepEqual(now().actual, on('field', D1));
});

test('兩個人記的內容一樣：不用選', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('field', D1), OTHER);
  await online();
  assert.deepEqual([(await row()).clash, await waiting(), now().actualBy], [false, 0, OTHER]);
});

test('後來對方改成和我一樣，或選之前先問一次雲端：不用選了', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  served(on('field', D1), OTHER);
  assert.equal(await att.clashOf('c1', 'p1'), null);
  assert.equal(await waiting(), 0);
});

test('離線改好幾次：畫面看得到最後記的，送出也是最後記的，和自己不會衝突', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  let r = await row();
  assert.deepEqual([r.actual, r.recorded, r.pending, r.clash], [on('field', D1), true, true, false]);
  await att.setActual('c1', 'p1', on('support', D1, D2), { was: r.was, recorded: r.recorded });
  r = await row();
  assert.deepEqual(r.actual, on('support', D1, D2));
  await online();
  assert.deepEqual([now().actual, await waiting()], [on('support', D1, D2), 0]);
});

test('其實已經送達、只是沒收到回覆：再改一次不會被當成和別人衝突', async () => {
  txn.afterCommit = () => Promise.reject(Object.assign(new Error('x'), { code: 'unavailable' }));
  assert.equal(await att.setActual('c1', 'p1', on('field', D1), { was: {} }), 'queued');
  assert.deepEqual(now().actual, on('field', D1));
  txn.afterCommit = null;
  offline();
  await att.setActual('c1', 'p1', on('field', D1, D2), { was: on('field', D1), recorded: true });
  await online();
  assert.deepEqual([now().actual, await waiting()], [on('field', D1, D2), 0]);
});

test('等不到回應時先留在手機，之後那一次不會晚一點自己寫進去', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let go;
  txn.beforeRead = () => new Promise((res) => (go = res));
  const p = att.setActual('c1', 'p1', on('field', D1), { was: {} });
  for (let i = 0; !go && i < 1000; i++) await new Promise((r) => setImmediate(r));
  assert.ok(go, '沒有用交易讀雲端');
  t.mock.timers.tick(20000);
  assert.equal(await p, 'queued');
  t.mock.timers.reset();
  txn.beforeRead = null;
  go();
  await wait();
  assert.deepEqual(now().actual, {});
  await att.flushServed();
  assert.deepEqual(now().actual, on('field', D1));
});

test('連上後被雲端拒絕：寫出原因，不再重試，看過後可以清掉', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  rules.write = (path) => !path.includes('served');
  await online();
  const r = await row();
  assert.match(r.failed, /沒有權限/);
  assert.deepEqual([r.pending, r.recorded], [false, false]);
  calls.length = 0;
  await att.flushServed();
  assert.equal(calls.length, 0);
  await att.dropServed('c1', 'p1');
  assert.equal((await row()).failed, null);
});

test('還沒送達或還沒選的，登出前會提醒；自己登出就刪掉，別的帳號看不到也送不出', async () => {
  assert.equal(await att.hasUnsent(), false);
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  assert.equal(await att.hasUnsent(), true);
  await signIn(OTHER);
  assert.deepEqual([(await row()).recorded, await att.hasUnsent()], [false, false]);
  await online();
  assert.deepEqual(now().actual, {});
  await signIn(ME);
  offline();
  assert.equal(await att.hasUnsent(), true);
  await cloud.signOut();
  assert.equal(await waiting(), 0);
});

test('舊帳號留下的超過 30 天就刪掉', async () => {
  await kv.set('servedOutbox:old~c1~p1', { uid: 'old', caseId: 'c1', pid: 'p1', at: '2026-01-01T00:00:00.000Z' });
  await att.flushServed();
  assert.equal(await waiting(), 0);
  assert.ok(net);
});
