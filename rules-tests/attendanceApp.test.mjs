// App 真正送出的核定與補貼（js/attendance.js）能不能通過規則：REST 請求轉到模擬器，用測試帳號的身分。
// 報名與積分由假的 SDK 讀，每次核定前從模擬器抄一份過去。人物、案件、金額都是假的
import { settle } from '../tests/fixtures/cloudEnv.mjs';
import { signInAs, remote } from '../tests/fixtures/fakeFirebase.mjs';
import '../tests/fixtures/peopleFirebase.mjs';
import { resetDb } from '../tests/fixtures/memoryDb.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { getDocs, collection } from 'firebase/firestore';
import { open, mail, day, approvedDocs, contactDoc, noticeOf, privOf, MEMBERS } from './calloutKit.mjs';

const PROJECT = 'demo-attendance-app';
const { FIREBASE } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const att = await import('../js/attendance.js');
cloud.start({ current: null, reload: async () => {} });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenOf = (n) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: n, user_id: n, email: mail(n), email_verified: true, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 4102444800, firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
const realFetch = globalThis.fetch;
const denied = [];
globalThis.fetch = async (url, o = {}) => {
  if (typeof url !== 'string' || !url.includes(`/projects/${FIREBASE.projectId}/`)) return realFetch(url, o);
  const swap = (s) => s.replaceAll(`projects/${FIREBASE.projectId}/`, `projects/${PROJECT}/`);
  const u = new URL(swap(url));
  const res = await realFetch(`http://127.0.0.1:8085${u.pathname}`, { ...o, cache: undefined, ...(o.body ? { body: swap(o.body) } : {}) });
  if (!res.ok && res.status !== 404) denied.push(`${o.method || 'GET'} ${u.pathname.split('/documents')[1]} ${res.status} ${(await res.clone().text()).slice(0, 400)}`);
  return res;
};

let t;
before(async () => { t = await open(PROJECT); });
after(() => t.env.cleanup());
const span = (n) => Array.from({ length: n }, (_, i) => day(i - n + 1));
const on = (group, days) => Object.fromEntries(days.map((d) => [d, group]));
beforeEach(async () => {
  await t.reset();
  resetDb();
  denied.length = 0;
});
const signIn = async (n) => {
  remote.set(`members/${mail(n)}`, { ...MEMBERS[n], validUntil: null });
  cloud.auth.currentUser = { uid: n, email: mail(n), getIdToken: async () => tokenOf(n) };
  await signInAs(mail(n));
  await settle();
};
const record = async (actual) => t.put({ 'cases/c1/signups/p4': { ...((await t.read('cases/c1/signups/p4')) || approvedDocs('p4')['cases/c1/signups/p4']), actual, actualBy: mail('recorder') } });
const finalize = async (opt) => {
  remote.set('cases/c1/signups/p4', await t.read('cases/c1/signups/p4'));
  for (const id of remote.ids('points')) remote.delete(`points/${id}`);
  await t.seed(async (db) => {
    for (const d of (await getDocs(collection(db, 'points'))).docs) {
      const { personId, date, category, voidedAt, voidReason } = d.data();
      remote.set(`points/${d.id}`, { personId, date, category, ...(voidedAt ? { voidedAt: 'x', voidReason } : {}) });
    }
  });
  const r = await att.finalizeAttendance('c1', ['p4'], opt);
  return r.reasons.p4 && `${r.reasons.p4}\n${denied.join('\n')}`;
};
const setup = (x = {}) => t.put({ ...approvedDocs('p4'), 'notices/c1': noticeOf('leader', { rev: 2, capDays: 30, approved: { field: 1, support: 0, drone: 0 }, ...x }) });
const pay = () => t.read('cases/c1/allowances/p4');

test('帶隊官核定 30 天，再改成 29 天、再改組別：每次都通過規則，log 完整', async () => {
  await setup();
  await signIn('leader');
  await record(on('field', span(30)));
  assert.equal(await finalize(), undefined);
  assert.deepEqual([(await pay()).days, (await pay()).amount], [30, 700 + 29 * 300]);
  assert.equal(await finalize(), undefined);
  assert.equal((await t.read('attendance/c1_p4')).rev, 1);
  await record(on('field', span(30).slice(1)));
  assert.equal(await finalize(), undefined);
  await record({ ...on('field', span(30).slice(2)), [day(-28)]: 'support' });
  assert.equal(await finalize(), undefined);
  const p = await pay();
  assert.deepEqual([p.rev, p.days, p.log.map((l) => l.days)], [3, 28, [30, 29]]);
});

test('幹部補回作廢過的日子；帶隊官不行', async () => {
  await setup();
  await signIn('leader');
  for (const n of [3, 2]) {
    await record(on('drone', span(3).slice(3 - n)));
    assert.equal(await finalize(), undefined);
  }
  await record(on('drone', span(3)));
  assert.match(await finalize(), /請幹部核定/);
  await signIn('staff');
  assert.equal(await finalize(), undefined);
  assert.ok(await t.read(`points/mission~c1~${day(-2)}~3_p4`));
});

test('幹部核定 30 天並同時補抄聯絡資料；效期改變後只重算補貼；沒有單價也能核定', async () => {
  await setup({ category: 'official' });
  await t.seed(async (db) => { const { deleteDoc, doc } = await import('firebase/firestore'); await deleteDoc(doc(db, 'cases/c1/contacts/p4')); await deleteDoc(doc(db, 'cases/c1/finance/rate')); });
  await signIn('staff');
  await record(on('field', span(30)));
  assert.equal(await finalize(), undefined);
  assert.equal(await pay(), undefined);
  assert.equal(await att.copyRate('c1'), 'copied');
  assert.equal(await finalize(), undefined);
  assert.equal((await pay()).days, 30);
  await t.put({ 'peoplePrivate/p4': { ...privOf('p4'), expiry: day(-1), validFrom: day(-10) } });
  assert.equal(await finalize(), undefined);
  const p = await pay();
  assert.deepEqual([p.days, p.rev, p.log.length], [10, 1, 1]);
  assert.equal((await t.read('cases/c1/contacts/p4')).validFrom, day(-10));
  await t.put({ 'peoplePrivate/p4': privOf('p4'), 'cases/c1/contacts/p4': contactDoc('p4') });
  await record(on('support', span(1)));
  assert.equal(await finalize(), undefined);
  assert.deepEqual([(await pay()).days, (await pay()).amount], [0, 0]);
});

test('一次補 30 天、補抄聯絡資料、寫補貼：不超過規則的讀取次數', async () => {
  await setup();
  await t.seed(async (db) => { const { deleteDoc, doc } = await import('firebase/firestore'); await deleteDoc(doc(db, 'cases/c1/contacts/p4')); });
  await signIn('staff');
  await record(on('field', span(30)));
  assert.equal(await finalize(), undefined);
  assert.equal((await pay()).days, 30);
});

test('單價：管理員設定，幹部抄到案件；帶隊官抄不了', async () => {
  await t.seed(async (db) => { const { deleteDoc, doc } = await import('firebase/firestore'); await deleteDoc(doc(db, 'cases/c1/finance/rate')); });
  await signIn('admin');
  await att.setAllowanceRate({ first: 300, next: 700 });
  await signIn('leader');
  await assert.rejects(att.copyRate('c1'), /請找幹部/);
  await signIn('staff');
  assert.equal(await att.copyRate('c1'), 'copied');
  assert.equal((await t.read('cases/c1/finance/rate')).first, 300);
});
