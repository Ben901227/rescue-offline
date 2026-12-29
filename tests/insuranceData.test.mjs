// 保險資料的讀寫、投保名單、離隊刪除：跑真正的 js/insurance.js，雲端是記憶體版。人物是虛構的，身分證字號是用公開公式算的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, rules } from './fixtures/fakeFirebase.mjs';
import './fixtures/peopleFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';
import { changedSince } from '../js/lib/insuredExport.js';

const cloud = await import('../js/cloud.js');
const ins = await import('../js/insurance.js');
cloud.start({ current: null, reload: async () => {} });

const ME = 'ming@example.com';
const BOSS = 'boss@example.com';
const VALUE = { idNo: 'a100000001', birthday: '1990-01-01', beneficiary: ' 虛構受益人 ', beneficiaryId: 'B200000004' };
const SECRET = /[ab]100000001|b200000004|1990-01-01|虛構受益人/i;
const onPhone = async () => JSON.stringify([await db.all('kv'), await db.all('logs')]);
const signIn = async (mail) => {
  cloud.auth.currentUser = mail ? { uid: `uid-${mail}`, email: mail, getIdToken: async () => 'T' } : null;
  await signInAs(mail);
  await settle();
};
// 錯誤的說明不能帶出內容
const fails = (why) => (e) => {
  assert.match(e.message, why);
  assert.doesNotMatch(`${e.message} ${e.stack} ${JSON.stringify(e)}`, SECRET);
  return true;
};

beforeEach(async () => {
  navigator.onLine = true;
  rules.write = null;
  resetRest();
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member', personId: 'p1' });
  remote.set(`members/${BOSS}`, { role: 'admin', personId: 'p9', insurer: true });
  remote.set('people/p1', { name: '王小明' });
  remote.set('peoplePrivate/p1', { email: ME, phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' }, expiry: '2099-01-01' });
  await signIn(ME);
});

test('第一次填：三份同一批，號碼整理過；本人只讀得到末四碼', async () => {
  assert.equal(await ins.getMyInsurance(), null);
  assert.equal(await ins.isInsured('p1'), false);
  await ins.saveInsurance('p1', VALUE, { consent: true });
  assert.equal(rest.commits.length, 1);
  assert.equal(remote.get('insurance/p1').idNo, 'A100000001');
  const mine = await ins.getMyInsurance();
  assert.ok(mine.consentAt);
  assert.deepEqual({ ...mine, consentAt: 0 }, { last4: '0001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryLast4: '0004', consentAt: 0, consentVersion: 2 });
  assert.equal(await ins.isInsured('p1'), true);
  assert.doesNotMatch(await onPhone(), SECRET);
});

test('沒有同意、資料不對、離線都不寫', async () => {
  await assert.rejects(ins.saveInsurance('p1', VALUE, { consent: false }), fails(/同意/));
  await assert.rejects(ins.saveInsurance('p1', { ...VALUE, idNo: 'A100000002' }, { consent: true }), fails(/身分證/));
  await assert.rejects(ins.saveInsurance('p1', { ...VALUE, beneficiaryId: 'A100000001' }, { consent: true }), fails(/本人/));
  navigator.onLine = false;
  await assert.rejects(ins.saveInsurance('p1', VALUE, { consent: true }), fails(/網路/));
  await assert.rejects(ins.getMyInsurance(), fails(/網路/));
  assert.equal(rest.commits.length, 0);
  assert.doesNotMatch(await onPhone(), SECRET);
});

test('名冊匯入的人只補受益人：自己的號碼和生日不用再打，雲端原本的不動', async () => {
  remote.set('insurance/p1', { idNo: 'A100000001', birthday: '1990-01-01' });
  remote.set('insuranceMine/p1', { last4: '0001', birthday: '1990-01-01' });
  await ins.saveInsurance('p1', { idNo: '', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: 'B200000004' }, { consent: true });
  assert.equal(remote.get('insurance/p1').idNo, 'A100000001');
  assert.equal(remote.get('insuranceMine/p1').last4, '0001');
  assert.equal(remote.get('insuranceStatus/p1').filled, true);
});

test('換受益人一定要重打號碼，不會名字和號碼對不起來', async () => {
  const mine = { last4: '0001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryLast4: '0004' };
  const keep = { idNo: '', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: '' };
  assert.deepEqual(ins.formErrors(keep, mine), {});
  assert.deepEqual(Object.keys(ins.formErrors({ ...keep, beneficiary: '另一位' }, mine)), ['beneficiaryId']);
  assert.match(ins.formErrors({ ...keep, beneficiary: '另一位' }, mine).beneficiaryId, /受益人的姓名改了/);
  assert.deepEqual(Object.keys(ins.formErrors({ ...keep, birthday: '' }, mine)), ['birthday']);
  assert.deepEqual(Object.keys(ins.formErrors({}, null)).sort(), ['beneficiary', 'beneficiaryId', 'birthday', 'idNo']);
});

test('結果不明時讀回來確認；沒存到就說不確定', async () => {
  rest.mode = 'lost';
  await ins.saveInsurance('p1', VALUE, { consent: true });
  remote.delete('insuranceMine/p1');
  rest.mode = 'dropped';
  await assert.rejects(ins.saveInsurance('p1', VALUE, { consent: true }), fails(/不確定/));
});

test('本人刪除：三份一起', async () => {
  await ins.saveInsurance('p1', VALUE, { consent: true });
  await ins.deleteMyInsurance();
  for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) assert.equal(remote.get(`${c}/p1`), undefined);
  assert.equal(rest.commits.length, 2);
});

const listed = async () => {
  await ins.saveInsurance('p1', VALUE, { consent: true });
  remote.set('cases/c1/signups/p1', { personId: 'p1', name: '王小明', status: 'approved', dates: ['2030-01-01', '2030-01-02'], approvedDates: ['2030-01-01'], signSeq: 2, kind: 'self' });
  remote.set('cases/c1/signups/p2', { personId: 'p2', name: '林小華', status: 'cancelled', dates: ['2030-01-01'], approvedDates: [], signSeq: 1, kind: 'self' });
  remote.set('cases/c1/signups/p3', { personId: 'p3', name: '陳阿山', status: 'pending', dates: ['2030-01-01'], approvedDates: [], signSeq: 1, kind: 'added' });
  remote.set('cases/c1/contacts/p1', { phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001' }, expiry: '2099-01-01' });
  remote.set('signatures/c1_p1_2', { at: '2029-12-01T00:00:00.000Z', dates: ['2030-01-01'], consentVersion: 1 });
  remote.set('signatureImages/c1_p1_2', { caseId: 'c1', image: 'data:image/png;base64,SIGNATURE' });
};

test('投保名單：八個欄位、出勤日期與簽名；取消的人不列；先留下查看紀錄', async () => {
  await listed();
  await signIn(BOSS);
  const rows = await ins.insuredList('c1');
  assert.deepEqual(rows.map((r) => r.name), ['王小明', '陳阿山']); // 核准的在前面
  const { at, ...log } = remote.get(`audit/${remote.ids('audit')[0]}`);
  assert.ok(at);
  assert.deepEqual(log, { by: BOSS, action: 'insurance.view', target: 'c1', detail: {} });
  const [r] = rows;
  assert.deepEqual([r.idNo, r.birthday, r.phone, r.emergency.name, r.emergency.phone, r.beneficiary, r.beneficiaryId], ['A100000001', '1990-01-01', '0900000000', '虛構親友', '0900000001', '虛構受益人', 'B200000004']);
  assert.deepEqual([r.dates, r.image, r.missing], [['2030-01-01'], 'data:image/png;base64,SIGNATURE', []]);
  assert.deepEqual(rows[1].missing, ['idNo', 'birthday', 'phone', 'emergencyName', 'emergencyPhone', 'beneficiary', 'beneficiaryId']);
  assert.equal(rows[1].image, null);
  assert.doesNotMatch(await onPhone(), new RegExp(`${SECRET.source}|SIGNATURE`, 'i'));
});

test('中途讀不到（例如剛被取消承辦人）：不顯示名單，不能看起來像沒填', async () => {
  await listed();
  await signIn(BOSS);
  rest.deny = (p) => p.startsWith('insurance/');
  await assert.rejects(ins.insuredList('c1'), fails(/權限/));
});

test('沒有留下查看紀錄就不給看；不是承辦人不能看', async () => {
  await listed();
  await assert.rejects(ins.insuredList('c1'), fails(/承辦人/));
  await signIn(BOSS);
  rules.write = (path) => !path.startsWith('audit/');
  rest.reads.length = 0;
  await assert.rejects(ins.insuredList('c1'), fails(/紀錄/));
  assert.deepEqual(rest.reads, []);
});

test('離隊：先解除帳號，再刪三份保險資料，留下紀錄；出勤與積分不動', async () => {
  await ins.saveInsurance('p1', VALUE, { consent: true });
  remote.set('points/x_p1', { personId: 'p1', points: 2 });
  await assert.rejects(ins.leaveTeam('p1'), fails(/管理員/));
  await signIn(BOSS);
  await ins.leaveTeam('p1');
  for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) assert.equal(remote.get(`${c}/p1`), undefined);
  assert.equal(remote.get('peoplePrivate/p1').email, undefined);
  assert.equal(remote.get(`members/${ME}`)?.personId, undefined);
  assert.ok(remote.get('points/x_p1'));
  assert.ok(remote.ids('audit').map((id) => remote.get(`audit/${id}`)).some((a) => a.action === 'person.leave' && a.target === 'p1'));
  await ins.leaveTeam('p1'); // 再按一次也不會失敗
});

test('投保名單不列後勤；報後勤、實際去了現場的要列，只列那幾天', async () => {
  await listed();
  const s = { name: '後勤甲', group: 'support', status: 'approved', dates: ['2030-01-01', '2030-01-02'], approvedDates: ['2030-01-01', '2030-01-02'], signSeq: 1, kind: 'self' };
  remote.set('cases/c1/signups/p4', { ...s, personId: 'p4' });
  remote.set('cases/c1/signups/p5', { ...s, personId: 'p5', name: '後勤乙' });
  remote.set('cases/c1/served/p5', { name: '後勤乙', actual: { '2030-01-01': 'support', '2030-01-02': 'field' } });
  await signIn(BOSS);
  const rows = await ins.insuredList('c1');
  assert.deepEqual(rows.map((r) => r.name).sort(), ['後勤乙', '王小明', '陳阿山'].sort());
  assert.deepEqual(rows.find((r) => r.name === '後勤乙').dates, ['2030-01-02']);
});

test('投保名單：實際到現場的日子在他沒報名的那一梯，列在他有報名的梯次', async () => {
  const n = (startDate, endDate, x = {}) => ({ title: '示範山', status: 'open', audience: ['all'], startDate, endDate, ...x });
  remote.set('notices/c1', n('2030-01-01', '2030-01-03'));
  remote.set('notices/c1.2', n('2030-01-04', '2030-01-06', { caseId: 'c1' }));
  const s = { name: '虛構後勤', group: 'support', status: 'approved', dates: ['2030-01-04'], approvedDates: ['2030-01-04'], signSeq: 1, kind: 'self' };
  remote.set('cases/c1/signups/p5.2', { ...s, personId: 'p5' });
  remote.set('cases/c1/served/p5', { name: s.name, actual: { '2030-01-03': 'field', '2030-01-04': 'support' } });
  await signIn(BOSS);
  const of = async (t) => (await ins.insuredList(t)).filter((r) => r.personId === 'p5').map((r) => r.dates);
  assert.deepEqual([await of('c1'), await of('c1.2')], [[], [['2030-01-03']]]);
  remote.set('cases/c1/signups/p5', { ...s, personId: 'p5', status: 'removed' }); // 兩梯都報過：只列在那一天所屬的梯次
  assert.deepEqual([await of('c1'), await of('c1.2')], [[['2030-01-03']], []]);
});

test('匯出：先留下紀錄（人數，沒有個資），內容和名單一致；讀得到上次匯出，之後有變動看得出來', async () => {
  await listed();
  remote.set('cases/c1/signups/p5', { personId: 'p5', name: '虛構後勤', group: 'support', status: 'approved', dates: ['2030-01-01'], approvedDates: ['2030-01-01'], signSeq: 1, kind: 'self' });
  remote.set('cases/c1/served/p5', { name: '虛構後勤', actual: { '2030-01-01': 'drone' } });
  await signIn(BOSS);
  assert.equal(await ins.lastExport('c1'), null);
  const rows = await ins.insuredList('c1');
  assert.deepEqual(rows.find((r) => r.personId === 'p5').groups, ['drone']);
  const file = await ins.exportInsured('c1', rows);
  const text = await file.text();
  for (const s of ['A100000001', 'B200000004', '0900000001', '王小明', '虛構後勤', '空拍', '2030-01-01']) assert.ok(text.includes(s), s);
  assert.ok(!text.includes('陳阿山')); // 還沒核准
  const last = await ins.lastExport('c1');
  assert.deepEqual([last.by, last.count], [BOSS, 2]);
  assert.equal(changedSince(last, await ins.insuredList('c1')), '');
  assert.equal(await ins.lastExport('c1.2'), null); // 每一梯分開
  const saved = remote.ids('audit').map((id) => remote.get(`audit/${id}`)).find((a) => a.action === 'insurance.export');
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(`${SECRET.source}|王小明|0900000|SIGNATURE`, 'i'));
  assert.doesNotMatch(await onPhone(), new RegExp(`${SECRET.source}|王小明|0900000|SIGNATURE`, 'i'));
  remote.set('cases/c1/signups/p3', { ...remote.get('cases/c1/signups/p3'), status: 'approved', approvedDates: ['2030-01-01'] });
  assert.match(changedSince(last, await ins.insuredList('c1')), /3 人.*多 1 人/);
});

test('不給檔案：紀錄寫不進去、離線、不是承辦人、沒有已核准的人', async () => {
  await listed();
  await signIn(BOSS);
  const rows = await ins.insuredList('c1');
  const before = remote.ids('audit').length;
  await assert.rejects(ins.exportInsured('c1', rows.filter((r) => r.status !== 'approved')), fails(/沒有已核准/));
  rules.write = (path) => !path.startsWith('audit/');
  await assert.rejects(ins.exportInsured('c1', rows), fails(/匯出紀錄.*沒有產生檔案/));
  rules.write = null;
  navigator.onLine = false;
  await assert.rejects(ins.exportInsured('c1', rows), fails(/離線/));
  navigator.onLine = true;
  await signIn(ME);
  await assert.rejects(ins.exportInsured('c1', rows), fails(/承辦人/));
  await assert.rejects(ins.lastExport('c1'), fails(/承辦人/));
  assert.equal(remote.ids('audit').length, before);
});

test('名單帶出要確認的日期：核准後加報的、核准以外的出勤；召集帶出已取消和演練', async () => {
  await listed(); // 王小明核准 1/1，另外報了 1/2
  remote.set('cases/c1/served/p1', { name: '王小明', actual: { '2030-01-01': 'field', '2030-01-02': 'drone' } });
  remote.set('notices/c1', { title: '示範山', status: 'cancelled', drill: true, audience: ['all'], startDate: '2030-01-01', endDate: '2030-01-03' });
  await signIn(BOSS);
  const r = (await ins.insuredList('c1'))[0];
  assert.deepEqual([r.dates, r.waiting, r.served], [['2030-01-01'], ['2030-01-02'], [['2030-01-01', 'field'], ['2030-01-02', 'drone']]]);
  const [c] = await ins.insuredCases();
  assert.deepEqual([c.status, c.drill], ['cancelled', true]);
});
