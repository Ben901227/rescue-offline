// 召集的發送、修改、取消（js/callout.js）：跑真正的 cloud.js，雲端是記憶體版。人物與案件都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, rules, txn } from './fixtures/fakeFirebase.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const co = await import('../js/callout.js');
const { todayTW } = await import('../js/lib/roster.js');
cloud.start({ current: null, reload: async () => {} });

const LEAD = 'lead@example.com';
const D = [1, 2, 3].map((n) => todayTW(Date.now() + n * 86400000));
const N = {
  title: '示範山', area: '虛構山區', meetAt: `${D[0]}T08:00`, meetPlace: '虛構停車場', startDate: D[0], endDate: D[2], category: 'mission', capDays: 2,
  groups: { field: { need: 2, note: '' }, support: { need: 1, note: '準備餐點' }, drone: { need: 0, note: '' } }, leaderNames: ['虛構甲'], audience: ['all'], drill: false,
};
const get = () => remote.get('notices/c1');
const jobs = () => remote.ids('pushJobs');
const open = (x = {}) => remote.set('notices/c1', { ...N, status: 'open', approved: { field: 1, support: 0, drone: 0 }, rev: 4, updatedAt: '2030', by: LEAD, ...x });

beforeEach(async () => {
  navigator.onLine = true;
  rules.write = null;
  Object.assign(txn, { beforeCommit: null, beforeRead: null, afterCommit: null });
  await signInAs(null);
  remote.reset();
  resetDb();
  remote.set(`members/${LEAD}`, { role: 'member', personId: 'p1' });
  remote.set('settings/access', { cases: 'restricted' });
  await signInAs(LEAD);
  for (let i = 0; i < 3; i++) await settle();
});

test('存草稿：可以不完整，不產生通知，也不帶多餘的欄位', async () => {
  await co.saveNotice('c1', { ...N, title: '', meetAt: '', capDays: null, missing: '王大明', status: 'open', rev: 9 });
  const { updatedAt, ...n } = get();
  assert.ok(updatedAt);
  assert.deepEqual(n, { ...N, title: '', meetAt: '', mapUrl: '', capDays: null, whole: false, batch: '', info: '', status: 'draft', approved: { field: 0, support: 0, drone: 0 }, rev: 1, by: LEAD });
  await co.saveNotice('c1', N);
  assert.deepEqual([get().title, get().rev, get().status], ['示範山', 2, 'draft']);
  assert.deepEqual(jobs(), []);
  await assert.rejects(co.saveNotice('c1', { ...N, title: '山'.repeat(61) }), /案名最多/);
  await assert.rejects(co.saveNotice('c1', { ...N, drill: true, audience: [] }), /演練要指定/);
});

test('發送召集：按兩次只有一筆通知', async () => {
  await co.saveNotice('c1', N);
  await Promise.all([co.sendCallout('c1'), co.sendCallout('c1')]);
  await co.sendCallout('c1');
  assert.deepEqual([get().status, get().rev, jobs()], ['open', 2, ['call~c1']]);
  const { at, ...job } = remote.get('pushJobs/call~c1');
  assert.ok(at);
  assert.deepEqual(job, { type: 'call', caseId: 'c1', status: 'pending', by: LEAD });
  await assert.rejects(co.saveNotice('c1', N), /已經發送/);
});

test('不能發送的情況都不會寫入', async () => {
  await assert.rejects(co.sendCallout('c1'), /先存/);
  await co.saveNotice('c1', { ...N, meetPlace: '' });
  await assert.rejects(co.sendCallout('c1'), /請填集合地點/);
  await co.saveNotice('c1', N);
  await assert.rejects(co.sendCallout('c1', { seen: { ...N, meetPlace: '別的地方' } }), /剛被改過/);
  cloud.state.restricted = false;
  await assert.rejects(co.sendCallout('c1'), /只有參與的人看得到/);
  cloud.state.restricted = true;
  navigator.onLine = false;
  await assert.rejects(co.sendCallout('c1'), /網路/);
  assert.deepEqual([get().status, jobs()], ['draft', []]);
});

test('修改：只有集合時間、地點變了才通知，而且要有人已核准', async () => {
  open();
  const groups = { ...N.groups, support: { need: 1, note: '改成搬運' } };
  assert.deepEqual(await co.updateNotice('c1', { ...N, groups }), { notified: false });
  assert.deepEqual([get().rev, get().groups.support.note, jobs()], [5, '改成搬運', []]);
  assert.deepEqual(await co.updateNotice('c1', { ...N, groups, meetPlace: '虛構車站' }), { notified: true, rev: 6 });
  assert.deepEqual([get().rev, jobs(), get().approved.field], [6, ['change~c1~6'], 1]);
  assert.deepEqual(await co.updateNotice('c1', { ...N, groups, meetPlace: '虛構車站' }), { notified: false }); // 沒有改就不寫
  assert.equal(get().rev, 6);
  open({ approved: { field: 0, support: 0, drone: 0 } });
  assert.deepEqual(await co.updateNotice('c1', { ...N, meetPlace: '虛構橋頭' }), { notified: false });
});

test('修改：別人同時核准不影響，別人改了同一欄就先擋下', async () => {
  open();
  const base = get();
  open({ rev: 5, approved: { field: 2, support: 0, drone: 0 }, area: '別人改的' });
  await co.updateNotice('c1', { ...N, meetPlace: '虛構車站' }, { base });
  assert.deepEqual([get().area, get().meetPlace, get().approved.field, get().rev], ['別人改的', '虛構車站', 2, 6]);
  await assert.rejects(co.updateNotice('c1', { ...N, area: '我改的' }, { base }), /別人剛改過.*大概地區/);
});

test('發出後不能改通知對象與演練；改成不完整也不行', async () => {
  open();
  await co.updateNotice('c1', { ...N, drill: true, audience: ['p1'], area: '虛構溪谷' });
  assert.deepEqual([get().drill, get().audience, get().area], [false, ['all'], '虛構溪谷']);
  await assert.rejects(co.updateNotice('c1', { ...N, meetPlace: ' ' }), /請填集合地點/);
});

test('取消要填原因，只通知一次；結束不通知', async () => {
  open();
  await assert.rejects(co.cancelCallout('c1', ' '), /原因/);
  await co.cancelCallout('c1', '已尋獲');
  await co.cancelCallout('c1', '再按一次');
  assert.deepEqual([get().status, get().cancelReason, get().rev, jobs()], ['cancelled', '已尋獲', 5, ['cancel~c1']]);
  await assert.rejects(co.endCallout('c1'), /已經取消/);
  remote.delete('pushJobs/cancel~c1');
  open();
  await co.endCallout('c1');
  assert.deepEqual([get().status, jobs()], ['ended', []]);
});

test('規則因為別人搶先寫入而拒絕時，重讀後再試；真的沒權限就說明', async () => {
  open();
  let first = true;
  rules.write = (path) => {
    if (!first || path !== 'notices/c1') return true;
    first = false;
    return false;
  };
  const real = remote.read;
  remote.read = async (r) => (r.path === 'notices/c1' ? { ...(await real(r)), exists: () => true, data: () => ({ ...get(), rev: 99 }) } : real(r));
  try {
    await co.endCallout('c1');
  } finally {
    remote.read = real;
  }
  assert.equal(get().status, 'ended');
  open();
  rules.write = () => false;
  await assert.rejects(co.endCallout('c1'), /沒有權限/);
});

test('召集清單：隊員只查給全隊或給自己的；幹部看全部', async () => {
  open();
  remote.set('notices/c2', { ...N, status: 'open', drill: true, audience: ['p9'] });
  remote.set('notices/c3', { ...N, status: 'draft', audience: ['all'] });
  remote.set('notices/c4', { ...N, status: 'open', drill: true, audience: ['p1'], startDate: D[1] });
  const list = await new Promise((res) => { const stop = co.watchNotices((x) => (res(x), setTimeout(() => stop(), 0))); });
  assert.deepEqual(list.map((n) => n.id), ['c4', 'c1']);
});

test('刪除案件：召集、報名與底下的資料一起刪；出勤、積分、簽名保留', async () => {
  open();
  remote.set('cases/c1', { id: 'c1', meta: { name: '示範山' } });
  for (const sub of ['signups', 'team', 'contacts', 'allowances']) remote.set(`cases/c1/${sub}/p1`, { x: 1 });
  remote.set('cases/c1/finance/rate', { first: 700, next: 300 });
  for (const p of ['attendance/c1_p1', 'points/x', 'signatures/c1_p1_1']) remote.set(p, { x: 1 });
  rules.write = (path, op) => !(op === 'delete' && path.includes('/signups/') && remote.get('cases/c1'));
  // 規則要求報名和案件同一批刪，或案件先刪；記憶體版逐筆檢查，所以案件要排在報名前面
  await cloud.deleteCase('c1', 'cases');
  for (const sub of ['signups', 'team', 'contacts', 'allowances', 'finance']) assert.deepEqual(remote.ids(`cases/c1/${sub}`), [], sub);
  assert.equal(remote.get('cases/c1'), undefined);
  assert.equal(get(), undefined);
  assert.ok(remote.get('attendance/c1_p1') && remote.get('points/x') && remote.get('signatures/c1_p1_1'));
});

test('案件備份不含召集、報名、聯絡資料與補貼，說明檔有寫', async () => {
  const { gatherCase } = await import('../js/caseBackup.js');
  const { NEVER_INCLUDED } = await import('../js/lib/caseBackup.js');
  const { db } = await import('./fixtures/memoryDb.mjs');
  await db.put('cases', { id: 'c1', meta: { name: '示範山' }, routes: [], _loaded: ['routes'], _sync: { source: 'cloud' } });
  open({ title: '機密召集' });
  remote.set('cases/c1/signups/p1', { name: '機密報名' });
  remote.set('cases/c1/contacts/p1', { phone: '機密電話' });
  remote.set('cases/c1/team/p1', { name: '機密名單' });
  remote.set('cases/c1/finance/rate', { text: '機密費率' });
  remote.set('cases/c1/allowances/p1', { text: '機密補貼' });
  assert.doesNotMatch(JSON.stringify(await gatherCase('c1')), /機密/);
  assert.match(NEVER_INCLUDED.join(), /召集、報名、聯絡資料與補貼/);
});

test('幹部準備的演練草稿：帶隊官不能改也不能發，不會變成通知全隊', async () => {
  remote.set('notices/c1', { ...N, drill: true, audience: ['p3'], status: 'draft', approved: { field: 0, support: 0, drone: 0 }, rev: 1, updatedAt: '2030', by: 'x' });
  await assert.rejects(co.saveNotice('c1', { ...N, drill: false, audience: ['all'] }), /演練.*幹部/);
  await assert.rejects(co.sendCallout('c1'), /演練.*幹部/);
  assert.deepEqual([get().drill, get().audience, get().status, jobs()], [true, ['p3'], 'draft', []]);
});

test('兩個人同時建立：後存的人會被提醒，不會蓋掉；內容相同就不算', async () => {
  await co.saveNotice('c1', { ...N, area: '甲寫的地區' }, { base: null });
  await assert.rejects(co.saveNotice('c1', { ...N, area: '' }, { base: null }), /別人剛/);
  assert.equal(get().area, '甲寫的地區');
  await co.saveNotice('c1', { ...N, area: '甲寫的地區' }, { base: null });
  assert.equal(get().rev, 1);
});

test('草稿的數字填錯時說出是哪一欄', async () => {
  await assert.rejects(co.saveNotice('c1', { ...N, capDays: 1.5 }), /補貼天數/);
  await assert.rejects(co.saveNotice('c1', { ...N, groups: { ...N.groups, field: { need: 1000, note: '' } } }), /名額/);
});

test('只改地圖網址也算集合地點變更；網址不對就不存', async () => {
  open();
  const url = 'https://maps.app.goo.gl/AbC123';
  assert.deepEqual(await co.updateNotice('c1', { ...N, mapUrl: `虛構停車場 ${url}` }), { notified: true, rev: 5 });
  assert.deepEqual([get().mapUrl, jobs()], [url, ['change~c1~5']]);
  await assert.rejects(co.updateNotice('c1', { ...N, mapUrl: 'https://example.com' }), /Google 地圖/);
});

test('存草稿回傳存好的 rev；內容沒變時 rev 不動，畫面才不會誤說別人改過', async () => {
  assert.equal(await co.saveNotice('c1', N), 1);
  assert.equal(await co.saveNotice('c1', N, { base: get() }), 1);
  assert.equal(await co.saveNotice('c1', { ...N, area: '虛構溪谷' }, { base: get() }), 2);
  assert.equal(get().rev, 2);
});

test('案件已結案就不能發送；結束報名後改地點，已核准的人仍會收到通知', async () => {
  await co.saveNotice('c1', N);
  remote.set('cases/c1', { id: 'c1', aclLeaders: ['p1'], aclPeople: ['p1'], closedAtMs: 1 });
  await assert.rejects(co.sendCallout('c1'), /已結案/);
  assert.deepEqual([get().status, jobs()], ['draft', []]);
  open({ status: 'ended' });
  assert.deepEqual(await co.updateNotice('c1', { ...N, meetPlace: '虛構車站' }), { notified: true, rev: 5 });
});

// ---------- 補貼天數上限：每一梯共用，記在第一梯 ----------
const T2 = { ...N, batch: '第二梯' };
const cap = () => get().capDays;

test('再開一梯：沒有動上限，就不會蓋掉別人剛改的；真的改了才寫回第一梯', async () => {
  open({ capDays: 5 });
  await co.saveNotice('c1.2', { ...T2, capDays: 3 }, { base: null, cap: 3 });
  assert.deepEqual([cap(), remote.get('notices/c1.2').capDays, get().rev], [5, 5, 4]);
  await co.saveNotice('c1.3', { ...T2, capDays: 4 }, { base: null, cap: 5 });
  assert.deepEqual([cap(), remote.get('notices/c1.3').capDays, get().rev], [4, 4, 5]);
  await assert.rejects(co.saveNotice('c1.4', { ...T2, capDays: 9 }, { base: null, cap: 5 }), /別人剛改過：補貼天數上限/);
  await assert.rejects(co.saveNotice('c1.4', { ...T2, capDays: null }, { base: null, cap: 4 }), /請填補貼天數上限/);
  assert.equal(remote.get('notices/c1.4'), undefined);
});

test('第二梯草稿只改地區：舊的上限抄本會更新，但不會改到第一梯', async () => {
  open({ capDays: 7 });
  await co.saveNotice('c1.2', T2, { base: null, cap: 2 });
  remote.set('notices/c1.2', { ...remote.get('notices/c1.2'), capDays: 3 });
  const base = { ...remote.get('notices/c1.2'), capDays: 5 }; // 打開時第一梯是 5
  await co.saveNotice('c1.2', { ...T2, capDays: 5, area: '虛構溪谷' }, { base });
  assert.deepEqual([cap(), remote.get('notices/c1.2').capDays, remote.get('notices/c1.2').area], [7, 7, '虛構溪谷']);
});

test('改上限時第一梯剛好有人核准：會重讀再存一次，不會說沒有權限', async () => {
  open();
  await co.saveNotice('c1.2', T2, { base: null, cap: 2 });
  let hit = false;
  rules.write = () => hit || ((hit = true), false);
  const real = remote.read;
  remote.read = async (r) => (r.path === 'notices/c1' ? { ...(await real(r)), exists: () => true, data: () => ({ ...get(), rev: 99 }) } : real(r));
  try {
    await co.saveNotice('c1.2', { ...T2, capDays: 6 }, { base: { ...remote.get('notices/c1.2') } });
  } finally {
    remote.read = real;
  }
  assert.deepEqual([hit, cap(), get().rev], [true, 6, 5]);
});

// ---------- 更新召集時沒收到回覆 ----------
const ticks = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const MOVED = { ...N, meetPlace: '虛構車站' };
// 雲端已經寫好，但回覆一直沒到。回傳讓回覆到達的函式
const loseReply = () => {
  let arrive;
  txn.afterCommit = () => new Promise((r) => { arrive = r; });
  return () => { txn.afterCommit = null; arrive(); };
};
const timeOut = async (t, run) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got = run().then(() => assert.fail('應該逾時'), (e) => e);
  await ticks();
  t.mock.timers.tick(20000);
  const e = await got;
  t.mock.timers.reset();
  return e;
};

test('更新召集逾時但其實寫好了：說不確定；之後查得到真正的結果', async (t) => {
  open();
  const base = get();
  const arrive = loseReply();
  const e = await timeOut(t, () => co.updateNotice('c1', MOVED, { base }));
  assert.equal(e.unsure, true);
  assert.match(e.message, /還不確定.*通知/);
  const result = co.updateResult('c1');
  arrive();
  const { next, ...r } = await result;
  assert.deepEqual([r, next.meetPlace], [{ saved: true, notified: true, rev: 5 }, MOVED.meetPlace]);
  assert.equal(await co.updateResult('c1'), null); // 問過就清掉
});

test('逾時後再按一次：不重複通知，並照實說已經通知', async (t) => {
  open();
  const base = get();
  const arrive = loseReply();
  await timeOut(t, () => co.updateNotice('c1', MOVED, { base }));
  txn.afterCommit = null;
  assert.deepEqual(await co.updateNotice('c1', MOVED, { base }), { notified: true, rev: 5 });
  arrive();
  assert.deepEqual([jobs(), get().rev], [['change~c1~5'], 5]);
});

test('逾時後又改了別的再按：自己剛存的不算別人改的；沒有另外通知也要說已通知過', async (t) => {
  open();
  const base = get();
  loseReply();
  await timeOut(t, () => co.updateNotice('c1', MOVED, { base }));
  txn.afterCommit = null;
  assert.deepEqual(await co.updateNotice('c1', { ...MOVED, area: '虛構溪谷' }, { base }), { notified: true, rev: 5 });
  assert.deepEqual(await co.updateNotice('c1', { ...MOVED, area: '虛構溪谷' }), { notified: false });
  assert.deepEqual(jobs(), ['change~c1~5']);
});

test('逾時後改成另一個集合地點：會再通知一次新的地點', async (t) => {
  open();
  const base = get();
  loseReply();
  await timeOut(t, () => co.updateNotice('c1', MOVED, { base }));
  txn.afterCommit = null;
  assert.deepEqual(await co.updateNotice('c1', { ...N, meetPlace: '虛構橋頭' }, { base }), { notified: true, rev: 6 });
  assert.deepEqual([jobs(), get().meetPlace], [['change~c1~5', 'change~c1~6'], '虛構橋頭']);
});

test('逾時時根本還沒送出：直接說沒有存、沒有通知；晚到的不會再自己寫進去', async (t) => {
  open();
  let go;
  txn.beforeRead = () => new Promise((r) => { go = r; });
  const e = await timeOut(t, () => co.updateNotice('c1', MOVED, { base: get() }));
  assert.ok(!e.unsure);
  assert.match(e.message, /沒有/);
  txn.beforeRead = null;
  go();
  await ticks();
  assert.deepEqual([get().rev, jobs()], [4, []]);
  assert.equal(await co.updateResult('c1'), null);
});

test('逾時，結果真的沒有寫進去：查得出來，再按一次才寫', async (t) => {
  open();
  let refuse;
  txn.beforeCommit = () => new Promise((_, no) => { refuse = () => no(Object.assign(new Error('x'), { code: 'unavailable' })); });
  const e = await timeOut(t, () => co.updateNotice('c1', MOVED, { base: get() }));
  assert.equal(e.unsure, true);
  const result = co.updateResult('c1');
  refuse();
  assert.deepEqual(await result, { saved: false, notified: false });
  txn.beforeCommit = null;
  assert.deepEqual(await co.updateNotice('c1', MOVED), { notified: true, rev: 5 });
});

test('套件自己重做一次（第一次其實有寫進去）：不能說成沒有通知', async () => {
  open();
  txn.afterCommit = (i) => {
    if (i === 0) throw Object.assign(new Error('retry'), { retry: true });
  };
  assert.deepEqual(await co.updateNotice('c1', MOVED), { notified: true, rev: 5 });
  assert.deepEqual(jobs(), ['change~c1~5']);
});

test('雲端回覆連不上，但送出去過：也是不確定；別人發的通知不能算成自己的', async () => {
  open();
  txn.afterCommit = () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); };
  const e = await co.updateNotice('c1', MOVED).catch((x) => x);
  assert.equal(e.unsure, true);
  remote.set('pushJobs/change~c1~5', { ...remote.get('pushJobs/change~c1~5'), by: 'other@example.com' });
  assert.deepEqual(await co.updateResult('c1'), { saved: false, notified: false });
});

test('只改不通知的欄位時逾時：結果是已儲存、沒有通知', async (t) => {
  open();
  loseReply();
  await timeOut(t, () => co.updateNotice('c1', { ...N, area: '虛構溪谷' }));
  txn.afterCommit = null;
  assert.deepEqual((({ next, ...r }) => r)(await co.updateResult('c1', { wait: 0 })), { saved: true, notified: false, rev: 5 });
});

test('讀不到雲端時還是不確定，之後可以再問', async (t) => {
  open();
  const arrive = loseReply();
  await timeOut(t, () => co.updateNotice('c1', MOVED));
  arrive();
  const { read } = remote;
  remote.read = async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); };
  await assert.rejects(co.updateResult('c1'), { unsure: true });
  remote.read = read;
  assert.deepEqual((({ next, ...r }) => r)(await co.updateResult('c1')), { saved: true, notified: true, rev: 5 });
});

const lost = () => (txn.afterCommit = () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); });

test('不確定有沒有存好時又改回原本的：要真的改回去，並再通知一次', async () => {
  for (const [change, notified] of [[{ meetPlace: '虛構車站' }, true], [{ area: '虛構溪谷' }, false]]) {
    open();
    const base = get();
    lost();
    await assert.rejects(co.updateNotice('c1', { ...N, ...change }, { base }), { unsure: true });
    txn.afterCommit = null;
    const r = await co.updateNotice('c1', N, { base });
    const [k] = Object.keys(change);
    assert.deepEqual([get()[k], r.notified], [N[k], notified], k);
  }
});

test('第一次其實有存好，第二次連不上：仍然說不確定，之後查得到第一次的結果', async () => {
  open();
  const base = get();
  lost();
  await assert.rejects(co.updateNotice('c1', { ...N, meetPlace: '虛構車站' }, { base }), { unsure: true });
  txn.afterCommit = null;
  txn.beforeRead = () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); };
  await assert.rejects(co.updateNotice('c1', { ...N, meetPlace: '虛構車站', area: '虛構溪谷' }, { base }), { unsure: true });
  navigator.onLine = false;
  await assert.rejects(co.updateNotice('c1', { ...N, meetPlace: '虛構車站', area: '虛構溪谷' }, { base }), { unsure: true });
  navigator.onLine = true;
  txn.beforeRead = null;
  const r = await co.updateResult('c1');
  assert.deepEqual([r.saved, r.notified, r.next.area, r.next.meetPlace], [true, true, N.area, '虛構車站']);
});
