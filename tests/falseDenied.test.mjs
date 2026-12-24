// 開兩個 App 分頁時，正確的帳號也會收到「沒有權限」：不能清資料，要能自己恢復
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, denied } from './fixtures/deniedFirebase.mjs';
import { check } from './fixtures/fakeMemberCheck.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

const cloud = await import('../js/cloud.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

const ME = 'a@example.com';
const ID = 'demo-case';
const demo = () => ({ schemaVersion: 1, id: ID, meta: { name: '示範山', status: '搜救中', updated: '2026-01-01' }, checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z' });
const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };
const signIn = async (who) => { await signInAs(who); await wait(); };
const ids = async () => (await db.keys('cases')).sort();

// 手機上有：未登入時改過的案件、之前另存的版本
beforeEach(async () => {
  denied.paths = [];
  check.answer = undefined;
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member' });
  remote.set(`cases/${ID}`, encode(demo()));
  app.current = { id: ID };
  await signIn(ME);
  await signIn(null);
  const page = await db.get('cases', ID);
  await cloud.saveAndUpload({ ...page, report: '未登入時寫的' }, undefined, { base: page });
  await db.put('cases', { ...demo(), id: 'x-phone', _sync: { source: 'phone', from: 'cloud' } });
});

for (const path of [`members/${ME}`, 'cases']) {
  test(`名單上的帳號被誤判沒有權限（${path}）：資料都在，之後自己恢復`, async () => {
    denied.paths = [path];
    await signIn(ME);
    assert.equal(cloud.state.user?.email, ME, '沒有被登出');
    assert.notEqual(cloud.state.status, 'denied');
    assert.ok((await ids()).includes(ID) && (await ids()).includes('x-phone'));
    denied.paths = []; // 另一個分頁也登入了
    await wait(18);
    assert.equal(cloud.state.status, 'synced');
    assert.equal((await db.get('cases', `${ID}-phone`)).report, '未登入時寫的');
  });
}

test('查不到名單（訊號差）：不清資料', async () => {
  denied.paths = [`members/${ME}`];
  check.answer = null;
  await signIn(ME);
  assert.deepEqual(await ids(), [ID, 'x-phone']);
  assert.equal((await db.get('cases', ID)).report, '未登入時寫的');
  assert.notEqual(cloud.state.status, 'denied');
});

test('重試用完後按「同步最新資料」：重新開始監聽，之後別人新增的案件看得到', async () => {
  const { RETRY_MS } = await import('../js/lib/memberAccess.js');
  const keep = [...RETRY_MS];
  RETRY_MS.splice(0, RETRY_MS.length, 1, 1);
  try {
    denied.paths = [`members/${ME}`];
    await signIn(ME);
    assert.equal(cloud.state.status, 'error');
    assert.ok((await ids()).includes('x-phone'));
    denied.paths = [];
    await cloud.syncNow();
    await wait();
    assert.equal(cloud.state.status, 'synced');
    remote.set('cases/demo-new', encode({ ...demo(), id: 'demo-new' }));
    await wait();
    assert.ok((await ids()).includes('demo-new'));
  } finally {
    RETRY_MS.splice(0, RETRY_MS.length, ...keep);
  }
});

test('真的被移出名單：照樣全部清掉', async () => {
  remote.delete(`members/${ME}`);
  denied.paths = [`members/${ME}`];
  await signIn(ME);
  assert.equal(cloud.state.status, 'denied');
  assert.deepEqual(await ids(), []);
});

test('等著重連時登出：不會再重連', async () => {
  denied.paths = [`members/${ME}`];
  await signIn(ME);
  await cloud.signOut({ wipe: false });
  denied.paths = [];
  await wait(18);
  assert.equal(cloud.state.status, 'signed-out');
  assert.deepEqual(await ids(), [ID, 'x-phone']);
});
