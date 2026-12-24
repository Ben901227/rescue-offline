// 儲存案件時路線的處理：跑真正的 saveAndUpload／importBackup，雲端與本機資料庫用記憶體版。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { calls, remote, signInAs } from './fixtures/fakeFirebase.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';
import { planRoutes } from '../js/lib/route.js';

const config = await import('../js/config.js');
const { LEGACY_PROJECT } = await import('../js/lib/site.js');
const cloud = await import('../js/cloud.js');
const { importBackup } = await import('../js/caseBackup.js');
cloud.start({ current: { id: 'demo-case' }, reload: async () => {} });

const ME = 'a@example.com';
const ID = 'demo-case';
const route = (id, name = id, n = 1) => ({ id, name, color: '#e11d48', points: [[23.9, 121.5], [23.91, 121.5 + n / 100]], created: `2026-10-0${n}T00:00:00.000Z`, by: ME });
const mine = route('r1', '我的路線', 1);
const mate = route('r2', '隊友的路線', 2);
const demo = (extra = {}) => ({ schemaVersion: 1, id: ID, meta: { name: '示範山' }, checklist: [], ...extra });

const putRoute = (r, root = 'cases') => remote.set(`${root}/${ID}/routes/${r.id}`, encode(r));
const local = () => db.get('cases', ID);
const localRoutes = async () => Object.fromEntries((await local()).routes.map((r) => [r.id, r.name]));
const cloudRoutes = () => Object.fromEntries(remote.ids(`cases/${ID}/routes`).map((id) => [id, remote.get(`cases/${ID}/routes/${id}`).name]));
const routeCalls = () => calls.filter((c) => c.path.includes('/routes/')).map((c) => `${c.op} ${c.path.split('/').pop()}`);

// 雲端已有案件和 routes，這支手機登入並同步完成；回傳開頁當下讀到的案件
async function openPage(routes = [mine], { role = 'member' } = {}) {
  remote.set(`members/${ME}`, { role });
  remote.set(`cases/${ID}`, encode({ ...demo(), updatedAt: '2026-10-01T00:00:00.000Z' }));
  routes.forEach((r) => putRoute(r));
  await signInAs(ME);
  await settle();
  calls.length = 0;
  return local();
}

beforeEach(async () => {
  navigator.onLine = true;
  await signInAs(null);
  await settle();
  remote.reset();
  resetDb();
});

// ---- 編輯頁、裝備清單：不傳 change，就不動路線 ----
const edits = {
  編輯案件: (page) => ({ ...page, meta: { ...page.meta, name: '示範山二' } }),
  裝備清單: (page) => ({ ...page, checklist: [{ group: '公裝', items: [{ id: 'i1', text: '繩索' }] }] }),
  距離圈: (page) => ({ ...page, ipp: { rings: [1, 2] } }),
};
for (const [name, edit] of Object.entries(edits)) {
  test(`${name}：編輯期間隊友新增的路線不會被刪`, async () => {
    const page = await openPage();
    putRoute(mate);
    await settle();
    const r = await cloud.saveAndUpload(edit(page));
    assert.equal(r.uploaded, true);
    assert.deepEqual(routeCalls(), []);
    const both = { r1: '我的路線', r2: '隊友的路線' };
    assert.deepEqual(await localRoutes(), both, '剛存完的本機資料');
    await settle();
    assert.deepEqual(cloudRoutes(), both);
    assert.deepEqual(await localRoutes(), both, '同步後的本機資料');
    assert.ok(calls.some((c) => c.op === 'update' && c.path === `cases/${ID}`), '案件本身有上傳');
  });

  test(`${name}：編輯期間隊友改過的路線不會改回舊版`, async () => {
    const page = await openPage([mine, mate]);
    putRoute({ ...mate, name: '隊友改過的路線' });
    await settle();
    await cloud.saveAndUpload(edit(page));
    assert.deepEqual(routeCalls(), []);
    assert.equal((await localRoutes()).r2, '隊友改過的路線');
    assert.equal(cloudRoutes().r2, '隊友改過的路線');
  });

  test(`${name}：編輯期間隊友刪掉的路線不會重新出現`, async () => {
    const page = await openPage([mine, mate]);
    remote.delete(`cases/${ID}/routes/r2`);
    await settle();
    await cloud.saveAndUpload(edit(page));
    assert.deepEqual(routeCalls(), []);
    assert.deepEqual(await localRoutes(), { r1: '我的路線' });
    assert.deepEqual(cloudRoutes(), { r1: '我的路線' });
  });
}

test('送出的案件沒有 routes 也不會刪路線', async () => {
  const { routes, ...page } = await openPage([mine, mate]);
  await cloud.saveAndUpload(edits.編輯案件(page));
  assert.deepEqual(routeCalls(), []);
  assert.deepEqual(Object.keys(await localRoutes()), ['r1', 'r2']);
});

test('離線儲存案件：排隊的寫入也不含路線', async () => {
  const page = await openPage([mine, mate]);
  navigator.onLine = false;
  const r = await cloud.saveAndUpload(edits.編輯案件({ ...page, routes: [mine] }));
  assert.equal(r.uploaded, false);
  assert.match(r.reason, /離線/);
  assert.deepEqual(routeCalls(), []);
  assert.deepEqual(Object.keys(await localRoutes()), ['r1', 'r2']);
});

// ---- 地圖頁：只送有變動的那一條 ----
test('地圖頁新增一條：只寫這一條，隊友剛改的不受影響', async () => {
  const page = await openPage([mine, mate]);
  putRoute({ ...mate, name: '隊友改過的路線' });
  await settle();
  const added = route('r3', '新路線', 3);
  await cloud.saveAndUpload({ ...page, routes: [...page.routes, added] }, { set: added });
  assert.deepEqual(routeCalls(), ['set r3']);
  const want = { r1: '我的路線', r2: '隊友改過的路線', r3: '新路線' };
  assert.deepEqual(await localRoutes(), want);
  assert.deepEqual(cloudRoutes(), want);
  assert.deepEqual(calls.filter((c) => c.path === `cases/${ID}`).map((c) => c.fields), [['lastRev']], '案件內容沒變就不重寫，只記下這次的修改歷史');
});

test('地圖頁編輯一條：只寫這一條，隊友剛新增的不受影響', async () => {
  const page = await openPage();
  putRoute(mate);
  await settle();
  await cloud.saveAndUpload(page, { set: { ...mine, name: '改名' } });
  assert.deepEqual(routeCalls(), ['set r1']);
  assert.deepEqual(await localRoutes(), { r1: '改名', r2: '隊友的路線' });
  assert.deepEqual(cloudRoutes(), { r1: '改名', r2: '隊友的路線' });
});

test('地圖頁刪除一條：只刪這一條', async () => {
  const page = await openPage();
  putRoute(mate);
  await settle();
  await cloud.saveAndUpload(page, { remove: 'r1' });
  assert.deepEqual(routeCalls(), ['delete r1']);
  assert.deepEqual(await localRoutes(), { r2: '隊友的路線' });
  assert.deepEqual(cloudRoutes(), { r2: '隊友的路線' });
});

// ---- 第一次上傳 ----
test('只在這支手機的案件第一次上傳：案件與全部路線都寫上去', async () => {
  remote.set(`members/${ME}`, { role: 'member' });
  await signInAs(ME);
  await settle();
  await db.put('cases', demo({ routes: [mine, mate] }));
  const r = await cloud.saveAndUpload({ ...(await local()), _sync: undefined });
  assert.equal(r.uploaded, true);
  assert.deepEqual(routeCalls().sort(), ['set r1', 'set r2']);
  await settle();
  assert.deepEqual(await localRoutes(), { r1: '我的路線', r2: '隊友的路線' });
  assert.equal((await local())._sync.source, 'cloud');
});

test('全新案件第一次上傳：手機上還沒有資料時，用送出的路線', async () => {
  remote.set(`members/${ME}`, { role: 'member' });
  await signInAs(ME);
  await settle();
  await cloud.saveAndUpload(demo({ routes: [mine] }));
  assert.deepEqual(routeCalls(), ['set r1']);
  assert.deepEqual(await localRoutes(), { r1: '我的路線' });
});

// ---- 匯入備份：以檔案為準 ----
test('匯入備份：檔案裡的路線寫回去，檔案沒有的刪掉', async () => {
  await openPage([mine, mate]);
  const r = await importBackup(demo({ routes: [{ ...mine, name: '備份的路線' }, route('r3', '備份才有', 3)] }));
  assert.equal(r.uploaded, true);
  await settle();
  const want = { r1: '備份的路線', r3: '備份才有' };
  assert.deepEqual(cloudRoutes(), want);
  assert.deepEqual(await localRoutes(), want);
});

test('匯入備份：備份時路線沒讀完整，現有的其他路線留著', async () => {
  await openPage([mine, mate]);
  await importBackup(demo({ routes: [{ ...mine, name: '備份的路線' }], _backup: { format: 'rescue-offline-case', version: 1, contents: { routes: { status: 'partial' } } } }));
  await settle();
  const want = { r1: '備份的路線', r2: '隊友的路線' };
  assert.deepEqual(cloudRoutes(), want);
  assert.deepEqual(await localRoutes(), want);
});

// ---- 既有分支：只存手機、不上傳 ----
test('未登入：整份存在手機，不送雲端', async () => {
  const r = await cloud.saveAndUpload(demo({ routes: [mine] }));
  assert.equal(r.uploaded, false);
  assert.match(r.reason, /尚未登入/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await localRoutes(), { r1: '我的路線' });
});

test('角色還沒讀到：整份存在手機，不送雲端', async () => {
  await signInAs(ME); // 名單上沒有這個帳號的回應之前，role 是 null
  const r = await cloud.saveAndUpload(demo({ routes: [mine] }));
  assert.equal(r.uploaded, false);
  assert.match(r.reason, /確認帳號權限/);
  assert.deepEqual(calls, []);
  assert.deepEqual(await localRoutes(), { r1: '我的路線' });
});

test('練習模式：手機上的正式案件不上傳', async () => {
  await kv.set('practice', true);
  remote.set(`members/${ME}`, { role: 'member' });
  await signInAs(ME);
  await settle();
  await db.put('cases', demo({ routes: [mine] }));
  calls.length = 0;
  const r = await cloud.saveAndUpload(demo({ routes: [mine, mate] }), { set: mate });
  assert.equal(r.uploaded, false);
  assert.match(r.reason, /練習模式/);
  assert.deepEqual(calls, []);
  assert.deepEqual(Object.keys(await localRoutes()), ['r1', 'r2']);
});

// ---- 純函式 ----
test('planRoutes：預設沿用目前的路線，不寫不刪', () => {
  assert.deepEqual(planRoutes({ current: [mine, mate], next: [mine], fromCloud: true }), { routes: [mine, mate], write: [], remove: [] });
});

test('planRoutes：all 以送出的為準，只寫有變動的、刪掉沒有的', () => {
  const changed = { ...mine, name: '改名' };
  const same = route('r3', '沒變', 3);
  assert.deepEqual(planRoutes({ current: [mine, mate, same], next: [changed, same], fromCloud: true, change: 'all' }), { routes: [changed, same], write: [changed], remove: ['r2'] });
});

test('planRoutes：還沒上過雲端時全部都寫', () => {
  assert.deepEqual(planRoutes({ current: [mine], next: [mine], fromCloud: false, change: { set: mate } }), { routes: [mine, mate], write: [mine, mate], remove: [] });
  assert.deepEqual(planRoutes({ current: undefined, next: [mine], fromCloud: false }), { routes: [mine], write: [mine], remove: [] });
});

// ---- 換雲端專案期間（沿用舊專案、切換後核對） ----
const held = (on) => config.useProject(LEGACY_PROJECT, on);
const copies = async () => (await db.all('cases')).filter((c) => c.id.startsWith(`${ID}-phone`));

test('沿用舊專案時儲存：不送雲端，隊友剛新增的路線留在手機上', async (t) => {
  held(true);
  t.after(() => held(false));
  const page = await openPage();
  putRoute(mate);
  await settle();
  const r = await cloud.saveAndUpload(edits.編輯案件(page));
  assert.equal(r.uploaded, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await localRoutes(), { r1: '我的路線', r2: '隊友的路線' });
  assert.equal((await local())._localEdit, true);
});

test('沿用舊專案時畫的路線：切換後另存成手機上的版本，上傳時路線齊全，隊友的路線不受影響', async (t) => {
  held(true);
  t.after(() => held(false));
  const page = await openPage([mine, mate]);
  const added = route('r3', '山上畫的', 3);
  await cloud.saveAndUpload({ ...page, routes: [...page.routes, added] }, { set: added });
  await signInAs(null);
  // 切換完成、重新登入新專案；切換期間隊友又加了一條
  held(false);
  await kv.set('checkMirror', true);
  putRoute(route('r4', '隊友後來加的', 4));
  await signInAs(ME);
  await settle();
  await settle();
  assert.deepEqual(routeCalls(), [], '核對時不寫路線');
  assert.deepEqual(Object.keys(cloudRoutes()), ['r1', 'r2', 'r4']);
  const list = await copies();
  assert.equal(list.length, 1, '只另存一份');
  assert.equal(await kv.get(`stash:${ID}`), undefined, '核對完成');
  const [copy] = list;
  assert.deepEqual(copy.routes.map((x) => x.id), ['r1', 'r2', 'r3']);
  const r = await cloud.saveAndUpload(copy);
  assert.equal(r.uploaded, true);
  assert.deepEqual(remote.ids(`cases/${copy.id}/routes`), ['r1', 'r2', 'r3']);
  assert.deepEqual(Object.keys(cloudRoutes()), ['r1', 'r2', 'r4']);
});

test('新雲端沒有的案件：改成只在這支手機，之後儲存會上傳全部路線', async () => {
  await db.put('cases', { ...demo(), routes: [mine, mate], updatedAt: '2026-10-01T00:00:00.000Z', _sync: { source: 'cloud', root: 'cases', updatedAt: '2026-10-01T00:00:00.000Z' } });
  await kv.set('checkMirror', true);
  remote.set(`members/${ME}`, { role: 'member' });
  await signInAs(ME);
  await settle();
  await settle();
  const page = await local();
  assert.deepEqual(page._sync, { source: 'phone', from: 'cloud' }); // 記得內容從雲端來的，被移出名單時才清得掉
  const r = await cloud.saveAndUpload(edits.編輯案件(page));
  assert.equal(r.uploaded, true);
  assert.deepEqual(cloudRoutes(), { r1: '我的路線', r2: '隊友的路線' });
});

test('切換後還沒從新雲端讀到案件就儲存：只存手機，路線以手機目前的為準', async () => {
  const id = 'demo-unread'; // 前面的測試沒讀過的案件
  remote.set(`members/${ME}`, { role: 'member' });
  await signInAs(ME);
  await settle();
  await db.put('cases', { ...demo(), id, routes: [mine, mate], _sync: { source: 'cloud', root: 'cases', updatedAt: '2026-10-01T00:00:00.000Z' } });
  await kv.set('checkMirror', 'stashed');
  calls.length = 0;
  const added = route('r3', '新路線', 3);
  const r = await cloud.saveAndUpload({ ...(await db.get('cases', id)), routes: [mine, added] }, { set: added });
  assert.equal(r.uploaded, false);
  assert.deepEqual(calls, []);
  assert.deepEqual((await db.get('cases', id)).routes.map((x) => x.id), ['r1', 'r2', 'r3']);
  assert.deepEqual((await kv.get(`stash:${id}`)).routes.map((x) => x.id), ['r1', 'r2', 'r3'], '待核對的備份也要有新路線');
});
