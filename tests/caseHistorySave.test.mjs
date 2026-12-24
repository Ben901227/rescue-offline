// 修改歷史接在存檔上：每次送出都留一筆，還原走一般存檔。跑真正的 cloud.js，雲端用記憶體版
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloud, importBackup, ME, BOSS, PID, MINE, acl, demo, wait, signIn, server, online, mode, edit, actAs } from './fixtures/accessEnv.mjs';
import { remote, calls, offline } from './fixtures/fakeFirebase.mjs';
import { db } from './fixtures/memoryDb.mjs';
import { encode, decode } from '../js/lib/fsCodec.js';

const history = (id = MINE) => remote.ids(`cases/${id}/history`).map((r) => ({ id: r, ...decode(remote.get(`cases/${id}/history/${r}`)) }));
const last = (id = MINE) => ({ id: server(id).lastRev, ...decode(remote.get(`cases/${id}/history/${server(id).lastRev}`)) });
const line = (id, name, n = 0) => ({ id, name, points: [[23 + n, 121], [23.1 + n, 121.1]], created: '2026-01-01T00:00:00.000Z', by: ME });
const putCase = (extra) => remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl(extra))));
const never = () => assert.fail('不應該詢問');
const boss = async () => {
  actAs(BOSS);
  await signIn(BOSS);
};
// 別人改了雲端
const mate = async (patch) => {
  remote.set(`cases/${MINE}`, { ...remote.get(`cases/${MINE}`), ...encode(patch), updatedAt: '2026-06-01T00:00:00.000Z' });
  await wait();
};

test('存檔：同一批留下誰、改了什麼、修改前後；沒有改就不寫', async () => {
  await signIn(ME);
  const r = await edit(MINE, { report: '新的事由' });
  assert.equal(r.uploaded, true, r.reason);
  const rev = last();
  assert.deepEqual([rev.by, rev.kind, rev.changes, rev.routes], [ME, 'edit', [{ path: ['report'], before: '原本的事由', after: '新的事由' }], []]);
  await wait();
  calls.length = 0;
  assert.equal((await edit(MINE, {})).uploaded, true);
  assert.deepEqual(calls, []);
  assert.equal(history().length, 1);
});

test('修改前記的是雲端當時的內容，不是開頁時的', async () => {
  await signIn(ME);
  const page = await db.get('cases', MINE);
  await mate({ report: '隊友改的' });
  await cloud.saveAndUpload({ ...page, report: '我改的' }, undefined, { base: page, ask: async () => 'mine' });
  assert.deepEqual(last().changes, [{ path: ['report'], before: '隊友改的', after: '我改的' }]);
});

test('只改路線：案件只動 lastRev，紀錄裡有路線的修改前後', async () => {
  remote.set(`cases/${MINE}/routes/r1`, encode(line('r1', '稜線')));
  await signIn(ME);
  const page = await db.get('cases', MINE);
  const was = server().updatedAt;
  await cloud.saveAndUpload(page, { set: { ...line('r1', '稜線'), name: '溪谷' } }, { base: page });
  const [x] = last().routes;
  assert.deepEqual([x.before.name, x.after.name, server().updatedAt], ['稜線', '溪谷', was]);
  await wait();
  const again = await db.get('cases', MINE);
  await cloud.saveAndUpload(again, { remove: 'r1' }, { base: again });
  assert.deepEqual([last().routes[0].before.name, 'after' in last().routes[0]], ['溪谷', false]);
});

test('紀錄被擋下時案件也不會改：整批一起失敗', async () => {
  await signIn(ME);
  const { rules } = await import('./fixtures/fakeFirebase.mjs');
  const ok = rules.write;
  rules.write = (path, ...a) => !path.includes('/history/') && ok(path, ...a);
  try {
    const r = await edit(MINE, { report: '不該留下' });
    assert.equal(r.uploaded, false);
    assert.equal(server().report, '原本的事由');
    assert.equal(history().length, 0);
  } finally {
    rules.write = ok;
  }
});

test('離線：連線後案件和紀錄一起送出', async () => {
  await signIn(ME);
  online(false);
  offline.start();
  await edit(MINE, { report: '離線寫的' });
  assert.equal(history().length, 0);
  online(true);
  await offline.flush();
  await wait();
  assert.equal(server().report, '離線寫的');
  assert.equal(last().changes[0].after, '離線寫的');
});

test('太大留不下紀錄：不送出，也不動手機上的內容', async () => {
  putCase({ report: '山'.repeat(320 * 1024) });
  await signIn(ME);
  const r = await edit(MINE, { report: '短' });
  assert.equal(r.blocked, true);
  assert.match(r.reason, /太大/);
  assert.equal((await db.get('cases', MINE)).report.length, 320 * 1024);
});

test('練習資料沒有修改歷史', async () => {
  remote.set(`members/${ME}`, { role: 'trainee' });
  remote.set('trainingCases/t1', encode(demo('t1', '練習')));
  await signIn(ME);
  assert.equal((await edit('t1', { report: '練習寫的' })).uploaded, true);
  assert.equal(remote.ids('trainingCases/t1/history').length, 0);
  assert.equal('lastRev' in decode(remote.get('trainingCases/t1')), false);
});

test('名單、結案、重新開案都留紀錄', async () => {
  await mode('restricted');
  await boss();
  await cloud.setCaseAccess(MINE, { leaders: ['p-lead'], recorders: [PID], people: [] });
  assert.equal(last().kind, 'access');
  assert.deepEqual(last().changes.find((x) => x.path[0] === 'aclRecorders'), { path: ['aclRecorders'], before: [], after: [PID] });
  await cloud.closeCase(MINE);
  assert.equal(last().kind, 'close');
  assert.deepEqual(last().changes.find((x) => x.path[1] === 'status'), { path: ['meta', 'status'], before: '搜索中', after: '結案' });
  await cloud.reopenCase(MINE);
  assert.equal(last().kind, 'reopen');
  assert.equal(server().closedAtMs, undefined);
});

test('匯入備份：手機沒有這個案件時，多出來的路線在同一批刪掉並留下內容', async () => {
  remote.set(`cases/${MINE}/routes/r1`, encode(line('r1', '要刪的')));
  await boss();
  await db.delete('cases', MINE);
  const r = await importBackup({ ...demo(MINE, '示範山'), report: '備份的', routes: [line('r2', '備份的路線')] });
  assert.equal(r.uploaded, true, r.reason);
  assert.deepEqual(remote.ids(`cases/${MINE}/routes`), ['r2']);
  const { routes } = last();
  assert.equal(routes.find((x) => x.id === 'r1').before.name, '要刪的');
});

test('還原：改回修改前，並多一筆還原紀錄；再按一次不用做', async () => {
  await boss();
  await edit(MINE, { report: '寫錯的' });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  const r = await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: never });
  assert.equal(r.uploaded, true, r.reason);
  assert.equal(server().report, '原本的事由');
  assert.deepEqual([last().kind, last().changes[0].before, history().length], ['restore', '寫錯的', 2]);
  await wait();
  assert.equal((await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: async () => 'mine' })).nothing, true);
  assert.equal(history().length, 2);
});

test('還原前後來又有人改過：先問，選保留就不動', async () => {
  await boss();
  await edit(MINE, { report: '寫錯的' });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  await mate({ report: '後來改好的' });
  let asked = null;
  const r = await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: async (x) => ((asked = x), 'theirs') });
  assert.ok(asked.length);
  assert.deepEqual([r.keptTheirs, server().report], [true, '後來改好的']);
  await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: async () => 'mine' });
  assert.equal(server().report, '原本的事由');
});

test('還原路線：刪掉的補回來；後來又改過的先問', async () => {
  remote.set(`cases/${MINE}/routes/r1`, encode(line('r1', '稜線')));
  await boss();
  const page = await db.get('cases', MINE);
  await cloud.saveAndUpload(page, { remove: 'r1' }, { base: page });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  const r = await cloud.restoreRev(MINE, rev, { routeIds: ['r1'], ask: never });
  assert.equal(r.uploaded, true, r.reason);
  assert.equal(decode(remote.get(`cases/${MINE}/routes/r1`)).name, '稜線');
  await wait();
  remote.set(`cases/${MINE}/routes/r1`, encode({ ...line('r1', '隊友改的') }));
  await wait();
  const kept = await cloud.restoreRev(MINE, rev, { routeIds: ['r1'], ask: async () => 'theirs' });
  assert.deepEqual([kept.keptTheirs, decode(remote.get(`cases/${MINE}/routes/r1`)).name], [true, '隊友改的']);
});

test('還原要是帶隊官、記錄人或幹部', async () => {
  await mode('restricted');
  await signIn(ME);
  await edit(MINE, { report: '寫錯的' });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  const r = await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: never });
  assert.deepEqual([r.blocked, server().report], [true, '寫錯的']);
});

test('一次讀一頁，接著往下不重複', async () => {
  for (let i = 0; i < 25; i++) remote.set(`cases/${MINE}/history/h${i}`, { by: ME, at: `2026-01-01T00:00:${String(i).padStart(2, '0')}`, kind: 'edit', changes: [], routes: [] });
  await signIn(ME);
  const a = await cloud.listHistory(MINE);
  const b = await cloud.listHistory(MINE, a.at(-1));
  assert.deepEqual([a.length, a[0].id, b.length, b.at(-1).id], [20, 'h24', 5, 'h0']);
});

test('刪除案件：修改歷史一起清乾淨，超過一批也一樣', async () => {
  remote.set(`members/${BOSS}`, { role: 'admin' });
  for (let i = 0; i < 1100; i++) remote.setQuiet(`cases/${MINE}/history/h${i}`, { by: ME });
  await boss();
  calls.length = 0;
  await cloud.deleteCase(MINE);
  assert.equal(remote.get(`cases/${MINE}`), undefined);
  assert.equal(history().length, 0);
  assert.equal(calls[0].path, `cases/${MINE}`, '先刪案件，歷史才刪得掉');
});

const { rules } = await import('./fixtures/fakeFirebase.mjs');
const refuseHistory = async (fn) => {
  const ok = rules.write;
  rules.write = (path, ...a) => !path.includes('/history/') && ok(path, ...a);
  try {
    return await fn();
  } finally {
    rules.write = ok;
  }
};
const phoneCase = async (id) => {
  await db.put('cases', { ...demo(id, '只在手機'), updatedAt: undefined, routes: [line('r1', '手機的路線')] });
  await db.put('tracks', { id: `t-${id}`, caseId: id, name: 'gps', data: {} });
  return db.get('cases', id);
};

test('新案件第一次上傳被拒：手機上的案件和航跡都留著，不當成被刪除', async () => {
  await boss();
  const c = await phoneCase('ph');
  const r = await refuseHistory(() => cloud.saveAndUpload(c));
  await wait();
  assert.match(r.reason, /還存在這支手機/);
  const kept = await db.get('cases', 'ph');
  assert.equal(kept.meta.name, '只在手機');
  assert.notEqual(kept._sync?.source, 'cloud');
  assert.equal((await db.byCase('tracks', 'ph')).length, 1);
  assert.equal((await cloud.saveAndUpload(await db.get('cases', 'ph'))).uploaded, true, '之後可以再上傳');
});

test('新案件離線儲存兩次、連線後都被拒：最後的內容還在手機', async () => {
  await boss();
  online(false);
  offline.start();
  await cloud.saveAndUpload(demo('off', '離線新案'));
  await edit('off', { report: '第二次寫的' });
  online(true);
  await refuseHistory(async () => {
    await offline.flush().catch(() => {});
    await wait(6);
  });
  const kept = await db.get('cases', 'off');
  assert.equal(kept?.report, '第二次寫的');
  assert.notEqual(kept._sync?.source, 'cloud');
});

test('路線超過 2000 點：先擋下並說明，不動手機的內容', async () => {
  await boss();
  await phoneCase('long');
  await db.update('cases', 'long', (x) => ({ ...x, routes: [{ ...line('r1', '太長'), points: Array.from({ length: 2001 }, (_, i) => [23 + i / 1e5, 121]) }] }));
  const c = await db.get('cases', 'long');
  const r = await cloud.saveAndUpload(c);
  assert.deepEqual([r.blocked, /太長.*2000/.test(r.reason), remote.get('cases/long')], [true, true, undefined]);
  assert.ok(await db.get('cases', 'long'));
});

test('只改經度時緯度也記下來；別人後來改了緯度，還原會先問，不會拼出新的點', async () => {
  putCase({ ipp: { lat: 23, lng: 121 } });
  await boss();
  await edit(MINE, { ipp: { lat: 23, lng: 121.5 } });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  assert.deepEqual(rev.changes.map((x) => x.path.join('.')).sort(), ['ipp.lat', 'ipp.lng']);
  const paths = ['ipp.lat', 'ipp.lng'];
  await mate({ ipp: { lat: 24, lng: 121.5 } });
  await cloud.restoreRev(MINE, rev, { paths, ask: async () => 'theirs' });
  assert.deepEqual(server().ipp, { lat: 24, lng: 121.5 });
  await wait();
  await cloud.restoreRev(MINE, rev, { paths, ask: async () => 'mine' });
  assert.deepEqual(server().ipp, { lat: 23, lng: 121 });
});

test('匯入備份：手機有同代號的只在手機版本，雲端多的路線照樣刪掉並留下內容', async () => {
  remote.set(`cases/${MINE}/routes/extra`, encode(line('extra', '雲端多的')));
  remote.set(`cases/${MINE}/routes/r1`, encode(line('r1', '雲端版', 1)));
  await boss();
  await db.put('cases', { ...demo(MINE, '手機版'), routes: [line('r1', '備份版')] });
  const r = await importBackup({ ...demo(MINE, '示範山'), report: '備份的', routes: [line('r1', '備份版')] });
  assert.equal(r.uploaded, true, r.reason);
  assert.deepEqual(remote.ids(`cases/${MINE}/routes`), ['r1']);
  assert.deepEqual(last().routes.map((x) => x.before.name).sort(), ['雲端多的', '雲端版'].sort());
});

test('匯入備份：雲端已經一模一樣就不寫', async () => {
  remote.set(`cases/${MINE}/routes/r1`, encode(line('r1', '一樣')));
  await boss();
  const { routes: _r, _sync, ...body } = await db.get('cases', MINE);
  await db.delete('cases', MINE);
  calls.length = 0;
  const r = await importBackup({ ...body, routes: [line('r1', '一樣')] });
  assert.deepEqual([r.uploaded, calls], [true, []]);
});

test('匯入備份：讀不到雲端現在的內容就不蓋', async () => {
  await boss();
  await db.delete('cases', MINE);
  const read = remote.read;
  remote.read = async () => { throw new Error('weak'); };
  try {
    const r = await importBackup({ ...demo(MINE, '示範山'), report: '備份的', routes: [] });
    assert.deepEqual([r.uploaded, server().report], [false, '原本的事由']);
  } finally {
    remote.read = read;
  }
});

test('還原要先讀到雲端最新的內容：離線或讀不到都不做', async () => {
  await boss();
  await edit(MINE, { report: '寫錯的' });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  online(false);
  assert.match((await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: never })).reason, /連上網路/);
  online(true);
  const read = remote.read;
  let n = 0;
  remote.read = async (...a) => { if (n++) throw new Error('weak'); return read(...a); }; // 開始時讀得到，存檔前讀不到
  try {
    assert.match((await cloud.restoreRev(MINE, rev, { paths: ['report'], ask: never })).reason, /連上網路/);
  } finally {
    remote.read = read;
  }
  assert.equal(server().report, '寫錯的');
});

test('整區後來被清掉：不能只還原其中一欄', async () => {
  putCase({ found: { lat: 23, lng: 121, note: '舊' } });
  await boss();
  await edit(MINE, { found: { lat: 23, lng: 121, note: '新' } });
  await wait();
  const [rev] = await cloud.listHistory(MINE);
  await mate({ found: null });
  const r = await cloud.restoreRev(MINE, rev, { paths: ['found.note'], ask: never });
  assert.match(r.reason, /整區/);
  assert.equal(server().found, null);
});

test('格式不對的紀錄不影響其他筆', async () => {
  await signIn(ME);
  await edit(MINE, { report: '新的' });
  remote.set(`cases/${MINE}/history/bad`, { by: ME, at: '2099', kind: 'edit', changes: [null, { path: 'x' }, { path: [] }], routes: [null, { id: 3 }, { id: 'r', before: 'x' }] });
  const list = await cloud.listHistory(MINE);
  assert.deepEqual([list[0].id, list[0].changes, list[0].routes, list.length], ['bad', [], [], 2]);
});

test('名單沒有真的改變：不送出，也不出錯', async () => {
  await boss();
  await cloud.setCaseAccess(MINE, { leaders: ['p-lead'], recorders: [], people: [PID] });
  calls.length = 0;
  await cloud.setCaseAccess(MINE, { leaders: ['p-lead'], recorders: [], people: [PID] });
  assert.deepEqual(calls, []);
});
