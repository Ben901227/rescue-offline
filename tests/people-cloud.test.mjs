// 人員、活動、積分的讀寫：跑真正的 js/people.js，雲端換成記憶體版。人物都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, calls, cachedCols } from './fixtures/fakeFirebase.mjs';
import { net, resetNet, batches } from './fixtures/peopleFirebase.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';

const { OWNER_EMAIL } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const people = await import('../js/people.js');
cloud.start({ current: null, reload: async () => {} });

const STAFF = 'staff@example.com';
const MEMBER = 'ming@example.com';
const signIn = async (mail) => {
  await signInAs(mail);
  await wait();
  calls.length = 0;
};
const addPerson = (pid, name, x = {}) => {
  remote.set(`people/${pid}`, { name, cohort: 3, note: '', points: 0, periodPoints: 0, updatedAt: null, ...x.person });
  if (x.priv !== null) remote.set(`peoplePrivate/${pid}`, { email: '', phone: '0912345678', emergency: { name: '', phone: '', relation: '' }, base: { start: '2025-01-01', expiry: '2028-01-01', reason: '' }, start: '2025-01-01', expiry: '2028-01-01', ...x.priv });
};
const addPoint = (id, personId, points, x = {}) => remote.set(`points/${id}`, { personId, activityId: id, name: '秋季複訓', date: '2026-03-01', category: 'retrain', days: points, points, by: STAFF, at: '2026-03-02T00:00:00.000Z', changedAt: '2026-03-02T00:00:00.000Z', ...x });
const writes = () => calls.map((c) => `${c.op} ${c.path}`);
const audits = () => remote.ids('audit').map((id) => remote.get(`audit/${id}`));
const act = { name: '秋季複訓', date: '2026-10-10', category: 'coach', days: 2 };

beforeEach(async () => {
  navigator.onLine = true;
  cachedCols.clear();
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  remote.set(`members/${STAFF}`, { role: 'staff' });
  remote.set(`members/${MEMBER}`, { role: 'member', personId: 'p1' });
  addPerson('p1', '王小明');
  addPerson('p2', '林小華', { person: { cohort: 1 } });
  addPerson('p3', '陳阿山', { person: { cohort: null } });
  await wait();
});

test('listPeople：依期別、姓名排序，沒有期別的排最後；欄位固定', async () => {
  await signIn(STAFF);
  const list = await people.listPeople();
  assert.deepEqual(list.map((p) => p.id), ['p2', 'p1', 'p3']);
  assert.deepEqual(Object.keys(list[0]), ['id', 'name', 'cohort', 'note', 'points', 'periodPoints', 'updatedAt']);
});

test('listPeople：離線時給上次讀到的，並知道是什麼時候的；從沒讀過就說清楚，不要當成沒有人', async () => {
  await signIn(STAFF);
  cachedCols.add('people');
  await assert.rejects(people.listPeople(), /還沒有下載過/);
  cachedCols.clear();
  await people.listPeople();
  assert.equal(people.staleSince('people'), null);
  cachedCols.add('people');
  assert.equal((await people.listPeople()).length, 3);
  assert.match(people.staleSince('people'), /^\d{4}-/);
});

test('getPerson：幹部看得到效期與電話；隊員只看得到自己的', async () => {
  addPoint('a1_p1', 'p1', 2);
  addPoint('a1_p2', 'p2', 3);
  await signIn(STAFF);
  let r = await people.getPerson('p1');
  assert.equal(r.person.name, '王小明');
  assert.equal(r.priv.expiry, '2028-01-01');
  assert.deepEqual(r.points.map((p) => p.id), ['a1_p1']);
  await signIn(MEMBER);
  assert.equal((await people.getPerson('p1')).priv.phone, '0912345678');
  r = await people.getPerson('p2');
  assert.equal(r.priv, null);
  assert.equal(r.points.length, 1);
});

test('addActivity：3 人寫 1 筆活動與 3 筆積分，重送不會變多', async () => {
  await signIn(STAFF);
  const id = await people.addActivity({ ...act, id: 'a9' }, ['p1', 'p2', 'p3', 'p1']);
  assert.equal(id, 'a9');
  assert.deepEqual(remote.ids('points'), ['a9_p1', 'a9_p2', 'a9_p3']);
  const { at, changedAt, ...rest } = remote.get('points/a9_p1');
  assert.ok(at && changedAt);
  assert.deepEqual(rest, { personId: 'p1', activityId: 'a9', ...act, points: 6, by: STAFF });
  assert.deepEqual(batches, [4]);
  assert.equal(await people.addActivity({ ...act, id: 'a9' }, ['p1', 'p2', 'p3']), 'a9');
  assert.deepEqual(batches, [4]); // 已經都在了，沒有再送
  assert.equal(remote.ids('activities').length, 1);
});

test('addActivity：同一個編號但內容不同時不寫，避免活動和積分對不起來', async () => {
  await signIn(STAFF);
  await people.addActivity({ ...act, id: 'a9' }, ['p1']);
  await assert.rejects(people.addActivity({ ...act, days: 3, id: 'a9' }, ['p1', 'p2']), /已經登記過/);
  assert.deepEqual(remote.ids('points'), ['a9_p1']);
});

test('addActivity：前一次其實有送到，這次被拒絕，重讀後算成功；真的沒送到就要報錯', async () => {
  await signIn(STAFF);
  net.deny = true;
  await assert.rejects(people.addActivity({ ...act, id: 'a9' }, ['p1']), /沒有權限/);
  assert.deepEqual(remote.ids('points'), []);
  net.onCommit = () => {
    remote.set('activities/a9', { ...act, by: STAFF });
    remote.set('points/a9_p1', { activityId: 'a9', personId: 'p1' });
  };
  assert.equal(await people.addActivity({ ...act, id: 'a9' }, ['p1']), 'a9');
});

test('addActivity：超過 500 筆分批送；中途失敗後重送只補沒送到的', async () => {
  await signIn(STAFF);
  const many = Array.from({ length: 1100 }, (_, i) => `x${i}`);
  net.onCommit = (n) => (net.deny = n === 2);
  await assert.rejects(people.addActivity({ ...act, id: 'big' }, many), /再送一次/);
  assert.equal(remote.ids('points').length, 499);
  net.onCommit = null;
  net.deny = false;
  await people.addActivity({ ...act, id: 'big' }, many);
  assert.equal(remote.ids('points').length, 1100);
  assert.deepEqual(batches, [500, 500, 500, 101]);
});

test('addActivity：資料不對、沒選人、離線都不寫', async () => {
  await signIn(STAFF);
  for (const bad of [{ name: ' ' }, { date: '2026-02-30' }, { date: '2999-01-01' }, { category: 'party' }, { days: 0 }, { days: 1.5 }]) await assert.rejects(people.addActivity({ ...act, ...bad }, ['p1']));
  await assert.rejects(people.addActivity(act, []), /勾選/);
  navigator.onLine = false;
  await assert.rejects(people.addActivity(act, ['p1']), /離線/);
  assert.deepEqual(writes(), []);
});

test('等不到雲端確認時不會說成功', async (t) => {
  await signIn(STAFF);
  net.hang = true;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = people.addActivity(act, ['p1']);
  const got = assert.rejects(p, (e) => e.code === 'timeout' && /還沒收到/.test(e.message));
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(15000);
  await got;
});

test('voidPoint：要填原因；作廢和操作紀錄一起寫；不能作廢兩次', async () => {
  addPoint('a1_p1', 'p1', 2);
  await signIn(STAFF);
  await assert.rejects(people.voidPoint('a1_p1', '  '), /原因/);
  await people.voidPoint('a1_p1', '登記錯人');
  const got = remote.get('points/a1_p1');
  assert.equal(got.voidReason, '登記錯人');
  assert.equal(got.voidedBy, STAFF);
  assert.ok(got.voidedAt && got.changedAt !== '2026-03-02T00:00:00.000Z');
  assert.equal(got.points, 2);
  assert.deepEqual(batches, [2]);
  assert.equal(audits()[0].action, 'point.void');
  assert.equal(audits()[0].by, STAFF);
  await assert.rejects(people.voidPoint('a1_p1', '再一次'), /已經作廢/);
});

test('saveMyContact：只寫自己的電話與緊急聯絡人；沒有連到名冊時說清楚', async () => {
  await signIn(MEMBER);
  await people.saveMyContact({ phone: '0912-345-678', emergency: { name: '王大明', phone: '02 2345 6789', relation: '兄' } });
  const got = remote.get('peoplePrivate/p1');
  assert.equal(got.phone, '0912345678');
  assert.deepEqual(got.emergency, { name: '王大明', phone: '0223456789', relation: '兄' });
  assert.equal(got.expiry, '2028-01-01');
  assert.deepEqual(writes(), ['update peoplePrivate/p1']);
  await assert.rejects(people.saveMyContact({ phone: '0912345', emergency: {} }), /手機號碼/);
  await signIn(STAFF);
  await assert.rejects(people.saveMyContact({ phone: '0912345678', emergency: {} }), /名冊/);
});

test('savePerson：改姓名、期別、備註，不動分數，並留下改之前的內容', async () => {
  addPerson('p1', '王小明', { person: { points: 7 } });
  await signIn(OWNER_EMAIL);
  await people.savePerson('p1', { name: ' 王曉明 ', cohort: 4, note: '幹部' });
  const got = remote.get('people/p1');
  assert.deepEqual([got.name, got.cohort, got.note, got.points], ['王曉明', 4, '幹部', 7]);
  assert.deepEqual(audits()[0].detail, { before: { name: '王小明', cohort: 3, note: '' }, after: { name: '王曉明', cohort: 4, note: '幹部' } });
  await assert.rejects(people.savePerson('p1', { name: '', cohort: 4, note: '' }), /姓名/);
});

test('settleAll 預覽：列出會改變的人，沒有任何寫入', async () => {
  addPoint('a1_p1', 'p1', 12);
  addPoint('a2_p2', 'p2', 3);
  await signIn(OWNER_EMAIL);
  const rows = await people.settleAll({ write: false });
  assert.deepEqual(rows.map((r) => r.pid), ['p2', 'p1']);
  const r = rows.find((x) => x.pid === 'p1');
  assert.deepEqual(r.before, { start: '2025-01-01', expiry: '2028-01-01', points: 0, periodPoints: 0 });
  assert.deepEqual(r.after, { start: '2028-01-01', expiry: '2031-01-01', points: 12, periodPoints: 0 });
  assert.deepEqual(writes(), []);
  assert.deepEqual(batches, []);
});

test('settleAll 寫入：同時更新效期、總分和帳號的期限，並留下紀錄；再按一次沒有要改的', async () => {
  addPoint('a1_p1', 'p1', 12);
  remote.set(`members/${MEMBER}`, { role: 'member', personId: 'p1', via: 'batch', name: '王小明' });
  await signIn(OWNER_EMAIL);
  await people.settleAll({ write: true });
  assert.deepEqual([remote.get('people/p1').points, remote.get('people/p1').periodPoints], [12, 0]);
  const priv = remote.get('peoplePrivate/p1');
  assert.deepEqual([priv.start, priv.expiry, priv.phone], ['2028-01-01', '2031-01-01', '0912345678']);
  assert.ok(priv.extendedAt);
  assert.deepEqual(priv.base, { start: '2025-01-01', expiry: '2028-01-01', reason: '' });
  const m = remote.get(`members/${MEMBER}`);
  assert.equal(new Date(m.validUntil).toISOString(), '2031-01-01T16:00:00.000Z'); // 到期日隔天 00:00（台灣時間）
  assert.equal(m.name, '王小明');
  assert.equal('via' in m, false); // 標記還在的話，規則不讓改
  assert.equal(audits().filter((a) => a.action === 'settle').length, 1);
  assert.deepEqual(await people.settleAll({ write: false }), []);
});

test('settleAll：積分作廢後效期縮回來，也不再標「剛展延」', async () => {
  addPerson('p1', '王小明', { person: { points: 12 }, priv: { start: '2028-01-01', expiry: '2031-01-01', extendedAt: '2026-05-01T00:00:00.000Z' } });
  addPoint('a1_p1', 'p1', 12, { voidedAt: '2026-06-01T00:00:00.000Z' });
  await signIn(OWNER_EMAIL);
  await people.settleAll({ write: true });
  const priv = remote.get('peoplePrivate/p1');
  assert.deepEqual([priv.start, priv.expiry], ['2025-01-01', '2028-01-01']);
  assert.equal('extendedAt' in priv, false);
});

test('settleAll：帳號期限和效期對不上也會補；第一位管理員的帳號規則不讓改，略過；別人的帳號不動', async () => {
  remote.set(`members/${OWNER_EMAIL}`, { role: 'admin', personId: 'p2' });
  await signIn(OWNER_EMAIL);
  const rows = await people.settleAll({ write: true });
  assert.deepEqual(rows.map((r) => r.pid), ['p1']);
  assert.ok(remote.get(`members/${MEMBER}`).validUntil);
  assert.equal('validUntil' in remote.get(`members/${OWNER_EMAIL}`), false);
  assert.equal('validUntil' in remote.get(`members/${STAFF}`), false);
});

test('settleAll：有人資料不完整時列出來，其他人照樣結算', async () => {
  remote.delete('peoplePrivate/p3');
  addPoint('a1_p3', 'p3', 2);
  addPoint('a1_p2', 'p2', 2);
  await signIn(OWNER_EMAIL);
  const rows = await people.settleAll({ write: true });
  assert.match(rows.find((r) => r.pid === 'p3').error, /效期/);
  assert.equal(remote.get('people/p2').points, 2);
  assert.equal(remote.get('people/p3').points, 0);
});

test('settleAll：人很多時分批，同一個人的資料一定在同一批', async () => {
  for (let i = 0; i < 300; i++) {
    addPerson(`x${i}`, `虛構${i}`);
    addPoint(`a_x${i}`, `x${i}`, 12);
  }
  await signIn(OWNER_EMAIL);
  await people.settleAll({ write: true });
  assert.ok(batches.length >= 2 && batches.every((n) => n <= 500), String(batches));
  assert.equal(audits().filter((a) => a.action === 'settle').length, batches.length);
  assert.equal(remote.get('people/x299').points, 12);
  assert.equal(remote.get('peoplePrivate/x299').expiry, '2031-01-01');
});

test('settleAll：讀不到伺服器時不能用手機上的舊資料結算', async () => {
  addPoint('a1_p1', 'p1', 12);
  await signIn(OWNER_EMAIL);
  net.down = true;
  await assert.rejects(people.settleAll({ write: true }), /連不上/);
  assert.deepEqual(writes(), []);
});

test('resetValidity：原因必填；從新的效期重算，帳號期限一起改，並留下紀錄', async () => {
  addPoint('a1_p1', 'p1', 4);
  await signIn(OWNER_EMAIL);
  await assert.rejects(people.resetValidity('p1', { start: '2026-01-01', expiry: '2029-01-01', reason: '' }), /原因/);
  await assert.rejects(people.resetValidity('p1', { start: '2029-01-01', expiry: '2026-01-01', reason: '恢復資格' }), /早於/);
  assert.deepEqual(writes(), []);
  await people.resetValidity('p1', { start: '2026-01-01', expiry: '2029-01-01', reason: '恢復資格' });
  const priv = remote.get('peoplePrivate/p1');
  assert.deepEqual(priv.base, { start: '2026-01-01', expiry: '2029-01-01', reason: '恢復資格' });
  assert.deepEqual([priv.start, priv.expiry, priv.phone], ['2026-01-01', '2029-01-01', '0912345678']);
  assert.equal(remote.get('people/p1').periodPoints, 4);
  assert.equal(new Date(remote.get(`members/${MEMBER}`).validUntil).toISOString(), '2029-01-01T16:00:00.000Z');
  const a = audits()[0];
  assert.deepEqual([a.action, a.target, a.detail.reason], ['validity.reset', 'p1', '恢復資格']);
  assert.deepEqual(a.detail.before, { start: '2025-01-01', expiry: '2028-01-01' });
});

// ---------- 逾時後還在手機排隊的寫入 ----------
// 送出後斷線，等 15 秒逾時。how：之後連上時這一批的結果
async function timedOut(t, how, run) {
  net.queue = how;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got = assert.rejects(run(), (e) => e.code === 'timeout');
  for (let i = 0; i < 50; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(15000);
  await got;
  t.mock.timers.reset();
}

test('addActivity：逾時後排隊的寫入被規則拒絕，重送時不能說已登記', async (t) => {
  await signIn(STAFF);
  const id = people.newActivityId();
  await timedOut(t, 'reject', () => people.addActivity({ id, ...act }, ['p1']));
  net.deny = true;
  await assert.rejects(people.addActivity({ id, ...act }, ['p1']), /沒有權限/);
  assert.deepEqual(remote.ids('activities'), []);
});

test('addActivity：逾時後排隊的寫入其實有送到，重送不會重複', async (t) => {
  await signIn(STAFF);
  const id = people.newActivityId();
  await timedOut(t, 'accept', () => people.addActivity({ id, ...act }, ['p1']));
  await people.addActivity({ id, ...act }, ['p1']);
  assert.deepEqual(remote.ids('activities'), [id]);
  assert.deepEqual(remote.ids('points'), [`${id}_p1`]);
  assert.equal(batches.length, 1);
});

test('上一次的寫入一直送不出去時，不再送新的，也不說成功', async (t) => {
  addPoint('a1_p1', 'p1', 12);
  await signIn(OWNER_EMAIL);
  await timedOut(t, 'stuck', () => people.settleAll({ write: true }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const got = assert.rejects(people.settleAll({ write: false }), (e) => e.code === 'timeout' && /上一次/.test(e.message));
  await new Promise((r) => setImmediate(r));
  t.mock.timers.tick(15000);
  await got;
});

test('listActivities：有還沒送到雲端的內容時，hasPending 會說', async (t) => {
  await signIn(STAFF);
  await people.listActivities();
  assert.equal(people.hasPending('activities'), false);
  await timedOut(t, 'accept', () => people.addActivity(act, ['p1']));
  await people.listActivities();
  assert.equal(people.hasPending('activities'), true);
});

test('validFrom：新增人員與調整效期時記下從哪天起有效；結算展延後仍留著，沒有這一欄的人不會被補上', async () => {
  addPoint('a1_p1', 'p1', 12, { date: '2026-07-01' });
  addPoint('a1_p2', 'p2', 12);
  await signIn(OWNER_EMAIL);
  const id = await people.addPerson({ ...newbie });
  assert.equal(remote.get(`peoplePrivate/${id}`).validFrom, newbie.start);
  await people.resetValidity('p1', { start: '2026-06-01', expiry: '2029-06-01', reason: '恢復資格' });
  const now = () => remote.get('peoplePrivate/p1');
  assert.equal(now().validFrom, '2026-06-01');
  assert.equal(now().start, '2029-06-01', '分數夠，提前展延：計分的開始日是未來，不能拿來當有效的開始日');
  addPoint('a2_p1', 'p1', 12, { date: '2030-01-01' });
  await people.settleAll({ write: true });
  assert.equal(now().expiry, '2035-06-01');
  assert.equal(now().validFrom, '2026-06-01');
  assert.equal(remote.get('peoplePrivate/p2').expiry, '2031-01-01');
  assert.ok(!('validFrom' in remote.get('peoplePrivate/p2')));
});

test('validFrom：提前展延後開始日是未來，只改到期日或原因時不會動到 validFrom；過期的人恢復資格才重新記', async () => {
  const at = (n) => new Date(Date.now() + 8 * 3600000 + n * 86400000).toISOString().slice(0, 10);
  const p1 = () => remote.get('peoplePrivate/p1');
  const put = (x) => remote.set('peoplePrivate/p1', { ...p1(), ...x });
  await signIn(OWNER_EMAIL);
  put({ base: { start: at(-300), expiry: at(700), reason: '' }, start: at(700), expiry: at(1700), validFrom: at(-300) });
  await people.resetValidity('p1', { start: at(700), expiry: at(1800), reason: '更正到期日' });
  assert.equal(p1().validFrom, at(-300));
  // 展延後過了一段時間，開始日已經是過去，但本來就一直有效
  put({ start: at(-20), expiry: at(1000) });
  await people.resetValidity('p1', { start: at(-20), expiry: at(1100), reason: '更正到期日' });
  assert.equal(p1().validFrom, at(-300));
  await people.resetValidity('p1', { start: at(-10), expiry: at(1100), reason: '更正開始日' });
  assert.equal(p1().validFrom, at(-10));
  put({ start: at(-1000), expiry: at(-1) });
  await people.resetValidity('p1', { start: at(0), expiry: at(1000), reason: '恢復資格' });
  assert.equal(p1().validFrom, at(0));
});

test('settleAll：送出前別人剛調整效期，不會蓋掉調整的內容，再結算一次就正確', async () => {
  addPoint('a1_p1', 'p1', 12);
  await signIn(OWNER_EMAIL);
  const base = { start: '2026-06-01', expiry: '2029-06-01', reason: '恢復資格' };
  net.onCommit = (n) => n === 1 && remote.set('peoplePrivate/p1', { ...remote.get('peoplePrivate/p1'), base, start: base.start, expiry: base.expiry });
  await people.settleAll({ write: true });
  assert.deepEqual(remote.get('peoplePrivate/p1').base, base);
  await people.settleAll({ write: true });
  assert.equal(remote.get('peoplePrivate/p1').expiry, '2029-06-01');
  assert.equal(new Date(remote.get(`members/${MEMBER}`).validUntil).toISOString(), '2029-06-01T16:00:00.000Z');
});

test('settleAll：和預覽時看到的不同就不寫，回傳新的內容讓人重看', async () => {
  addPoint('a1_p1', 'p1', 3);
  await signIn(OWNER_EMAIL);
  const seen = await people.settleAll({ write: false });
  addPoint('a2_p2', 'p2', 12);
  await assert.rejects(people.settleAll({ write: true, seen }), (e) => e.code === 'changed' && e.rows.some((r) => r.pid === 'p2'));
  assert.deepEqual(writes(), []);
  await people.settleAll({ write: true, seen: await people.settleAll({ write: false }) });
  assert.equal(remote.get('people/p2').points, 12);
});

test('savePerson：只改有動的欄位；同一欄別人剛改過就先擋下', async () => {
  await signIn(OWNER_EMAIL);
  const was = { name: '王小明', cohort: 3, note: '' };
  remote.set('people/p1', { ...remote.get('people/p1'), note: '三期幹部' });
  await people.savePerson('p1', { ...was, name: '王大明' }, was);
  assert.deepEqual([remote.get('people/p1').name, remote.get('people/p1').note], ['王大明', '三期幹部']);
  await assert.rejects(people.savePerson('p1', { ...was, note: '教練' }, was), /別人剛改過/);
  assert.equal(remote.get('people/p1').note, '三期幹部');
});

test('離線：沒有成員文件的管理員，看過的個人頁還是打得開', async () => {
  await signIn(OWNER_EMAIL);
  remote.delete('peoplePrivate/p3');
  await people.getPerson('p1');
  await people.getPerson('p3');
  net.cache = true;
  cachedCols.add('points');
  assert.equal(await people.myPid(), null);
  assert.equal((await people.getPerson('p1')).person.name, '王小明');
  assert.equal((await people.getPerson('p3')).priv, null);
  await assert.rejects(people.getPerson('p2'), /還沒有下載過/);
});

test('離線：從沒連過線時，myPid 說得出原因，不是英文錯誤', async () => {
  await signIn(OWNER_EMAIL);
  net.cache = true;
  await assert.rejects(people.myPid(), /還沒有下載過/);
});

test('離線：過期的隊員仍看得到自己的效期，讀不到的積分不會當成 0 分', async () => {
  await signIn(MEMBER);
  await people.getPerson('p1');
  net.cache = true;
  cachedCols.add('points');
  remote.deleteQuiet('people/p1'); // 過期的人快取裡沒有名冊
  const { person, priv, points } = await people.getPerson('p1');
  assert.deepEqual([person, priv.expiry, points], [null, '2028-01-01', null]);
});

test('listPeople：快取被清空後離線，不要說名冊是空的', async () => {
  await signIn(STAFF);
  await people.listPeople();
  for (const p of ['p1', 'p2', 'p3']) remote.delete(`people/${p}`);
  cachedCols.add('people');
  await assert.rejects(people.listPeople(), /還沒有下載過/);
});

// ---------- 新增人員 ----------
const newbie = { name: ' 周小山 ', cohort: 9, start: '2026-12-01', expiry: '2029-12-01', phone: '', emergency: {}, note: '' };

test('addPerson：名冊、效期、操作紀錄一次寫好；選填的可以留空', async () => {
  await signIn(OWNER_EMAIL);
  const id = await people.addPerson(newbie);
  assert.deepEqual(batches, [3]);
  const { updatedAt, ...p } = remote.get(`people/${id}`);
  assert.ok(updatedAt);
  assert.deepEqual(p, { name: '周小山', cohort: 9, note: '', points: 0, periodPoints: 0 });
  assert.deepEqual(remote.get(`peoplePrivate/${id}`), { email: '', phone: '', emergency: { name: '', phone: '', relation: '' }, base: { start: '2026-12-01', expiry: '2029-12-01', reason: '新增人員' }, start: '2026-12-01', expiry: '2029-12-01', validFrom: '2026-12-01' });
  const [a] = audits();
  assert.deepEqual([a.action, a.target, a.by], ['person.add', id, OWNER_EMAIL]);
  assert.ok(!(await people.settleAll({ write: false })).some((r) => r.pid === id), '新加的人不用再結算');
});

test('addPerson：電話、緊急聯絡人不寫進操作紀錄', async () => {
  await signIn(OWNER_EMAIL);
  const id = await people.addPerson({ ...newbie, phone: '0912-000-111', emergency: { name: '周太太', phone: '02-2345-6789', relation: '配偶' }, note: '教練' });
  assert.equal(remote.get(`peoplePrivate/${id}`).phone, '0912000111');
  assert.equal(remote.get(`people/${id}`).note, '教練');
  assert.ok(!/0912000111|周太太/.test(JSON.stringify(audits())));
});

test('addPerson：姓名和期別相同時先提醒，不寫；確認是不同人才寫。同名不同期不提醒', async () => {
  await signIn(OWNER_EMAIL);
  const same = { ...newbie, name: '王小明', cohort: 3 };
  await assert.rejects(people.addPerson(same), (e) => e.code === 'same' && /已經有/.test(e.message));
  assert.deepEqual(writes(), []);
  await people.addPerson(same, { allowSame: true });
  await people.addPerson({ ...same, cohort: 4 });
  assert.equal(remote.ids('people').length, 5);
});

test('addPerson：必填沒填、日期顛倒、電話不對、不是管理員、離線、被拒絕，都不寫', async () => {
  await signIn(OWNER_EMAIL);
  for (const [bad, why] of [[{ name: ' ' }, /姓名/], [{ cohort: null }, /期/], [{ cohort: 1.5 }, /期/], [{ start: '' }, /日期/], [{ expiry: '' }, /到期/], [{ expiry: '2026-12-01' }, /到期/], [{ start: '2026-02-30' }, /日期/], [{ phone: '123' }, /手機/], [{ emergency: { name: '周太太' } }, /電話/]])
    await assert.rejects(people.addPerson({ ...newbie, ...bad }), why, JSON.stringify(bad));
  navigator.onLine = false;
  await assert.rejects(people.addPerson(newbie), /離線/);
  navigator.onLine = true;
  net.deny = true;
  await assert.rejects(people.addPerson(newbie), /沒有權限/);
  assert.deepEqual(writes(), []);
  await signIn(STAFF);
  await assert.rejects(people.addPerson(newbie), /只有管理員/);
  assert.equal(remote.ids('people').length, 3);
});

test('addPerson：逾時後用同一個編號重送，不會變成兩個人；內容改過就說清楚', async (t) => {
  await signIn(OWNER_EMAIL);
  const id = people.newPersonId();
  await timedOut(t, 'accept', () => people.addPerson({ id, ...newbie }));
  assert.equal(await people.addPerson({ id, ...newbie }), id);
  assert.equal(remote.ids('people').length, 4);
  assert.equal(audits().length, 1);
  await assert.rejects(people.addPerson({ id, ...newbie, note: '別的' }), /已經新增/);
});

test('addPerson：逾時的那次後來被拒絕，重送會真的寫入', async (t) => {
  await signIn(OWNER_EMAIL);
  const id = people.newPersonId();
  await timedOut(t, 'reject', () => people.addPerson({ id, ...newbie }));
  await people.addPerson({ id, ...newbie });
  assert.equal(remote.get(`people/${id}`).name, '周小山');
  assert.equal(remote.get(`peoplePrivate/${id}`).expiry, '2029-12-01');
});
