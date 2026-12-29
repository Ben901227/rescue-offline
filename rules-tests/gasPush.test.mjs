// 後端的通知與每日工作，對本機模擬器執行。Firebase 的發送是假的，不會真的發出。人物與案件全部虛構
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Timestamp, getDoc, getDocs, collection, deleteDoc } from 'firebase/firestore';
import { loadGas, fakeFcm, emulator, changeNow, isPush } from '../tests/fixtures/gasEnv.mjs';
import * as kit from './calloutKit.mjs';

const { mail, day, ref, noticeOf, signupDoc, approvedDocs, contactDoc, insuranceOf, mineOf, finalize } = kit;

const P = 'demo-gas-push';
const HOUR = 3600000;
const ago = (ms) => Timestamp.fromMillis(Date.now() - ms);
const fid = (n) => `${n}-`.padEnd(22, 'x');
const LOST = '虛構失蹤者';
let k;
const all = async (path) => {
  let out;
  await k.seed(async (db) => { out = (await getDocs(collection(db, ...path.split('/')))).docs.map((d) => ({ id: d.id, ...d.data() })); });
  return out;
};
const phones = (...who) => k.put(Object.fromEntries(who.map((n) => [`devices/${fid(n)}`, { email: mail(n), at: ago(HOUR), label: '虛構手機' }])));
const job = (id, type, x = {}) => k.put({ [`pushJobs/${id}`]: { type, caseId: 'c1', status: 'pending', at: ago(1000), by: mail('leader'), ...x } });
const gas = (fcm = fakeFcm(), x = {}) => Object.assign(loadGas({ fetch: fcm.fetch, project: P, ...x }), { sent: fcm.sent });
const run = (g) => ({ ...g.ctx.runPending() });
const to = (g) => g.sent.map((s) => s.fid.split('-')[0]).sort();
const jobOf = async (id) => {
  const { status, sent, failed, unknown } = await k.read(`pushJobs/${id}`);
  return { status, sent, failed, unknown };
};
const done = (sent, failed = 0, unknown = 0) => ({ status: 'done', sent, failed, unknown });
// 台灣時間某一天的 10:00（每日工作 9 點以後才做）
const dailyGas = (ymd = day(0), fcm = fakeFcm()) => {
  const g = gas(fcm, { daily: true });
  g.ctx.setClock(() => Date.parse(`${ymd}T10:00:00+08:00`));
  return g;
};

before(async () => { k = await kit.open(P); });
after(() => k.env.cleanup());
beforeEach(async () => {
  await k.reset();
  await k.put({ 'cases/c1': { id: 'c1', meta: { name: '示範山' }, missing: { name: LOST }, ...kit.ACL } });
});

// ---------- 誰會收到 ----------

test('召集：全部有效搜救員，過期、學員、名單外的收不到；文字由後端組', async () => {
  await phones('staff', 'admin', 'leader', 'fresh', 'other', 'lapsed', 'plain', 'trainee', 'stranger');
  await job('call~c1', 'call');
  const g = gas();
  run(g);
  assert.deepEqual(to(g), ['admin', 'fresh', 'leader', 'other', 'staff']);
  assert.equal(g.sent[0].title, '任務召集：示範山');
  assert.equal(g.sent[0].url, '#/callout?id=c1');
  assert.equal(g.sent[0].project, P);
  assert.equal(g.sent[0].check, false);
  assert.deepEqual(await jobOf('call~c1'), done(5));
  assert.ok((await k.read('pushJobs/call~c1')).doneAt);
});

test('待發通知裡夾帶的收件人與文字一律不採用', async () => {
  await phones('fresh', 'stranger');
  await job('call~c1', 'call', { to: [mail('stranger')], title: '假的', url: 'https://example.com', personId: 'p4' });
  const g = gas();
  run(g);
  assert.deepEqual(to(g), ['fresh']);
  assert.doesNotMatch(JSON.stringify(g.sent), /假的|example\.com/);
});

test('演練只通知指定的人；草稿、已取消、已結束的召集不發', async () => {
  await phones('fresh', 'other');
  await k.put({ 'notices/c1': noticeOf('leader', { drill: true, audience: ['p4'] }) });
  await job('call~c1', 'call');
  let g = gas();
  run(g);
  assert.deepEqual(to(g), ['fresh']);
  assert.match(g.sent[0].title, /演練/);
  for (const status of ['draft', 'cancelled', 'ended']) {
    await k.put({ 'notices/c1': noticeOf('leader', { status }) });
    await job('call~c1', 'call');
    g = gas();
    run(g);
    assert.deepEqual(to(g), []);
    assert.equal((await jobOf('call~c1')).status, 'skipped');
  }
});

test('變更與取消：只有已核准的人；召集不在那個狀態就不發', async () => {
  await phones('fresh', 'other', 'leader');
  await k.put({ ...approvedDocs('p4'), 'cases/c1/signups/p5': signupDoc('other', 'p5') });
  await job('change~c1~2', 'change');
  await job('cancel~c1', 'cancel');
  let g = gas();
  run(g);
  assert.deepEqual(g.sent.map((s) => [s.fid, s.title]), [[fid('fresh'), '集合時間或地點有變更：示範山']]);
  assert.equal((await jobOf('cancel~c1')).status, 'skipped');
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'cancelled' }) });
  await job('cancel~c1', 'cancel');
  g = gas();
  run(g);
  assert.deepEqual(to(g), ['fresh']);
});

test('報名結果給本人；報名與取消給該案帶隊官，不通知自己', async () => {
  const kinds = (g) => g.sent.map((s) => [s.fid.split('-')[0], s.title.split('：')[0]]).sort();
  await phones('fresh', 'leader', 'staff');
  await k.put(approvedDocs('p4'));
  await job('result~c1~p4~1~2', 'result', { personId: 'p4' });
  await job('signup~c1~p4~1', 'signup', { personId: 'p4' });
  let g = gas();
  run(g);
  assert.deepEqual(kinds(g), [['fresh', '報名結果有更新'], ['leader', '有人報名']]);
  await k.put({ 'cases/c1/signups/p1': signupDoc('leader', 'p1'), 'cases/c1/signups/p4': signupDoc('fresh', 'p4', { status: 'cancelled' }) });
  await job('signup~c1~p1~1', 'signup', { personId: 'p1' });
  await job('withdraw~c1~p4~1', 'withdraw', { personId: 'p4' });
  g = gas();
  run(g);
  assert.deepEqual(kinds(g), [['leader', '有人取消報名']]);
});

const badBind = (x = {}) => k.put({ [`bindRequests/${mail('new')}`]: { name: '查無此人', cohort: 6, phone: '0912345678', birthday: '1990-01-02', status: 'pending', at: ago(HOUR), ...x } });

test('綁定結果通知管理員；設定了第一位管理員的帳號也會收到', async () => {
  await phones('admin', 'staff', 'boss');
  await badBind({ attempts: 4 });
  const g = gas();
  g.store.set('OWNER_EMAIL', ' Boss@example.com ');
  run(g);
  assert.deepEqual(to(g), ['admin', 'boss']);
  assert.match(g.sent[0].title, /綁定/);
  assert.equal(g.sent[0].url, '#/admin');
  assert.equal((await all('pushJobs')).filter((j) => j.type === 'bind').length, 1);
});

test('綁定資料不符（還能重填）不通知管理員', async () => {
  await phones('admin');
  await badBind();
  const g = gas();
  run(g);
  assert.equal((await k.read(`bindRequests/${mail('new')}`)).status, 'mismatch');
  assert.deepEqual(to(g), []);
});

test('編號裡有斜線、案件不存在、種類不明、沒有報名：不發，也不影響其他通知', async () => {
  await phones('fresh');
  await job('x1', 'call', { caseId: 'c1/signups/p4' });
  await job('x2', 'call', { caseId: 'none' });
  await job('x3', 'what');
  await job('x4', 'result', { personId: 'p5' });
  await job('zz~ok', 'call');
  const g = gas();
  assert.equal(run(g).failed, 0);
  assert.deepEqual(to(g), ['fresh']);
  for (const id of ['x1', 'x2', 'x3', 'x4']) assert.equal((await jobOf(id)).status, 'skipped', id);
});

// ---------- 只收到一次 ----------

test('執行兩次，每支手機只收到一次；一個人兩支手機都會收到', async () => {
  await phones('fresh', 'other');
  await k.put({ [`devices/${fid('second')}`]: { email: mail('fresh'), at: ago(HOUR) } });
  await job('call~c1', 'call');
  const fcm = fakeFcm();
  run(gas(fcm));
  run(gas(fcm));
  assert.deepEqual(fcm.sent.map((s) => s.fid).sort(), [fid('fresh'), fid('other'), fid('second')].sort());
});

const crowd = async (n) => {
  const docs = {};
  for (let i = 0; i < n; i++) {
    docs[`members/m${i}@example.com`] = { role: 'member', personId: `m${i}`, validUntil: Timestamp.fromMillis(Date.now() + 86400000) };
    docs[`devices/${fid(`m${i}`)}`] = { email: `m${i}@example.com`, at: ago(HOUR) };
  }
  await k.put(docs);
};

test('發到一半斷掉：那一批不重發，記為結果不明；後面的接著發', async () => {
  await crowd(120);
  await job('call~c1', 'call');
  const fcm = fakeFcm();
  let n = 0;
  const g = gas({ sent: fcm.sent, fetch: (c) => {
    if (isPush(c) && ++n > 60) throw new Error(`斷線 ${c.body.message.fid}`);
    return fcm.fetch(c);
  } });
  assert.equal(run(g).failed, 1);
  assert.equal((await jobOf('call~c1')).status, 'sending');
  assert.doesNotMatch(g.logs.join('\n'), /m\d+-x|@/);
  run(gas(fcm));
  assert.deepEqual(await jobOf('call~c1'), done(70, 0, 50));
  assert.equal(new Set(fcm.sent.map((s) => s.fid)).size, fcm.sent.length); // 沒有人收到兩次
  assert.deepEqual(await all('pushRuns'), []); // 發送進度用完就刪
});

test('一次最多 50 支；時間不夠就停，下次接著發', async () => {
  await crowd(120);
  await job('call~c1', 'call');
  const fcm = fakeFcm();
  const g = gas(fcm);
  let t = Date.now();
  g.ctx.setClock(() => (t += fcm.sent.length ? 60000 : 0));
  run(g);
  assert.ok(fcm.sent.length > 0 && fcm.sent.length < 120 && fcm.sent.length % 50 === 0, String(fcm.sent.length));
  run(gas(fcm));
  assert.deepEqual(await jobOf('call~c1'), done(120));
});

test('待發通知裡沒有手機編號；發送進度連管理員都讀不到', async () => {
  await phones('fresh');
  await job('call~c1', 'call');
  run(gas(fakeFcm(() => [503, 'UNAVAILABLE'])));
  assert.equal((await all('pushRuns')).length, 1);
  assert.doesNotMatch(JSON.stringify(await all('pushJobs')), /fresh/);
  await assert.rejects(getDoc(ref(k.as('admin'), 'pushRuns/call~c1')), (e) => e.code === 'permission-denied');
});

test('發送前手機換了帳號：不送給前一個帳號', async () => {
  await crowd(60);
  await job('call~c1', 'call');
  const fcm = fakeFcm();
  let swapped = false;
  run(gas({ sent: fcm.sent, fetch: (c) => {
    const next = c.kind === 'batchGet' && c.body.documents.find((n) => n.includes('/devices/'));
    if (!swapped && fcm.sent.length === 50 && next) { // 第一批發完、要準備第二批之前
      swapped = true;
      changeNow(P, next.split('/documents/')[1], { email: { stringValue: 'someone@example.com' } });
    }
    return fcm.fetch(c);
  } }));
  assert.ok(swapped);
  assert.equal(fcm.sent.length, 59);
  assert.deepEqual(await jobOf('call~c1'), done(59));
});

// ---------- 失敗 ----------

test('手機已失效：刪掉登記；內容被拒的不刪', async () => {
  await phones('fresh', 'other', 'staff', 'leader');
  await job('call~c1', 'call');
  const errors = { [fid('fresh')]: [404, 'UNREGISTERED'], [fid('staff')]: [403, 'SENDER_ID_MISMATCH'], [fid('other')]: [400, 'INVALID_ARGUMENT'] };
  run(gas(fakeFcm((f) => errors[f])));
  assert.deepEqual((await all('devices')).map((d) => d.id).sort(), [fid('leader'), fid('other')].sort());
  assert.deepEqual(await jobOf('call~c1'), done(1, 3));
});

test('暫時失敗：只重試失敗的那支，最多 3 次', async () => {
  await phones('fresh', 'other');
  await job('call~c1', 'call');
  const fcm = fakeFcm((f) => f === fid('fresh') && [503, 'UNAVAILABLE']);
  for (let i = 0; i < 5; i++) run(gas(fcm));
  assert.equal(fcm.sent.filter((s) => s.fid === fid('fresh')).length, 3);
  assert.equal(fcm.sent.filter((s) => s.fid === fid('other')).length, 1);
  assert.deepEqual(await jobOf('call~c1'), done(1, 1));
  assert.equal((await all('devices')).length, 2);
});

test('沒有發通知的權限：不算進失敗的手機，修好後照常發；其他工作不受影響', async () => {
  await phones('fresh', 'other');
  await job('call~c1', 'call');
  const g = gas(fakeFcm(() => [403]));
  assert.equal(run(g).failed, 1);
  assert.match(g.logs.join('\n'), /403/);
  assert.ok((await k.read('settings/backend')).lastRunAt);
  assert.equal((await all('devices')).length, 2);
  for (let i = 0; i < 4; i++) run(gas(fakeFcm(() => [403])));
  const ok = gas();
  run(ok);
  assert.deepEqual(to(ok), ['fresh', 'other']);
  assert.deepEqual(await jobOf('call~c1'), done(2));
});

test('超過一天還沒發的不補發', async () => {
  await phones('fresh');
  await job('call~c1', 'call', { at: ago(25 * HOUR) });
  const g = gas();
  run(g);
  assert.deepEqual(to(g), []);
  assert.equal((await jobOf('call~c1')).status, 'expired');
});

test('召集先發', async () => {
  await phones('fresh', 'leader');
  await k.put(approvedDocs('p4'));
  await job('a-result', 'result', { personId: 'p4', at: ago(5000) });
  await job('z-call', 'call', { at: ago(1000) });
  const g = gas();
  run(g);
  assert.match(g.sent[0].title, /任務召集/);
  assert.match(g.sent.at(-1).title, /報名結果/);
});

test('文字裡沒有失蹤者姓名與金額；log 沒有姓名、Gmail、手機編號', async () => {
  await phones('fresh', 'leader', 'other');
  await k.put({ ...approvedDocs('p4'), 'cases/c1': { id: 'c1', meta: { name: '示範山' }, missing: { name: LOST }, ...kit.ACL } });
  await job('call~c1', 'call');
  await job('change~c1~2', 'change');
  await job('result~c1~p4~1~2', 'result', { personId: 'p4' });
  await job('signup~c1~p4~1', 'signup', { personId: 'p4' });
  const g = gas(fakeFcm((f) => f === fid('other') && [500, 'INTERNAL']));
  run(g);
  assert.ok(g.sent.length >= 5);
  assert.doesNotMatch(JSON.stringify(g.sent), new RegExp(`${LOST}|700|300|虛構p4`));
  assert.ok(g.logs.length);
  assert.doesNotMatch(g.logs.join('\n'), /虛構|example|-xxx|內部說明/);
});

// ---------- 每日工作 ----------

const expiry = (pid, date, x = {}) => k.put({ [`peoplePrivate/${pid}`]: { ...kit.privOf(pid), expiry: date, ...x } });

test('到期前 90 天且積分不足：每段效期只提醒一次；沒開啟通知的先不記，之後開啟還會提醒', async () => {
  await phones('fresh');
  await expiry('p4', day(90));
  await expiry('p5', day(90));
  await expiry('p1', day(91));
  const fcm = fakeFcm();
  run(dailyGas(day(0), fcm));
  run(gas(fcm));
  assert.deepEqual(fcm.sent.map((s) => [s.fid, s.title]), [[fid('fresh'), '效期快到了']]);
  run(dailyGas(day(1), fcm));
  run(gas(fcm));
  assert.equal(fcm.sent.length, 1);
  await phones('other');
  run(dailyGas(day(1), fcm));
  run(gas(fcm));
  assert.deepEqual(fcm.sent.map((s) => s.fid), [fid('fresh'), fid('other')]);
});

test('積分夠了就不提醒；剛展延的通知一次', async () => {
  await phones('fresh', 'other');
  await expiry('p4', day(30));
  await k.put({ 'people/p4': { name: '虛構p4', cohort: 3, points: 12, periodPoints: 12 } });
  await expiry('p5', day(1000), { extendedAt: ago(HOUR) });
  const fcm = fakeFcm();
  for (let i = 0; i < 2; i++) {
    run(dailyGas(day(0), fcm));
    run(gas(fcm));
  }
  assert.deepEqual(fcm.sent.map((s) => [s.fid, s.title]), [[fid('other'), '效期已展延']]);
});

const three = async (pid) => (await Promise.all(['insurance', 'insuranceMine', 'insuranceStatus'].map((c) => k.read(`${c}/${pid}`)))).filter(Boolean).length;
const lastYear = (n) => `${Number(day(n).slice(0, 4)) - 1}${day(n).slice(4)}`;

test('保險資料：過期滿一年才刪三份並留紀錄；差一天、還有效、沒有效期都不刪', async (t) => {
  if (day(0).endsWith('02-29') || day(-1).endsWith('02-29')) return t.skip('閏日沒有去年的同一天');
  await expiry('p1', lastYear(-1));
  await expiry('p2', lastYear(0));
  await expiry('p3', day(300));
  await expiry('p4', null);
  await k.seed((db) => deleteDoc(ref(db, 'peoplePrivate/p5')));
  run(dailyGas());
  assert.deepEqual(await Promise.all(['p1', 'p2', 'p3', 'p4', 'p5'].map(three)), [0, 3, 3, 3, 3]);
  const logs = (await all('audit')).filter((a) => a.action === 'insurance.expire' && a.target === 'p1');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].by, 'backend');
  assert.ok(logs[0].at);
  assert.ok(await k.read('people/p1')); // 名冊不動
});

test('過期很久但在還沒結案的召集裡：保險還要用，先不刪；結案後才刪', async () => {
  await expiry('p6', lastYear(-100));
  await k.put({ 'cases/c1/signups/p6': signupDoc('leader', 'p6', { kind: 'added', reason: '虛構原因' }) });
  run(dailyGas());
  assert.equal(await three('p6'), 3);
  await k.put({ 'cases/c1': { id: 'c1', ...kit.ACL, closedAtMs: 1 } });
  run(dailyGas(day(1)));
  assert.equal(await three('p6'), 0);
});

test('保險資料一天最多刪 20 人，還有的話通知管理員，隔天接著刪', async () => {
  await phones('admin');
  const docs = {};
  for (let i = 0; i < 23; i++) {
    docs[`peoplePrivate/x${i}`] = { ...kit.privOf('p1'), expiry: lastYear(-50) };
    docs[`insurance/x${i}`] = insuranceOf('admin');
    docs[`insuranceMine/x${i}`] = mineOf();
    docs[`insuranceStatus/x${i}`] = { filled: true };
  }
  await k.put(docs);
  await expiry('p6', day(300));
  const fcm = fakeFcm();
  run(dailyGas(day(0), fcm));
  const left = async () => (await all('insurance')).filter((d) => d.id.startsWith('x')).length;
  assert.equal(await left(), 3);
  run(gas(fcm));
  assert.deepEqual(fcm.sent.map((s) => s.fid), [fid('admin')]);
  assert.match(fcm.sent[0].body, /3 人/);
  run(dailyGas(day(1), fcm));
  assert.equal(await left(), 0);
});

test('簽名圖檔：案件結案或已刪除才刪，同意紀錄都留著', async () => {
  const docs = {};
  for (const c of ['c1', 'c2', 'c3']) {
    docs[`signatures/${c}_p4_1`] = { caseId: c, personId: 'p4' };
    docs[`signatureImages/${c}_p4_1`] = { caseId: c, image: 'data:image/png;base64,AAAA' };
  }
  await k.put({ ...docs, 'cases/c2': { id: 'c2', closedAtMs: Date.now() } });
  let bytes = '';
  run(dailyGas(day(0), { sent: [], fetch: (c) => {
    const r = emulator(c);
    bytes += r.text;
    return r;
  } }));
  assert.deepEqual((await all('signatureImages')).map((d) => d.id), ['c1_p4_1']);
  assert.equal((await all('signatures')).length, 3);
  assert.doesNotMatch(bytes, /base64/); // 不用把圖檔下載下來
});

test('簽名圖檔：查到之後、刪之前剛好重新開案，就不刪', async () => {
  await k.put({ 'cases/c1': { id: 'c1', closedAtMs: 1 }, 'signatureImages/c1_p4_1': { caseId: 'c1', image: 'x' } });
  let opened = false;
  run(dailyGas(day(0), { sent: [], fetch: (c) => {
    if (!opened && c.kind === 'beginTransaction') {
      opened = true;
      changeNow(P, 'cases/c1', { closedAtMs: { nullValue: null } });
    }
    return emulator(c);
  } }));
  assert.ok(opened);
  assert.equal((await all('signatureImages')).length, 1);
});

test('每日工作 9 點以後才做，一天一次；其中一項失敗，其他照做，最多試 3 次', async () => {
  await k.put({ 'cases/c1': { id: 'c1', closedAtMs: 1 }, 'signatureImages/c1_p4_1': { caseId: 'c1', image: 'x' } });
  const early = gas(fakeFcm(), { daily: true });
  early.ctx.setClock(() => Date.parse(`${day(0)}T08:59:00+08:00`));
  run(early);
  assert.equal((await all('signatureImages')).length, 1);
  const asks = (c, name) => c.kind === 'runQuery' && c.body.structuredQuery.from[0].collectionId === name;
  let tries = 0;
  const g = dailyGas(day(0), { sent: [], fetch: (c) => {
    if (!asks(c, 'insurance')) return emulator(c);
    tries++;
    return { status: 500, text: '{}' };
  } });
  for (let i = 0; i < 5; i++) run(g);
  assert.equal(tries, 3);
  assert.equal((await all('signatureImages')).length, 0);
  assert.equal(g.calls.filter((c) => asks(c, 'signatureImages')).length, 1);
});

// ---------- 審查後補的 ----------

test('單支手機被推播服務拒絕（憑證不符）：算那支失敗，其他人和其他通知照發', async () => {
  await phones('fresh', 'other', 'leader');
  await k.put(approvedDocs('p4'));
  await job('call~c1', 'call');
  await job('signup~c1~p4~1', 'signup', { personId: 'p4' });
  const g = gas(fakeFcm((f) => ({ [fid('fresh')]: [401, 'THIRD_PARTY_AUTH_ERROR'], [fid('other')]: [403, 'THIRD_PARTY_PERMISSION_DENIED'] })[f]));
  run(g);
  assert.deepEqual(await jobOf('call~c1'), done(1, 2));
  assert.deepEqual(await jobOf('signup~c1~p4~1'), done(1));
});

test('同一批有人收到，就不是整個專案沒有權限：只有回 403 的那支重試', async () => {
  await phones('fresh', 'other');
  await job('call~c1', 'call');
  const fcm = fakeFcm((f) => f === fid('fresh') && [403]);
  for (let i = 0; i < 4; i++) run(gas(fcm));
  assert.equal(fcm.sent.filter((s) => s.fid === fid('fresh')).length, 3);
  assert.deepEqual(await jobOf('call~c1'), done(1, 1));
});

test('沒有發送權限時，15 分鐘內不再試，省下讀取次數；重新執行 setup 就恢復', async () => {
  await phones('fresh');
  await job('call~c1', 'call');
  let bad = true;
  const fcm = fakeFcm(() => bad && [403]);
  const g = gas(fcm);
  let t = Date.now();
  g.ctx.setClock(() => t);
  run(g);
  t += 14 * 60000;
  run(g);
  assert.equal(fcm.sent.length, 1);
  t += 2 * 60000;
  run(g);
  assert.equal(fcm.sent.length, 2);
  bad = false;
  g.ctx.setup();
  run(g);
  assert.deepEqual(await jobOf('call~c1'), done(1));
});

test('只通知少數人時，不讀整份名單與全部手機', async () => {
  await crowd(80);
  await phones('fresh', 'leader');
  await k.put(approvedDocs('p4'));
  await job('result~c1~p4~1~2', 'result', { personId: 'p4' });
  await job('signup~c1~p4~1', 'signup', { personId: 'p4' });
  const g = gas();
  run(g);
  assert.deepEqual(to(g), ['fresh', 'leader']);
  const whole = g.calls.filter((c) => c.kind === 'runQuery' && ['members', 'devices'].includes(c.body.structuredQuery.from[0].collectionId) && !c.body.structuredQuery.where);
  assert.equal(whole.length, 0);
});

test('重試之前名單有變：已經被移除的人不再收到', async () => {
  await phones('fresh');
  await k.put(approvedDocs('p4'));
  await job('change~c1~2', 'change');
  run(gas(fakeFcm(() => [503, 'UNAVAILABLE'])));
  await k.put({ 'cases/c1/signups/p4': signupDoc('fresh', 'p4', { status: 'removed' }) });
  const g = gas();
  run(g);
  assert.deepEqual(to(g), []);
  assert.equal((await jobOf('change~c1~2')).status, 'done');
});

test('連續改了兩次集合資訊：只發最新的一則', async () => {
  await phones('fresh');
  await k.put(approvedDocs('p4'));
  await job('change~c1~2', 'change', { at: ago(60000) });
  await job('change~c1~3', 'change', { at: ago(1000) });
  const g = gas();
  run(g);
  assert.equal(g.sent.length, 1);
  assert.equal((await jobOf('change~c1~2')).status, 'skipped');
  assert.deepEqual(await jobOf('change~c1~3'), done(1));
});

for (const [name, setup, change] of [
  ['剛被加入召集', {}, () => changeNow(P, 'cases/c1/signups/p6', { personId: { stringValue: 'p6' }, status: { stringValue: 'pending' }, kind: { stringValue: 'added' } })],
  ['案件剛重新開案', { 'cases/c1': { id: 'c1', ...kit.ACL, closedAtMs: 1 }, 'cases/c1/signups/p6': signupDoc('leader', 'p6') }, () => changeNow(P, 'cases/c1', { closedAtMs: { nullValue: null } })],
]) {
  test(`保險資料：查到之後、刪之前${name}，就不刪`, async () => {
    await expiry('p6', lastYear(-100));
    await k.put(setup);
    let changed = false;
    run(dailyGas(day(0), { sent: [], fetch: (c) => {
      if (!changed && c.kind === 'beginTransaction') {
        changed = true;
        change();
      }
      return emulator(c);
    } }));
    assert.ok(changed);
    assert.equal(await three('p6'), 3);
  });
}

test('刪到一半出錯再重試：同一天合計還是最多 20 人；失敗的交易會收尾', async () => {
  const docs = {};
  for (let i = 0; i < 30; i++) {
    docs[`peoplePrivate/x${i}`] = { ...kit.privOf('p1'), expiry: lastYear(-50) };
    docs[`insurance/x${i}`] = insuranceOf('admin');
  }
  await k.put(docs);
  await expiry('p6', day(300));
  let n = 0;
  const g = dailyGas(day(0), { sent: [], fetch: (c) => (c.kind === 'commit' && c.body.transaction && ++n === 11 ? { status: 500, text: '{}' } : emulator(c)) });
  for (let i = 0; i < 3; i++) run(g);
  assert.ok(g.calls.some((c) => c.kind === 'rollback'));
  assert.equal((await all('insurance')).filter((d) => d.id.startsWith('x')).length, 10);
});

// ---------- 個別加入者的聯絡資料 ----------

const added = (pid, x = {}) => ({ [`cases/c1/signups/${pid}`]: signupDoc('leader', pid, { kind: 'added', reason: '虛構原因', ...x }) });

test('帶隊官加入的人：只補需要的欄位；再執行一次不變；本人剛寫的不蓋掉', async () => {
  await expiry('p4', day(300), { validFrom: '2026-02-01', email: mail('fresh') });
  await expiry('p5', null);
  await k.put({ ...added('p4'), ...added('p5'), ...added('p2'), 'cases/c1/contacts/p2': { phone: '0900000006' } });
  const g = gas();
  run(g);
  assert.deepEqual(await k.read('cases/c1/contacts/p4'), { ...kit.contactOf(), expiry: day(300), validFrom: '2026-02-01' });
  assert.deepEqual(await k.read('cases/c1/contacts/p5'), kit.contactOf());
  assert.deepEqual(await k.read('cases/c1/contacts/p2'), { phone: '0900000006' });
  const again = gas();
  run(again);
  assert.ok(!again.calls.some((c) => c.kind === 'commit' && JSON.stringify(c.body).includes('/contacts/')));
  assert.doesNotMatch(g.logs.join('\n'), /虛構|0900/);
});

test('自己報名、非搜救員、已取消的不補；取消了但有出勤的要補', async () => {
  await k.put({
    'cases/c1/signups/p4': signupDoc('fresh', 'p4'),
    'cases/c1/signups/guest-1': signupDoc('leader', 'p4', { kind: 'guest' }),
    ...added('p5', { status: 'removed' }),
    ...added('p3', { status: 'cancelled' }),
    'cases/c1/served/p3': kit.servedDoc('leader', 'p3', { [day(-1)]: 'field' }),
  });
  run(gas());
  assert.deepEqual((await all('cases/c1/contacts')).map((d) => d.id), ['p3']);
});

test('補完後帶隊官可以核定補貼', async () => {
  const actual = { [day(0)]: 'field' };
  await k.put({ ...added('p4', { status: 'approved', approvedDates: [day(0)], dates: [day(0)] }), 'cases/c1/served/p4': kit.servedDoc('leader', 'p4', actual) });
  run(gas());
  assert.deepEqual(await k.read('cases/c1/contacts/p4'), contactDoc('p4'));
  await k.run('leader', finalize('leader', 'p4', actual));
});

test('結束報名後改集合地點，已核准的人仍會收到', async () => {
  await phones('fresh', 'other');
  await k.put({ ...approvedDocs('p4'), 'notices/c1': noticeOf('leader', { status: 'ended' }) });
  await job('change~c1~2', 'change');
  const g = gas();
  run(g);
  assert.deepEqual(to(g), ['fresh']);
});

test('第二梯：通知只給這一梯的人，連結到這一梯；聯絡資料和保險資料也看得到第二梯', async () => {
  await phones('fresh', 'other', 'leader');
  const T2 = 'c1.2';
  await k.put({
    ...approvedDocs('p4'), [`notices/${T2}`]: kit.laterNotice('leader', T2),
    'cases/c1/signups/p5.2': signupDoc('other', 'p5', { status: 'approved', approvedDates: kit.DATES, kind: 'added', reason: '虛構原因' }),
  });
  await job(`change~${T2}~2`, 'change', { trip: T2 });
  await job('change~c1~5', 'change'); // 不同梯的變更各發各的
  await job(`signup~${T2}~p5~1`, 'signup', { trip: T2, personId: 'p5' });
  await job(`change~${T2}~9`, 'change', { trip: 'c2' }); // 梯次和案件對不上
  const g = gas();
  run(g);
  assert.deepEqual(g.sent.map((s) => [s.fid.split('-')[0], s.url]).sort(), [['fresh', '#/callout?id=c1'], ['leader', `#/callout?id=${T2}`], ['other', `#/callout?id=${T2}`]].sort());
  assert.match(g.sent.find((s) => s.fid === fid('other')).title, /第二梯/);
  assert.equal((await k.read('cases/c1/contacts/p5')).trip, T2);
  await expiry('p5', lastYear(-100));
  run(dailyGas(day(0)));
  assert.equal(await three('p5'), 3); // 第二梯還在用，不能刪
});
