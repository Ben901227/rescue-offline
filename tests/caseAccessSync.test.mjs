// 案件權限（settings/access）在 App 端的同步：只查自己的案件、清掉不能看的、修改送不出去要說清楚
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloud, ME, BOSS, PID, MINE, OTHER, acl, demo, wait, signIn, ids, server, online, mode, lost, edit, actAs } from './fixtures/accessEnv.mjs';
import { remote, signInAs, queries, listening, offline, recheckRules, cachedCols, confirm } from './fixtures/fakeFirebase.mjs';
import { check } from './fixtures/fakeMemberCheck.mjs';
import { db, kv } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

test('沒有設定或是 open：和原本一樣聽全部案件', async () => {
  await signIn(ME);
  assert.equal(cloud.state.restricted, false);
  assert.deepEqual(listening('cases'), [[]]);
  assert.deepEqual(await ids(), [MINE, OTHER]);
  await mode('open');
  assert.deepEqual(listening('cases'), [[]]);
  assert.equal(await cloud.syncNow(), 2);
});

test('restricted：隊員的監聽和手動同步只查自己的案件，幹部查全部', async () => {
  await mode('restricted');
  await signIn(ME);
  assert.equal(cloud.state.restricted, true);
  assert.equal(cloud.state.personId, PID);
  assert.deepEqual(listening('cases'), [[['aclPeople', 'array-contains', PID]]]);
  assert.deepEqual(await ids(), [MINE]);
  assert.equal(cloud.state.status, 'synced');
  queries.length = 0;
  assert.equal(await cloud.syncNow(), 1);
  assert.deepEqual(queries.find((q) => q.path === 'cases').filters, [['aclPeople', 'array-contains', PID]]);

  actAs(BOSS);
  await signIn(BOSS);
  assert.deepEqual(listening('cases'), [[]]);
  assert.deepEqual(await ids(), [MINE, OTHER]);
});

test('restricted：帳號還沒對應到名冊的隊員，不查案件，狀態仍是已同步', async () => {
  remote.set(`members/${ME}`, { role: 'member' });
  await signIn(ME);
  assert.equal((await ids()).length, 2);
  await mode('restricted');
  assert.deepEqual(listening('cases'), []);
  assert.deepEqual(await ids(), []);
  assert.equal(cloud.state.status, 'synced');
  assert.equal(await cloud.syncNow(), 0);
  // 管理員補上對應之後自己出現
  remote.set(`members/${ME}`, { role: 'member', personId: PID });
  await wait();
  assert.deepEqual(await ids(), [MINE]);
});

test('使用中從 open 變成 restricted：重新監聽，不是自己的案件、航跡、標記點都刪掉', async () => {
  await signIn(ME);
  await db.put('tracks', { id: 't1', cloudId: 't1', caseId: OTHER, name: '雲端航跡' });
  await db.put('points', { id: 'x1', caseId: OTHER });
  await db.put('points', { id: 'x2', caseId: MINE });
  await kv.set(`checklist:${OTHER}`, { a: 1 });
  await db.put('cases', { ...demo('own', '自己新增的') });
  await mode('restricted');
  assert.deepEqual(await ids(), [MINE, 'own']);
  assert.deepEqual(await db.byCase('tracks', OTHER), []);
  assert.deepEqual(await db.byCase('points', OTHER), []);
  assert.equal((await db.byCase('points', MINE)).length, 1);
  assert.equal(await kv.get(`checklist:${OTHER}`), undefined);
  assert.equal(cloud.state.status, 'synced');
  // 可以切回來
  await mode('open');
  assert.deepEqual(await ids(), [MINE, OTHER, 'own']);
});

test('案件清單只讀到手機快取時不刪，伺服器確認過才刪', async () => {
  await signIn(ME);
  cachedCols.add('cases');
  await mode('restricted');
  assert.deepEqual(await ids(), [MINE, OTHER]);
  confirm('cases');
  await wait();
  assert.deepEqual(await ids(), [MINE]);
});

test('清單被拒、但還在名單上：不清手機，重讀設定後重新監聽一次', async () => {
  await signIn(ME);
  // 設定改了，監聽設定的通知還沒到，案件清單先被拒
  remote.setQuiet('settings/access', { cases: 'restricted' });
  const before = check.count;
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ report: '新的' }))));
  await wait();
  assert.equal(cloud.state.restricted, true);
  assert.deepEqual(listening('cases'), [[['aclPeople', 'array-contains', PID]]]);
  assert.equal(cloud.state.status, 'synced');
  assert.equal(check.count, before, '不用當成被移出名單去確認');
  assert.deepEqual(await ids(), [MINE]);
});

test('restricted：真的被移出名單，照樣全部清掉', async () => {
  await mode('restricted');
  await signIn(ME);
  remote.delete(`members/${ME}`);
  await wait();
  assert.equal(cloud.state.status, 'denied');
  assert.deepEqual(await ids(), []);
});

test('離線開啟：沿用上次的設定', async () => {
  await mode('restricted');
  await signIn(ME);
  assert.deepEqual(await kv.get('caseAccess'), { restricted: true });
  cloud.state.restricted = false;
  await signInAs(null);
  remote.deleteQuiet('settings/access');
  await kv.set('caseAccess', { restricted: true });
  const p = signInAs(ME);
  await p;
  assert.equal(cloud.state.restricted, true);
});

test('使用中被移出案件：案件從手機移除', async () => {
  await mode('restricted');
  await signIn(ME);
  await db.put('points', { id: 'x1', caseId: MINE });
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ aclPeople: ['p-lead'] }))));
  await wait();
  assert.deepEqual(await ids(), []);
  assert.match(lost(), /示範山/);
  assert.match(lost(), /標記點/);
});

test('被移出案件後儲存：說清楚沒有上傳，不顯示已上傳', async () => {
  await mode('restricted');
  await signIn(ME);
  remote.setQuiet(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ aclPeople: ['p-lead'] })))); // 手機還沒收到
  const r = await edit(MINE, { report: '我改的' });
  assert.equal(r.uploaded, false);
  assert.equal(r.blocked, true);
  assert.match(r.reason, /你已不在這個案件，這次修改沒有上傳/);
  assert.equal(server().report, '原本的事由');
  assert.deepEqual(await ids(), []);
  assert.equal(cloud.state.user?.email, ME, '不當成被移出名單');
});

test('離線時改的、連線後才發現被移出案件：留下看得到的提醒', async () => {
  await mode('restricted');
  await signIn(ME);
  online(false);
  offline.start();
  const r = await edit(MINE, { report: '離線改的' });
  assert.equal(r.uploaded, false);
  remote.setQuiet(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ aclPeople: ['p-lead'] }))));
  online(true);
  await offline.flush().catch(() => {});
  recheckRules();
  await wait();
  assert.match(lost(), /示範山/);
  assert.match(lost(), /通報事由/);
  assert.match(lost(), /你已不在這個案件/);
  assert.equal(JSON.parse(lost()).length, 1, '同一件事只提醒一次');
  assert.ok((await kv.get('lostEdits')).length, '關掉 App 再開還看得到');
  assert.ok(!(await db.keys('kv')).some((k) => String(k).startsWith('queued:')));
  await cloud.clearLost();
  assert.equal(await kv.get('lostEdits'), undefined);
});

test('上次開 App 時離線改的，這次開啟才被拒絕：也要提醒', async () => {
  await mode('restricted');
  await signIn(ME);
  await signIn(null);
  // 有沒有送達看那次的修改歷史在不在；案件後來被別人存過（時間比較新）不算
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ updatedAt: '2026-05-01T00:00:00.000Z' }))));
  remote.set(`cases/${MINE}/history/sent`, { by: ME });
  await kv.set('queued:old', { id: MINE, root: 'cases', me: ME, name: '示範山', what: ['通報事由'], check: { path: `cases/${MINE}/history/lost` } });
  await kv.set('queued:sent', { id: MINE, root: 'cases', me: ME, name: '示範山', what: ['無線電'], check: { path: `cases/${MINE}/history/sent` } });
  await signIn(ME);
  assert.match(lost(), /通報事由/);
  assert.doesNotMatch(lost(), /無線電/, '那次的紀錄在伺服器上，不用提醒');
  assert.ok(!(await db.keys('kv')).some((k) => String(k).startsWith('queued:')));
});

test('未登入時改過、登入後已經不能看的案件：刪掉但要提醒改了什麼', async () => {
  await signIn(ME);
  await signIn(null);
  await edit(OTHER, { report: '未登入時寫的' });
  await db.put('tracks', { id: 'mine', caseId: OTHER, name: '自己匯入的' });
  await mode('restricted');
  await signIn(ME);
  assert.deepEqual(await ids(), [MINE]);
  assert.deepEqual(await db.byCase('tracks', OTHER), []);
  assert.match(lost(), /範例溪/);
  assert.match(lost(), /通報事由/);
  assert.match(lost(), /航跡/);
  assert.equal(await kv.get(`stash:${OTHER}`), undefined);
});

test('另存的版本：原本的案件不能看了就一起刪並提醒，還能看的留著', async () => {
  await signIn(ME);
  await db.put('cases', { ...demo(`${OTHER}-phone`, '範例溪（手機上的版本）'), _sync: { source: 'phone', from: 'cloud' } });
  await db.put('cases', { ...demo(`${MINE}-phone`, '示範山（手機上的版本）'), _sync: { source: 'phone', from: 'cloud' } });
  await mode('restricted');
  assert.deepEqual(await ids(), [MINE, `${MINE}-phone`]);
  assert.match(lost(), /範例溪（手機上的版本）/);
});

test('別的帳號留下還沒上傳的修改：登出並保留資料，不清掉', async () => {
  await signIn(ME);
  await signIn(null);
  await edit(OTHER, { report: '未登入時寫的' });
  await mode('restricted');
  remote.set('members/c@example.com', { role: 'member', personId: 'p-c' });
  actAs('c@example.com');
  await signIn('c@example.com');
  assert.equal(cloud.state.user, null);
  assert.match(cloud.loginMsg, /還沒上傳/);
  assert.equal((await db.get('cases', OTHER)).report, '未登入時寫的');
});

const queuedKeys = async () => (await db.keys('kv')).filter((k) => String(k).startsWith('queued:'));

test('離線修改先被拒絕、手機後來才知道已經切換：仍然要提醒', async () => {
  await signIn(ME);
  online(false);
  offline.start();
  await edit(OTHER, { report: '離線寫的' });
  remote.setQuiet('settings/access', { cases: 'restricted' });
  online(true);
  await offline.flush().catch(() => {});
  await wait(6);
  await mode('restricted');
  assert.deepEqual(await ids(), [MINE]);
  assert.match(lost(), /範例溪.*通報事由/);
  assert.equal(cloud.state.lost.length, 1);
  assert.deepEqual(await queuedKeys(), []);
});

test('被拒絕時問不到設定：紀錄留著，下次再確認', async () => {
  await signIn(ME);
  online(false);
  offline.start();
  await edit(OTHER, { report: '離線寫的' });
  remote.setQuiet('settings/access', { cases: 'restricted' });
  const read = remote.read;
  remote.read = async () => { throw new Error('unavailable'); };
  online(true);
  await offline.flush().catch(() => {});
  await wait();
  assert.equal((await queuedKeys()).length, 1);
  remote.read = read;
});

test('剛被加入的案件，不會在寫進手機的途中被舊清單刪掉', async () => {
  await mode('restricted');
  const more = ['zz1', 'zz2', 'zz3'];
  for (const id of more) remote.set(`cases/${id}`, encode(demo(id, id, acl())));
  await signIn(ME);
  remote.setQuiet(`cases/${OTHER}`, encode(demo(OTHER, '範例溪', acl())));
  for (const id of more) remote.setQuiet(`cases/${id}`, encode(demo(id, id, acl({ report: '新' }))));
  const update = db.update;
  db.update = async (...a) => { await new Promise((r) => setTimeout(r, 5)); return update(...a); };
  try {
    recheckRules();
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 4));
      remote.set(`members/${ME}`, { role: 'member', personId: PID });
    }
    await new Promise((r) => setTimeout(r, 150));
    await wait();
  } finally {
    db.update = update;
  }
  assert.ok((await ids()).includes(OTHER));
});

test('同一支手機換人登入：前一人的標記點、航跡、紀錄留著，不拿去提醒後一人', async () => {
  await mode('restricted');
  await signIn(ME);
  await db.put('points', { id: 'p', caseId: MINE });
  await db.put('tracks', { id: 't', caseId: MINE, name: '航跡' });
  await kv.set('queued:a', { id: MINE, root: 'cases', me: ME, name: '示範山', what: ['通報事由'], check: { path: `cases/${MINE}/routes/none` }, created: false });
  await signIn(null);
  remote.set('members/c@example.com', { role: 'member', personId: 'p-c' });
  actAs('c@example.com');
  await signIn('c@example.com');
  assert.deepEqual(await ids(), []);
  assert.equal(lost(), '[]');
  assert.deepEqual([(await db.byCase('points', MINE)).length, (await db.byCase('tracks', MINE)).length, (await queuedKeys()).length], [1, 1, 1]);
  await signIn(null);
  actAs(ME);
  await signIn(ME);
  assert.deepEqual(await ids(), [MINE]);
  assert.match(lost(), /示範山.*沒有上傳/);
});

test('上次開 App 的刪除、改欄位沒有送達也要提醒；一筆讀不到不影響其他筆', async () => {
  await mode('restricted');
  remote.set(`cases/${MINE}/tracks/t1`, { name: 'x', color: '#111111' });
  await signIn(ME);
  await signIn(null);
  const q = (check, what) => ({ id: MINE, root: 'cases', me: ME, name: '示範山', what: [what], check });
  await kv.set('queued:1', q({ path: `cases/${OTHER}/tracks/t9` }, '讀不到的'));
  await kv.set('queued:2', q({ path: `cases/${MINE}/tracks/t1`, gone: true }, '刪除航跡'));
  await kv.set('queued:3', q({ path: `cases/${MINE}/tracks/t1`, fields: { color: '#222222' } }, '改顏色'));
  await kv.set('queued:4', q({ path: `cases/${MINE}/tracks/t1`, fields: { color: '#111111' } }, '已送達'));
  await signIn(ME);
  for (const w of ['讀不到的', '刪除航跡', '改顏色']) assert.match(lost(), new RegExp(w));
  assert.doesNotMatch(lost(), /已送達/);
});

test('換人登入後再開一次 App：前一人沒存完的草稿還在，也不讓後一人看到案件名稱', async () => {
  await mode('restricted');
  await signIn(ME);
  await kv.set('editorDraft', { key: MINE, me: ME, data: { report: '寫到一半' }, base: await db.get('cases', MINE) });
  await signIn(null);
  remote.set('members/c@example.com', { role: 'member', personId: 'p-c' });
  actAs('c@example.com');
  for (let i = 0; i < 2; i++) {
    await signIn('c@example.com');
    recheckRules();
    await wait();
    assert.equal(lost(), '[]');
    assert.equal((await kv.get('editorDraft'))?.data.report, '寫到一半');
    await signIn(null);
  }
});

test('不再參與案件：兩份草稿中屬於這個案件的都清掉並提醒，別的草稿留著', async () => {
  await mode('restricted');
  await signIn(ME);
  const base = await db.get('cases', MINE);
  await signIn(null);
  await kv.set('editorDraft', { key: '__new', me: ME, data: { report: '新案件' }, base: null });
  await kv.set('editorDraftOld', { key: MINE, me: ME, data: { report: '寫到一半' }, base });
  remote.delete(`cases/${MINE}`);
  await signIn(ME);
  recheckRules();
  await wait();
  assert.equal(await kv.get('editorDraftOld'), undefined);
  assert.equal((await kv.get('editorDraft'))?.key, '__new');
  assert.match(lost(), /編輯到一半/);
});

test('儲存到一半被移出案件、接著斷線：不會又寫回手機', async () => {
  await mode('restricted');
  await signIn(ME);
  const page = await db.get('cases', MINE);
  const read = remote.read;
  remote.read = async (ref) => {
    const snap = await read(ref);
    remote.read = read;
    remote.delete(`cases/${MINE}`);
    recheckRules();
    await wait();
    online(false);
    return snap;
  };
  const r = await cloud.saveAndUpload({ ...page, report: '存到一半' }, undefined, { base: page });
  remote.read = read;
  online(true);
  assert.equal(r.blocked, true);
  assert.match(r.reason, /你已不在這個案件/);
  assert.equal(await db.get('cases', MINE), undefined);
  assert.equal(remote.get(`cases/${MINE}`), undefined);
});

test('離線新增的案件被退回：留在手機，一起排隊的照片要說沒有上傳', async () => {
  await mode('restricted');
  await signIn(ME);
  await signIn(null);
  await db.put('cases', { ...demo('new-one', '新案件'), _sync: { source: 'cloud', root: 'cases' } });
  const q = (what, created) => ({ id: 'new-one', root: 'cases', me: ME, name: '新案件', what, check: { path: 'cases/new-one' }, created });
  await kv.set('queued:1', q(['新案件'], true));
  await kv.set('queued:2', q(['現場照片'], false));
  await signIn(ME);
  recheckRules();
  await wait();
  assert.equal((await db.get('cases', 'new-one'))?._sync?.source === 'cloud', false);
  assert.match(lost(), /現場照片/);
  assert.match(lost(), /只有幹部能新增案件/);
  assert.doesNotMatch(lost(), /你已不在這個案件/);
});

test('還沒向伺服器確認自己的成員資料之前，不刪手機上的案件', async () => {
  await mode('restricted');
  await signIn(ME);
  await signIn(null);
  cachedCols.add(`members/${ME}`);
  remote.setQuiet(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ aclPeople: ['p-lead'] }))));
  await signIn(ME);
  recheckRules();
  await wait();
  assert.deepEqual(await ids(), [MINE]);
  confirm(`members/${ME}`);
  await wait();
  assert.deepEqual(await ids(), []);
});

test('結案後離線的修改被退回：手機換回雲端的內容', async () => {
  await mode('restricted');
  await signIn(ME);
  online(false);
  offline.start();
  await edit(MINE, { report: '離線改的' });
  remote.setQuiet(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ closedAtMs: Date.now() }))));
  online(true);
  await offline.flush().catch(() => {});
  await wait();
  assert.match(lost(), /已結案/);
  assert.equal((await db.get('cases', MINE)).report, '原本的事由');
});
