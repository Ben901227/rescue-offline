// 後端停擺時，管理員手動刪掉已結案案件的簽名圖檔。內容都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs } from './fixtures/fakeFirebase.mjs';
import './fixtures/peopleFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';

const { OWNER_EMAIL } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const { purgeSignatures } = await import('../js/signatureCleanup.js');
cloud.start({ current: null, reload: async () => {} });
const signIn = async (mail) => {
  cloud.auth.currentUser = { uid: `uid-${mail}`, email: mail, getIdToken: async () => 'T' };
  await signInAs(mail);
  await settle();
};

beforeEach(async () => {
  navigator.onLine = true;
  resetRest();
  await signInAs(null);
  remote.reset();
  resetDb();
  for (const [c, closedAtMs] of [['open1', null], ['done1', 1]]) {
    remote.set(`cases/${c}`, { id: c, meta: { name: c }, closedAtMs });
    remote.set(`cases/${c}/signups/p1`, { signSeq: 2 });
    for (const n of [1, 2]) {
      remote.set(`signatures/${c}_p1_${n}`, { caseId: c });
      if (n === 2) remote.set(`signatureImages/${c}_p1_${n}`, { caseId: c, image: 'data:image/png;base64,AAAA' });
    }
  }
  await signIn(OWNER_EMAIL);
});

test('只刪已結案案件的圖檔，同意紀錄留著；再按一次沒有東西可刪', async () => {
  assert.equal(await purgeSignatures(), 1);
  assert.deepEqual(remote.ids('signatureImages'), ['open1_p1_2']);
  assert.equal(remote.ids('signatures').length, 4);
  assert.equal(await purgeSignatures(), 0);
});

test('案件剛被重新開案：以伺服器現在的狀態為準，不刪', async () => {
  remote.set('cases/done1', { id: 'done1', meta: {}, closedAtMs: null });
  assert.equal(await purgeSignatures(), 0);
  assert.equal(remote.ids('signatureImages').length, 2);
});

test('不是管理員、離線：不刪並說明原因', async () => {
  navigator.onLine = false;
  await assert.rejects(purgeSignatures(), /網路/);
  navigator.onLine = true;
  remote.set('members/staff@example.com', { role: 'staff' });
  await signIn('staff@example.com');
  await assert.rejects(purgeSignatures(), /管理員/);
  assert.equal(rest.commits.length, 0);
});

test('案件已經刪除的圖檔也要刪', async () => {
  remote.set('signatureImages/gone1_p1_1', { caseId: 'gone1', image: 'data:image/png;base64,AAAA' });
  assert.equal(await purgeSignatures(), 2);
  assert.deepEqual(remote.ids('signatureImages'), ['open1_p1_2']);
});
