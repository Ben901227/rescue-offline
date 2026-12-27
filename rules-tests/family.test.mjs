// 家屬表單：後端把假表單的回覆寫進待審區，以及誰能讀寫代號與待審資料。人物與案件全部虛構，不連 Google
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, getDoc, getDocs, query, setDoc, updateDoc, where, writeBatch, Timestamp } from 'firebase/firestore';
import { loadGas, fakeForm, emulator, changeNow, isForm } from '../tests/fixtures/gasEnv.mjs';
import { FAMILY_FIELDS, FAMILY_CODE_TITLE } from '../js/lib/familyForm.js';
import * as kit from './calloutKit.mjs';

const { mail, ref, now } = kit;
const P = 'demo-family';
const TITLES = [FAMILY_CODE_TITLE, ...FAMILY_FIELDS.map((f) => f.title)];
const T = Object.fromEntries(FAMILY_FIELDS.map((f) => [f.key, f.title]));
const CODE = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const LINK = 'https://docs.google.com/forms/d/e/demo/viewform?usp=pp_url&entry.1=CASECODE';
const DAY = 86400000;
const at = Timestamp.fromMillis(Date.now() - DAY);
const linkDoc = (x = {}) => ({ caseId: 'c1', active: true, at, by: mail('leader'), ...x });
const filled = (x = {}) => ({ [FAMILY_CODE_TITLE]: CODE, [T.fillerName]: '示範家屬', [T.fillerPhone]: '0900000009', [T.name]: '示範失聯者', ...x });

let k;
before(async () => { k = await kit.open(P); });
after(() => k.env.cleanup());
beforeEach(async () => {
  await k.reset();
  await k.put({ 'cases/c1': { id: 'c1', meta: { name: '示範山' }, ...kit.ACL }, [`familyLinks/${CODE}`]: linkDoc() });
});
const intake = async (c = 'c1') => {
  let out;
  await k.seed(async (db) => { out = (await getDocs(collection(db, 'cases', c, 'intake'))).docs.map((d) => ({ id: d.id, ...d.data() })); });
  return out;
};
const gas = (form, props = { FORM_ID: 'form-1', FORM_LINK: LINK }) => {
  const g = loadGas({ fetch: form.fetch, project: P });
  for (const [key, v] of Object.entries(props)) g.store.set(key, v);
  return g;
};
const run = (g) => ({ ...g.ctx.runPending() });
const state = (g) => JSON.parse(g.store.get('FORM'));
const clean = (g) => assert.doesNotMatch(g.logs.join('\n'), new RegExp(`示範家屬|示範失聯者|0900000009|內部說明|${CODE}|${OTHER}`));

// ---------- 後端 ----------

test('新回覆進待審區，案件不變；再執行、整個重讀都不會重複', async () => {
  const form = fakeForm(TITLES);
  form.add(filled({ [T.age]: '62' }));
  const g = gas(form);
  const before = await k.read('cases/c1');
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 0, family: 1 });
  const [x, ...rest] = await intake();
  assert.equal(rest.length, 0);
  assert.equal(x.id, 'r1');
  assert.equal(x.status, 'pending');
  assert.deepEqual(x.answers, { fillerName: '示範家屬', fillerPhone: '0900000009', name: '示範失聯者', age: 62 });
  assert.ok(x.submittedAt instanceof Timestamp && x.at instanceof Timestamp);
  assert.deepEqual(await k.read('cases/c1'), before);
  assert.deepEqual(await k.read('settings/familyForm'), { link: LINK });
  await k.seed((db) => updateDoc(ref(db, 'cases/c1/intake/r1'), { status: 'rejected' }));
  assert.equal(run(g).family, undefined);
  g.store.delete('FORM');
  assert.equal(run(g).family, undefined);
  assert.deepEqual((await intake()).map((i) => i.status), ['rejected']);
  clean(g);
  assert.ok(form.asked.length && g.calls.filter(isForm).every((c) => c.body === null)); // 只讀
});

test('代號不對、停用、案件結案或不存在：不寫入、不重試、不洩漏', async () => {
  const cases = [
    [filled({ [FAMILY_CODE_TITLE]: 'c1' }), {}],
    [filled({ [FAMILY_CODE_TITLE]: '../cases/c1' }), {}],
    [filled({ [FAMILY_CODE_TITLE]: OTHER }), {}],
    [filled(), { [`familyLinks/${CODE}`]: linkDoc({ active: false }) }],
    [filled(), { 'cases/c1': { id: 'c1', meta: { name: '示範山' }, closedAtMs: Date.now() } }],
    [filled(), { 'cases/c1': { id: 'c1', meta: { name: '示範山', status: '結案' } } }],
    [filled(), { [`familyLinks/${CODE}`]: linkDoc({ caseId: 'gone' }) }],
  ];
  for (const [answers, docs] of cases) {
    await k.put({ 'cases/c1': { id: 'c1', meta: { name: '示範山' } }, [`familyLinks/${CODE}`]: linkDoc(), ...docs });
    const form = fakeForm(TITLES);
    form.add(answers);
    const g = gas(form);
    assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 0 });
    assert.deepEqual([...await intake(), ...await intake('gone')], []);
    assert.deepEqual(state(g).todo, []);
    clean(g);
  }
});

test('讀完代號到寫入之間剛好被停用：不寫入', async () => {
  const form = fakeForm(TITLES, {
    rest: (call) => {
      if (call.kind === 'beginTransaction') changeNow(P, `familyLinks/${CODE}`, { active: { booleanValue: false } });
      return emulator(call);
    },
  });
  form.add(filled());
  run(gas(form));
  assert.deepEqual(await intake(), []);
});

test('寫入失敗的下次補做，其他份照收，進度照常往前', async () => {
  let broken = true;
  const form = fakeForm(TITLES, { rest: (call) => (broken && call.kind === 'commit' && JSON.stringify(call.body).includes('/intake/r1') ? { status: 500, text: '{"error":{"status":"INTERNAL","message":"內部說明"}}' } : emulator(call)) });
  form.add(filled(), { at: new Date(Date.now() - DAY).toISOString() });
  form.add(filled(), { at: new Date(Date.now() - DAY).toISOString() });
  const g = gas(form);
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 1, family: 1 });
  assert.deepEqual(state(g).todo, ['r1']);
  assert.ok(Date.parse(state(g).since) > Date.now() - DAY / 2);
  broken = false;
  assert.equal(run(g).family, 1);
  assert.deepEqual((await intake()).map((x) => x.id).sort(), ['r1', 'r2']);
  assert.deepEqual(state(g).todo, []);
  clean(g);
});

test('時間不夠的留到下次；等補做時已從表單刪除就放掉', async () => {
  const form = fakeForm(TITLES);
  form.add(filled(), { at: new Date(Date.now() - DAY).toISOString() });
  form.add(filled(), { at: new Date(Date.now() - DAY).toISOString() });
  const g = gas(form);
  let late = 0;
  g.ctx.setClock(() => Date.now() + late);
  form.fail = (url) => { if (!url.includes('/responses')) late = 4.6 * 60000; return null; }; // 讀完題目剛好超過時間
  run(g);
  assert.deepEqual([(await intake()).length, state(g).todo], [0, ['r1', 'r2']]);
  late = 0;
  form.fail = () => null;
  form.responses.shift();
  assert.equal(run(g).family, 1);
  assert.deepEqual([(await intake()).map((x) => x.id), state(g).todo], [['r2'], []]);
});

test('回覆很多時分頁讀完', async () => {
  const form = fakeForm(TITLES, { pageSize: 2 });
  for (let i = 0; i < 5; i++) form.add(filled());
  assert.equal(run(gas(form)).family, 5);
});

test('沒設定就整段略過；拿掉設定後 App 的連結也收掉', async () => {
  const form = fakeForm(TITLES);
  form.add(filled());
  const g = gas(form, {});
  assert.deepEqual(run(g), { bound: 0, settled: 0, failed: 0 });
  assert.equal(form.asked.length, 0);
  assert.equal(g.store.has('FORM'), false);
  g.store.set('FORM_ID', 'form-1');
  g.store.set('FORM_LINK', LINK);
  run(g);
  g.store.delete('FORM_ID');
  run(g);
  assert.equal(await k.read('settings/familyForm'), undefined);
});

test('換表單或連結填錯時，舊的連結要收掉', async () => {
  for (const change of [{ FORM_ID: 'form-2', FORM_LINK: '' }, { FORM_LINK: 'https://example.com/CASECODE' }]) {
    const g = gas(fakeForm(TITLES));
    run(g);
    assert.deepEqual(await k.read('settings/familyForm'), { link: LINK });
    for (const [key, v] of Object.entries(change)) g.store.set(key, v);
    run(g);
    assert.equal(await k.read('settings/familyForm'), undefined);
  }
});

test('表單有問題只算這一項失敗，其他工作與執行時間照常；訊息不帶內容', async () => {
  for (const [props, fail] of [
    [{ FORM_ID: 'wrong', FORM_LINK: LINK }, () => null],
    [{ FORM_ID: 'form-1', FORM_LINK: LINK }, () => ({ status: 403, body: { error: { message: '內部說明' } } })],
    [{ FORM_ID: 'form-1', FORM_LINK: 'https://example.com/CASECODE' }, () => null],
    [{ FORM_ID: 'a/b', FORM_LINK: LINK }, () => null],
  ]) {
    const form = fakeForm(TITLES);
    form.fail = fail;
    const g = gas(form, props);
    await k.seed((db) => deleteDoc(ref(db, 'settings/backend')));
    assert.equal(run(g).failed, 1);
    assert.equal((await k.read('settings/backend')).failed, 1);
    assert.notEqual((await k.read('settings/familyForm'))?.link, 'https://example.com/CASECODE');
    clean(g);
  }
});

test('setup 說明少了哪些題目，但不擋其他工作', () => {
  const good = gas(fakeForm(TITLES));
  good.ctx.checkForm_();
  assert.match(good.logs.join('\n'), /都對得上/);
  const bad = gas(fakeForm(TITLES.slice(2)));
  bad.ctx.checkForm_();
  assert.match(bad.logs.join('\n'), /案件代號.*填表人姓名/);
  const none = gas(fakeForm(TITLES), { FORM_ID: 'wrong' });
  none.ctx.checkForm_();
  assert.match(none.logs.join('\n'), /讀不到家屬表單/);
});

// ---------- 權限 ----------

const newLink = (by, x = {}) => ({ caseId: 'c1', active: true, at: now(), by: mail(by), ...x });
const item = { status: 'pending', answers: { name: '示範失聯者' }, submittedAt: at, at };
const mark = (by, x = {}) => ({ status: 'adopted', picked: ['name'], reviewedBy: mail(by), reviewedAt: now(), ...x });
const OUTSIDE = ['joined', 'recorder', 'fresh', 'insurer', 'lapsed', 'plain', 'trainee', 'stranger', null];

test('代號：帶隊官與幹部能讀、新增、停用；其他人都不行', async () => {
  for (const who of ['leader', 'staff', 'admin']) {
    const db = k.as(who);
    await assertSucceeds(getDocs(query(collection(db, 'familyLinks'), where('caseId', '==', 'c1'))));
    const fresh = { leader: 'c', staff: 'd', admin: 'e' }[who].repeat(24);
    const b = writeBatch(db);
    b.update(ref(db, `familyLinks/${CODE}`), { active: false, offAt: now(), offBy: mail(who) });
    b.set(ref(db, `familyLinks/${fresh}`), newLink(who));
    await assertSucceeds(b.commit());
    await k.put({ [`familyLinks/${CODE}`]: linkDoc() });
  }
  for (const who of OUTSIDE) {
    const db = k.as(who);
    await assertFails(getDoc(ref(db, `familyLinks/${CODE}`)));
    await assertFails(getDocs(query(collection(db, 'familyLinks'), where('caseId', '==', 'c1'))));
    await assertFails(setDoc(ref(db, `familyLinks/${OTHER}`), newLink(who || 'x')));
    await assertFails(updateDoc(ref(db, `familyLinks/${CODE}`), { active: false, offAt: now(), offBy: mail(who || 'x') }));
  }
  await assertFails(getDocs(collection(k.as('leader'), 'familyLinks')));
});

test('代號：格式、案件、時間不能造假；停用後不能恢復、不能換案件；結案後不能新增', async () => {
  const db = k.as('leader');
  const make = (x, id = OTHER) => setDoc(ref(db, `familyLinks/${id}`), newLink('leader', x));
  await k.put({ 'cases/c2': { id: 'c2', meta: { name: '別的案件' } } });
  for (const x of [{ active: false }, { by: mail('staff') }, { at }, { caseId: 'c2' }, { caseId: 'none' }, { note: 'x' }]) await assertFails(make(x));
  for (const id of ['c1', 'l'.repeat(24), 'b'.repeat(23)]) await assertFails(make({}, id));
  await assertFails(updateDoc(ref(db, `familyLinks/${CODE}`), { caseId: 'c2' }));
  await assertFails(updateDoc(ref(db, `familyLinks/${CODE}`), { active: false, offAt: at, offBy: mail('leader') }));
  await assertFails(deleteDoc(ref(db, `familyLinks/${CODE}`)));
  await assertSucceeds(updateDoc(ref(db, `familyLinks/${CODE}`), { active: false, offAt: now(), offBy: mail('leader') }));
  await assertFails(updateDoc(ref(db, `familyLinks/${CODE}`), { active: true }));
  await assertFails(updateDoc(ref(k.as('admin'), `familyLinks/${CODE}`), { active: true }));
  for (const shut of [{ closedAtMs: Date.now() }, { meta: { name: '示範山', status: '結案' } }]) {
    await k.put({ 'cases/c1': { id: 'c1', meta: { name: '示範山' }, ...kit.ACL, ...shut } });
    await assertFails(make({}));
    await assertFails(setDoc(ref(k.as('staff'), `familyLinks/${OTHER}`), newLink('staff')));
  }
});

test('待審：只有帶隊官與幹部讀得到；誰都不能新增、改內容、刪除，只能標記', async () => {
  await k.put({ 'cases/c1/intake/r1': item });
  for (const who of OUTSIDE) {
    const db = k.as(who);
    await assertFails(getDoc(ref(db, 'cases/c1/intake/r1')));
    await assertFails(getDocs(collection(db, 'cases/c1/intake')));
    await assertFails(updateDoc(ref(db, 'cases/c1/intake/r1'), mark(who || 'x')));
  }
  for (const who of ['leader', 'staff', 'admin']) {
    const db = k.as(who);
    const r1 = ref(db, 'cases/c1/intake/r1');
    await k.put({ 'cases/c1/intake/r1': item });
    await assertSucceeds(getDocs(query(collection(db, 'cases/c1/intake'), where('status', '==', 'pending'))));
    await assertFails(setDoc(ref(db, 'cases/c1/intake/r2'), { ...item, at: now() }));
    await assertFails(deleteDoc(r1));
    for (const x of [{ answers: { name: '改過' } }, { submittedAt: now() }, { reviewedBy: mail('x') }, { reviewedAt: at }, { picked: [] }, { picked: 'name' }, { status: 'pending' }, { status: 'rejected' }, { extra: 1 }]) await assertFails(updateDoc(r1, mark(who, x)));
    await assertSucceeds(updateDoc(r1, mark(who, { status: 'rejected', picked: [] })));
    await assertSucceeds(updateDoc(r1, mark(who))); // 不採用的可以改成採用
    await assertFails(updateDoc(r1, mark(who, { status: 'rejected', picked: [] })));
  }
});

test('待審：結案後帶隊官只能看，滿 30 天只剩管理員；刪除只能跟著案件', async () => {
  const closed = (days) => k.put({ 'cases/c1': { id: 'c1', meta: { name: '示範山' }, ...kit.ACL, closedAtMs: Date.now() - days * DAY }, 'cases/c1/intake/r1': item });
  const read = (who) => getDocs(collection(k.as(who), 'cases/c1/intake'));
  await closed(1);
  await assertSucceeds(read('leader'));
  await assertFails(updateDoc(ref(k.as('leader'), 'cases/c1/intake/r1'), mark('leader')));
  await assertSucceeds(updateDoc(ref(k.as('staff'), 'cases/c1/intake/r1'), mark('staff')));
  await closed(31);
  await assertFails(read('leader'));
  await assertFails(read('staff'));
  await assertSucceeds(read('admin'));
  const db = k.as('admin');
  const b = writeBatch(db);
  for (const path of ['cases/c1', 'cases/c1/intake/r1', `familyLinks/${CODE}`]) b.delete(ref(db, path));
  await assertSucceeds(b.commit());
});

test('表單網址：隊員讀得到，名單外與學員讀不到，隊員不能改', async () => {
  await k.put({ 'settings/familyForm': { link: LINK } });
  await assertSucceeds(getDoc(ref(k.as('leader'), 'settings/familyForm')));
  for (const who of ['trainee', 'stranger', null]) await assertFails(getDoc(ref(k.as(who), 'settings/familyForm')));
  for (const who of ['leader', 'staff']) await assertFails(setDoc(ref(k.as(who), 'settings/familyForm'), { link: LINK }));
});
