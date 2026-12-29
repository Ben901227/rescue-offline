// LINE 整理的紀錄存進案件：跑真正的 saveAndUpload，雲端與本機資料庫用記憶體版。內容全部虛構。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { calls, remote, signInAs } from './fixtures/fakeFirebase.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';
import { encode, decode } from '../js/lib/fsCodec.js';

const cloud = await import('../js/cloud.js');
const { saveDay, saveFields, canUseLine } = await import('../js/linechat.js');
cloud.start({ current: { id: 'demo-case' }, reload: async () => {} });

const ME = 'a@example.com';
const ID = 'demo-case';
const PATH = `cases/${ID}`;
const demo = { schemaVersion: 1, id: ID, meta: { name: '示範山' }, subject: {}, area: {}, log: [{ date: '11/06', personnel: '3 人', entries: ['出發'], meeting: '晚會' }], checklist: [], found: null, updatedAt: '2026-11-01T00:00:00.000Z' };
const server = () => decode(remote.get(PATH));
const sent = () => calls.filter((c) => c.path === PATH);

async function open(role) {
  remote.set(`members/${ME}`, { role });
  remote.set(PATH, encode(demo));
  await signInAs(ME);
  await settle();
  calls.length = 0;
}
const read = remote.read;
beforeEach(async () => {
  navigator.onLine = true;
  remote.read = read;
  await signInAs(null);
  await settle();
  remote.reset();
  resetDb();
});

test('新的一天加進每日紀錄，原本的不動', async () => {
  await open('staff');
  const r = await saveDay(ID, '2026-11-07', ['09:15 隊員 A：出發']);
  assert.equal(r.uploaded, true);
  assert.deepEqual(server().log, [demo.log[0], { date: '11/07', entries: ['09:15 隊員 A：出發'] }]);
});

test('隊友同時改了每日紀錄：兩邊都留下', async () => {
  await open('staff');
  const theirs = { ...demo, updatedAt: '2026-11-02T00:00:00.000Z', log: [{ ...demo.log[0], entries: ['出發', '隊友寫的'] }, { date: '11/07', entries: ['隊友的 11/07'] }] };
  remote.setQuiet(PATH, encode(theirs));
  const r = await saveDay(ID, '2026-11-07', ['新的']);
  assert.equal(r.uploaded, true);
  assert.deepEqual(server().log, [theirs.log[0], { date: '11/07', entries: ['隊友的 11/07', '新的'] }]);
});

test('離線或讀不到雲端：不存，免得連線後蓋掉隊友寫的', async () => {
  await open('staff');
  navigator.onLine = false;
  assert.match((await saveDay(ID, '2026-11-07', ['新的'])).reason, /網路/);
  navigator.onLine = true;
  remote.read = async () => { throw new Error('unavailable'); };
  assert.equal((await saveDay(ID, '2026-11-07', ['新的'])).blocked, true);
  assert.equal(sent().length, 0);
  assert.deepEqual((await db.get('cases', ID)).log, demo.log);
});

test('手機上有還沒上傳的每日紀錄、隊友也改了：先停下來，兩邊都不丟', async () => {
  await open('staff');
  const rec = await db.get('cases', ID);
  await db.put('cases', { ...rec, log: [{ ...rec.log[0], entries: ['出發', '只在手機'] }], _localEdit: true, _base: rec });
  remote.setQuiet(PATH, encode({ ...demo, updatedAt: '2026-11-02T00:00:00.000Z', log: [{ ...demo.log[0], entries: ['出發', '隊友寫的'] }] }));
  assert.equal((await saveDay(ID, '2026-11-07', ['新的'])).blocked, true);
  assert.deepEqual((await db.get('cases', ID)).log[0].entries, ['出發', '只在手機']);
  assert.deepEqual(server().log[0].entries, ['出發', '隊友寫的']);
});

test('隊員不能用，也不會送出任何東西', async () => {
  await open('member');
  assert.equal(canUseLine(await db.get('cases', ID)), false);
  const r = await saveDay(ID, '2026-11-07', ['新的']);
  assert.equal(r.blocked, true);
  assert.equal(sent().length, 0);
});

test('案件已經不在手機上：不會新增一個出來', async () => {
  await open('staff');
  assert.equal((await saveDay('gone', '2026-11-07', ['新的'])).blocked, true);
  assert.equal(calls.length, 0);
});

test('匯入欄位：只改選的；隊友同時改了同一欄會先問；離線或沒有權限不存', async () => {
  await open('staff');
  const base = await db.get('cases', ID);
  const age = { key: 'subject.age', path: 'subject.age', type: 'one', value: '62' };
  const day = { key: 'log:2026-11-07', path: 'log', type: 'log', date: '2026-11-07', value: '09:15 甲：出發' };
  assert.equal((await saveFields(ID, [age, day], base)).uploaded, true);
  assert.equal(server().subject.age, '62');
  assert.deepEqual(server().log, [demo.log[0], { date: '11/07', entries: ['09:15 甲：出發'] }]);
  assert.equal(server().meta.name, '示範山');

  const seen = await db.get('cases', ID);
  remote.set(PATH, encode({ ...server(), subject: { age: '63' } }));
  await settle();
  let asked = 0;
  await saveFields(ID, [{ ...age, value: '64' }], seen, { ask: async () => (asked++, 'theirs') });
  assert.equal(asked, 1);
  assert.equal(server().subject.age, '63');

  navigator.onLine = false;
  assert.equal((await saveFields(ID, [age], seen)).blocked, true);
  navigator.onLine = true;
  await open('member');
  assert.equal((await saveFields(ID, [age], seen)).blocked, true);
});
