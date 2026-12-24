// Gmail 綁定的 App 端：跑真正的 js/bind.js 與 js/cloud.js，雲端換成記憶體版。人物都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, calls } from './fixtures/fakeFirebase.mjs';
import { net, resetNet, batches } from './fixtures/peopleFirebase.mjs';
import { check } from './fixtures/fakeMemberCheck.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';

const { OWNER_EMAIL, settingsFor, useProject } = await import('../js/config.js');
const { LEGACY_PROJECT } = await import('../js/lib/site.js');
const cloud = await import('../js/cloud.js');
const bind = await import('../js/bind.js');
const people = await import('../js/people.js');
cloud.start({ current: null, reload: async () => {} });

const A = 'a@example.com';
const ADMIN = 'admin@example.com';
const STAFF = 'staff@example.com';
const form = { name: '王小明', cohort: '6', phone: '0912-345-678', birthday: '1990-01-02' };
const URL_ = 'https://backend.example/exec';
let pokes = [];
globalThis.fetch = async (url, opt) => {
  pokes.push([url, opt]);
  throw new Error('連不上'); // 後端失敗不能影響使用者
};
const backend = (url) => {
  settingsFor('localhost').backend = url;
  useProject(LEGACY_PROJECT, false);
};
const signIn = async (mail) => {
  await signInAs(mail);
  await wait();
  calls.length = 0;
};
const audits = () => remote.ids('audit').map((id) => remote.get(`audit/${id}`));
const addPerson = (pid, name, priv = {}) => {
  remote.set(`people/${pid}`, { name, cohort: 6, note: '', points: 0, periodPoints: 0 });
  remote.set(`peoplePrivate/${pid}`, { email: '', phone: '0912345678', emergency: {}, base: { start: '2024-05-01', expiry: '2027-05-01' }, start: '2024-05-01', expiry: '2027-05-01', ...priv });
};
const request = (mail, x = {}) => remote.set(`bindRequests/${mail}`, { name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', status: 'manual', attempts: 5, at: '2026-12-01T00:00:00.000Z', ...x });

let stop = () => {};
beforeEach(async () => {
  stop();
  stop = () => {};
  navigator.onLine = true;
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  check.count = 0;
  pokes = [];
  backend('');
  remote.set(`members/${ADMIN}`, { role: 'admin' });
  remote.set(`members/${STAFF}`, { role: 'staff' });
  remote.set('settings/access', { cases: 'restricted' });
  addPerson('p1', '王小明', { bindFails: 5 });
  addPerson('p2', '林小華');
  await wait();
});

// ---------- 申請人 ----------
test('名單外的帳號：被擋下、清掉手機資料之後，還是能送出申請', async () => {
  await signIn(A);
  assert.equal(cloud.state.status, 'denied');
  await bind.submitBind(form);
  const { at, ...d } = remote.get(`bindRequests/${A}`);
  assert.ok(at);
  assert.deepEqual(d, { name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', status: 'pending' });
});

test('綁定成功後自動開始同步，不必重新登入', async () => {
  await signIn(A);
  const seen = [];
  stop = bind.watchBind((x) => seen.push(x.request?.status ?? x.request));
  await wait();
  assert.equal(seen.at(-1), null);
  await bind.submitBind(form);
  await wait();
  assert.equal(seen.at(-1), 'pending');
  remote.set(`members/${A}`, { role: 'member', personId: 'p1' });
  remote.set(`bindRequests/${A}`, { name: '王小明', cohort: 6, status: 'linked', personId: 'p1' });
  await wait();
  await wait();
  assert.equal(seen.at(-1), 'linked');
  assert.equal(cloud.state.role, 'member');
  assert.equal(cloud.state.status, 'synced');
});

test('沒有打開申請畫面也會自動開始同步', async () => {
  request(A, { status: 'pending' });
  await signIn(A);
  await wait();
  remote.set(`members/${A}`, { role: 'member', personId: 'p1' });
  remote.set(`bindRequests/${A}`, { status: 'linked', personId: 'p1' });
  await wait();
  await wait();
  assert.equal(cloud.state.status, 'synced');
});

test('綁定過但已被移出名單：只重新確認一次，不會一直重連', async () => {
  request(A, { status: 'linked' });
  await signIn(A);
  for (let i = 0; i < 4; i++) await wait();
  assert.equal(cloud.state.status, 'denied');
  assert.ok(check.count <= 2, String(check.count));
});

test('資料不符可以重送，錯誤次數不能洗掉；其他狀態不能再送', async () => {
  request(A, { status: 'mismatch', attempts: 2 });
  await signIn(A);
  await bind.submitBind({ ...form, cohort: 5 });
  assert.equal(remote.get(`bindRequests/${A}`).attempts, 2);
  assert.equal(remote.get(`bindRequests/${A}`).cohort, 5);
  for (const status of ['pending', 'manual', 'linked', 'rejected']) {
    request(A, { status });
    calls.length = 0;
    await assert.rejects(bind.submitBind(form), /不能|已經/, status);
    assert.equal(calls.length, 0);
  }
});

test('欄位不對、離線、被拒絕：說明原因，不當成功', async () => {
  await signIn(A);
  await assert.rejects(bind.submitBind({ ...form, phone: '123' }), /手機/);
  navigator.onLine = false;
  await assert.rejects(bind.submitBind(form), /離線/);
  navigator.onLine = true;
  assert.equal(remote.get(`bindRequests/${A}`), undefined);
});

// ---------- 呼叫後端 ----------
test('pokeBackend：沒設定網址就不呼叫；送出申請、登記與作廢積分後呼叫，失敗不影響', async () => {
  await signIn(A);
  await bind.submitBind(form);
  assert.equal(pokes.length, 0);
  backend(URL_);
  remote.delete(`bindRequests/${A}`);
  await bind.submitBind(form);
  assert.deepEqual(pokes, [[URL_, { method: 'POST', mode: 'no-cors', keepalive: true }]]); // 不帶任何內容
  await signIn(STAFF);
  await people.addActivity({ id: 'x1', name: '複訓', date: '2026-10-10', category: 'retrain', days: 1 }, ['p1']);
  assert.equal(pokes.length, 2);
  await people.voidPoint('x1_p1', '登記錯誤');
  assert.equal(pokes.length, 3);
  net.deny = true;
  await assert.rejects(people.addActivity({ id: 'x2', name: '複訓', date: '2026-10-10', category: 'retrain', days: 1 }, ['p1']));
  assert.equal(pokes.length, 3); // 沒寫進去就不用叫
});

// ---------- 管理員 ----------
test('核准新帳號：名單、人員檔、申請、紀錄同一批', async () => {
  request(A);
  await signIn(ADMIN);
  batches.length = 0;
  await bind.approveBind(A, 'p1');
  assert.deepEqual(batches, [4]);
  const m = remote.get(`members/${A}`);
  assert.deepEqual([m.role, m.name, m.personId, m.via, m.addedBy], ['member', '王小明', 'p1', 'bind', ADMIN]);
  assert.equal(new Date(m.validUntil).toISOString(), '2027-05-01T16:00:00.000Z');
  const priv = remote.get('peoplePrivate/p1');
  assert.equal(priv.email, A);
  assert.equal('bindFails' in priv, false);
  assert.equal(priv.phone, '0912345678');
  const r = remote.get(`bindRequests/${A}`);
  assert.deepEqual([r.status, r.personId, 'phone' in r, 'birthday' in r], ['linked', 'p1', false, false]);
  const [log] = audits();
  assert.deepEqual([log.by, log.action, log.target, log.detail], [ADMIN, 'bind.approve', A, { personId: 'p1' }]);
});

test('核准既有成員：身分與其他欄位不變；批次加入的標記要清掉', async () => {
  request(STAFF);
  remote.set(`members/${STAFF}`, { role: 'staff', name: '小明', insurer: true, via: 'batch' });
  await signIn(ADMIN);
  await bind.approveBind(STAFF, 'p1');
  const m = remote.get(`members/${STAFF}`);
  assert.deepEqual([m.role, m.name, m.insurer, m.personId, 'via' in m], ['staff', '小明', true, 'p1', false]);
});

test('核准前確認沒有綁別人，有問題就什麼都不寫', async () => {
  request(A);
  await signIn(ADMIN);
  const refuse = async (re, mail = A) => {
    calls.length = 0;
    await assert.rejects(bind.approveBind(mail, 'p1'), re);
    assert.equal(calls.length, 0);
  };
  remote.set('members/b@example.com', { role: 'member', personId: 'p1' });
  await refuse(/b@example.com/);
  remote.delete('members/b@example.com');
  addPerson('p1', '王小明', { email: 'c@example.com' });
  await refuse(/c@example.com/);
  addPerson('p1', '王小明');
  remote.set(`members/${A}`, { role: 'member', personId: 'p2' });
  await refuse(/別人/);
  remote.set(`members/${A}`, { role: 'trainee' });
  await refuse(/學員/);
  remote.delete(`members/${A}`);
  request(OWNER_EMAIL);
  await refuse(/第一位管理員/, OWNER_EMAIL);
  remote.delete(`bindRequests/${A}`);
  await refuse(/找不到/);
});

test('案件還沒改成只有參與的人看得到：新帳號要先確認才核准，既有成員不用', async () => {
  remote.set('settings/access', { cases: 'open' });
  request(A);
  request(STAFF);
  await signIn(ADMIN);
  await assert.rejects(bind.approveBind(A, 'p1'), (e) => e.code === 'open' && /全部案件/.test(e.message));
  assert.equal(remote.get(`members/${A}`), undefined);
  await bind.approveBind(STAFF, 'p2');
  await bind.approveBind(A, 'p1', { openOk: true });
  assert.equal(remote.get(`members/${A}`).personId, 'p1');
});

test('拒絕：刪掉手機與生日、留紀錄；已綁定的不能用拒絕', async () => {
  request(A);
  await signIn(ADMIN);
  await bind.rejectBind(A);
  const r = remote.get(`bindRequests/${A}`);
  assert.deepEqual([r.status, 'phone' in r, 'birthday' in r], ['rejected', false, false]);
  assert.deepEqual(audits().map((x) => x.action), ['bind.reject']);
  request(A, { status: 'linked' });
  await assert.rejects(bind.rejectBind(A), /解除/);
  // 申請還在等，但帳號已經綁定（例如匯入時綁的）
  request(STAFF, { status: 'pending' });
  remote.set(`members/${STAFF}`, { role: 'staff', personId: 'p2' });
  await assert.rejects(bind.rejectBind(STAFF), /解除/);
  assert.equal(remote.get(`bindRequests/${STAFF}`).status, 'pending');
});

test('解除：因為綁定才加進名單的隊員一起移出；其他人留在名單，只清掉綁定', async () => {
  request(A, { status: 'linked' });
  remote.set(`members/${A}`, { role: 'member', personId: 'p1', validUntil: 'x', via: 'bind' });
  addPerson('p1', '王小明', { email: A });
  remote.set(`members/${STAFF}`, { role: 'staff', personId: 'p2', validUntil: 'x', via: 'bind' });
  addPerson('p2', '林小華', { email: STAFF });
  await signIn(ADMIN);
  await bind.unlink(A);
  assert.equal(remote.get(`members/${A}`), undefined);
  assert.equal(remote.get('peoplePrivate/p1').email ?? '', '');
  assert.equal(remote.get('peoplePrivate/p1').phone, '0912345678');
  assert.equal(remote.get(`bindRequests/${A}`).status, 'rejected'); // 不能自己再申請
  await bind.unlink(STAFF);
  assert.deepEqual(remote.get(`members/${STAFF}`), { role: 'staff', via: 'bind' });
  // 匯入時就綁好、沒有申請紀錄的，也要留記號，不然四項填對就自動綁回來
  const mark = remote.get(`bindRequests/${STAFF}`);
  assert.deepEqual([mark.status, Object.keys(mark).sort()], ['rejected', ['at', 'status']]);
  assert.deepEqual(audits().map((x) => [x.action, x.target, x.detail]).sort(), [['bind.unlink', A, { personId: 'p1', removed: true }], ['bind.unlink', STAFF, { personId: 'p2', removed: false }]].sort());
});

const removal = async (mail, member, priv) => {
  if (member) remote.set(`members/${mail}`, member);
  if (priv) addPerson('p1', '王小明', priv);
  await signIn(ADMIN);
  batches.length = 0;
  return bind.removeAccount(mail);
};
test('移出名單：名單、記號、紀錄同一批；申請裡的個資一起刪', async () => {
  request(A, { status: 'pending' });
  assert.equal(await removal(A, { role: 'member', name: '外人甲', personId: 'p1' }, { email: A }), 'ok');
  assert.equal(batches.length, 1);
  assert.equal(remote.get(`members/${A}`), undefined);
  const r = remote.get(`bindRequests/${A}`);
  assert.deepEqual([r.status, 'phone' in r, 'birthday' in r], ['rejected', false, false]);
  assert.equal(remote.get('peoplePrivate/p1').email, A); // 還記著 Gmail，換帳號會被當成已綁定別的
  assert.equal('bindHold' in remote.get('peoplePrivate/p1'), false);
  const [log] = audits();
  assert.deepEqual([log.by, log.action, log.target, log.detail], [ADMIN, 'member.remove', A, { role: 'member' }]);
});

test('移出從沒綁定過的人：在名冊上同名的那一位做記號，換 Gmail 也不會自動加回來；核准後取消', async () => {
  assert.equal(await removal(A, { role: 'member', name: '王小明（六期）' }), 'ok');
  assert.equal(remote.get('peoplePrivate/p1').bindHold, true);
  assert.equal(remote.get(`bindRequests/${A}`).status, 'rejected');
  request('new@example.com');
  await bind.approveBind('new@example.com', 'p1');
  assert.equal('bindHold' in remote.get('peoplePrivate/p1'), false);
});

test('移出時名冊上找不到或有同名的人：照樣移出，並說明沒擋住', async () => {
  assert.equal(await removal(A, { role: 'member', name: '沒這個人' }), 'unsure');
  assert.equal(await removal(A, { role: 'member' }), 'unsure');
  addPerson('p3', '王小明');
  assert.equal(await removal(A, { role: 'member', name: '王小明' }), 'unsure');
  assert.equal(remote.get(`members/${A}`), undefined);
  for (const p of ['p1', 'p3']) assert.equal('bindHold' in remote.get(`peoplePrivate/${p}`), false);
});

test('移出學員：不留記號，之後正式入隊可以用同一個帳號申請', async () => {
  assert.equal(await removal('t@example.com', { role: 'trainee', name: '王小明' }), 'ok');
  assert.equal(remote.get('bindRequests/t@example.com'), undefined);
  assert.equal('bindHold' in remote.get('peoplePrivate/p1'), false);
  assert.equal(audits()[0].action, 'member.remove');
});

test('讀雲端一直沒有回應：不會一直停在送出中', async (t) => {
  await signIn(A);
  net.silent = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = bind.submitBind(form);
  const seen = assert.rejects(p, (e) => /分頁/.test(e.message) && e.code === 'unsent'); // 還沒寫入，不能當成可能送出了
  t.mock.timers.tick(20000);
  await seen;
  t.mock.timers.reset();
});

test('還沒送到雲端的內容不算已經送出', async () => {
  await signIn(A);
  let got;
  stop = bind.watchBind((x) => (got = x.request));
  await wait();
  assert.equal(got, null);
  net.unsent = true;
  request(A, { status: 'pending' });
  await wait();
  assert.equal(got, null);
  net.unsent = false;
  request(A, { status: 'pending' });
  await wait();
  assert.equal(got.status, 'pending');
});

test('監看申請中斷：重新連線後會接著看，畫面上的內容不會先消失', async () => {
  request(A, { status: 'mismatch', attempts: 1 });
  await signIn(A);
  const seen = [];
  stop = bind.watchBind((x) => seen.push(x.request?.status));
  await wait();
  net.breakWatch('bindRequests');
  assert.equal(seen.at(-1), 'mismatch');
  globalThis.window.dispatchEvent(new Event('online'));
  await wait();
  request(A, { status: 'manual' });
  await wait();
  assert.equal(seen.at(-1), 'manual');
  assert.ok(!seen.slice(1).includes(undefined));
});

test('loadBinds：附上原因、可能的人和後端狀態', async () => {
  request(A, { status: 'mismatch', attempts: 1 });
  remote.set('audit/1', { by: 'backend', action: 'bind.auto', target: A, at: '2026-12-01T00:00:00.000Z', detail: { result: 'mismatch', reason: 'wrong' } });
  remote.set('audit/2', { by: 'backend', action: 'bind.auto', target: A, at: '2026-12-02T00:00:00.000Z', detail: { result: 'mismatch', reason: 'taken', near: ['p1'] } });
  // 不是後端寫的不算；near 不是陣列當作沒有
  remote.set('audit/3', { by: STAFF, action: 'bind.auto', target: A, at: '2026-12-03T00:00:00.000Z', detail: { reason: 'wrong', near: 'p2' } });
  request('b@example.com', { status: 'manual' });
  remote.set('audit/4', { by: 'backend', action: 'bind.auto', target: 'b@example.com', at: '2026-12-03T00:00:00.000Z', detail: { reason: 'attempts', near: 'p2' } });
  remote.set('settings/backend', { lastRunAt: '2026-12-02T00:00:00.000Z', failed: 1 });
  await signIn(ADMIN);
  const r = await bind.loadBinds();
  assert.deepEqual(r.help.map((x) => [x.email, x.reason, x.near]), [[A, 'taken', ['p1']]]);
  assert.deepEqual(r.todo.map((x) => x.near), [[]]);
  assert.equal(r.restricted, true);
  assert.deepEqual(r.backend, { lastRunAt: '2026-12-02T00:00:00.000Z', failed: 1 });
});

test('移出名單上有人員編號、人員檔卻沒記 Gmail 的人：記號直接做在那個人身上', async () => {
  assert.equal(await removal(A, { role: 'member', name: '名字對不上', personId: 'p1' }, {}), 'ok');
  assert.equal(remote.get('peoplePrivate/p1').bindHold, true);
});
