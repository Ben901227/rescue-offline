// 後端程式對本機模擬器的讀寫：npm run test:rules。人物與號碼全部虛構
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, Timestamp } from 'firebase/firestore';
import { loadGas, emulator } from '../tests/fixtures/gasEnv.mjs';

const A = 'a@example.com';
const B = 'b@example.com';
const STAFF = 'staff@example.com';
const OLD = Timestamp.fromMillis(Date.now() - 3600000);
const PHONE = '0912345678';
const BIRTHDAY = '1990-01-02';

let env;
const db = (fn) => env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); });
const put = (path, data) => db((d) => setDoc(doc(d, path), data));
const patch = (path, data) => db((d) => updateDoc(doc(d, path), data));
async function get(path) {
  let out;
  await db(async (d) => { out = (await getDoc(doc(d, path))).data(); });
  return out;
}
async function all(name) {
  let out;
  await db(async (d) => { out = (await getDocs(collection(d, name))).docs.map((x) => ({ id: x.id, ...x.data() })); });
  return out;
}

async function addPerson(pid, { name = '王小明', cohort = 6, phone = PHONE, birthday = BIRTHDAY, email = null, base = { start: '2024-05-01', expiry: '2027-05-01' }, expiry = base.expiry } = {}) {
  await put(`people/${pid}`, { name, cohort, note: '備註', points: 0, periodPoints: 0 });
  await put(`peoplePrivate/${pid}`, { email, phone, emergency: { name: '王大明', phone: '0900000000', relation: '父' }, base, start: base.start, expiry });
  if (birthday) await put(`insurance/${pid}`, { birthday });
}
const apply = (email, x = {}) => put(`bindRequests/${email}`, { name: '王小明', cohort: 6, phone: PHONE, birthday: BIRTHDAY, status: 'pending', at: OLD, ...x });
const addPoint = (id, personId, points, x = {}) => put(`points/${id}`, { personId, activityId: 'a1', name: '複訓', date: '2025-01-10', category: 'retrain', days: points, points, by: STAFF, changedAt: OLD, ...x });
const run = (g) => ({ ...g.ctx.runPending() });
const snapshot = async () => Object.fromEntries(await Promise.all(['members', 'people', 'peoplePrivate', 'insurance', 'bindRequests', 'audit', 'points'].map(async (c) => [c, await all(c)])));

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-gas', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await put('settings/access', { cases: 'restricted' });
});

test('四項全對：名單、Gmail、申請、紀錄一次寫好，手機與生日從申請刪掉', async () => {
  await addPerson('p1');
  await apply(A);
  const g = loadGas({ fetch: emulator });
  assert.deepEqual(run(g), { bound: 1, settled: 0, failed: 0 });
  const m = await get(`members/${A}`);
  assert.equal(m.role, 'member');
  assert.equal(m.name, '王小明');
  assert.equal(m.personId, 'p1');
  assert.equal(m.via, 'bind');
  assert.equal(m.validUntil.toDate().toISOString(), '2027-05-01T16:00:00.000Z'); // 到期日隔天 00:00（台灣時間）
  const priv = await get('peoplePrivate/p1');
  assert.equal(priv.email, A);
  assert.equal(priv.phone, PHONE); // 其他欄位都還在
  assert.equal(priv.emergency.name, '王大明');
  assert.deepEqual(await get(`bindRequests/${A}`), { name: '王小明', cohort: 6, status: 'linked', personId: 'p1', at: OLD });
  const [log, ...rest] = await all('audit');
  assert.equal(rest.length, 0);
  assert.deepEqual([log.by, log.action, log.target, log.detail], ['backend', 'bind.auto', A, { result: 'linked', personId: 'p1' }]);
  assert.ok(log.at instanceof Timestamp);
  // 這四份在同一次提交
  const commits = g.calls.filter((c) => c.kind === 'commit').map((c) => c.body.writes.map((w) => w.update.name.split('/documents/')[1].split('/')[0]));
  assert.equal(commits.filter((x) => ['members', 'peoplePrivate', 'bindRequests', 'audit'].every((k) => x.includes(k))).length, 1);
  // 核對用的寫回沒有動到其他欄位
  assert.deepEqual(await get('insurance/p1'), { birthday: BIRTHDAY });
  assert.deepEqual(await get('people/p1'), { name: '王小明', cohort: 6, note: '備註', points: 0, periodPoints: 0 });
  assert.deepEqual(await get('settings/access'), { cases: 'restricted' });
});

test('原本在名單內的人只加編號與效期，身分和其他欄位不變', async () => {
  await addPerson('p1');
  await put(`members/${STAFF}`, { role: 'staff', name: '小明', insurer: true, addedBy: 'x' });
  await apply(STAFF);
  run(loadGas({ fetch: emulator }));
  const { validUntil, ...m } = await get(`members/${STAFF}`);
  assert.deepEqual(m, { role: 'staff', name: '小明', insurer: true, addedBy: 'x', personId: 'p1' });
  assert.ok(validUntil);
});

test('各錯一項：申請只看得到資料不符和次數，什麼都沒綁', async () => {
  await addPerson('p1');
  for (const x of [{ name: '王大明' }, { cohort: 5 }, { phone: '0900000001' }, { birthday: '1990-01-03' }]) {
    await apply(A, { ...x, attempts: 1 });
    run(loadGas({ fetch: emulator }));
    assert.deepEqual(await get(`bindRequests/${A}`), { name: '王小明', cohort: 6, ...('name' in x || 'cohort' in x ? x : {}), status: 'mismatch', attempts: 2, at: OLD });
  }
  assert.equal(await get(`members/${A}`), undefined);
  assert.equal((await get('peoplePrivate/p1')).email, null);
});

test('不管什麼原因，申請人看到的都是資料不符；真正原因只寫在管理員才看得到的紀錄', async () => {
  await addPerson('p1', { email: B });
  await apply(A);
  await apply('c@example.com', { name: '李大華', phone: '0987654321' });
  await apply('d@example.com', { birthday: '1990-01-03' });
  run(loadGas({ fetch: emulator }));
  for (const who of [A, 'c@example.com', 'd@example.com']) {
    const { name, ...r } = await get(`bindRequests/${who}`);
    assert.deepEqual(r, { cohort: 6, status: 'mismatch', attempts: 1, at: OLD });
  }
  assert.equal((await get('peoplePrivate/p1')).email, B);
  assert.deepEqual((await all('audit')).map((x) => x.detail.reason).sort(), ['notFound', 'taken', 'wrong']);
});

test('第 5 次轉人工：手機與生日留給管理員比對，原因不寫在申請裡', async () => {
  await addPerson('p1', { email: B });
  await apply(A, { attempts: 4 });
  run(loadGas({ fetch: emulator }));
  assert.deepEqual(await get(`bindRequests/${A}`), { name: '王小明', cohort: 6, phone: PHONE, birthday: BIRTHDAY, status: 'manual', attempts: 5, at: OLD });
  assert.equal((await all('audit'))[0].detail.reason, 'taken');
});

test('第 5 次錯轉人工', async () => {
  await addPerson('p1');
  await apply(A, { attempts: 4, cohort: 5 });
  run(loadGas({ fetch: emulator }));
  const r = await get(`bindRequests/${A}`);
  assert.deepEqual([r.status, r.attempts], ['manual', 5]);
});

test('還沒切換時，名單外的帳號不會自動開通；沒有設定也一樣', async () => {
  await addPerson('p1');
  for (const reset of [() => put('settings/access', { cases: 'open' }), () => db((d) => deleteDoc(doc(d, 'settings/access')))]) {
    await reset();
    await apply(A);
    run(loadGas({ fetch: emulator }));
    assert.equal((await get(`bindRequests/${A}`)).status, 'manual');
    assert.equal(await get(`members/${A}`), undefined);
  }
});

test('名單上已有別的帳號用這個人員編號：就算人員檔沒記到 Gmail，也不能再綁', async () => {
  await addPerson('p1');
  await put(`members/${B}`, { role: 'member', personId: 'p1' });
  await apply(A);
  run(loadGas({ fetch: emulator }));
  assert.equal((await get(`bindRequests/${A}`)).status, 'mismatch');
});

test('兩個帳號申請同一人：只有一個成功，另一個資料不符', async () => {
  await addPerson('p1');
  await apply(A);
  await apply(B);
  assert.equal(run(loadGas({ fetch: emulator })).bound, 1);
  const status = [(await get(`bindRequests/${A}`)).status, (await get(`bindRequests/${B}`)).status];
  assert.deepEqual(status.sort(), ['linked', 'mismatch']);
  assert.equal((await all('members')).length, 1);
});

test('兩份程式同時處理：讀完到寫入之間被別人綁走，就重讀再判斷', async () => {
  await addPerson('p1');
  await apply(A);
  await apply(B);
  const other = loadGas({ fetch: emulator });
  let raced = false;
  const g = loadGas({
    fetch(call) {
      if (call.kind === 'commit' && !raced) {
        raced = true; // 第一次要寫入前，另一份先全部做完
        assert.equal(run(other).bound, 1);
      }
      return emulator(call);
    },
  });
  assert.equal(run(g).failed, 0);
  assert.ok(raced);
  assert.deepEqual([(await get(`bindRequests/${A}`)).status, (await get(`bindRequests/${B}`)).status].sort(), ['linked', 'mismatch']);
  assert.equal((await all('members')).length, 1);
  assert.equal((await all('audit')).length, 2);
});

test('寫入前名單剛好被加進這個帳號：不會蓋掉管理員設的身分', async () => {
  await addPerson('p1');
  await apply(A);
  let raced = false;
  const g = loadGas({
    fetch(call) {
      if (call.kind === 'commit' && !raced) {
        raced = true;
        emulator({ url: call.url, body: { writes: [{ update: { name: `projects/demo-gas/databases/(default)/documents/members/${A}`, fields: { role: { stringValue: 'staff' } } } }] } });
      }
      return emulator(call);
    },
  });
  assert.equal(run(g).bound, 1);
  const m = await get(`members/${A}`);
  assert.deepEqual([m.role, m.personId], ['staff', 'p1']);
});

test('連續執行兩次：第二次只有查詢和更新執行時間，資料完全不變', async () => {
  await addPerson('p1');
  await addPerson('p2', { name: '李大華', phone: '0987654321' });
  await apply(A);
  await apply(B, { name: '李大華', phone: '0987654321', cohort: 5 });
  await addPoint('x1', 'p2', 12);
  const g = loadGas({ fetch: emulator });
  run(g);
  const first = await snapshot();
  assert.equal((await get(`bindRequests/${B}`)).attempts, 1);
  g.calls.length = 0;
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 0 });
  assert.deepEqual(await snapshot(), first);
  const writes = g.calls.filter((c) => c.kind !== 'runQuery');
  assert.deepEqual(writes.map((c) => c.kind), ['commit']);
  assert.deepEqual(writes[0].body.writes.map((w) => w.update.name.split('/documents/')[1]), ['settings/backend']);
});

test('滿 12 分展延，同時更新名單的效期；作廢後縮回來', async () => {
  await addPerson('p1', { email: A });
  await put(`members/${A}`, { role: 'staff', personId: 'p1', name: '小明' });
  await addPoint('x1', 'p1', 12);
  await addPoint('x2', 'p1', 3, { date: '2028-01-01' });
  const g = loadGas({ fetch: emulator });
  assert.equal(run(g).settled, 1);
  let priv = await get('peoplePrivate/p1');
  assert.deepEqual([priv.start, priv.expiry, priv.phone], ['2027-05-01', '2030-05-01', PHONE]);
  assert.ok(priv.extendedAt instanceof Timestamp);
  let person = await get('people/p1');
  assert.deepEqual([person.points, person.periodPoints, person.name, person.note], [15, 3, '王小明', '備註']);
  assert.ok(person.updatedAt instanceof Timestamp);
  let m = await get(`members/${A}`);
  assert.deepEqual([m.role, m.name, m.validUntil.toDate().toISOString()], ['staff', '小明', '2030-05-01T16:00:00.000Z']);

  await patch('points/x1', { voidedAt: Timestamp.now(), changedAt: Timestamp.now() });
  run(g);
  priv = await get('peoplePrivate/p1');
  assert.deepEqual([priv.start, priv.expiry, 'extendedAt' in priv], ['2024-05-01', '2027-05-01', false]);
  person = await get('people/p1');
  assert.deepEqual([person.points, person.periodPoints], [3, 0]);
  m = await get(`members/${A}`);
  assert.equal(m.validUntil.toDate().toISOString(), '2027-05-01T16:00:00.000Z');
});

test('名單上的帳號已經換成別的人員編號：不改他的效期', async () => {
  await addPerson('p1', { email: A });
  await put(`members/${A}`, { role: 'member', personId: 'p9' });
  await addPoint('x1', 'p1', 12);
  run(loadGas({ fetch: emulator }));
  assert.deepEqual(await get(`members/${A}`), { role: 'member', personId: 'p9' });
  assert.equal((await get('peoplePrivate/p1')).expiry, '2030-05-01');
});

test('只重算積分有變的人', async () => {
  await addPerson('p1');
  await addPerson('p2', { name: '李大華' });
  await addPoint('x1', 'p1', 2);
  await addPoint('x2', 'p2', 2);
  const g = loadGas({ fetch: emulator });
  assert.equal(run(g).settled, 2);
  await addPoint('x3', 'p2', 1, { changedAt: Timestamp.now() });
  g.calls.length = 0;
  assert.equal(run(g).settled, 1);
  assert.doesNotMatch(JSON.stringify(g.calls.map((c) => c.body)), /p1/);
  assert.equal((await get('people/p2')).points, 3);
});

test('時間較早、但上次還沒看到的積分，下次會補算', async () => {
  await addPerson('p1');
  await addPoint('x1', 'p1', 2, { changedAt: Timestamp.now() });
  const g = loadGas({ fetch: emulator });
  run(g);
  await addPoint('x2', 'p1', 2, { changedAt: Timestamp.fromMillis(Date.now() - 30000) });
  run(g);
  assert.equal((await get('people/p1')).points, 4);
});

test('一位算不出來：其他人照算，處理時間不推進；修好後補算，已算好的不重讀', async () => {
  await addPerson('p1', { base: { start: '壞掉', expiry: '2027-05-01' } });
  await addPerson('p2', { name: '李大華' });
  await addPoint('x1', 'p1', 2);
  await addPoint('x2', 'p2', 2);
  const g = loadGas({ fetch: emulator });
  assert.deepEqual(run(g), { bound: 0, settled: 1, failed: 1 });
  const state = () => JSON.parse(g.store.get('POINTS'));
  assert.deepEqual([state().cursor.slice(0, 4), state().todo], ['1970', ['p1']]);
  assert.equal((await get('people/p2')).points, 2);
  const s = await get('settings/backend');
  assert.equal(s.failed, 1);
  assert.ok(s.lastRunAt instanceof Timestamp);
  await patch('peoplePrivate/p1', { base: { start: '2024-05-01', expiry: '2027-05-01' } });
  g.calls.length = 0;
  assert.deepEqual(run(g), { bound: 0, settled: 1, failed: 0 });
  assert.doesNotMatch(JSON.stringify(g.calls.map((c) => c.body)), /p2/);
  assert.deepEqual([state().cursor > '2026', state().todo], [true, []]);
  assert.equal((await get('people/p1')).points, 2);
});

test('一筆申請寫入失敗：其他申請照常處理，下次再試', async () => {
  await addPerson('p1');
  await addPerson('p2', { name: '李大華', phone: '0987654321' });
  await apply(A);
  await apply(B, { name: '李大華', phone: '0987654321' });
  let broken = true;
  const g = loadGas({ fetch: (c) => (broken && c.kind === 'commit' && JSON.stringify(c.body).includes(A) ? { status: 503, text: `{"error":{"status":"UNAVAILABLE","message":"王小明 ${PHONE}"}}` } : emulator(c)) });
  assert.deepEqual(run(g), { bound: 1, settled: 0, failed: 1 });
  assert.equal((await get(`bindRequests/${A}`)).status, 'pending');
  assert.equal((await get(`bindRequests/${B}`)).status, 'linked');
  broken = false;
  assert.deepEqual(run(g), { bound: 1, settled: 0, failed: 0 });
  assert.equal((await get(`bindRequests/${A}`)).status, 'linked');
  assert.doesNotMatch(g.logs.join('\n'), /王小明|李大華|0912|0987|1990/);
});

test('有人一直算不出來：不會每次重讀全部積分', async () => {
  await addPerson('p1', { base: { start: '壞掉', expiry: '2027-05-01' } });
  for (let i = 0; i < 5; i++) await addPoint(`x${i}`, 'p1', 1);
  let rows = 0;
  const g = loadGas({
    fetch(call) {
      const r = emulator(call);
      if (call.kind === 'runQuery') rows += JSON.parse(r.text).filter((x) => x.document).length;
      return r;
    },
  });
  run(g);
  rows = 0;
  assert.equal(run(g).failed, 1);
  assert.equal(rows, 0);
});

test('積分比人員檔先寫入：列為未完成，人員檔補上後會補算', async () => {
  await addPoint('x1', 'p1', 12);
  const g = loadGas({ fetch: emulator });
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 1 });
  assert.equal(await get('people/p1'), undefined);
  await addPerson('p1');
  assert.deepEqual(run(g), { bound: 0, settled: 1, failed: 0 });
  assert.equal((await get('peoplePrivate/p1')).expiry, '2030-05-01');
});

// 第一次寫入前先做 fn（模擬別人剛好同時在寫）
function raceOn(fn, match = () => true) {
  const r = { done: false };
  r.g = loadGas({
    fetch(call) {
      if (!r.done && call.kind === 'commit' && match(JSON.stringify(call.body))) {
        r.done = true;
        fn(call);
      }
      return emulator(call);
    },
  });
  return r;
}
const enc = (v) => (typeof v === 'number' ? { integerValue: String(v) } : { stringValue: v });
const write = (url, path, set) => emulator({ url, body: { writes: [{ update: { name: `projects/demo-gas/databases/(default)/documents/${path}`, fields: Object.fromEntries(Object.entries(set).map(([k, v]) => [k, enc(v)])) }, updateMask: { fieldPaths: Object.keys(set) } }] } });

test('讀完之後這個人才被別的帳號綁走（申請本身沒被動過）：不能蓋掉', async () => {
  await addPerson('p1');
  await apply(A);
  const r = raceOn(({ url }) => write(url, 'peoplePrivate/p1', { email: B }));
  assert.equal(run(r.g).bound, 0);
  assert.ok(r.done);
  assert.equal((await get('peoplePrivate/p1')).email, B);
  assert.equal(await get(`members/${A}`), undefined);
  assert.equal((await get(`bindRequests/${A}`)).status, 'mismatch');
});

test('寫入前設定被切回 open、期別或生日被改：都要重新判斷', async () => {
  for (const [path, set, status] of [['settings/access', { cases: 'open' }, 'manual'], ['people/p1', { cohort: 3 }, 'mismatch'], ['insurance/p1', { birthday: '1991-01-01' }, 'mismatch']]) {
    await put('settings/access', { cases: 'restricted' });
    await addPerson('p1');
    await apply(A);
    const r = raceOn(({ url }) => write(url, path, set));
    assert.equal(run(r.g).bound, 0, path);
    assert.ok(r.done);
    assert.equal((await get(`bindRequests/${A}`)).status, status);
    assert.equal(await get(`members/${A}`), undefined);
  }
});

test('重算時別人剛好也寫了分數：重讀再寫，不用舊的蓋掉', async () => {
  await addPerson('p1');
  await addPoint('x1', 'p1', 2);
  const r = raceOn(({ url }) => {
    write(url, 'points/x1', { points: 5 });
    write(url, 'people/p1', { points: 5, periodPoints: 5 });
  }, (body) => body.includes('people/p1'));
  run(r.g);
  assert.ok(r.done);
  assert.equal((await get('people/p1')).points, 5);
});

test('換不同帳號猜同一個人，合計錯 5 次後，填對也不自動綁定', async () => {
  await addPerson('p1');
  for (let i = 0; i < 5; i++) await apply(`x${i}@example.com`, { cohort: i });
  const g = loadGas({ fetch: emulator });
  run(g);
  assert.equal((await get('peoplePrivate/p1')).bindFails, 5);
  assert.ok((await all('audit')).every((x) => x.detail.near[0] === 'p1'));
  await apply(A);
  assert.equal(run(g).bound, 0);
  assert.equal((await get(`bindRequests/${A}`)).status, 'mismatch');
});

test('自己填錯幾次後填對：綁定成功，累計歸零', async () => {
  await addPerson('p1');
  await patch('peoplePrivate/p1', { bindFails: 2 });
  await apply(A);
  assert.equal(run(loadGas({ fetch: emulator })).bound, 1);
  assert.equal('bindFails' in (await get('peoplePrivate/p1')), false);
});

test('被移出名單的人、帳號已屬於別人的：四項全對也不綁定', async () => {
  await addPerson('p1', { email: A }); // 名冊記著這個 Gmail，但不在名單內
  await apply(A);
  await addPerson('p2', { name: '李大華', phone: '0987654321' });
  await put(`members/${B}`, { role: 'member', personId: 'p9' });
  await apply(B, { name: '李大華', phone: '0987654321' });
  await addPerson('p3', { name: '陳小美', phone: '0900000006' });
  await addPerson('p4', { name: '林小華', phone: '0900000007', email: 'c@example.com' });
  await apply('c@example.com', { name: '陳小美', phone: '0900000006' }); // 已移出，改用別人的資料
  assert.equal(run(loadGas({ fetch: emulator })).bound, 0);
  assert.deepEqual((await all('audit')).map((x) => x.detail.reason).sort(), ['accountLinked', 'accountLinked', 'removed']);
});

test('移出名單時從沒綁定過的人：換 Gmail 申請也不綁，真正原因只寫在紀錄', async () => {
  await addPerson('p1');
  await patch('peoplePrivate/p1', { bindHold: true });
  await apply(A);
  assert.equal(run(loadGas({ fetch: emulator })).bound, 0);
  assert.equal(await get(`members/${A}`), undefined);
  assert.equal((await get(`bindRequests/${A}`)).status, 'mismatch');
  assert.deepEqual((await all('audit')).map((x) => x.detail.reason), ['removed']);
});

test('時間不夠：沒做到的留到下次，不會漏', async () => {
  await addPerson('p1');
  await addPoint('x1', 'p1', 12);
  await addPerson('p2', { name: '李大華', phone: '0987654321' });
  await apply(A, { name: '李大華', phone: '0987654321' });
  let late = 0;
  const g = loadGas({ fetch: (c) => { late += 400000; return emulator(c); } });
  g.ctx.setClock(() => Date.now() + late);
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 0 });
  g.ctx.setClock(() => Date.now());
  assert.deepEqual(run(g), { bound: 1, settled: 1, failed: 0 });
});

test('調整過起算效期、但沒有因積分展延：不寫展延時間', async () => {
  await addPerson('p1', { base: { start: '2025-05-01', expiry: '2028-05-01' }, expiry: '2027-05-01' });
  await addPoint('x1', 'p1', 1);
  run(loadGas({ fetch: emulator }));
  const priv = await get('peoplePrivate/p1');
  assert.deepEqual([priv.expiry, 'extendedAt' in priv], ['2028-05-01', false]);
});
