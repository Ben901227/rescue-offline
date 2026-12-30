import { test } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import { remote, rules, calls } from './fixtures/fakeFirebase.mjs';
import { db, kv } from './fixtures/memoryDb.mjs';
const { updateTrackMeta, resetTrackColor, state } = await import('../js/cloud.js');
state.user = { email: 'demo@example.test' };
state.role = 'member';
const t = { id: 'k', cloudId: 'k', caseId: 'demo', name: '原名', color: '#123456' };
const path = 'cases/demo/tracks/k';

test('名稱隊伍日期一次寫入，保留其他欄位，空白和被拒絕不覆蓋', async () => {
  remote.set(path, t);
  await db.put('tracks', t);
  assert.equal((await updateTrackMeta(t, { name: '  ' })).uploaded, false);
  assert.equal((await updateTrackMeta(t, { name: ' 新名 ', team: '甲', date: '2026-09-09' })).uploaded, true);
  assert.equal(calls.filter((c) => c.path === path).length, 1);
  assert.equal(remote.get(path).name, '新名');
  assert.equal((await db.get('tracks', 'k')).name, '新名');
  rules.write = () => false;
  try {
    assert.equal((await updateTrackMeta(t, { name: '第三名' })).uploaded, false);
    assert.equal((await db.get('tracks', 'k')).name, '新名');
  } finally { rules.write = null; }
  await updateTrackMeta(t, { name: '北線' });
  assert.equal(remote.get(path).date, '2026-09-09');
  assert.equal((await db.get('tracks', 'k')).date, '2026-09-09');
  await kv.set('carry:' + path, { data: t });
  assert.equal((await resetTrackColor(t)).uploaded, false);
  await kv.del('carry:' + path);
  await resetTrackColor(t);
  assert.equal(remote.get(path).color, undefined);
  assert.equal((await db.get('tracks', 'k')).color, undefined);
});

test('手機航跡只改本機', async () => {
  const local = { id: 1, caseId: 'demo', name: '南線' };
  await db.put('tracks', local);
  const n = calls.length;
  await updateTrackMeta(local, { name: '南線二' });
  assert.equal((await db.get('tracks', 1)).name, '南線二');
  assert.equal(calls.length, n);
});
