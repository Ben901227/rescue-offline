// 出勤的雲端讀寫：跑真正的 js/attendance.js，雲端換成記憶體版。人物、案件都是虛構的，金額是假的（700／300）
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, calls, rules } from './fixtures/fakeFirebase.mjs';
import { net, resetNet } from './fixtures/peopleFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { db as local, resetDb } from './fixtures/memoryDb.mjs';

const { OWNER_EMAIL } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const att = await import('../js/attendance.js');
cloud.start({ current: null, reload: async () => {} });

const STAFF = 'staff@example.com';
const LEADER = 'leader@example.com';
const AT = '2026-12-01T00:00:00.123456Z'; // 雲端的時間比 Date 精細，照抄時不能少尾數
const [D1, D2, D3, D4, D5] = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05'];
const on = (group, ...days) => Object.fromEntries(days.map((d) => [d, group]));
const RATE = { first: 700, next: 300 };
const signup = (pid, x = {}) => remote.set(`cases/c1/signups/${pid}`, { personId: pid, name: `虛構${pid}`, group: 'field', dates: [D1], approvedDates: [D1], status: 'approved', kind: 'self', ...x });
// 實際出勤，一個人在一個案件一份
const served = (pid, actual, actualBy = 'recorder@example.com') => remote.set(`cases/c1/served/${pid}`, { name: `虛構${pid}`, actual, ...(actualBy ? { actualBy } : {}) });
const contact = (pid, x = {}) => remote.set(`cases/c1/contacts/${pid}`, { phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' }, expiry: '2029-01-01', ...x });
const priv = (pid, x = {}) => remote.set(`peoplePrivate/${pid}`, { email: '', phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' }, start: '2026-01-01', expiry: '2029-01-01', ...x });
const notice = (x = {}) => remote.set('notices/c1', { title: '示範山', category: 'mission', startDate: D1, endDate: D5, capDays: 3, drill: false, status: 'open', ...x });
const person = (pid, actual, x) => (signup(pid, x), served(pid, actual), contact(pid), priv(pid));
const attendance = (pid = 'p1') => remote.get(`attendance/c1_${pid}`);
const allowance = (pid = 'p1') => remote.get(`cases/c1/allowances/${pid}`);
const points = (pid = 'p1') => remote.ids('points').map((id) => ({ id, ...remote.get(`points/${id}`) })).filter((p) => p.personId === pid);
const live = (pid) => points(pid).filter((p) => !p.voidedAt);
const signIn = async (mail) => {
  cloud.auth.currentUser = { uid: mail, email: mail, getIdToken: async () => 't' };
  await signInAs(mail);
  await wait();
  calls.length = 0;
};
const ok = async (pids = ['p1'], o) => {
  const r = await att.finalizeAttendance('c1', pids, o);
  assert.deepEqual(r.failed, [], JSON.stringify(r.reasons));
  return r;
};

beforeEach(async () => {
  navigator.onLine = true;
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  resetRest();
  rules.read = null;
  rest.now = () => AT;
  remote.set(`members/${STAFF}`, { role: 'staff', personId: 'p-staff' });
  remote.set(`members/${LEADER}`, { role: 'member', personId: 'p9' });
  notice();
  remote.set('cases/c1/finance/rate', { ...RATE });
  person('p1', on('field', D1, D2, D3));
  await signIn(LEADER);
});

test('核定：出勤、每天的積分、補貼在同一批寫入', async () => {
  await ok();
  assert.equal(rest.commits.length, 1);
  assert.deepEqual(attendance(), { personId: 'p1', caseId: 'c1', title: '示範山', category: 'mission', actual: on('field', D1, D2, D3), days: 3, rev: 1, by: LEADER, at: AT });
  assert.deepEqual(live().map((p) => [p.id, p.points, p.by, p.changedAt]), [D1, D2, D3].map((d) => [`mission~c1~${d}~1_p1`, 2, LEADER, AT]));
  assert.deepEqual(allowance(), { days: 3, dates: [D1, D2, D3], paid: on('field', D1, D2, D3), amount: 1300, rev: 1, by: LEADER, at: AT, log: [] });
});

test('10 人裡 1 人失敗：其他 9 人照常，並列出失敗的人與原因', async () => {
  const pids = Array.from({ length: 10 }, (_, i) => `q${i}`);
  for (const p of pids) person(p, on('field', D1));
  rest.deny = (path) => path === 'attendance/c1_q4';
  const r = await att.finalizeAttendance('c1', pids);
  assert.deepEqual([r.done.length, r.failed], [9, ['q4']]);
  assert.match(r.reasons.q4, /沒有權限/);
  assert.equal(live('q4').length, 0);
  assert.equal(allowance('q4'), undefined);
  assert.equal(live('q5').length, 1);
});

test('同樣內容核定兩次：不再寫入，不會多出積分', async () => {
  await ok();
  await ok();
  await ok(['p1', 'p1']);
  assert.equal(rest.commits.length, 1);
  assert.equal(points().length, 3);
});

test('3 天改成 2 天：作廢 1 筆、金額重算、log 照抄改之前的內容', async () => {
  await ok();
  served('p1', on('field', D1, D2));
  await ok();
  assert.deepEqual([attendance().rev, attendance().days, live().length, points().length], [2, 2, 2, 3]);
  assert.equal(points().find((p) => p.voidedAt).date, D3);
  const a = allowance();
  assert.deepEqual([a.days, a.amount, a.rev], [2, 1000, 2]);
  assert.deepEqual(a.log, [{ days: 3, dates: [D1, D2, D3], amount: 1300, by: LEADER, at: AT }]);
  const sent = rest.commits[1].find((w) => w.update.name.endsWith('/allowances/p1'));
  assert.deepEqual(sent.update.fields.log.arrayValue.values[0].mapValue.fields.at, { timestampValue: AT });
});

test('5 天、上限 3 天：積分 10 分，補貼 3 天', async () => {
  served('p1', on('drone', D1, D2, D3, D4, D5));
  await ok();
  assert.equal(live().reduce((n, p) => n + p.points, 0), 10);
  assert.deepEqual([allowance().days, allowance().amount], [3, 1300]);
});

test('沒有單價：照樣核定出勤，不寫補貼；補上單價後再核定只補補貼，不加積分', async () => {
  remote.delete('cases/c1/finance/rate');
  await ok();
  assert.equal(allowance(), undefined);
  assert.equal(live().length, 3);
  remote.set('cases/c1/finance/rate', { ...RATE });
  await ok();
  assert.deepEqual([allowance().amount, allowance().rev, attendance().rev, points().length], [1300, 1, 1, 3]);
});

test('過期的人：有出勤和積分，補貼 0；跨過到期日的只算到當天', async () => {
  contact('p1', { expiry: '2025-01-01' });
  await ok();
  assert.deepEqual([attendance().days, live().length, allowance().days, allowance().amount], [3, 3, 0, 0]);
  person('p2', on('field', D1, D2, D3));
  contact('p2', { expiry: D2 });
  await ok(['p2']);
  assert.deepEqual(allowance('p2').dates, [D1, D2]);
});

test('演練、草稿、非搜救員、還沒記錄、有未來日期：都不能核定，什麼都不寫', async () => {
  const why = async (pid = 'p1') => (await att.finalizeAttendance('c1', [pid])).reasons[pid];
  notice({ drill: true });
  assert.match(await why(), /演練/);
  notice({ status: 'draft' });
  assert.match(await why(), /還沒發送/);
  notice();
  person('guest-1', on('field', D1), { kind: 'guest' });
  assert.match(await why('guest-1'), /非搜救員/);
  served('p1', {}, null);
  assert.match(await why(), /還沒記錄/);
  served('p1', on('field', D1, '2099-01-01'));
  assert.match(await why(), /還沒到/);
  assert.equal(rest.commits.length, 0);
});

test('畫面看到的出勤已經被別人改過：不核定', async () => {
  const r = await att.finalizeAttendance('c1', ['p1'], { seen: { p1: on('field', D1) } });
  assert.match(r.reasons.p1, /剛改過/);
  assert.equal(rest.commits.length, 0);
});

test('送出後沒收到回覆：重讀發現已經寫好就算成功，積分不重複', async () => {
  const real = globalThis.fetch;
  let lose = true;
  globalThis.fetch = async (url, o) => {
    const res = await real(url, o);
    if (o?.body && lose) {
      lose = false;
      throw new TypeError('Failed to fetch');
    }
    return res;
  };
  try {
    await ok();
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(rest.commits.length, 1);
  assert.deepEqual([points().length, attendance().rev], [3, 1]);
});

test('兩個人同時核定：後送的那個被擋下，重讀後不再加分', async () => {
  let other = true;
  rest.deny = (path) => {
    if (path !== 'attendance/c1_p1' || !other || !rest.commits.length) return false;
    other = false;
    // 另一位剛好先核定了
    remote.set('attendance/c1_p1', { personId: 'p1', caseId: 'c1', title: '示範山', category: 'mission', actual: on('field', D1, D2, D3), days: 3, rev: 1, by: STAFF, at: AT });
    for (const d of [D1, D2, D3]) remote.set(`points/mission~c1~${d}~1_p1`, { personId: 'p1', caseId: 'c1', activityId: `mission~c1~${d}~1`, date: d, category: 'mission', points: 2 });
    remote.set('cases/c1/allowances/p1', { days: 3, dates: [D1, D2, D3], paid: on('field', D1, D2, D3), amount: 1300, rev: 1, by: STAFF, at: AT, log: [] });
    return true;
  };
  await ok();
  assert.deepEqual([points().length, attendance().by, allowance().log.length], [3, STAFF, 0]);
});

test('幹部手動作廢的積分：重新核定不會加回來', async () => {
  await ok();
  const id = `mission~c1~${D1}~1_p1`;
  remote.set(`points/${id}`, { ...remote.get(`points/${id}`), voidedAt: AT, voidReason: '重複登記' });
  served('p1', on('field', D1, D2));
  await signIn(STAFF);
  await ok();
  assert.deepEqual(live().map((p) => p.date), [D2]);
});

test('拿掉的日子又補回來：帶隊官不能送出，要請幹部；幹部可以', async () => {
  await ok();
  served('p1', on('field', D1, D2));
  await ok();
  served('p1', on('field', D1, D2, D3));
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.match(r.reasons.p1, /請幹部核定/);
  assert.equal(rest.commits.length, 2);
  await signIn(STAFF);
  await ok();
  assert.deepEqual(live().map((p) => p.id), [`mission~c1~${D1}~1_p1`, `mission~c1~${D2}~1_p1`, `mission~c1~${D3}~3_p1`]);
});

test('沒有效期資料：帶隊官不能核定，不能當成 0 元；幹部核定時一起補上', async () => {
  remote.delete('cases/c1/contacts/p1');
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.match(r.reasons.p1, /效期資料/);
  assert.equal(rest.commits.length, 0);
  priv('p1', { expiry: D1, validFrom: '2026-01-01' });
  await signIn(STAFF);
  await ok();
  assert.deepEqual(remote.get('cases/c1/contacts/p1'), { phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' }, expiry: D1, validFrom: '2026-01-01' });
  assert.equal(allowance().amount, 700);
});

test('核定後效期改變：幹部重新核定會更新效期與補貼，積分與出勤次數不變', async () => {
  contact('p1', { expiry: D1, validFrom: '2026-01-01' });
  priv('p1', { expiry: D1, validFrom: '2026-01-01' });
  await ok();
  assert.equal(allowance().amount, 700);
  priv('p1');
  await signIn(STAFF);
  await ok();
  assert.deepEqual([allowance().amount, allowance().log.length, attendance().rev, points().length], [1300, 1, 1, 3]);
  assert.deepEqual([remote.get('cases/c1/contacts/p1').expiry, 'validFrom' in remote.get('cases/c1/contacts/p1')], ['2029-01-01', false]);
});

test('離線：什麼都不送，也不排隊', async () => {
  navigator.onLine = false;
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.match(r.reasons.p1, /離線/);
  assert.equal(rest.commits.length + calls.length, 0);
});

test('金額不進手機快取（不經過 SDK）、使用記錄與錯誤訊息', async () => {
  await signIn(OWNER_EMAIL);
  remote.set('settings/allowance', { ...RATE });
  remote.delete('cases/c1/finance/rate');
  await att.setAllowanceRate({ first: 700, next: 300 });
  await att.copyRate('c1');
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(calls.filter((c) => /finance|allowance/.test(c.path)), []);
  const logs = JSON.stringify(await local.all('logs'));
  assert.doesNotMatch(logs + JSON.stringify(r), /700|300|1300/);
  for (const id of remote.ids('audit')) assert.doesNotMatch(JSON.stringify(remote.get(`audit/${id}`).detail), /700|300/);
});

test('單價：只有管理員能設定，要是 0 以上的整數', async () => {
  await signIn(STAFF);
  await assert.rejects(att.setAllowanceRate({ first: 700, next: 300 }), /只有管理員/);
  await signIn(OWNER_EMAIL);
  for (const bad of [{ first: 1.5, next: 1 }, { first: -1, next: 1 }, { first: NaN, next: 1 }, { first: 1 }]) await assert.rejects(att.setAllowanceRate(bad), /整數/);
  assert.equal(await att.getAllowanceRate(), null);
  await att.setAllowanceRate({ first: 700, next: 300 });
  assert.deepEqual(await att.getAllowanceRate(), RATE);
});

test('複製單價：之後改單價，舊案件不變；還沒設定時不寫', async () => {
  await signIn(STAFF);
  remote.delete('cases/c1/finance/rate');
  assert.equal(await att.copyRate('c1'), 'none');
  remote.set('settings/allowance', { ...RATE });
  assert.equal(await att.copyRate('c1'), 'copied');
  remote.set('settings/allowance', { first: 300, next: 700 });
  assert.equal(await att.copyRate('c1'), 'exists');
  assert.equal(remote.get('cases/c1/finance/rate').first, 700);
});

test('實際出勤：只送改過的那幾天，別人同時改的其他天不會被蓋掉', async () => {
  const was = on('field', D1, D2);
  served('p1', { ...was, [D3]: 'drone' }); // 別人剛加了第三天
  assert.equal(await att.setActual('c1', 'p1', { [D1]: 'support' }, { was, recorded: true }), 'sent');
  const s = remote.get('cases/c1/served/p1');
  assert.deepEqual([s.actual, s.actualBy], [{ [D1]: 'support', [D3]: 'drone' }, LEADER]);
  assert.deepEqual(calls[0].fields, [`actual.${D1}`, `actual.${D2}`, 'actualBy', 'updatedAt']);
});

test('實際出勤：都沒到也要能記；沒有改就不寫；未來的日子和不對的組別不收', async () => {
  served('p1', {}, null);
  await att.setActual('c1', 'p1', {}, { was: {} });
  assert.equal(remote.get('cases/c1/served/p1').actualBy, LEADER);
  calls.length = 0;
  await att.setActual('c1', 'p1', {}, { was: {}, recorded: true });
  assert.equal(calls.length, 0);
  await assert.rejects(att.setActual('c1', 'p1', on('field', '2099-01-01')), /還沒到/);
  await assert.rejects(att.setActual('c1', 'p1', on('cook', D1)), /組別/);
});

test('畫面的一列：預估、已核定、改過、效期變了；沒有權限的人拿不到金額', () => {
  const s = { id: 'p1', name: '虛構', status: 'approved', plan: on('field', D1, D2), actual: {} };
  const base = { person: s, notice: { capDays: 3, category: 'mission' }, today: D1, money: { rate: RATE, contact: { expiry: '2029-01-01' } } };
  let r = att.rowOf(base);
  assert.deepEqual([r.state, r.recorded, r.actual, r.pay.amount], ['new', false, on('field', D1), 700]); // 先帶入核准而且已經到的日子
  const done = { person: { ...s, actual: on('field', D1, D2), actualBy: 'x' }, attendance: { actual: on('field', D2, D1), category: 'mission', rev: 1 }, today: D5 };
  const paid = { days: 2, dates: [D1, D2], paid: on('field', D1, D2), amount: 1000, rev: 1 };
  r = att.rowOf({ ...base, ...done, money: { ...base.money, allowance: paid } });
  assert.deepEqual([r.state, r.days, r.points, r.pay.amount], ['final', 2, 4, 1000]);
  assert.equal(att.rowOf({ ...base, ...done, person: { ...done.person, actual: on('field', D1) }, money: { ...base.money, allowance: paid } }).state, 'changed');
  assert.equal(att.rowOf({ ...base, ...done, money: { ...base.money, contact: { expiry: D1 }, allowance: paid } }).state, 'pay');
  assert.equal(att.rowOf({ ...base, ...done, money: { ...base.money, rate: null } }).pay, null);
  r = att.rowOf({ ...base, ...done, money: null });
  assert.deepEqual([r.state, 'pay' in r], ['final', false]);
  r = att.rowOf({ ...base, person: { ...s, id: 'guest-1', actual: on('field', D1), actualBy: 'x' } });
  assert.deepEqual([r.state, r.points, 'pay' in r], ['guest', 0, false]);
});

test('讀取：記錄人不讀單價、金額、聯絡資料；帶隊官讀得到', async () => {
  remote.set('members/rec@example.com', { role: 'member', personId: 'p8' });
  await signIn(LEADER);
  await ok();
  const c = { id: 'c1', aclLeaders: ['p9'], aclRecorders: ['p8'] };
  let r = await att.loadAttendance(c);
  assert.equal(r.rows[0].pay.amount, 1300);
  await signIn('rec@example.com');
  rest.reads.length = 0;
  r = await att.loadAttendance(c);
  assert.deepEqual([r.rows.length, r.rights.record, r.rights.lead, 'pay' in r.rows[0]], [1, true, false, false]);
  assert.deepEqual(rest.reads, []);
  assert.doesNotMatch(JSON.stringify(r), /1300|700|0900000000/);
});

test('出勤履歷：可以只看一個人，新的在前面，沒有金額', async () => {
  await ok();
  remote.set('attendance/c2_p1', { personId: 'p1', caseId: 'c2', title: '虛構溪', category: 'official', actual: on('support', D5), days: 1, rev: 1 });
  remote.set('attendance/c1_p2', { personId: 'p2', caseId: 'c1', title: '示範山', category: 'mission', actual: on('field', D1), days: 1, rev: 1 });
  remote.set('attendance/c3_p1', { personId: 'p1', caseId: 'c3', title: '更正成沒到', category: 'mission', actual: {}, days: 0, rev: 2 });
  const list = await att.listAttendance('p1');
  assert.deepEqual(list.map((a) => [a.title, a.days]), [['虛構溪', 1], ['示範山', 3]]);
  assert.equal((await att.listAttendance()).length, 3);
  assert.ok(net);
});

test('核定後改了類別：帶隊官要請幹部核定，說明寫出原因；幹部核定後每天仍只有一筆有效', async () => {
  await ok();
  notice({ category: 'official' });
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.deepEqual(r.failed, ['p1']);
  assert.match(r.reasons.p1, /改過類別.*請幹部核定/);
  assert.deepEqual([live().length, attendance().rev], [3, 1]);
  await signIn(STAFF);
  await ok();
  assert.deepEqual(live().map((p) => [p.date, p.category]), [D1, D2, D3].map((d) => [d, 'official']));
  assert.deepEqual([attendance().rev, allowance().rev], [2, 2]);
});

const CASE = { id: 'c1', aclLeaders: ['p9'], aclRecorders: [] };

test('幹部因為效期改了而把補貼更正成 0：帶隊官看到的也是 0，不會把舊金額核定回來', async () => {
  await ok();
  priv('p1', { expiry: '2026-10-01' });
  await signIn(STAFF);
  await ok();
  assert.equal(allowance().amount, 0);
  await signIn(LEADER);
  const [row] = (await att.loadAttendance(CASE)).rows;
  assert.deepEqual([row.state, row.pay.amount], ['final', 0]);
  await ok();
  assert.equal(allowance().amount, 0);
});

test('別人剛記過或改過同一天：不蓋掉，請他選；內容一樣就算送達', async () => {
  served('p1', on('field', D1)); // 打開畫面時還沒記錄，之後別人記了只到一天
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2, D3), { was: {}, recorded: false }), 'conflict');
  assert.deepEqual(remote.get('cases/c1/served/p1').actual, on('field', D1));
  assert.equal(await att.resolveServed('c1', 'p1', 'theirs'), 'sent');
  assert.equal(await att.setActual('c1', 'p1', on('support', D1), { was: on('drone', D1), recorded: true }), 'conflict');
  assert.deepEqual(remote.get('cases/c1/served/p1').actual, on('field', D1));
  assert.equal(await att.resolveServed('c1', 'p1', 'theirs'), 'sent');
  assert.equal(await att.setActual('c1', 'p1', on('field', D1), { was: {}, recorded: false }), 'sent');
});

test('讀不到召集和沒有召集要分開', async () => {
  rules.read = (r) => !r.path.startsWith('notices');
  assert.deepEqual((({ notice, unreadable }) => [notice, unreadable])(await att.loadAttendance(CASE)), [null, true]);
  rules.read = null;
  remote.delete('notices/c1');
  assert.deepEqual((({ notice, unreadable }) => [notice, unreadable])(await att.loadAttendance(CASE)), [null, false]);
});

test('幹部手動作廢過的日子，拿掉再加回來也不會恢復積分', async () => {
  await signIn(STAFF);
  await ok();
  const id = `points/mission~c1~${D1}~1_p1`;
  remote.set(id, { ...remote.get(id), voidedAt: AT, voidReason: '重複登記' });
  served('p1', on('field', D2, D3));
  await ok();
  served('p1', on('field', D1, D2, D3));
  await ok();
  assert.deepEqual(live().map((p) => p.date), [D2, D3]);
});

test('補貼暫時讀不到：出勤照樣能看、能記', async () => {
  rest.mode = 'busy';
  const r = await att.loadAttendance(CASE);
  assert.deepEqual([r.rows.length, r.money, r.moneyError, 'pay' in r.rows[0]], [1, false, true, false]);
});

test('記過之後，核准而且已經到的日子還沒記，要列出來', () => {
  const s = { id: 'p1', name: '虛構', status: 'approved', plan: on('field', D1, D2, D3), actual: on('field', D1), actualBy: 'x' };
  assert.deepEqual(att.rowOf({ person: s, notice: { category: 'mission' }, today: D2 }).missing, [D2]);
  assert.deepEqual(att.rowOf({ person: { ...s, actualBy: undefined, actual: {} }, notice: { category: 'mission' }, today: D2 }).missing, []);
});

test('補貼超過 30 天：整個人不核定，原因要寫清楚', async () => {
  const days = Array.from({ length: 31 }, (_, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
  notice({ capDays: 40 });
  served('p1', on('field', ...days));
  const r = await att.finalizeAttendance('c1', ['p1']);
  assert.match(r.reasons.p1, /超過 30 天/);
  assert.equal(points().length, 0);
});

test('兩梯都去：日子合在一起，第一天的補貼只算一次，天數上限整個案件一起算', async () => {
  notice({ capDays: 4 });
  remote.set('notices/c1.2', { caseId: 'c1', title: '示範山', category: 'mission', startDate: D4, endDate: D5, capDays: 1, drill: false, status: 'open' });
  signup('p1', { approvedDates: [D1, D2, D3] });
  remote.set('cases/c1/signups/p1.2', { personId: 'p1', name: '虛構p1', group: 'support', approvedDates: [D3, D4, D5], status: 'approved', kind: 'self' });
  const [row] = (await att.loadAttendance(CASE)).rows;
  assert.deepEqual(row.plan, { ...on('field', D1, D2, D3), ...on('support', D4, D5) }); // 同一天兩梯都有：留要投保的
  assert.deepEqual([row.id, row.missing], ['p1', [D4, D5]]);
  served('p1', on('field', D1, D2, D3, D4, D5));
  await ok();
  assert.deepEqual([allowance().days, allowance().amount, live().length], [4, 700 + 300 * 3, 5]);
});

test('離開所有梯次、有過出勤的人仍在名單，標示已離開', async () => {
  signup('p1', { status: 'removed' });
  const [row] = (await att.loadAttendance(CASE)).rows;
  assert.deepEqual([row.status, row.plan, row.missing, row.days], ['left', {}, [], 3]);
});
