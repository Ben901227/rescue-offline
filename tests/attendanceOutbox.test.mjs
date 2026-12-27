// 離線記的出勤：先留在手機，連上網路後和雲端比對，別人也改過同一天就請使用者選。人物、案件都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, rules, txn, calls } from './fixtures/fakeFirebase.mjs';
import { net, resetNet } from './fixtures/peopleFirebase.mjs';
import { resetRest } from './fixtures/restFirestore.mjs';
import { resetDb, kv, db } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const att = await import('../js/attendance.js');
cloud.start({ current: null, reload: async () => {} });

const ME = 'leader@example.com';
const OTHER = 'recorder@example.com';
const [D1, D2, D3] = ['2026-11-01', '2026-11-02', '2026-11-03'];
const on = (group, ...days) => Object.fromEntries(days.map((d) => [d, group]));
const PATH = 'cases/c1/served/p1';
const CASE = { id: 'c1', aclLeaders: ['p9'], aclRecorders: [] };
const served = (actual, actualBy = null, pid = 'p1') => remote.set(`cases/c1/served/${pid}`, { name: `虛構${pid}`, actual, ...(actualBy ? { actualBy } : {}) });
const now = () => remote.get(PATH);
const row = async () => (await att.loadAttendance(CASE)).rows.find((r) => r.id === 'p1');
const signIn = async (mail) => {
  cloud.auth.currentUser = { uid: mail, email: mail, getIdToken: async () => 't' };
  await signInAs(mail);
  await wait();
};
const offline = () => void (navigator.onLine = false);
const online = () => ((navigator.onLine = true), att.flushServed());
const waiting = async () => (await db.keys('kv')).filter((k) => String(k).startsWith('servedOutbox:')).length;

beforeEach(async () => {
  navigator.onLine = true;
  Object.assign(txn, { beforeCommit: null, beforeRead: null, afterCommit: null });
  rules.read = rules.write = null;
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  resetRest();
  remote.set(`members/${ME}`, { role: 'member', personId: 'p9' });
  remote.set(`members/${OTHER}`, { role: 'member', personId: 'p9' });
  remote.set('notices/c1', { title: '示範山', category: 'mission', startDate: D1, endDate: D3, capDays: 3, drill: false, status: 'open' });
  remote.set('cases/c1/signups/p1', { personId: 'p1', name: '虛構p1', group: 'field', dates: [D1], approvedDates: [D1], status: 'approved', kind: 'self' });
  served({});
  await signIn(ME);
});

test('兩個人離線記同一個人：後送出的不會蓋掉先送出的，請他選', async () => {
  offline();
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2), { was: {} }), 'queued');
  served(on('support', D1), OTHER); // 另一個人先送達
  await online();
  assert.deepEqual([now().actual, now().actualBy], [on('support', D1), OTHER]);
  const r = await row();
  assert.deepEqual([r.clash, r.pending, r.actual], [true, true, on('support', D1)]);
  assert.deepEqual(await att.clashOf('c1', 'p1'), { first: true, more: false, dates: [D1, D2], mine: on('field', D1, D2), theirs: on('support', D1) });
});

test('選我的：整份換成我記的；選對方的：我記的不送了', async () => {
  for (const [keep, want, by] of [['mine', on('field', D2), ME], ['theirs', on('support', D1), OTHER]]) {
    served({});
    offline();
    await att.setActual('c1', 'p1', on('field', D2), { was: {} });
    served(on('support', D1), OTHER);
    await online();
    assert.equal(await att.resolveServed('c1', 'p1', keep), 'sent');
    assert.deepEqual([now().actual, now().actualBy, await waiting()], [want, by, 0], keep);
    assert.equal((await row()).clash, false);
  }
});

test('改過的日子才比對：別人改別天就一起留著；同一天才要選，選對方的時其他天照存', async () => {
  const was = on('field', D1, D2);
  served(was, OTHER);
  offline();
  await att.setActual('c1', 'p1', on('drone', D1), { was, recorded: true }); // D1 改空拍、D2 沒到
  served({ ...was, [D3]: 'support' }, OTHER);
  await online();
  assert.deepEqual(now().actual, { [D1]: 'drone', [D3]: 'support' });

  served(was, OTHER);
  offline();
  await att.setActual('c1', 'p1', on('drone', D1), { was, recorded: true });
  served({ [D1]: 'support', [D2]: 'field' }, OTHER);
  await online();
  assert.deepEqual(await att.clashOf('c1', 'p1'), { first: false, more: true, dates: [D1], mine: on('drone', D1), theirs: on('support', D1) });
  assert.equal(await att.resolveServed('c1', 'p1', 'theirs'), 'sent');
  assert.deepEqual(now().actual, on('support', D1));
});

test('有連線時儲存撞到別人的修改，也是請他選，不會蓋掉', async () => {
  served(on('field', D1), OTHER);
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2), { was: {} }), 'conflict');
  assert.deepEqual(now().actual, on('field', D1));
  assert.equal((await row()).clash, true);
});

test('讀完到寫入之間別人搶先存了：重讀再比，不會蓋掉', async () => {
  txn.beforeCommit = (i) => i === 0 && served(on('support', D1), OTHER);
  assert.equal(await att.setActual('c1', 'p1', on('field', D1), { was: {} }), 'conflict');
  assert.deepEqual(now().actual, on('support', D1));
});

test('按了用我的，這時別人又改了一次：再問一次，不直接蓋掉', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  served(on('drone', D1), OTHER);
  assert.equal(await att.resolveServed('c1', 'p1', 'mine'), 'conflict');
  assert.deepEqual([now().actual, (await att.clashOf('c1', 'p1')).theirs], [on('drone', D1), on('drone', D1)]);
  assert.equal(await att.resolveServed('c1', 'p1', 'mine'), 'sent');
  assert.deepEqual(now().actual, on('field', D1));
});

test('兩個人記的內容一樣：不用選', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('field', D1), OTHER);
  await online();
  assert.deepEqual([(await row()).clash, await waiting(), now().actualBy], [false, 0, OTHER]);
});

test('後來對方改成和我一樣，或選之前先問一次雲端：不用選了', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  served(on('field', D1), OTHER);
  assert.equal(await att.clashOf('c1', 'p1'), null);
  assert.equal(await waiting(), 0);
});

test('離線改好幾次：畫面看得到最後記的，送出也是最後記的，和自己不會衝突', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  let r = await row();
  assert.deepEqual([r.actual, r.recorded, r.pending, r.clash], [on('field', D1), true, true, false]);
  await att.setActual('c1', 'p1', on('support', D1, D2), { was: r.was, recorded: r.recorded });
  r = await row();
  assert.deepEqual(r.actual, on('support', D1, D2));
  await online();
  assert.deepEqual([now().actual, await waiting()], [on('support', D1, D2), 0]);
});

test('其實已經送達、只是沒收到回覆：再改一次不會被當成和別人衝突', async () => {
  txn.afterCommit = () => Promise.reject(Object.assign(new Error('x'), { code: 'unavailable' }));
  assert.equal(await att.setActual('c1', 'p1', on('field', D1), { was: {} }), 'queued');
  assert.deepEqual(now().actual, on('field', D1));
  txn.afterCommit = null;
  offline();
  await att.setActual('c1', 'p1', on('field', D1, D2), { was: on('field', D1), recorded: true });
  await online();
  assert.deepEqual([now().actual, await waiting()], [on('field', D1, D2), 0]);
});

test('等不到回應時先留在手機，之後那一次不會晚一點自己寫進去', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let go;
  txn.beforeRead = () => new Promise((res) => (go = res));
  const p = att.setActual('c1', 'p1', on('field', D1), { was: {} });
  for (let i = 0; !go && i < 1000; i++) await new Promise((r) => setImmediate(r));
  assert.ok(go, '沒有用交易讀雲端');
  t.mock.timers.tick(20000);
  assert.equal(await p, 'queued');
  t.mock.timers.reset();
  txn.beforeRead = null;
  go();
  await wait();
  assert.deepEqual(now().actual, {});
  await att.flushServed();
  assert.deepEqual(now().actual, on('field', D1));
});

test('連上後被雲端拒絕：寫出原因，不再重試，看過後可以清掉', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  rules.write = (path) => !path.includes('served');
  await online();
  const r = await row();
  assert.match(r.failed, /沒有權限/);
  assert.deepEqual([r.pending, r.recorded], [false, false]);
  calls.length = 0;
  await att.flushServed();
  assert.equal(calls.length, 0);
  await att.dropServed('c1', 'p1');
  assert.equal((await row()).failed, null);
});

test('還沒送達或還沒選的，登出前會提醒；自己登出就刪掉，別的帳號看不到也送不出', async () => {
  assert.equal(await att.hasUnsent(), false);
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  assert.equal(await att.hasUnsent(), true);
  await signIn(OTHER);
  assert.deepEqual([(await row()).recorded, await att.hasUnsent()], [false, false]);
  await online();
  assert.deepEqual(now().actual, {});
  await signIn(ME);
  offline();
  assert.equal(await att.hasUnsent(), true);
  await cloud.signOut();
  assert.equal(await waiting(), 0);
});

test('舊帳號留下的超過 30 天就刪掉', async () => {
  await kv.set('servedOutbox:old~c1~p1', { uid: 'old', caseId: 'c1', pid: 'p1', at: '2026-01-01T00:00:00.000Z' });
  await att.flushServed();
  assert.equal(await waiting(), 0);
  assert.ok(net);
});

test('一次存很多人而訊號很差：全部先留在手機，一起等，不是一個等完才存下一個', async (t) => {
  const pids = Array.from({ length: 20 }, (_, i) => `q${i}`);
  for (const p of pids) served({}, null, p);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  txn.beforeRead = () => new Promise(() => {});
  const all = Promise.all(pids.map((p) => att.setActual('c1', p, on('field', D1), { was: {} })));
  for (let i = 0; i < 200; i++) await new Promise((r) => setImmediate(r));
  assert.equal(await waiting(), 20);
  t.mock.timers.tick(15000);
  assert.deepEqual([...new Set(await all)], ['queued']);
});

test('補送卡住時又改了同一個人：新的馬上存在手機，最後送出的是新的', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  navigator.onLine = true;
  let go;
  txn.afterCommit = () => new Promise((res) => (go = res));
  const flush = att.flushServed();
  for (let i = 0; !go && i < 1000; i++) await new Promise((r) => setImmediate(r));
  const save = att.setActual('c1', 'p1', on('support', D1), { was: on('field', D1), recorded: true });
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  const key = (await db.keys('kv')).find((k) => String(k).startsWith('servedOutbox:'));
  assert.equal((await kv.get(key)).all[D1], 'support');
  txn.afterCommit = null;
  go();
  assert.equal(await save, 'sent');
  await flush;
  assert.deepEqual([now().actual, await waiting()], [on('support', D1), 0]);
});

test('另一個視窗存了新的：這裡送完舊的，不能把新的刪掉', async () => {
  const { flushServed, setActual } = await import('../js/attendance.js');
  const other = await import('../js/servedOutbox.js?window2');
  offline();
  await setActual('c1', 'p1', on('field', D1), { was: {} });
  navigator.onLine = true;
  let go;
  txn.afterCommit = () => new Promise((res) => (go = res));
  const flush = flushServed();
  for (let i = 0; !go && i < 1000; i++) await new Promise((r) => setImmediate(r));
  offline();
  assert.equal(await other.saveServed('c1', 'p1', on('support', D1), on('field', D1), true), 'queued');
  txn.afterCommit = null;
  go();
  await flush;
  assert.equal(await waiting(), 1);
  await online();
  assert.deepEqual([now().actual, await waiting()], [on('support', D1), 0]);
});

test('存的前一刻剛發現衝突：這次改的也要留著，不能不見', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  assert.equal(await att.setActual('c1', 'p1', on('field', D1, D2), { was: on('field', D1), recorded: true }), 'conflict');
  assert.deepEqual((await att.clashOf('c1', 'p1')).mine, on('field', D1, D2));
});

test('有衝突的後來被雲端拒絕：寫出原因和記了什麼，之後可以重新存', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  rules.write = (path) => !path.includes('served');
  await assert.rejects(att.resolveServed('c1', 'p1', 'mine'), /沒有權限/);
  let r = await row();
  assert.deepEqual([r.clash, r.lost], [false, on('field', D1)]);
  assert.match(r.failed, /沒有權限/);
  rules.write = null;
  assert.equal(await att.setActual('c1', 'p1', on('drone', D1), { was: r.was, recorded: true }), 'sent');
  assert.equal((r = await row()).failed, null);
  assert.deepEqual(now().actual, on('drone', D1));
});

test('送到一半 App 被關掉、其實有送達：再打開改，不會說是別人記的', async () => {
  txn.afterCommit = () => new Promise(() => {}); // 之後就沒有回音，像 App 被關掉
  const closed = await import('../js/servedOutbox.js?closed'); // 另一份，後面的測試才不用等它逾時
  closed.saveServed('c1', 'p1', on('field', D1), {}, false);
  await wait();
  txn.afterCommit = null;
  const again = await import('../js/servedOutbox.js?restart');
  offline();
  await again.saveServed('c1', 'p1', on('field', D1, D2), on('field', D1), true);
  navigator.onLine = true;
  await again.flushServed();
  assert.deepEqual([now().actual, await waiting()], [on('field', D1, D2), 0]);
});

test('改了又改回來：等於沒有改，別人後來改那天也不用選', async () => {
  served(on('field', D1), OTHER);
  offline();
  await att.setActual('c1', 'p1', on('drone', D1), { was: on('field', D1), recorded: true });
  await att.setActual('c1', 'p1', on('field', D1), { was: on('drone', D1), recorded: true });
  assert.equal(await waiting(), 0);
  served(on('support', D1), OTHER);
  await online();
  assert.deepEqual([now().actual, (await row()).clash], [on('support', D1), false]);
});

test('登入還沒恢復時不清理：自己放很久的不能當成別人的刪掉', async () => {
  await kv.set(`servedOutbox:${ME}~c1~p1`, { uid: ME, id: 'x', caseId: 'c1', pid: 'p1', at: '2026-01-01T00:00:00.000Z', first: true, all: on('field', D1), days: {}, past: [], by: ME });
  cloud.auth.currentUser = null;
  await att.flushServed();
  assert.equal(await waiting(), 1);
});

test('補送時剛好又存一次：不管差多少，新的都不會不見，也不會說成和別人衝突', async () => {
  for (let k = 0; k < 60; k++) {
    resetDb();
    served({});
    offline();
    await att.setActual('c1', 'p1', on('field', D1), { was: {} });
    navigator.onLine = true;
    const flush = att.flushServed();
    for (let i = 0; i < k; i++) await Promise.resolve();
    const how = await att.setActual('c1', 'p1', on('support', D1, D2), { was: on('field', D1), recorded: true });
    await flush;
    await att.flushServed();
    assert.deepEqual([now().actual, await waiting()], [on('support', D1, D2), 0], `第 ${k} 種時間差，回傳 ${how}`);
  }
});

test('在別的案件的出勤頁，也會提示哪個案件沒存進去；就在那個案件時不提示', async () => {
  const { document, location } = globalThis;
  const box = {};
  const get = document.getElementById;
  document.getElementById = (id) => (id === 'toast' ? box : get(id));
  const old = location.hash;
  for (const [hash, shown] of [['#/attendance?id=c2', true], ['#/summary', true], ['#/attendance?id=c1', false]]) {
    for (const denied of [false, true]) {
      resetDb();
      served({});
      rules.write = null;
      offline();
      await att.setActual('c1', 'p1', on('field', D1), { was: {}, title: '示範山', name: '虛構p1' });
      if (denied) rules.write = (path) => !path.includes('served');
      else served(on('support', D1), OTHER);
      location.hash = hash;
      box.textContent = '';
      await online();
      assert.equal(/示範山/.test(box.textContent), shown, `${hash} ${denied}`);
    }
  }
  location.hash = old || '';
  document.getElementById = get;
});

test('沒存進去的留著案名、姓名和日期，登出前會提醒，看過才刪', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1, D2), { was: {}, title: '示範山', name: '虛構p1' });
  assert.deepEqual(await att.stuckServed(), []);
  rules.write = (path) => !path.includes('served');
  await online();
  const [x, ...rest] = await att.stuckServed();
  assert.deepEqual([rest.length, x.title, x.name, x.clash, x.mine], [0, '示範山', '虛構p1', false, on('field', D1, D2)]);
  assert.match(x.error, /沒有權限/);
  assert.equal(await att.hasUnsent(), true);
  await att.dropServed('c1', 'p1');
  assert.deepEqual([await att.stuckServed(), await att.hasUnsent()], [[], false]);
});

test('打開選擇時被雲端拒絕：說出原因，不說已經不用選了', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  rules.write = rules.read = (x) => !(x.path || x).includes('served');
  await assert.rejects(att.clashOf('c1', 'p1'), /沒有權限/);
});

test('選的時候另一個視窗換過內容：不說已儲存', async () => {
  offline();
  await att.setActual('c1', 'p1', on('field', D1), { was: {} });
  served(on('support', D1), OTHER);
  await online();
  const key = (await db.keys('kv')).find((k) => String(k).startsWith('servedOutbox:'));
  const real = db.update;
  db.update = async (name, k, fn) => {
    db.update = real;
    const { clash, ...x } = await kv.get(key);
    await kv.set(key, { ...x, id: 'other-window', all: on('drone', D1) });
    return real(name, k, fn);
  };
  try {
    assert.equal(await att.resolveServed('c1', 'p1', 'mine'), 'queued');
  } finally {
    db.update = real;
  }
  assert.deepEqual((await kv.get(key)).all, on('drone', D1));
});

test('沒存進去的人不算在「確認全部出勤」，免得用核准的日子蓋掉他記的', async () => {
  const { summaryHtml } = await import('../js/views/attendance.js');
  offline();
  await att.setActual('c1', 'p1', on('support', D1, D2), { was: {} });
  rules.write = (path) => !path.includes('served');
  await online();
  const v = { rights: { lead: true }, notice: { title: '示範山' }, money: null };
  assert.doesNotMatch(summaryHtml([await row()], v), /attSaveAll/);
  await att.dropServed('c1', 'p1');
  assert.match(summaryHtml([await row()], v), /attSaveAll/);
});

test('提醒卡片：衝突的可以去選，沒存進去的寫出人和日子；打不開的案件也看得到自己記的', async () => {
  const { stuckHtml } = await import('../js/views/attendance.js');
  const x = { caseId: 'c1', pid: 'p1', title: '示範山<b>', name: '虛構p1', mine: on('field', D1), clash: false, error: '沒有權限' };
  let html = stuckHtml([x], new Set());
  assert.match(html, /示範山&lt;b&gt;/);
  assert.match(html, /虛構p1[\s\S]*沒有權限[\s\S]*11\/1（日）現場/);
  assert.match(html, /data-stuck-ok/);
  html = stuckHtml([{ ...x, clash: true, error: null }], new Set(['c1']));
  assert.match(html, /#\/attendance\?id=c1/);
  assert.doesNotMatch(html, /data-stuck-ok/);
  html = stuckHtml([{ ...x, clash: true, error: null }], new Set());
  assert.match(html, /11\/1（日）現場[\s\S]*data-stuck-ok/);
  assert.equal(stuckHtml([], new Set()), '');
});
