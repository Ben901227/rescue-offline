// App 真正送出的召集、核准、取消、加人（js/callout.js）能不能通過規則。Firestore SDK 連到模擬器，用測試帳號的身分。
// 人物與案件都是虛構的
import '../tests/fixtures/cloudEnv.mjs';
import { current } from './calloutFirebase.mjs';
import { resetDb } from '../tests/fixtures/memoryDb.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { open, mail, pidOf, nameOf, contactOf, contactDoc, signup, noticeOf, approvedDocs, signupDoc, ACL, DATES, ID1, ID2, MEMBERS } from './calloutKit.mjs';

const PROJECT = 'demo-callout-app';
const { FIREBASE } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const co = await import('../js/callout.js');

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenOf = (n) => `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: n, user_id: n, email: mail(n), email_verified: true, aud: PROJECT, iss: `https://securetoken.google.com/${PROJECT}`, iat: 1, exp: 4102444800, firebase: { sign_in_provider: 'custom', identities: {} } })}.`;
const realFetch = globalThis.fetch;
globalThis.fetch = (url, o = {}) => {
  if (typeof url !== 'string' || !url.includes(`/projects/${FIREBASE.projectId}/`)) return realFetch(url, o);
  const swap = (s) => s.replaceAll(`projects/${FIREBASE.projectId}/`, `projects/${PROJECT}/`);
  return realFetch(`http://127.0.0.1:8085${new URL(swap(url)).pathname}`, { ...o, cache: undefined, ...(o.body ? { body: swap(o.body) } : {}) });
};

let t;
const dbs = new Map();
before(async () => { t = await open(PROJECT); });
after(() => t.env.cleanup());
beforeEach(async () => {
  await t.reset();
  resetDb();
});
// 換人操作。同一個人一直用同一條連線
const be = (n) => {
  if (!dbs.has(n)) dbs.set(n, t.as(n));
  current.db = dbs.get(n);
  cloud.auth.currentUser = { uid: n, email: mail(n), getIdToken: async () => tokenOf(n) };
  Object.assign(cloud.state, { user: { email: mail(n), displayName: '' }, role: MEMBERS[n].role, personId: pidOf(n) || null, restricted: true });
};
const s = (pid) => t.read(`cases/c1/signups/${pid}`);
const notice = () => t.read('notices/c1');
const theCase = () => t.read('cases/c1');
const N = () => {
  const { status, approved, rev, updatedAt, by, ...n } = noticeOf('leader');
  return n;
};
const clearNotice = () => t.seed(async (db) => (await import('firebase/firestore')).deleteDoc((await import('firebase/firestore')).doc(db, 'notices/c1')));
const IMG = 'data:image/png;base64,AAAA';

test('帶隊官存草稿、發送、修改、結束、取消', async () => {
  await clearNotice();
  be('leader');
  await co.saveNotice('c1', { ...N(), meetPlace: '', capDays: null });
  await co.saveNotice('c1', N());
  await co.sendCallout('c1', { seen: N() });
  await co.sendCallout('c1');
  assert.deepEqual([(await notice()).status, (await t.read('pushJobs/call~c1')).type], ['open', 'call']);
  assert.deepEqual(await co.updateNotice('c1', { ...N(), area: '虛構溪谷' }), { notified: false });
  await co.endCallout('c1');
  await co.cancelCallout('c1', '已尋獲');
  assert.deepEqual([(await notice()).status, (await t.read('pushJobs/cancel~c1')).type], ['cancelled', 'cancel']);
});

test('演練只有幹部能發；沒有權限的人什麼都不能改', async () => {
  await clearNotice();
  be('leader');
  await assert.rejects(co.saveNotice('c1', { ...N(), drill: true, audience: ['p4'] }), /沒有權限/);
  be('staff');
  await co.saveNotice('c1', { ...N(), drill: true, audience: ['p4'] });
  await co.sendCallout('c1');
  be('fresh');
  await assert.rejects(co.endCallout('c1'), /沒有權限/);
});

test('核准、換組、改集合地點通知、核准與不同意新日期、移除', async () => {
  await t.run('fresh', signup('fresh'));
  be('leader');
  assert.deepEqual(await co.approveSignup('c1', 'p4', { group: 'field', dates: DATES.slice(0, 1) }), { over: false });
  assert.deepEqual([(await theCase()).aclPeople, (await notice()).approved.field, (await t.read('cases/c1/team/p4')).dates], [[...ACL.aclPeople, 'p4'], 1, DATES.slice(0, 1)]);
  assert.deepEqual(await co.updateNotice('c1', { ...N(), meetPlace: '虛構車站' }), { notified: true, rev: 3 });
  await co.approveSignup('c1', 'p4', { group: 'support', dates: DATES.slice(0, 1) });
  assert.deepEqual((await notice()).approved, { field: 0, support: 1, drone: 0 });
  await t.put({ 'cases/c1/signups/p4': { ...(await s('p4')), dates: DATES, signedDates: DATES } }); // 本人增加日期後的樣子
  await co.declineDates('c1', 'p4');
  assert.deepEqual((await s('p4')).dates, DATES.slice(0, 1));
  await t.put({ 'cases/c1/signups/p4': { ...(await s('p4')), dates: DATES, signedDates: DATES } });
  await co.approveSignup('c1', 'p4', { group: 'support', dates: DATES });
  await co.withdrawSignup('c1', 'p4', '調整人力');
  assert.deepEqual([(await s('p4')).status, (await theCase()).aclPeople, (await notice()).approved.support, await t.read('cases/c1/team/p4')], ['removed', ACL.aclPeople, 0, undefined]);
});

test('同時核准三個人：人數、名單都正確', async () => {
  for (const n of ['fresh', 'other', 'insurer']) await t.run(n, signup(n));
  be('leader');
  await Promise.all(['p4', 'p5', 'p-ins'].map((pid) => co.approveSignup('c1', pid, { group: 'field', dates: DATES })));
  assert.deepEqual([(await notice()).approved.field, (await notice()).rev, [...(await theCase()).aclPeople].sort()], [3, 4, [...ACL.aclPeople, 'p4', 'p5', 'p-ins'].sort()]);
});

test('本人取消：等待中、已核准；帶隊官核准自己再取消，仍是帶隊官', async () => {
  await t.run('fresh', signup('fresh'));
  be('fresh');
  await co.cancelMySignup('c1', '臨時有事');
  assert.equal((await s('p4')).status, 'cancelled');
  await t.put(approvedDocs('p5'));
  be('other');
  await co.cancelMySignup('c1', '臨時有事');
  assert.deepEqual([(await s('p5')).status, (await theCase()).aclPeople, (await notice()).approved.field], ['cancelled', ACL.aclPeople, 0]);
  await t.run('leader', signup('leader'));
  be('leader');
  await co.approveSignup('c1', 'p1', { group: 'field', dates: DATES });
  await co.cancelMySignup('c1', '改由別人出勤');
  assert.deepEqual([(await theCase()).aclLeaders, (await theCase()).aclPeople], [['p1'], ACL.aclPeople]);
});

test('有實際出勤的人被移除後保留名單與案件；結案後帶隊官不能移除', async () => {
  await t.put(approvedDocs('p4', { actual: { [DATES[0]]: 'field' } }));
  be('leader');
  await co.withdrawSignup('c1', 'p4', '提早下山');
  assert.deepEqual([(await s('p4')).status, (await theCase()).aclPeople.includes('p4'), !!(await t.read('cases/c1/team/p4'))], ['removed', true, true]);
  await t.put(approvedDocs('p5'));
  await t.put({ 'cases/c1': { ...(await theCase()), closedAtMs: Date.now() } });
  await assert.rejects(co.withdrawSignup('c1', 'p5', '沒有到'), /已結案，請找幹部/);
  be('staff');
  await co.withdrawSignup('c1', 'p5', '沒有到');
  assert.equal((await s('p5')).status, 'removed');
});

const insurance = { idNo: ID1, birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: ID2 };
test('加入隊員與非搜救員，再移除；保險資料沒有的當場填', async () => {
  be('leader');
  const add = (x) => co.addPerson('c1', { group: 'field', dates: DATES, reason: '支援', signature: IMG, ...x });
  assert.deepEqual(await add({ personId: 'p4' }), { status: 'approved', over: false });
  assert.deepEqual(await add({ personId: 'guest-abc', name: '虛構外部人員', contact: contactOf(), insurance }), { status: 'approved', over: false });
  await t.seed(async (db) => {
    const { deleteDoc, doc } = await import('firebase/firestore');
    for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) await deleteDoc(doc(db, c, 'p5'));
  });
  assert.equal(await co.insuranceState('p5'), 'none');
  assert.deepEqual(await add({ personId: 'p5', insurance }), { status: 'approved', over: true });
  await co.withdrawSignup('c1', 'guest-abc', '沒有前往');
  assert.deepEqual([(await s('guest-abc')).status, (await notice()).approved.field, (await theCase()).aclPeople.includes('guest-abc')], ['removed', 2, false]);
  be('staff'); // 過期的人：幹部填原因加入，並補上聯絡資料
  assert.equal((await add({ personId: 'p6', group: 'support' })).status, 'approved');
  await co.fillContacts('c1', [{ id: 'p4', ...(await s('p4')) }], []);
  assert.deepEqual(await t.read('cases/c1/contacts/p4'), contactDoc('p4'));
});

test('改自己的電話：報名的聯絡資料同一批更新', async () => {
  await t.run('fresh', signup('fresh'));
  be('fresh');
  await co.saveContact({ ...contactOf(), phone: '0911000222' });
  assert.deepEqual([(await t.read('peoplePrivate/p4')).phone, (await t.read('cases/c1/contacts/p4')).phone], ['0911000222', '0911000222']);
  be('lapsed'); // 過期的人讀不到召集清單，仍能改自己的
  await co.saveContact({ ...contactOf(), phone: '0911000333' });
  assert.equal((await t.read('peoplePrivate/p6')).phone, '0911000333');
});

test('各種身分的監聽都讀得到該看的', async () => {
  await t.put({ 'cases/c1/signups/p4': signupDoc('fresh', 'p4'), 'notices/c3': noticeOf('leader', { status: 'draft' }) });
  const once = (watch, ...a) => new Promise((done) => { const off = watch(...a, (v, e) => (done(e ? e.code : v), setTimeout(() => off(), 0))); });
  be('fresh');
  assert.deepEqual((await once(co.watchNotices)).map((n) => n.id), ['c1', 'c2']);
  assert.equal((await once(co.watchMySignup, 'c1', 'p4')).name, nameOf('p4'));
  be('other');
  assert.equal(await once(co.watchSignups, 'c1'), 'permission-denied');
  be('staff');
  assert.deepEqual((await once(co.watchNotices)).map((n) => n.id), ['c1', 'c2']);
  be('leader');
  assert.equal((await once(co.watchSignups, 'c1')).length, 1);
  assert.deepEqual(await once(co.watchContacts, 'c1'), []);
  assert.deepEqual(await once(co.watchTeam, 'c1'), []);
});

test('效期過了、或不在演練名單的人，仍能取消自己的報名', async () => {
  const doc6 = (x) => ({ ...signupDoc('lapsed', 'p6'), kind: 'added', reason: '支援', ...x });
  await t.put({ 'cases/c1/signups/p6': doc6({}) });
  be('lapsed');
  await co.cancelMySignup('c1', '臨時有事');
  assert.equal((await s('p6')).status, 'cancelled');
  const again = approvedDocs('p6');
  again['cases/c1/signups/p6'].signSeq = 2;
  await t.put(again);
  await co.cancelMySignup('c1', '臨時有事');
  assert.deepEqual([(await s('p6')).status, (await theCase()).aclPeople, (await notice()).approved.field], ['cancelled', ACL.aclPeople, 0]);
});

test('有出勤紀錄的人移除後，帶隊官仍能在參與的人收回檢視權', async () => {
  await t.put(approvedDocs('p4', { actual: { [DATES[0]]: 'field' } }));
  be('leader');
  await co.withdrawSignup('c1', 'p4', '提早下山');
  await cloud.setCaseAccess('c1', { leaders: ['p1'], recorders: ['p2'], people: ['p3'] }, { names: ACL.aclNames });
  assert.deepEqual((await theCase()).aclPeople, ACL.aclPeople);
});

test('管理員刪除案件：召集、報名與底下的資料都刪掉', async () => {
  await t.put(approvedDocs('p4'));
  be('admin');
  await cloud.deleteCase('c1', 'cases');
  for (const p of ['cases/c1', 'notices/c1', 'cases/c1/signups/p4', 'cases/c1/team/p4', 'cases/c1/contacts/p4', 'cases/c1/finance/rate']) assert.equal(await t.read(p), undefined, p);
});

test('案件刪除後用原本的編號還原：可以重新發送召集，以前簽過名的人也能再報名', async () => {
  const ins = await import('../js/insurance.js');
  const mine = { caseId: 'c1', personId: 'p4', group: 'field', dates: DATES, signature: IMG, kind: 'self' };
  const before = await theCase();
  await clearNotice();
  for (const round of [1, 2, 3]) {
    be('leader');
    await co.saveNotice('c1', N());
    await co.sendCallout('c1');
    be('fresh');
    assert.equal(await ins.submitSignup(mine), 'sent', `第 ${round} 次`);
    assert.deepEqual([(await s('p4')).status, (await s('p4')).signSeq], ['pending', round]);
    be('admin');
    await cloud.deleteCase('c1', 'cases');
    assert.equal(await t.read('pushJobs/call~c1'), undefined);
    await t.put({ 'cases/c1': before });
  }
});

test('後勤：不用保險資料與簽名就能加入並核准；直接換到現場會說明要重新加入', async () => {
  await t.put({ 'insuranceStatus/p5': { filled: false, at: new Date() } });
  be('leader');
  const r = await co.addPerson('c1', { personId: 'p5', group: 'support', dates: DATES });
  assert.equal(r.status, 'approved');
  const g = await co.addPerson('c1', { personId: co.newGuestId(), group: 'support', dates: DATES, name: '虛構志工', reason: '煮食', contact: contactOf() });
  assert.equal(g.status, 'approved');
  await assert.rejects(co.approveSignup('c1', 'p5', { group: 'field', dates: DATES }), /保險/);
  await t.put({ 'insuranceStatus/p5': { filled: true, at: new Date() } });
  await assert.rejects(co.approveSignup('c1', 'p5', { group: 'field', dates: DATES }), /簽名/);
});
