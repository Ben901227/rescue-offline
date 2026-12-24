// 練習案件：未登入時改的內容登入後要另存，不能被雲端蓋掉，也不能混進正式案件
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, cachedCols, calls } from './fixtures/fakeFirebase.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

const cloud = await import('../js/cloud.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

const ME = 'a@example.com';
const STUDENT = 's@example.com';
const ID = 'demo-case';
const COPY = `${ID}-phone`;
const demo = (name) => ({ schemaVersion: 1, id: ID, meta: { name, status: '搜救中', updated: '2026-01-01' }, subject: { age: 40 }, checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z' });
const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };
const signIn = async (who) => { await signInAs(who); await wait(); };
const ids = async () => (await db.keys('cases')).sort();
const get = (id) => db.get('cases', id);
const practiceCopy = async () => (await db.all('cases')).find((c) => c.id.startsWith(`${ID}-practice-phone`));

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

for (const [who, mail] of [['學員', STUDENT], ['隊員開練習模式', ME]]) {
  test(`${who}未登入時改練習案件：登入後另存一份，不蓋掉雲端`, async () => {
    await signIn(mail);
    if (mail === ME) { await cloud.setPractice(true); await wait(); }
    await editSignedOut();
    calls.length = 0;
    await signIn(mail);
    const copy = await practiceCopy();
    assert.equal(copy?.report, '未登入時寫的');
    assert.match(copy.meta.name, /練習/);
    assert.equal((await get(ID)).report, undefined, '原本的案件用雲端的');
    assert.ok(!calls.some((c) => c.path.startsWith('trainingCases') || c.path.startsWith('cases')));
    await signIn(mail);
    assert.deepEqual(await ids(), [ID, copy.id], '再登入不會又存一份');
  });
}

test('另存的練習版本：練習模式中可以上傳到練習資料，正式模式下不能上傳', async () => {
  await signIn(ME);
  await cloud.setPractice(true);
  await wait();
  await editSignedOut();
  await signIn(ME);
  await cloud.setPractice(false);
  await wait();
  const no = await cloud.saveAndUpload({ ...(await practiceCopy()), _sync: undefined });
  assert.equal(no.uploaded, false);
  assert.deepEqual(remote.ids('cases'), [ID]);
  await cloud.setPractice(true);
  await wait();
  const { id } = await practiceCopy();
  const yes = await cloud.saveAndUpload({ ...(await get(id)), _sync: undefined });
  assert.equal(yes.uploaded, true, yes.reason);
  assert.deepEqual(remote.ids('trainingCases'), [ID, id]);
  assert.deepEqual(remote.ids('cases'), [ID]);
  await cloud.setPractice(false);
  await wait();
});

test('正式案件另存的版本在練習模式下仍不能上傳', async () => {
  await withCopy();
  await cloud.setPractice(true);
  await wait();
  const r = await cloud.saveAndUpload({ ...(await get(COPY)), _sync: undefined });
  assert.equal(r.uploaded, false);
  assert.deepEqual(remote.ids('trainingCases'), [ID]);
  await cloud.setPractice(false);
  await wait();
});

test('未登入時改過的練習案件，登入前被清空：留在手機，標明是練習，航跡跟著', async () => {
  await signIn(STUDENT);
  await editSignedOut();
  await db.put('tracks', { id: 't1', caseId: ID, name: '示範航跡', data: {} });
  await db.put('points', { id: 'p1', caseId: ID, name: '示範點' });
  remote.delete(`trainingCases/${ID}`);
  for (let i = 0; i < 2; i++) {
    await signIn(STUDENT);
    const copy = await practiceCopy();
    assert.equal(copy?.report, '未登入時寫的');
    assert.match(copy.meta.name, /練習/);
    assert.deepEqual(await ids(), [copy.id]);
    assert.deepEqual([(await db.byCase('tracks', copy.id)).length, (await db.byCase('points', copy.id)).length], [1, 1]);
    await signIn(null);
  }
});

test('練習案件被清空時通知連續到、或處理到一半關掉 App：只有一份，勾選和座標也跟著', async () => {
  await signIn(STUDENT);
  await editSignedOut();
  await db.put('tracks', { id: 't1', caseId: ID, name: '示範航跡', data: {} });
  await kv.set(`checklist:${ID}`, { a: true });
  await kv.set(`coords:${ID}`, { b: [1, 2] });
  cachedCols.add('trainingCases');
  await signIn(STUDENT);
  const [put, del] = [db.put, db.delete];
  let broken = 0;
  db.put = async (...a) => { await settle(); return put(...a); }; // 手機寫入慢
  db.delete = async (name, key) => {
    if (name === 'cases' && !broken++) throw new Error('App 被關掉');
    return del(name, key);
  };
  try {
    remote.delete(`trainingCases/${ID}`);
    cachedCols.clear();
    for (let i = 0; i < 4; i++) {
      remote.set(`trainingCases/other${i}`, encode({ ...demo('別人的練習'), id: `other${i}` }));
      await settle();
    }
    await wait(10);
  } finally {
    Object.assign(db, { put, delete: del });
  }
  await signIn(null);
  await signIn(STUDENT);
  const copies = (await db.all('cases')).filter((c) => c.id.startsWith(`${ID}-practice-phone`));
  assert.equal(copies.length, 1);
  assert.equal(copies[0].report, '未登入時寫的');
  const { id } = copies[0];
  assert.equal(await get(ID), undefined);
  assert.equal((await db.byCase('tracks', id)).length, 1);
  assert.deepEqual([await kv.get(`checklist:${id}`), await kv.get(`coords:${id}`)], [{ a: true }, { b: [1, 2] }]);
  assert.deepEqual((await db.keys('kv')).filter((k) => String(k).startsWith('practiceStash:')), []);
});

test('同代號、只在這支手機的正式案件：不會被練習案件的處理刪掉或拿走標記點', async () => {
  await signIn(ME);
  await cloud.setPractice(true);
  await wait();
  await editSignedOut();
  await kv.set(`practiceStash:${ID}`, await get(ID));
  await db.put('cases', { ...demo('正式的'), _sync: { source: 'phone', from: 'cloud' } });
  await db.put('points', { id: 'p1', caseId: ID, name: '正式的標記點' });
  remote.delete(`trainingCases/${ID}`);
  await signIn(ME);
  assert.equal((await get(ID))?.meta.name, '正式的');
  assert.equal((await db.get('points', 'p1')).caseId, ID);
  assert.equal((await practiceCopy()).report, '未登入時寫的');
});

test('同代號的正式案件不會蓋掉留在手機的練習版本', async () => {
  await signIn(ME);
  await cloud.setPractice(true);
  await wait();
  await editSignedOut();
  remote.delete(`trainingCases/${ID}`);
  await signIn(ME);
  await cloud.setPractice(false);
  await wait();
  assert.equal((await get(ID)).meta.name, '示範山');
  assert.equal((await practiceCopy()).report, '未登入時寫的');
});

test('學員重開 App：練習案件沒存完的草稿還在', async () => {
  await signIn(STUDENT);
  await kv.set('editorDraft', { key: ID, data: { report: 'x' }, base: await get(ID) });
  await signIn(STUDENT);
  assert.ok(await kv.get('editorDraft'));
});

test('練習案件只是沒改過：登入後不會多出另存的版本', async () => {
  await signIn(STUDENT);
  await signIn(null);
  remote.set(`trainingCases/${ID}`, encode({ ...demo('練習山'), report: '隊友寫的', updatedAt: '2026-01-02T00:00:00.000Z' }));
  await signIn(STUDENT);
  assert.deepEqual(await ids(), [ID]);
  assert.equal((await get(ID)).report, '隊友寫的');
});
