// 不能看的案件移除後，Firestore 自己的離線快取也要清掉（不然內容還留在手機裡）。
// 只在剛打開 App、登入狀態還沒交給畫面之前做：那時沒有進行中的儲存，也沒有沒存的表單
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { cloud, ME, BOSS, MINE, OTHER, acl, demo, wait, signIn, ids, online, mode, edit, actAs, server } from './fixtures/accessEnv.mjs';
import { remote, cache, queries, cachedCols, confirm } from './fixtures/fakeFirebase.mjs';
import { check } from './fixtures/fakeMemberCheck.mjs';
import { db, kv } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

// 假的 IndexedDB：只有 Firestore 的待送寫入（mutations）。null 是讀不出來
let unsent = [];
let hasMutations = true;
globalThis.indexedDB = {
  open() {
    const req = {};
    const later = (fn) => setTimeout(fn, 0);
    later(() => {
      if (!unsent) return (req.error = new Error('壞掉')), req.onerror();
      const all = { result: unsent };
      req.result = { objectStoreNames: { contains: () => hasMutations }, close() {}, transaction: () => ({ objectStore: () => ({ getAll: () => (later(() => all.onsuccess()), all) }) }) };
      req.onsuccess();
    });
    return req;
  },
};
const WRITE = { userId: 'x', batchId: 1, mutations: [{}] };
const cleared = () => cache.steps.filter((x) => x === 'clear').length;
// 關掉再打開 App
const reopen = async (who = ME) => {
  await signIn(null);
  await signIn(who);
};
// 原本看得到兩個案件，切換成只看得到自己的
const limited = async () => {
  await signIn(ME);
  await mode('restricted');
  assert.deepEqual(await ids(), [MINE]);
};
beforeEach(() => {
  hasMutations = true;
  unsent = [];
  Object.assign(cache, { steps: [], fail: null, onStop: null });
});

test('切換成 restricted：使用中不清，下次打開才清，之後不再清', async () => {
  await limited();
  assert.equal(cleared(), 0);
  await reopen();
  assert.deepEqual(cache.steps, ['terminate', 'clear']);
  assert.deepEqual(await ids(), [MINE]);
  assert.equal(cloud.state.status, 'synced');
  assert.equal((await edit(MINE, { report: '新的事由' })).uploaded, true);
  assert.equal(server().report, '新的事由');
  await reopen();
  assert.equal(cleared(), 1);
});

test('登入狀態要等清完才交給畫面', async () => {
  await limited();
  await signIn(null);
  let user;
  cache.onStop = () => (user = cloud.state.user);
  await signIn(ME);
  assert.equal(user, null);
  assert.equal(cloud.state.user.email, ME);
});

test('單獨被移出一個案件，也要清', async () => {
  await limited();
  await reopen();
  assert.equal(cleared(), 1);
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ aclPeople: ['p-lead'] }))));
  await wait();
  assert.deepEqual(await ids(), []);
  await reopen();
  assert.equal(cleared(), 2);
});

test('以前的版本就移除過、沒有留下記號的手機，也會清一次', async () => {
  await kv.set('mirrorOwner', ME); // 以前同步過，但還沒有 cacheState
  await mode('restricted');
  await signIn(ME);
  await reopen();
  assert.equal(cleared(), 1);
  await reopen();
  assert.equal(cleared(), 1);
});

test('切換後才第一次使用的手機：從沒下載過別人的案件，不用清', async () => {
  await mode('restricted');
  await signIn(ME);
  assert.deepEqual(await ids(), [MINE]);
  await reopen();
  await reopen();
  assert.deepEqual(cache.steps, []);
});

test('換了帳號：前一個帳號清過的不算', async () => {
  await limited();
  await reopen();
  assert.equal(cleared(), 1);
  const YOU = 'c@example.com';
  remote.set(`members/${YOU}`, { role: 'member', personId: 'p-you' });
  actAs(YOU);
  await db.delete('cases', MINE); // 前一人的案件只剩快取
  await reopen(YOU);
  await reopen(YOU);
  assert.equal(cleared(), 2);
});

test('清完重新抓自己案件的照片；沒抓到的下次同步再抓', async () => {
  await import('../js/photos.js');
  await limited();
  remote.set(`cases/${MINE}/photos/ph1`, { kind: 'scene', created: '2026-01-01' });
  const asked = () => queries.filter((q) => q.path === `cases/${MINE}/photos`).length;
  cache.onStop = () => (queries.length = 0);
  await reopen();
  await wait();
  assert.equal(asked(), 1);
  assert.equal(queries.filter((q) => q.path === `cases/${OTHER}/photos`).length, 0);
  assert.equal(await kv.get('photosAgain'), undefined);
  await kv.set('photosAgain', [MINE]);
  await reopen();
  await wait();
  assert.equal(asked(), 2);
  assert.equal(await kv.get('photosAgain'), undefined);
});

test('清除期間按儲存：等清完再照常上傳，不會當成沒登入', async () => {
  await limited();
  await signIn(null);
  const page = await db.get('cases', MINE);
  let saving;
  cache.onStop = () => (saving = cloud.saveAndUpload({ ...page, report: '清除中改的' }, undefined, { base: page, ask: () => assert.fail('不應該詢問') }));
  await signIn(ME);
  const r = await saving;
  await wait();
  assert.notEqual(r.reason, '尚未登入，只存在這支手機。登入後請重新儲存');
  assert.equal(r.uploaded, true);
  assert.equal(server().report, '清除中改的');
});

test('還沒確認登入狀態：同步頁不顯示登入按鈕', () => {
  const { user, authKnown } = cloud.state;
  Object.assign(cloud.state, { user: null, authKnown: false });
  assert.match(cloud.cloudCardHtml(), /正在確認登入狀態/);
  assert.doesNotMatch(cloud.cloudCardHtml(), /id="cloudLogin"/);
  Object.assign(cloud.state, { user, authKnown });
});

test('切回 open 又切換一次：快取裡又有別的案件，要再清', async () => {
  await limited();
  await reopen();
  await mode('open');
  assert.deepEqual(await ids(), [MINE, OTHER]);
  await mode('restricted');
  await reopen();
  assert.equal(cleared(), 2);
});

test('練習模式中切換成 restricted：也要清', async () => {
  await signIn(ME);
  await cloud.setPractice(true);
  await wait();
  await mode('restricted');
  await reopen();
  assert.equal(cleared(), 1);
  await cloud.setPractice(false);
});

test('還有沒送出的修改（不管哪個帳號）、讀不出來：不清，送完才清', async () => {
  await limited();
  for (const rows of [[WRITE], null]) {
    unsent = rows;
    await reopen();
    assert.deepEqual(cache.steps, []);
    assert.equal(cloud.state.status, 'synced', '照常同步');
  }
  unsent = [];
  await reopen();
  assert.equal(cleared(), 1);
});

test('關掉 Firestore 之後才發現有新的修改：不清，照常同步', async () => {
  await limited();
  cache.onStop = () => (unsent = [WRITE]);
  await reopen();
  assert.deepEqual(cache.steps, ['terminate']);
  assert.equal(cloud.state.status, 'synced');
});

test('離線，或顯示連線卻連不到伺服器：不清', async () => {
  await limited();
  check.answer = null;
  await reopen();
  assert.deepEqual(cache.steps, []);
  check.answer = undefined;
  online(false);
  await reopen();
  assert.deepEqual(cache.steps, []);
  online(true);
  await reopen();
  assert.equal(cleared(), 1);
});

test('另一個分頁也開著 App：不清', async () => {
  await limited();
  let tabs = 2;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { query: async () => ({ held: Array.from({ length: tabs }, () => ({ name: 'app-tab' })) }) } });
  await reopen();
  assert.deepEqual(cache.steps, []);
  tabs = 1;
  await reopen();
  assert.equal(cleared(), 1);
  delete navigator.locks;
});

test('清不掉：照常同步，下次打開再試', async () => {
  await limited();
  cache.fail = new Error('blocked');
  await reopen();
  assert.equal(cloud.state.status, 'synced');
  assert.deepEqual(await ids(), [MINE]);
  cache.fail = null;
  await reopen();
  assert.equal(cleared(), 2);
  assert.equal(await kv.get('cacheState'), `clean:${ME}`);
});

test('幹部、還沒切換的隊員：不清', async () => {
  await signIn(ME);
  await reopen();
  await mode('restricted');
  actAs(BOSS);
  await signIn(null);
  await kv.set('cacheState', 'all');
  await signIn(BOSS);
  await reopen(BOSS);
  assert.deepEqual(cache.steps, []);
});

test('快取格式不認得，無法確認是否有待送內容時不要清', async () => {
  await limited();
  hasMutations = false;
  await reopen();
  assert.deepEqual(cache.steps, []);
  hasMutations = true;
  await reopen();
  assert.equal(cleared(), 1);
});

test('清快取後，保留案件的全隊標記和握手範圍要等重新下載', async () => {
  await limited();
  await signIn(null);
  const c = await db.get('cases', MINE);
  c._sync.loaded = { routes: true, tracks: true, marks: true, handshakes: true };
  await db.put('cases', c);
  const paths = ['marks', 'handshakes'].map((part) => `cases/${MINE}/${part}`);
  paths.forEach((path) => cachedCols.add(path));
  await signIn(ME);
  assert.equal(cleared(), 1);
  assert.deepEqual((await db.get('cases', MINE))._sync.loaded, { routes: true, tracks: true, marks: false, handshakes: false });
  paths.forEach(confirm);
  await wait();
  assert.deepEqual((await db.get('cases', MINE))._sync.loaded, c._sync.loaded);
});

test('原圖沒下載成功時保留待辦，手動同步後補抓', async () => {
  await import('../js/photos.js');
  await limited();
  remote.set(`cases/${MINE}/photos/ph2`, { kind: 'route', split: true, created: '2026-01-01' });
  await reopen();
  await wait();
  assert.deepEqual(await kv.get('photosAgain'), [MINE]);
  remote.set(`cases/${MINE}/photoFull/ph2`, { image: new Uint8Array([1]) });
  await cloud.syncNow();
  await wait();
  assert.equal(await kv.get('photosAgain'), undefined);
});
