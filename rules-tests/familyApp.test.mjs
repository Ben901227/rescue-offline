// App 真正送出的產生代號、採用、不採用（js/familyForm.js）能不能通過規則，並留下修改歷史。人物與案件全部虛構
import '../tests/fixtures/cloudEnv.mjs';
import { current } from './calloutFirebase.mjs';
import { resetDb } from '../tests/fixtures/memoryDb.mjs';
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { collection, getDocs, updateDoc, Timestamp } from 'firebase/firestore';
import { open, mail, ref, pidOf, ACL, MEMBERS } from './calloutKit.mjs';
import { isFamilyCode } from '../js/lib/familyForm.js';

const cloud = await import('../js/cloud.js');
const { db: local } = await import('../js/db.js');
const ff = await import('../js/familyForm.js');

const theCase = { id: 'c1', meta: { name: '示範山' }, subject: { name: '示範甲', age: 60 }, clothing: [{ part: '', item: '外套', desc: '' }], ...ACL };
const item = { id: 'r1', status: 'pending', answers: { fillerName: '示範乙', fillerPhone: '0900000002', name: '示範甲', age: 62, hair: '短髮', clothing: '黑色長褲' } };
let t;
before(async () => { t = await open('demo-family-app'); });
after(() => t.env.cleanup());
beforeEach(async () => {
  await t.reset();
  resetDb();
  const at = Timestamp.now();
  const { id, ...data } = item;
  await t.put({ 'cases/c1': theCase, 'cases/c1/intake/r1': { ...data, at, submittedAt: at } });
  await local.put('cases', { ...theCase, routes: [], _sync: { source: 'cloud', root: 'cases', updatedAt: 1 } });
});
const be = (n) => {
  current.db = t.as(n);
  cloud.auth.currentUser = { uid: n, email: mail(n) };
  Object.assign(cloud.state, { user: { email: mail(n), displayName: '' }, role: MEMBERS[n].role, personId: pidOf(n) || null, restricted: true });
};
const list = async (path) => {
  let out;
  await t.seed(async (db) => { out = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, ...d.data() })); });
  return out;
};
const base = () => local.get('cases', 'c1');
const change = (path, data) => t.seed((db) => updateDoc(ref(db, path), data));

test('產生、重新產生、停用代號', async () => {
  be('leader');
  const first = await ff.renewCode('c1');
  assert.ok(isFamilyCode(first));
  const second = await ff.renewCode('c1', [first]);
  assert.notEqual(first, second);
  const active = async () => (await list('familyLinks')).filter((x) => x.active).map((x) => x.id);
  assert.deepEqual(await active(), [second]);
  await ff.stopCodes([second]);
  assert.deepEqual(await active(), []);
  be('fresh');
  await assert.rejects(ff.renewCode('c1'), /沒有權限/);
});

test('帶隊官採用：只改勾選的欄位，留下修改歷史，標成已採用', async () => {
  be('leader');
  assert.deepEqual(await ff.adoptIntake('c1', item, ['age', 'clothing'], await base()), ['age', 'clothing']);
  const c = await t.read('cases/c1');
  assert.deepEqual(c.subject, { name: '示範甲', age: 62 });
  assert.deepEqual(c.clothing.map((x) => x.item), ['外套', '黑色長褲']);
  assert.equal(c.reporter, undefined);
  const [rev, ...rest] = await list('cases/c1/history');
  assert.equal(rest.length, 0);
  assert.deepEqual([rev.by, rev.kind], [mail('leader'), 'edit']);
  const done = await t.read('cases/c1/intake/r1');
  assert.deepEqual([done.status, done.picked, done.reviewedBy], ['adopted', ['age', 'clothing'], mail('leader')]);
  assert.deepEqual(done.answers, item.answers);
  // 之後再採用另一項，採用過的都留著
  await ff.adoptIntake('c1', { ...item, ...done }, ['hair'], await base());
  assert.deepEqual((await t.read('cases/c1/intake/r1')).picked, ['age', 'clothing', 'hair']);
});

test('隊友剛改了通報人電話，選保留對方的：通報人整組不換，其他照存', async () => {
  be('leader');
  const before = { name: '示範丙', relation: '友人', phone: '0900000003' };
  await change('cases/c1', { reporter: { ...before, phone: '0900000005' } });
  const old = { ...(await base()), reporter: before };
  await local.put('cases', old);

  assert.deepEqual(await ff.adoptIntake('c1', item, ['reporter', 'age'], old, { ask: async () => 'theirs' }), ['age']);
  const c = await t.read('cases/c1');
  assert.deepEqual([c.reporter, c.subject.age], [{ ...before, phone: '0900000005' }, 62]);
});

test('不採用：案件不變', async () => {
  be('staff');
  await ff.rejectIntake('c1', item);
  assert.equal((await t.read('cases/c1/intake/r1')).status, 'rejected');
  assert.deepEqual(await t.read('cases/c1'), theCase);
});

test('案件剛結案：沒有存進去，這份還在待審', async () => {
  be('leader');
  await change('cases/c1', { closedAtMs: Date.now() });
  await assert.rejects(ff.adoptIntake('c1', item, ['age'], await base()), /結案/);
  assert.equal((await t.read('cases/c1')).subject.age, 60);
  assert.equal((await t.read('cases/c1/intake/r1')).status, 'pending');
});
