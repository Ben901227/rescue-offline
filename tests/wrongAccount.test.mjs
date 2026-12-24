// 登入到別的 Google 帳號時，手機上還沒上傳的修改不能不見；原本的帳號被移出名單時，仍要清掉手機上的雲端資料
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, cachedCols, confirm, calls } from './fixtures/fakeFirebase.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

const cloud = await import('../js/cloud.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

const ME = 'a@example.com';
const STUDENT = 's@example.com';
const STRANGER = 'x@example.com';
const ID = 'demo-case';
const OTHER = 'demo-other';
const demo = (id, name) => ({ schemaVersion: 1, id, meta: { name, status: '搜救中', updated: '2026-01-01' }, subject: { age: 40 }, checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z' });
const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };
const signIn = async (who) => { await signInAs(who); await wait(); };
const ids = async () => (await db.keys('cases')).sort();

beforeEach(async () => {
  cachedCols.clear();
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member' });
  remote.set(`members/${STUDENT}`, { role: 'trainee' });
  remote.set(`cases/${ID}`, encode(demo(ID, '示範山')));
  remote.set(`cases/${OTHER}`, encode(demo(OTHER, '範例溪')));
  remote.set('trainingCases/practice', encode(demo('practice', '練習山')));
  app.current = { id: ID };
  await signIn(ME);
  assert.deepEqual(await ids(), [ID, OTHER]);
});

// 登入狀態遺失（沒按登出），之後改了案件
async function editSignedOut() {
  await signIn(null);
  const page = await db.get('cases', ID);
  await cloud.saveAndUpload({ ...page, report: '未登入時寫的' }, undefined, { base: page });
}

test('選錯帳號（不在名單）：登出、留著全部資料，換回原本的帳號後修改另存一份', async () => {
  await editSignedOut();
  calls.length = 0;
  await signIn(STRANGER);
  assert.equal(cloud.state.user, null, '已登出');
  assert.match(cloud.loginMsg, /不在成員名單內.*都還在/);
  assert.deepEqual(await ids(), [ID, OTHER]);
  assert.equal((await db.get('cases', ID)).report, '未登入時寫的');
  assert.deepEqual(calls, [], '沒有送出任何寫入');

  await signIn(ME);
  assert.equal((await db.get('cases', `${ID}-phone`)).report, '未登入時寫的');
});

test('連續選錯兩次，資料也還在', async () => {
  await editSignedOut();
  await signIn(STRANGER);
  await signIn(null);
  await signIn('y@example.com');
  assert.equal((await db.get('cases', ID)).report, '未登入時寫的');
});

test('原本的帳號被移出名單：使用中被移出，全部清掉', async () => {
  remote.delete(`members/${ME}`);
  await wait();
  assert.equal(cloud.state.status, 'denied');
  assert.deepEqual(await ids(), []);
  assert.equal(await kv.get('mirrorOwner'), undefined);
});

test('原本的帳號被移出名單：先選錯帳號、再用原本的帳號登入，連同沒上傳的修改全部清掉', async () => {
  await editSignedOut();
  remote.delete(`members/${ME}`);
  await signIn(STRANGER);
  assert.deepEqual(await ids(), [ID, OTHER]);
  await signIn(null);
  await signIn(ME);
  assert.deepEqual(await ids(), []);
});

test('不知道是哪個帳號下載的（舊版留下的）：照舊清掉', async () => {
  await editSignedOut();
  await kv.del('mirrorOwner');
  await signIn(STRANGER);
  assert.deepEqual(await ids(), []);
});

test('舊版升級上來、登入狀態遺失：用上次登入的帳號判斷', async () => {
  await kv.del('mirrorOwner');
  await editSignedOut();
  assert.equal(await kv.get('mirrorOwner'), ME);
  await signIn(STRANGER);
  assert.equal((await db.get('cases', ID)).report, '未登入時寫的');
});

test('在名單內但還沒向伺服器讀到案件的帳號，不算下載的人', async () => {
  await editSignedOut();
  remote.set('members/b@example.com', { role: 'member' });
  cachedCols.add('cases');
  await signIn('b@example.com');
  assert.equal(await kv.get('mirrorOwner'), ME);
});

test('用學員帳號登入：有還沒上傳的正式修改時登出並保留', async () => {
  await editSignedOut();
  await signIn(STUDENT);
  assert.equal(cloud.state.user, null);
  assert.match(cloud.loginMsg, /學員帳號.*都還在/);
  assert.deepEqual(await ids(), [ID, OTHER]);
  assert.equal((await db.get('cases', ID)).report, '未登入時寫的');
});

test('用學員帳號登入：沒有還沒上傳的修改就照舊清掉正式案件', async () => {
  await signIn(null);
  await signIn(STUDENT);
  assert.ok(!(await ids()).some((id) => id === ID || id === OTHER));
});

test('隊員被改成學員（同一個帳號）：正式案件連同沒上傳的修改都清掉', async () => {
  await editSignedOut();
  remote.set(`members/${ME}`, { role: 'trainee' });
  await signIn(ME);
  assert.ok(!(await db.all('cases')).some((c) => (c._sync?.root || 'cases') === 'cases'));
});

test('自己按登出：照舊清掉，也不再記得帳號', async () => {
  await cloud.signOut();
  await wait();
  assert.deepEqual(await ids(), []);
  assert.equal(await kv.get('mirrorOwner'), undefined);
});

test('接手的帳號在連線中按「同步最新資料」，還是會記成下載的人，之後被移出就清掉', async () => {
  const B = 'b@example.com';
  remote.set(`members/${B}`, { role: 'member' });
  await signIn(null);
  cachedCols.add('cases');
  await signIn(B);
  await cloud.syncNow();
  assert.equal(cloud.state.status, 'synced');
  confirm('cases');
  await wait();
  assert.equal(await kv.get('mirrorOwner'), B);
  await signIn(null);
  remote.delete(`members/${B}`);
  await signIn(B);
  assert.deepEqual(await ids(), []);
});

test('只登入過、還沒讀到案件就遺失登入狀態的帳號，不能補記成下載的人', async () => {
  await signIn(null);
  await kv.del('mirrorOwner');
  await kv.set('cloudLast', { email: STRANGER, at: '2026-01-01T00:00:00.000Z', confirmed: false });
  await signIn(null);
  assert.equal(await kv.get('mirrorOwner'), undefined);
  remote.delete(`members/${ME}`);
  await signIn(ME);
  assert.deepEqual(await ids(), []);
});

test('選錯帳號後下次登入要能重選帳號，但不是「雲端已更換」', async () => {
  await editSignedOut();
  await signIn(STRANGER);
  assert.equal(await kv.get('needRelogin'), 'account');
});
