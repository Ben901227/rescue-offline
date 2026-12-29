// 案件權限在存檔這一側：新增、整份覆寫、結案後的修改、參與者名單與結案
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloud, importBackup, ME, BOSS, PID, MINE, acl, demo, wait, signIn, ids, server, online, mode, edit, actAs } from './fixtures/accessEnv.mjs';
import { remote, rules, calls, listening, offline, recheckRules } from './fixtures/fakeFirebase.mjs';
import { db } from './fixtures/memoryDb.mjs';
import { encode } from '../js/lib/fsCodec.js';

test('restricted：隊員新增的案件只留在手機，說明只有幹部能新增', async () => {
  await mode('restricted');
  await signIn(ME);
  const r = await cloud.saveAndUpload(demo('new-one', '新案件'));
  assert.equal(r.uploaded, false);
  assert.match(r.reason, /只有幹部/);
  assert.equal(remote.get('cases/new-one'), undefined);
  assert.equal((await db.get('cases', 'new-one')).meta.name, '新案件');
  await wait();
  recheckRules();
  await wait();
  assert.ok((await ids()).includes('new-one'), '不會被當成不能看的案件刪掉');
});

test('整份覆寫既有案件：參與者名單、結案時間沿用雲端現值，刪掉的欄位照樣刪掉', async () => {
  actAs(BOSS);
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ closedAtMs: 123, lastRev: 'r9', radio: '舊的頻道' }))));
  for (const known of [true, false]) {
    await signIn(BOSS);
    if (!known) await db.delete('cases', MINE); // 這支手機上沒有這個案件
    const r = await importBackup({ ...demo(MINE, '示範山'), report: `備份的內容${known}`, aclPeople: ['p-evil'], aclLeaders: ['p-evil'], closedAtMs: 9, lastRev: 'x' });
    assert.equal(r.uploaded, true, r.reason);
    const now = server();
    assert.equal(now.report, `備份的內容${known}`);
    assert.equal('radio' in now, false);
    assert.deepEqual(now.aclPeople, ['p-lead', PID]);
    assert.equal(now.closedAtMs, 123);
    assert.ok(remote.get(`cases/${MINE}/history/${now.lastRev}`), 'lastRev 指到這次新寫的紀錄，不是備份裡的');
    assert.deepEqual((await db.get('cases', MINE)).aclPeople, ['p-lead', PID]);
  }
});

test('_base 不見了：儲存時也不會動到參與者名單', async () => {
  await signIn(ME);
  const page = await db.get('cases', MINE);
  await db.put('cases', { ...page, _localEdit: true, _base: undefined, aclPeople: ['舊的'], report: '手機改的' });
  const rec = await db.get('cases', MINE);
  const r = await cloud.saveAndUpload(rec, undefined, { base: rec, ask: async () => 'mine' });
  assert.equal(r.uploaded, true, r.reason);
  assert.equal(server().report, '手機改的');
  assert.deepEqual(server().aclPeople, ['p-lead', PID]);
});

test('備份還原成新案件：不帶原本的參與者與結案時間', async () => {
  actAs(BOSS);
  await signIn(BOSS);
  await importBackup({ ...demo('restored', '還原的案件'), ...acl(), closedAtMs: 5, lastRev: 'r1' });
  const now = server('restored');
  assert.deepEqual(Object.keys(now).filter((k) => /^acl|closedAtMs/.test(k)), []);
  assert.notEqual(now.lastRev, 'r1');
});

test('結案後：隊員只能補檢討報告，其他修改擋下來', async () => {
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ closedAtMs: Date.now() - 1000 }))));
  await mode('restricted');
  await signIn(ME);
  const no = await edit(MINE, { report: '結案後改的' });
  assert.equal(no.blocked, true);
  assert.match(no.reason, /已結案/);
  const page = await db.get('cases', MINE);
  const line = await cloud.saveAndUpload(page, { set: { id: 'r1', points: [[23, 121], [23.1, 121.1]] } }, { base: page });
  assert.equal(line.blocked, true);
  const yes = await edit(MINE, { debrief: { good: '分工清楚' } });
  assert.equal(yes.uploaded, true, yes.reason);
  assert.deepEqual(server().debrief, { good: '分工清楚' });
  assert.equal(server().report, '原本的事由');
});

test('儲存時才發現剛剛結案：說明已結案，手機換回雲端的內容', async () => {
  await mode('restricted');
  await signIn(ME);
  remote.setQuiet(`cases/${MINE}`, encode(demo(MINE, '示範山', acl({ closedAtMs: Date.now() }))));
  const read = remote.read;
  remote.read = async () => { throw new Error('offline'); }; // 存檔前沒讀到最新版
  try {
    const r = await edit(MINE, { report: '我改的' });
    assert.equal(r.blocked, true);
    assert.match(r.reason, /已結案，這次修改沒有上傳/);
  } finally {
    remote.read = read;
  }
  assert.equal((await db.get('cases', MINE)).report, '原本的事由');
});

test('caps：沒切換時和以前一樣；切換後依身分', async () => {
  await signIn(ME);
  const c = await db.get('cases', MINE);
  assert.equal(cloud.caps(c).edit, true);
  assert.equal(cloud.caps(c).manage, false);
  await mode('restricted');
  assert.equal(cloud.caps(c).edit, true);
  assert.equal(cloud.caps({ ...c, closedAtMs: 1 }).edit, false);
  assert.equal(cloud.caps({ ...c, aclPeople: [] }).read, false);
  assert.equal(cloud.caps(demo('x', '只在手機')).edit, true);
});

test('setCaseAccess：只寫名單的欄位；有人剛改過就不覆蓋', async () => {
  actAs(BOSS);
  await mode('restricted');
  await signIn(BOSS);
  const base = await db.get('cases', MINE);
  calls.length = 0;
  await cloud.setCaseAccess(MINE, { leaders: ['p-lead'], recorders: [PID], people: ['p-new'] }, { names: { 'p-new': '王阿海' }, base });
  assert.deepEqual(calls.find((c) => c.path === `cases/${MINE}`).fields.sort(), ['aclLeaders', 'aclNames', 'aclPeople', 'aclRecorders', 'lastRev']);
  assert.deepEqual(server().aclPeople, ['p-lead', PID, 'p-new']);
  assert.deepEqual(server().aclNames, { 'p-lead': '林大山', [PID]: '陳小溪', 'p-new': '王阿海' });
  await assert.rejects(cloud.setCaseAccess(MINE, { leaders: [PID] }, { base }), /剛剛被別人改過/);
  await assert.rejects(cloud.setCaseAccess(MINE, { leaders: [] }), /帶隊官/);
  online(false);
  await assert.rejects(cloud.setCaseAccess(MINE, { leaders: [PID] }), /連上網路/);
});

test('結案、重新開案：同時改狀態與結案時間', async () => {
  actAs(BOSS);
  await mode('restricted');
  await signIn(BOSS);
  await cloud.closeCase(MINE);
  assert.equal(server().meta.status, '結案');
  assert.ok(Math.abs(server().closedAtMs - Date.now()) < 5000);
  await cloud.reopenCase(MINE);
  assert.equal(server().meta.status, '搜索中');
  assert.equal('closedAtMs' in server(), false);
  // 找到人但沒填座標的案件，重新開案不能變回搜索中
  remote.set(`cases/${MINE}`, { ...server(), found: { time: '2026-12-20', lat: null, lng: null } });
  await wait();
  await cloud.closeCase(MINE);
  await cloud.reopenCase(MINE);
  assert.equal(server().meta.status, '已尋獲');
  online(false);
  await assert.rejects(cloud.closeCase(MINE), /連上網路/);
});

test('練習資料與學員不受影響', async () => {
  remote.set(`members/${ME}`, { role: 'trainee', personId: PID });
  remote.set('trainingCases/practice', encode(demo('practice', '練習山')));
  await mode('restricted');
  await signIn(ME);
  assert.deepEqual(listening('trainingCases'), [[]]);
  assert.deepEqual(await ids(), ['practice']);
  assert.equal(cloud.caps(await db.get('cases', 'practice')).edit, true);
  const r = await cloud.saveAndUpload({ ...demo('practice2', '練習二') });
  assert.equal(r.uploaded, true, r.reason);
});

test('結案時，還在讓人報名的召集一起結束，不通知；草稿、已取消、沒有召集的不動', async () => {
  actAs(BOSS);
  await mode('restricted');
  await signIn(BOSS);
  const at = `notices/${MINE}`;
  for (const [status, want, rev] of [['open', 'ended', 4], ['cancelled', 'cancelled', 3], ['draft', 'draft', 3]]) {
    remote.set(at, { title: '示範山', status, rev: 3, approved: { field: 1, support: 0, drone: 0 } });
    await cloud.closeCase(MINE);
    assert.deepEqual([remote.get(at).status, remote.get(at).rev, remote.get(at).approved.field], [want, rev, 1]);
    assert.ok(server().closedAtMs);
    await cloud.reopenCase(MINE);
    assert.equal(remote.get(at).status, want, '重新開案不會重新開放報名');
  }
  assert.deepEqual(remote.ids('pushJobs'), []);
  remote.delete(at);
  await cloud.closeCase(MINE);
  assert.equal(remote.get(at), undefined);
});

test('結案時剛好有人審核報名：重讀召集再做，不會結案卻留著召集', async () => {
  actAs(BOSS);
  await mode('restricted');
  await signIn(BOSS);
  const at = `notices/${MINE}`;
  remote.set(at, { title: '示範山', status: 'open', rev: 3, approved: { field: 1, support: 0, drone: 0 } });
  const usual = { ...rules };
  let refused = false;
  rules.write = (path) => {
    if (refused || path !== at) return true;
    refused = true;
    return false;
  };
  rules.read = (ref) => {
    if (refused && ref.path === at && remote.get(at).rev === 3) remote.set(at, { ...remote.get(at), rev: 4 }); // 別人剛審核完
    return true;
  };
  await cloud.closeCase(MINE).finally(() => Object.assign(rules, usual));
  assert.deepEqual([remote.get(at).status, remote.get(at).rev], ['ended', 5]);
  assert.ok(server().closedAtMs);
});
