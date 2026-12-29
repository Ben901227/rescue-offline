// 核准、取消、移除、個別加入（js/callout.js）：跑真正的 cloud.js 與 insurance.js，雲端是記憶體版。人物與案件都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, rules, txn } from './fixtures/fakeFirebase.mjs';
import './fixtures/peopleFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const co = await import('../js/callout.js');
const { todayTW } = await import('../js/lib/roster.js');
cloud.start({ current: null, reload: async () => {} });

const LEAD = 'lead@example.com';
const STAFF = 'staff@example.com';
const ME = 'ming@example.com';
const day = (n) => todayTW(Date.now() + n * 86400000);
const D = [day(1), day(2), day(3)];
const IMG = 'data:image/png;base64,SIGNATURE';
const contact = { phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' } };
const insurance = { idNo: 'A100000001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: 'B200000004' };
const get = (p) => remote.get(p);
const notice = () => get('notices/c1');
const mine = (pid) => get(`cases/c1/signups/${pid}`);
const theCase = () => get('cases/c1');
const signup = (pid, x = {}) => remote.set(`cases/c1/signups/${pid}`, {
  personId: pid, name: `虛構${pid}`, group: 'field', dates: D, approvedDates: [], signedDates: D, status: 'pending', signSeq: 1, submitId: `s-${pid}`, kind: 'self', at: '2030-01-01', updatedAt: '2030-01-01', by: ME, ...x,
});
// 直接放進雲端的「已核准」
const approved = (pid, { worked, ...rest } = {}) => {
  const x = { ...rest, worked };
  signup(pid, { status: 'approved', approvedDates: rest.dates || D, ...rest });
  remote.set(`cases/c1/team/${pid}`, { name: `虛構${pid}`, trips: { c1: { group: x.group || 'field', dates: D } }, last: 'c1' });
  remote.set(`cases/c1/served/${pid}`, { name: `虛構${pid}`, actual: x.worked || {} });
  const c = theCase();
  remote.set('cases/c1', { ...c, aclPeople: [...new Set([...c.aclPeople, pid])], aclNames: { ...c.aclNames, [pid]: `虛構${pid}` } });
  remote.set('notices/c1', { ...notice(), approved: { ...notice().approved, field: notice().approved.field + 1 } });
};
const signIn = async (mail) => {
  cloud.auth.currentUser = mail ? { uid: mail, email: mail, getIdToken: async () => 'T' } : null;
  await signInAs(mail);
  await settle();
};
const jobs = () => remote.ids('pushJobs');

beforeEach(async () => {
  navigator.onLine = true;
  rules.write = null;
  txn.beforeCommit = null;
  resetRest();
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${LEAD}`, { role: 'member', personId: 'p1' });
  remote.set(`members/${STAFF}`, { role: 'staff', personId: 'p9' });
  remote.set(`members/${ME}`, { role: 'member', personId: 'p3' });
  for (const pid of ['p1', 'p3', 'p4', 'p5', 'p9']) {
    remote.set(`people/${pid}`, { name: `虛構${pid}` });
    remote.set(`peoplePrivate/${pid}`, { ...contact, start: '2025-01-01', expiry: day(300) });
    remote.set(`insuranceStatus/${pid}`, { filled: true });
  }
  remote.set('settings/access', { cases: 'restricted' });
  remote.set('cases/c1', { id: 'c1', meta: { name: '示範山' }, aclLeaders: ['p1'], aclRecorders: [], aclPeople: ['p1'], aclNames: { p1: '虛構p1' } });
  remote.set('notices/c1', { title: '示範山', startDate: D[0], endDate: D[2], status: 'open', drill: false, audience: ['all'], groups: { field: { need: 2, note: '' }, support: { need: 1, note: '' }, drone: { need: 0, note: '' } }, approved: { field: 0, support: 0, drone: 0 }, rev: 3 });
  await signIn(LEAD);
});

test('核准：報名、名單、案件權限、人數、修改歷史、通知一起寫', async () => {
  signup('p3');
  assert.deepEqual(await co.approveSignup('c1', 'p3', { group: 'support', dates: D.slice(0, 2) }), { over: false });
  const s = mine('p3');
  assert.deepEqual([s.status, s.group, s.dates, s.approvedDates, s.signedDates, s.by], ['approved', 'support', D.slice(0, 2), D.slice(0, 2), D, LEAD]);
  assert.deepEqual(get('cases/c1/team/p3'), { name: '虛構p3', trips: { c1: { group: 'support', dates: D.slice(0, 2) } }, last: 'c1' });
  assert.deepEqual((({ name, actual, by }) => [name, actual, by])(get('cases/c1/served/p3')), ['虛構p3', {}, LEAD]);
  assert.deepEqual([theCase().aclPeople, theCase().aclLeaders, theCase().aclNames.p3], [['p1', 'p3'], ['p1'], '虛構p3']);
  assert.deepEqual([notice().approved, notice().last, notice().rev], [{ field: 0, support: 1, drone: 0 }, 'p3', 4]);
  const h = get(`cases/c1/history/${theCase().lastRev}`);
  assert.deepEqual([h.kind, h.by], ['access', LEAD]);
  assert.match(theCase().lastRev, /^[A-Za-z0-9]{1,40}$/);
  assert.deepEqual(jobs(), ['result~c1~p3~1~4']);
  await co.approveSignup('c1', 'p3', { group: 'support', dates: D.slice(0, 2) }); // 再按一次不做事
  assert.equal(notice().rev, 4);
});

test('核准有任何一項失敗就全部不寫', async () => {
  signup('p3');
  rules.write = (path) => !path.includes('/history/');
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D }), /沒有權限/);
  assert.deepEqual([mine('p3').status, get('cases/c1/team/p3'), theCase().aclPeople, notice().rev, jobs()], ['pending', undefined, ['p1'], 3, []]);
});

test('兩支手機同時核准不同的人，人數是 2；超過名額會告知', async () => {
  signup('p3');
  signup('p4');
  signup('p5');
  await Promise.all(['p3', 'p4'].map((p) => co.approveSignup('c1', p, { group: 'field', dates: D })));
  assert.deepEqual([notice().approved.field, notice().rev, theCase().aclPeople.toSorted()], [2, 5, ['p1', 'p3', 'p4']]);
  assert.deepEqual(await co.approveSignup('c1', 'p5', { group: 'field', dates: D }), { over: true });
  assert.equal(notice().approved.field, 3);
});

test('換組：兩組的人數一減一加', async () => {
  approved('p3');
  await co.approveSignup('c1', 'p3', { group: 'support', dates: D });
  assert.deepEqual([notice().approved, get('cases/c1/team/p3').trips.c1.group], [{ field: 0, support: 1, drone: 0 }, 'support']);
});

test('核准後增加日期：原本的不受影響；可以核准或不同意新日期', async () => {
  approved('p3', { dates: D, approvedDates: D.slice(0, 1), signSeq: 2 });
  await co.declineDates('c1', 'p3');
  assert.deepEqual([mine('p3').dates, mine('p3').approvedDates, mine('p3').status, notice().approved.field, jobs()], [D.slice(0, 1), D.slice(0, 1), 'approved', 1, ['result~c1~p3~2~4']]);
  signup('p3', { status: 'approved', approvedDates: D.slice(0, 1), signSeq: 3 });
  await co.approveSignup('c1', 'p3', { group: 'field', dates: D });
  assert.deepEqual([mine('p3').approvedDates, get('cases/c1/team/p3').trips.c1.dates, notice().approved.field], [D, D, 1]);
});

test('不能核准的情況：保險資料不完整、日期不在報名裡、已取消', async () => {
  signup('p3');
  remote.set('insuranceStatus/p3', { filled: false });
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D }), /保險資料.*本人.*設定.*帶隊官不能代填/);
  remote.set('insuranceStatus/p3', { filled: true });
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: [day(9)] }), /日期/);
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: [] }), /日期/);
  signup('p3', { status: 'cancelled' });
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D }), /取消/);
  signup('p3');
  remote.set('cases/c1', { ...theCase(), closedAtMs: 1 });
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D }), /結案.*幹部/);
  assert.equal(notice().rev, 3);
});

test('移除：要填原因，移出名單與案件，通知本人', async () => {
  approved('p3');
  await assert.rejects(co.withdrawSignup('c1', 'p3', ' '), /原因/);
  await co.withdrawSignup('c1', 'p3', '調整人力');
  assert.deepEqual([mine('p3').status, mine('p3').cancelReason, get('cases/c1/team/p3'), theCase().aclPeople, theCase().aclNames, notice().approved.field], ['removed', '調整人力', undefined, ['p1'], { p1: '虛構p1' }, 0]);
  assert.deepEqual(jobs(), ['result~c1~p3~1~4']);
  await co.withdrawSignup('c1', 'p3', '再按一次');
  assert.equal(notice().rev, 4);
  signup('p4');
  await co.withdrawSignup('c1', 'p4', '這次不需要'); // 還沒核准的：人數不變
  assert.deepEqual([mine('p4').status, notice().approved.field], ['removed', 0]);
});

test('已有實際出勤的人被移除，保留名單、檢視權與出勤', async () => {
  approved('p3', { worked: { [D[0]]: 'field' } });
  await co.withdrawSignup('c1', 'p3', '提早下山');
  assert.deepEqual([mine('p3').status, get('cases/c1/served/p3').actual, theCase().aclPeople, !!get('cases/c1/team/p3'), notice().approved.field], ['removed', { [D[0]]: 'field' }, ['p1', 'p3'], true, 0]);
});

test('本人取消：移出案件、人數減一；第一天之後不能自己取消', async () => {
  approved('p3');
  await signIn(ME);
  await co.cancelMySignup('c1', '臨時有事');
  assert.deepEqual([mine('p3').status, theCase().aclPeople, notice().approved.field, jobs()], ['cancelled', ['p1'], 0, ['withdraw~c1~p3~1']]);
  approved('p3', { approvedDates: [day(0)] });
  await assert.rejects(co.cancelMySignup('c1', '臨時有事'), /帶隊官/);
  approved('p3');
  remote.set('cases/c1', { ...theCase(), closedAtMs: 1 });
  await assert.rejects(co.cancelMySignup('c1', '臨時有事'), /已結案，請找幹部/);
});

test('還沒核准就取消：不碰案件與人數（本人也讀不到案件）', async () => {
  signup('p3');
  await signIn(ME);
  rules.read = (r) => r.path !== 'cases/c1';
  try {
    await co.cancelMySignup('c1', '臨時有事');
  } finally {
    rules.read = null;
  }
  assert.deepEqual([mine('p3').status, notice().rev, jobs()], ['cancelled', 3, ['withdraw~c1~p3~1']]);
});

test('帶隊官核准自己、再取消自己，仍是帶隊官', async () => {
  signup('p1');
  await co.approveSignup('c1', 'p1', { group: 'field', dates: D });
  await co.cancelMySignup('c1', '改由別人出勤');
  assert.deepEqual([theCase().aclLeaders, theCase().aclPeople, get('cases/c1/team/p1'), notice().approved.field], [['p1'], ['p1'], undefined, 0]);
});

const guest = { personId: 'guest-abc', name: '虛構外部人員', group: 'field', dates: D, reason: '直升機公司', signature: IMG, contact, insurance };
test('加入隊員：報名與核准分兩步完成；不用寫原因，效期已過也一樣', async () => {
  assert.deepEqual(await co.addPerson('c1', { personId: 'p4', group: 'field', dates: D, reason: '支援', signature: IMG }), { status: 'approved', over: false });
  assert.deepEqual([mine('p4').kind, mine('p4').status, mine('p4').reason, theCase().aclPeople], ['added', 'approved', '支援', ['p1', 'p4']]);
  await co.addPerson('c1', { personId: 'p5', group: 'field', dates: D, signature: IMG });
  assert.deepEqual([mine('p5').status, 'reason' in mine('p5')], ['approved', false]);
  await co.withdrawSignup('c1', 'p5', '改組別');
  await signIn(STAFF);
  await co.addPerson('c1', { personId: 'p5', group: 'support', dates: D, signature: IMG });
  assert.equal(mine('p5').status, 'approved');
  assert.deepEqual(get('cases/c1/contacts/p5'), { ...contact, expiry: day(300) });
  remote.set('peoplePrivate/p3', { ...contact, expiry: day(-1) });
  await co.addPerson('c1', { personId: 'p3', group: 'field', dates: D, signature: IMG });
  assert.equal(mine('p3').status, 'approved');
  await assert.rejects(co.withdrawSignup('c1', 'p3', ' '), /原因/);
});

test('加入非搜救員：不進案件權限、沒有通知', async () => {
  await assert.rejects(co.addPerson('c1', { ...guest, reason: '' }), /原因/);
  await co.addPerson('c1', guest);
  assert.deepEqual([mine('guest-abc').status, mine('guest-abc').kind, get('cases/c1/team/guest-abc').name], ['approved', 'guest', '虛構外部人員']);
  assert.deepEqual([theCase().aclPeople, theCase().lastRev, jobs(), notice().approved.field], [['p1'], undefined, [], 1]);
  assert.equal(get('insurance/guest-abc').caseId, 'c1');
  await co.withdrawSignup('c1', 'guest-abc', '沒有前往');
  assert.deepEqual([mine('guest-abc').status, get('cases/c1/team/guest-abc'), notice().approved.field], ['removed', undefined, 0]);
});

test('保險資料：完全沒有可以當場填，只有一部分的只能本人補', async () => {
  assert.equal(await co.insuranceState('p4'), 'filled');
  remote.set('insuranceStatus/p4', { filled: false });
  assert.equal(await co.insuranceState('p4'), 'partial');
  await assert.rejects(co.addPerson('c1', { personId: 'p4', group: 'field', dates: D, reason: '支援', signature: IMG, insurance }), /帶隊官不能代填/);
  remote.delete('insuranceStatus/p4');
  assert.equal(await co.insuranceState('p4'), 'none');
  await co.addPerson('c1', { personId: 'p4', group: 'field', dates: D, reason: '支援', signature: IMG, insurance });
  assert.equal(mine('p4').status, 'approved');
});

test('加入後核准沒有成功：說明已在名單、還沒核准；離線加入時先存在手機', async () => {
  rules.write = (path) => !path.includes('/team/');
  const r = await co.addPerson('c1', { personId: 'p4', group: 'field', dates: D, reason: '支援', signature: IMG });
  assert.equal(r.status, 'pending');
  assert.match(r.error, /沒有權限/);
  assert.equal(mine('p4').status, 'pending');
  navigator.onLine = false;
  assert.deepEqual(await co.addPerson('c1', { personId: 'p5', group: 'field', dates: D, reason: '支援', signature: IMG }), { status: 'queued' });
});

test('改自己的電話：報名中的聯絡資料一起更新；報名中不能清空緊急聯絡人', async () => {
  signup('p3');
  remote.set('cases/c1/contacts/p3', { ...contact, expiry: day(300) });
  await signIn(ME);
  await co.saveContact({ ...contact, phone: '0900-000-002' });
  assert.equal(get('peoplePrivate/p3').phone, '0900000002');
  assert.deepEqual(get('cases/c1/contacts/p3'), { ...contact, phone: '0900000002', expiry: day(300) });
  await assert.rejects(co.saveContact({ phone: '0900000002', emergency: {} }), /緊急聯絡人/);
  signup('p3', { status: 'cancelled' });
  await co.saveContact({ phone: '0900000003', emergency: {} });
  assert.deepEqual([get('peoplePrivate/p3').phone, get('cases/c1/contacts/p3').phone], ['0900000003', '0900000002']);
});

test('召集名單看不到的案件（演練結束、效期過了），靠手機上的案件找到報名', async () => {
  remote.set('notices/c1', { ...notice(), audience: ['p8'] });
  signup('p3');
  await signIn(ME);
  await db.put('cases', { id: 'c1', aclPeople: ['p3'], _sync: { source: 'cloud' } });
  await co.saveContact({ ...contact, phone: '0900000004' });
  assert.equal(get('cases/c1/contacts/p3').phone, '0900000004');
});

test('幹部打開審核頁：帶隊官加入的隊員補上聯絡資料；其他人不補', async () => {
  signup('p4', { kind: 'added' });
  signup('p5', { kind: 'added', status: 'removed' });
  signup('guest-abc', { kind: 'guest' });
  const list = ['p4', 'p5', 'guest-abc'].map((id) => ({ id, ...mine(id) }));
  await co.fillContacts('c1', list, []);
  assert.equal(get('cases/c1/contacts/p4'), undefined); // 帶隊官不能抄
  await signIn(STAFF);
  await co.fillContacts('c1', list, []);
  assert.deepEqual(get('cases/c1/contacts/p4'), { ...contact, expiry: day(300) });
  assert.equal(get('cases/c1/contacts/p5'), undefined);
  assert.equal(rest.commits.length, 0);
});

test('審核時本人剛改過日期或組別：不能核准舊的內容，也不能默默丟掉新日期', async () => {
  signup('p3', { dates: D.slice(0, 1) });
  const seen = { dates: D.slice(0, 1), group: 'field' };
  signup('p3');
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D.slice(0, 1), seen }), /剛改過/);
  assert.deepEqual([mine('p3').status, mine('p3').dates], ['pending', D]);
  signup('p3', { group: 'support', dates: D.slice(0, 1) });
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D.slice(0, 1), seen }), /剛改過/);
  await co.approveSignup('c1', 'p3', { group: 'field', dates: D.slice(0, 1), seen: { dates: D.slice(0, 1), group: 'support' } });
  assert.equal(mine('p3').status, 'approved');
});

// 已核准的後勤，又申請換到現場
const swapping = (x = {}) => {
  approved('p3', { group: 'support', wantGroup: 'field', signSeq: 2, ...x });
  remote.set('notices/c1', { ...notice(), approved: { field: 0, support: 1, drone: 0 } });
};

test('後勤申請換到現場：核准後人數一減一加，申請清掉；日期一樣也要寫', async () => {
  swapping();
  await co.approveSignup('c1', 'p3', { group: 'field', dates: D, seen: mine('p3') });
  assert.deepEqual([mine('p3').group, 'wantGroup' in mine('p3'), notice().approved, get('cases/c1/team/p3').trips.c1.group], ['field', false, { field: 1, support: 0, drone: 0 }, 'field']);
});

test('後勤申請換到現場：選回後勤或按不同意，都維持後勤、人數不變，並通知本人', async () => {
  for (const act of [() => co.declineDates('c1', 'p3'), () => co.approveSignup('c1', 'p3', { group: 'support', dates: D })]) {
    swapping();
    const before = jobs().length;
    await act();
    assert.deepEqual([mine('p3').status, mine('p3').group, 'wantGroup' in mine('p3'), notice().approved, jobs().length - before], ['approved', 'support', false, { field: 0, support: 1, drone: 0 }, 1]);
    remote.set('notices/c1', { ...notice(), rev: 20 });
  }
});

test('審核時本人剛收回或改了換組申請，要先看過新的', async () => {
  swapping();
  await assert.rejects(co.approveSignup('c1', 'p3', { group: 'field', dates: D, seen: { ...mine('p3'), wantGroup: 'drone' } }), { code: 'clash' });
});
