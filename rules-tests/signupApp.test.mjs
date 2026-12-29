// App 真正送出的內容（js/insurance.js）能不能通過規則：REST 請求轉到模擬器，用測試帳號的身分。
// 人物與案件都是虛構的，身分證字號是用公開公式算的
import { settle } from '../tests/fixtures/cloudEnv.mjs';
import { signInAs, remote } from '../tests/fixtures/fakeFirebase.mjs';
import '../tests/fixtures/peopleFirebase.mjs';
import { resetDb } from '../tests/fixtures/memoryDb.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { open, mail, pidOf, nameOf, contactOf, privOf, approvedDocs, signupDoc, noticeOf, DATES, ID1, ID2, MEMBERS, laterNotice, contactDoc } from './calloutKit.mjs';

const PROJECT = 'demo-signup-app';
const { FIREBASE } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const ins = await import('../js/insurance.js');
cloud.start({ current: null, reload: async () => {} });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenOf = (n) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: n, user_id: n, email: mail(n), email_verified: true, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 4102444800, firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
const realFetch = globalThis.fetch;
const denied = [];
globalThis.fetch = async (url, o = {}) => {
  if (typeof url !== 'string' || !url.includes(`/projects/${FIREBASE.projectId}/`)) return realFetch(url, o); // 測試工具自己的連線
  const swap = (s) => s.replaceAll(`projects/${FIREBASE.projectId}/`, `projects/${PROJECT}/`);
  const u = new URL(swap(url));
  const res = await realFetch(`http://127.0.0.1:8085${u.pathname}`, { ...o, cache: undefined, ...(o.body ? { body: swap(o.body) } : {}) });
  if (!res.ok && res.status !== 404) denied.push(`${o.method || 'GET'} ${u.pathname.split('/documents')[1]} ${res.status} ${(await res.clone().text()).slice(0, 600)}`);
  return res;
};

let t;
before(async () => { t = await open(PROJECT); });
after(() => t.env.cleanup());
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
const IMG = 'data:image/png;base64,AAAA';
const form = (pid, x = {}) => ({ trip: 'c1', personId: pid, group: 'field', dates: DATES, signature: IMG, kind: 'self', ...x });
const send = async (x) => {
  try {
    return await ins.submitSignup(x);
  } catch (e) {
    throw new Error(`${e.message}\n${denied.join('\n')}`, { cause: e });
  }
};
const signupOf = (pid) => t.read(`cases/c1/signups/${pid}`);
const insurance = { idNo: ID1, birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: ID2 };

test('本人報名、加日期、減日期、取消後重新報名', async () => {
  await signIn('fresh');
  const pid = pidOf('fresh');
  assert.equal(await send(form(pid, { dates: DATES.slice(0, 1) })), 'sent');
  assert.equal(await send(form(pid)), 'sent');
  assert.equal((await signupOf(pid)).signSeq, 2);
  assert.equal(await send(form(pid, { dates: DATES.slice(1), signature: null })), 'sent');
  assert.equal((await signupOf(pid)).signSeq, 2);
  await t.put({ [`cases/c1/signups/${pid}`]: { ...(await signupOf(pid)), status: 'cancelled', cancelReason: '臨時有事' } });
  assert.equal(await send(form(pid)), 'sent');
  const s = await signupOf(pid);
  assert.deepEqual([s.status, s.signSeq, s.cancelReason], ['pending', 3, undefined]);
});

test('核准後加日期；有 validFrom 的也能報名', async () => {
  const pid = pidOf('fresh');
  await t.put(approvedDocs(pid, { dates: DATES.slice(0, 1) }));
  await signIn('fresh');
  assert.equal(await send(form(pid)), 'sent');
  assert.equal((await signupOf(pid)).status, 'approved');
  await t.put({ [`peoplePrivate/${pidOf('other')}`]: { ...privOf(pidOf('other')), validFrom: '2026-01-01' } });
  await signIn('other');
  assert.equal(await send(form(pidOf('other'))), 'sent');
});

test('帶隊官被移除後再加入隊員；過期的要原因', async () => {
  await signIn('leader');
  await t.put({ 'cases/c1/signups/p5': signupDoc('other', 'p5', { status: 'removed', cancelReason: '調整' }) });
  assert.equal(await send(form('p5', { kind: 'added' })), 'sent');
  assert.equal(await send(form('p6', { kind: 'added', reason: '效期已過，協助現場' })), 'sent');
  assert.equal((await signupOf('p6')).reason, '效期已過，協助現場');
});

test('帶隊官加入非搜救員，與替沒有資料的隊員代填', async () => {
  await signIn('leader');
  assert.equal(await send(form('guest-1', { kind: 'guest', name: '虛構志工', reason: '協助', contact: contactOf(), insurance })), 'sent');
  await t.seed(async (db) => {
    const { deleteDoc, doc } = await import('firebase/firestore');
    for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) await deleteDoc(doc(db, c, 'p5'));
  });
  assert.equal(await send(form('p5', { kind: 'added', insurance })), 'sent');
  assert.equal((await t.read('insurance/p5')).idNo, ID1);
});

test('召集結束後：本人不能報名，帶隊官還能補加', async () => {
  await t.put({ 'notices/c1': noticeOf('leader', { status: 'ended' }) });
  await signIn('fresh');
  await assert.rejects(ins.submitSignup(form('p4')), /不能報名/);
  await signIn('leader');
  assert.equal(await send(form('p4', { kind: 'added' })), 'sent');
  assert.equal((await signupOf('p4')).name, nameOf('p4'));
  await t.put({ 'cases/c1': { ...(await t.read('cases/c1')), closedAtMs: 1000 } });
  await assert.rejects(ins.submitSignup(form('p5', { kind: 'added' })), /已結案.*幹部/);
});

test('本人填保險資料、只補受益人、刪除', async () => {
  await signIn('fresh');
  await ins.saveInsurance('p4', { ...insurance, birthday: '1991-02-03' }, { consent: true });
  assert.equal((await t.read('insurance/p4')).birthday, '1991-02-03');
  await ins.saveInsurance('p4', { birthday: '1991-02-03', beneficiary: '另一位', beneficiaryId: ID2 }, { consent: true });
  assert.equal((await t.read('insurance/p4')).idNo, ID1);
  assert.equal((await ins.getMyInsurance()).beneficiary, '另一位');
  await assert.rejects(ins.saveInsurance('p5', insurance, { consent: true }));
  await ins.deleteMyInsurance();
  assert.equal(await ins.isInsured('p4'), false);
  await assert.rejects(ins.submitSignup(form('p4')), /先填保險資料/);
});

test('後勤：沒有保險資料也能報名、加日期；帶隊官加入非搜救員做後勤', async () => {
  await t.put({ 'insuranceStatus/p4': { filled: false, at: new Date() } });
  await signIn('fresh');
  const sup = (pid, x = {}) => form(pid, { group: 'support', signature: null, ...x });
  assert.equal(await send(sup('p4', { dates: DATES.slice(0, 1) })), 'sent');
  assert.equal(await send(sup('p4')), 'sent');
  assert.deepEqual([(await signupOf('p4')).signSeq, (await signupOf('p4')).signedDates], [2, []]);
  await signIn('leader');
  assert.equal(await send(sup('p5', { kind: 'added' })), 'sent');
  assert.equal(await send(sup('guest-1', { kind: 'guest', name: '虛構志工', reason: '協助', contact: contactOf() })), 'sent');
});

test('第二梯：另外報名、簽名、改日期；帶隊官加入隊員與非搜救員', async () => {
  const trip = 'c1.2';
  await t.put({ [`notices/${trip}`]: laterNotice('leader', trip), ...approvedDocs('p4') });
  await signIn('fresh');
  assert.equal(await send(form('p4', { trip, dates: DATES.slice(0, 1) })), 'sent');
  assert.equal(await send(form('p4', { trip })), 'sent');
  const s = await t.read('cases/c1/signups/p4.2');
  assert.deepEqual([s.personId, s.status, s.signSeq, (await signupOf('p4')).status], ['p4', 'pending', 2, 'approved']);
  assert.deepEqual((({ caseId, trip: x }) => [caseId, x])(await t.read('signatures/c1.2_p4_2')), ['c1', trip]);
  assert.equal((await t.read('pushJobs/signup~c1.2~p4~2')).trip, trip);
  assert.deepEqual(await t.read('cases/c1/contacts/p4'), { ...contactDoc('p4'), trip });
  await signIn('leader');
  assert.equal(await send(form('p5', { trip, kind: 'added' })), 'sent');
  assert.equal(await send(form('guest-1', { trip, kind: 'guest', name: '虛構志工', reason: '協助', contact: contactOf(), insurance })), 'sent');
  assert.equal((await t.read('insurance/guest-1')).trip, trip);
});

test('已核准的後勤：申請換到現場、收回、再申請', async () => {
  await t.put(approvedDocs('p4', { group: 'support' }));
  await t.put({ 'cases/c1/signups/p4': signupDoc('fresh', 'p4', { group: 'support', status: 'approved', approvedDates: DATES, signedDates: [] }) });
  await signIn('fresh');
  const go = async (x = {}) => send(form('p4', { prev: await signupOf('p4'), ...x }));
  assert.equal(await go(), 'sent');
  assert.deepEqual([(await signupOf('p4')).group, (await signupOf('p4')).wantGroup, (await signupOf('p4')).signSeq], ['support', 'field', 2]);
  assert.ok(await t.read('pushJobs/signup~c1~p4~2'));
  assert.equal(await go({ group: 'support', signature: null }), 'sent');
  assert.equal((await signupOf('p4')).wantGroup, undefined);
  assert.equal(await go(), 'sent');
  assert.deepEqual([(await signupOf('p4')).wantGroup, (await signupOf('p4')).signSeq], ['field', 3]);
});
