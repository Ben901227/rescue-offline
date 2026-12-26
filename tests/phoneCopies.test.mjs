// 「（手機上的版本）」：移出名單後要跟著清掉
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, cachedCols } from './fixtures/fakeFirebase.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

const cloud = await import('../js/cloud.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

const ME = 'a@example.com';
const STUDENT = 's@example.com';
const STRANGER = 'x@example.com';
const ID = 'demo-case';
const COPY = `${ID}-phone`;
const demo = (name) => ({ schemaVersion: 1, id: ID, meta: { name, status: '搜救中', updated: '2026-01-01' }, subject: { age: 40 }, checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z' });
const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };
const signIn = async (who) => { await signInAs(who); await wait(); };
const ids = async () => (await db.keys('cases')).sort();
const get = (id) => db.get('cases', id);

beforeEach(async () => {
  cachedCols.clear();
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member' });
  remote.set(`members/${STUDENT}`, { role: 'trainee' });
  remote.set(`cases/${ID}`, encode(demo('示範山')));
  remote.set(`trainingCases/${ID}`, encode(demo('練習山')));
  app.current = { id: ID };
});

async function editSignedOut(report = '未登入時寫的') {
  await signIn(null);
  const page = await get(ID);
  await cloud.saveAndUpload({ ...page, report }, undefined, { base: page });
}
// 隊員手機上有一份另存的版本，和一個自己新增、沒上過雲端的案件
async function withCopy() {
  await signIn(ME);
  await editSignedOut();
  await signIn(ME);
  assert.equal((await get(COPY)).report, '未登入時寫的');
  await db.put('cases', { ...demo('自己新增的'), id: 'own-case' });
  await db.put('tracks', { id: 't1', caseId: COPY, name: '示範航跡', data: {} });
  await db.put('tracks', { id: 't2', caseId: 'own-case', name: '自己的航跡', data: {} });
}

test('被移出名單：另存的版本和它的航跡一起清掉，自己新增的案件留著', async () => {
  await withCopy();
  await kv.set('editorDraft', { key: COPY, data: { report: 'x' } });
  remote.delete(`members/${ME}`);
  await wait();
  assert.deepEqual(await ids(), ['own-case']);
  assert.deepEqual((await db.all('tracks')).map((t) => t.id), ['t2']);
  assert.equal(await kv.get('editorDraft'), undefined, '這些案件沒存完的草稿也清掉');
});

test('被移出名單：新增案件的草稿留著', async () => {
  await withCopy();
  await kv.set('editorDraft', { key: '__new', data: { report: 'x' }, base: null });
  remote.delete(`members/${ME}`);
  await wait();
  assert.ok(await kv.get('editorDraft'));
});

test('另存的版本之後在手機上再改過，被移出名單一樣清掉', async () => {
  await withCopy();
  await signIn(null);
  const page = await get(COPY);
  await cloud.saveAndUpload({ ...page, report: '又改了' }, undefined, { base: page });
  assert.equal((await get(COPY)).report, '又改了');
  remote.delete(`members/${ME}`);
  await signIn(ME);
  assert.deepEqual(await ids(), ['own-case']);
});

test('舊版另存的（沒有來源記號）看代號也認得出來', async () => {
  await withCopy();
  const { _sync, ...old } = await get(COPY);
  await db.put('cases', old);
  await db.put('cases', { ...old, id: `${ID}-phone-mjk3x1` });
  remote.delete(`members/${ME}`);
  await wait();
  assert.deepEqual(await ids(), ['own-case']);
});

test('雲端刪掉、改成只在這支手機的案件：被移出名單時清掉', async () => {
  await signIn(ME);
  await editSignedOut();
  remote.delete(`cases/${ID}`);
  await signIn(ME);
  assert.equal((await get(ID)).report, '未登入時寫的');
  assert.notEqual((await get(ID))._sync?.source, 'cloud');
  remote.delete(`members/${ME}`);
  await wait();
  assert.deepEqual(await ids(), []);
});

test('自己按登出：另存的版本留著；之後選錯帳號也留著，原本的帳號被移出才清掉', async () => {
  await withCopy();
  await cloud.signOut();
  await signIn(null);
  assert.deepEqual(await ids(), [COPY, 'own-case']);
  await signIn(STRANGER);
  assert.equal(cloud.state.user, null);
  assert.deepEqual(await ids(), [COPY, 'own-case']);
  await signIn(null);
  remote.delete(`members/${ME}`);
  await signIn(ME);
  assert.deepEqual(await ids(), ['own-case']);
});

test('學員帳號登入有另存版本的手機：登出並保留，學員看不到正式案件', async () => {
  await withCopy();
  await signIn(null);
  await signIn(STUDENT);
  assert.equal(cloud.state.user, null);
  assert.ok((await ids()).includes(COPY));
});

test('隊員被改成學員（同一個帳號）：另存的正式版本也清掉，練習模式中也一樣', async () => {
  for (const practice of [false, true]) {
    await withCopy();
    if (practice) { await cloud.setPractice(true); await wait(); }
    await signIn(null);
    remote.set(`members/${ME}`, { role: 'trainee' });
    await signIn(ME);
    assert.ok(!(await ids()).includes(COPY), `練習模式：${practice}`);
    await signIn(null);
    resetDb();
    remote.set(`members/${ME}`, { role: 'member' });
  }
});

test('隊員被改成學員：正式案件沒存完的草稿清掉', async () => {
  await signIn(ME);
  await kv.set('editorDraft', { key: ID, data: { report: 'x' }, base: await get(ID) });
  await signIn(null);
  remote.set(`members/${ME}`, { role: 'trainee' });
  await signIn(ME);
  assert.equal(await kv.get('editorDraft'), undefined);
});

for (const who of [STRANGER, STUDENT]) {
  test(`不知道是誰下載的（舊版留下的）：${who} 登入時另存的版本留著`, async () => {
    await withCopy();
    await cloud.signOut();
    await kv.del('mirrorOwner');
    await kv.del('cloudLast');
    await signIn(null);
    for (const time of ['第一次', '再開一次 App']) {
      await signIn(who);
      assert.equal((await get(COPY))?.report, '未登入時寫的', time);
      await signIn(null);
    }
  });
}

test('自己新增、還沒真的上過雲端的案件：換雲端核對後被移出名單也留著', async () => {
  await signIn(null);
  await db.put('cases', { ...demo('離線新增'), id: 'new-offline', _sync: { source: 'cloud', root: 'cases', updatedAt: null } });
  await kv.set('checkMirror', true);
  await signIn(ME);
  assert.notEqual((await get('new-offline'))._sync?.source, 'cloud');
  remote.delete(`members/${ME}`);
  await wait();
  assert.deepEqual(await ids(), ['new-offline']);
});

test('被移出名單：兩份草稿都檢查，並通知開著的編輯頁不要再寫回去', async () => {
  await withCopy();
  await kv.set('editorDraft', { key: '__new', data: { report: '自己新增的' }, base: null });
  await kv.set('editorDraftOld', { key: COPY, data: { report: 'x' } });
  const told = [];
  const hear = (e) => told.push(e.detail);
  globalThis.addEventListener('drafts-revoked', hear);
  remote.delete(`members/${ME}`);
  await wait();
  globalThis.removeEventListener('drafts-revoked', hear);
  assert.ok(await kv.get('editorDraft'));
  assert.equal(await kv.get('editorDraftOld'), undefined);
  assert.deepEqual(told.map((d) => [...d.ids].sort()), [[ID, COPY].sort()]);
});

test('被移出名單：舊版存的草稿（沒有記開頁時的版本）也清掉，自己新增的案件留著', async () => {
  await withCopy();
  await kv.set('editorDraft', { key: ID, data: { report: 'x' } });
  await kv.set('editorDraftOld', { key: 'own-case', data: { report: 'x' } });
  remote.delete(`members/${ME}`);
  await wait();
  assert.equal(await kv.get('editorDraft'), undefined);
  assert.ok(await kv.get('editorDraftOld'));
});

test('儲存到一半被移出名單：案件不會又寫回手機', async () => {
  await signIn(ME);
  const page = await get(ID);
  const read = remote.read;
  remote.read = async (ref) => {
    const snap = await read(ref);
    remote.read = read;
    remote.delete(`members/${ME}`);
    await wait();
    return snap;
  };
  const r = await cloud.saveAndUpload({ ...page, report: '存到一半' }, undefined, { base: page });
  remote.read = read;
  assert.equal(r.blocked, true);
  assert.deepEqual(await ids(), []);
});
