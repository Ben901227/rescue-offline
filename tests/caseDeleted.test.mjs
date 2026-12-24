// 案件被管理員刪除時，手機上還沒上傳的修改不能不見，刪掉的案件也不能自己回到雲端
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, offline, signInAs, cachedCols, confirm } from './fixtures/fakeFirebase.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';
import { restoreDraft } from '../js/lib/caseDiff.js';

const cloud = await import('../js/cloud.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

const ME = 'a@example.com';
const ID = 'demo-case';
const PATH = `cases/${ID}`;
const demo = () => ({ schemaVersion: 1, id: ID, meta: { name: '示範山', status: '結案', updated: '2026-01-01' }, subject: { age: 40 }, checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z' });
const phone = () => db.get('cases', ID);
const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };

beforeEach(async () => {
  navigator.onLine = true;
  offline.queue = null;
  cachedCols.clear();
  app.current = null;
  await signInAs(null);
  await wait();
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member' });
  remote.set(PATH, encode(demo()));
  app.current = { id: ID };
  await signInAs(ME);
  await wait();
});

// 登入失效後改了案件，再登入但訊號很差，還沒核對完
async function editSignedOut() {
  const keep = await db.all('cases');
  await signInAs(null);
  await wait();
  for (const c of keep) await db.put('cases', c);
  const page = await phone();
  await cloud.saveAndUpload({ ...page, report: '未登入時寫的' }, undefined, { base: page });
  cachedCols.add('cases');
  await signInAs(ME);
  await wait();
  assert.ok(await kv.get(`stash:${ID}`), '還在等核對');
}

async function saveOffline(change) {
  navigator.onLine = false;
  offline.start();
  const page = await phone();
  assert.match((await cloud.saveAndUpload({ ...page, ...change }, undefined, { base: page })).reason, /離線/);
  navigator.onLine = true;
}

for (const order of ['刪除通知先到', '上傳失敗先到']) {
  test(`未登入時的修改還沒核對，又離線存檔，案件被刪（${order}）：手機的版本留著`, async () => {
    await editSignedOut();
    await db.put('tracks', { id: 't1', caseId: ID, name: '自己匯入的示範航跡', data: {} });
    await saveOffline({ subject: { age: 50 } });
    if (order === '刪除通知先到') {
      remote.delete(PATH);
      confirm('cases');
      await wait();
      await offline.flush();
    } else {
      remote.deleteQuiet(PATH);
      await offline.flush();
      await wait();
      remote.delete(PATH);
      confirm('cases');
    }
    await wait();
    assert.equal((await phone())?.report, '未登入時寫的');
    assert.deepEqual((await db.all('tracks')).map((t) => t.id), ['t1'], '自己匯入、還沒分享的航跡也留著');
    assert.equal(remote.get(PATH), undefined);
  });

  test(`離線存檔後案件被刪（${order}）：手機上的航跡一起刪`, async () => {
    await db.put('tracks', { id: 't1', caseId: ID, name: '示範航跡', data: {} });
    await saveOffline({ report: 'x' });
    if (order === '刪除通知先到') {
      remote.delete(PATH);
      await wait();
      await offline.flush();
    } else {
      remote.deleteQuiet(PATH);
      await offline.flush();
      await wait();
      remote.delete(PATH);
    }
    await wait();
    assert.deepEqual([await db.all('cases'), await db.all('tracks')], [[], []]);
  });
}

test('編輯期間案件被刪、手機的版本改成只在這支手機：存檔不會重新建立案件，也不蓋掉手機的版本', async () => {
  await editSignedOut();
  const page = { ...(await phone()), report: undefined }; // 編輯頁是舊內容
  remote.delete(PATH);
  confirm('cases');
  await wait();
  const r = await cloud.saveAndUpload({ ...page, subject: { age: 50 } }, undefined, { base: page });
  assert.equal(r.uploaded, false);
  assert.equal(r.blocked, true);
  assert.equal(remote.get(PATH), undefined);
  assert.equal((await phone()).report, '未登入時寫的');
});

test('離線存檔後切到練習模式，正式案件被刪：同代號的練習案件和航跡不能跟著刪', async () => {
  const practice = `trainingCases/${ID}`;
  remote.set(practice, encode({ ...demo(), report: '練習內容' }));
  await saveOffline({ report: 'x' });
  await cloud.setPractice(true);
  await wait();
  await db.put('tracks', { id: 't1', caseId: ID, name: '自己匯入的示範航跡', data: {} });
  assert.equal((await phone())._sync.root, 'trainingCases');
  remote.deleteQuiet(PATH);
  await offline.flush();
  await wait();
  assert.equal((await phone())?.report, '練習內容');
  assert.deepEqual((await db.all('tracks')).map((t) => t.id), ['t1']);
  await cloud.setPractice(false);
  await wait();
});

test('案件改成只在這支手機後還原草稿：存得進去，未登入時寫的內容也還在', async () => {
  const opened = await phone(); // 還是雲端案件時打開編輯，打了字、留下草稿
  const draft = { ...opened, subject: { age: 50 } };
  await editSignedOut();
  remote.delete(PATH);
  confirm('cases');
  await wait();
  const now = await phone();
  assert.notEqual(now._sync?.source, 'cloud');
  const restored = restoreDraft({ draft, base: opened, current: now });
  const r = await cloud.saveAndUpload({ ...restored.draft, routes: now.routes, _sync: now._sync }, undefined, { base: restored.base });
  assert.notEqual(r.blocked, true, r.reason);
  const saved = await phone();
  assert.deepEqual([saved.report, saved.subject.age], ['未登入時寫的', 50]);
});
