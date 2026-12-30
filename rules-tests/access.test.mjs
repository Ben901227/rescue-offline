// 案件權限規則：切換成 restricted 以後只有參與的人看得到。npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, deleteDoc, deleteField, writeBatch, serverTimestamp, Bytes, Timestamp } from 'firebase/firestore';
import { encode } from '../js/lib/fsCodec.js';

const DAY = 86400000;
const mail = (n) => `${n}@example.com`;
const PEOPLE = { admin: ['admin'], staff: ['staff', 'p-staff'], leader: ['member', 'p1'], recorder: ['member', 'p2'], joined: ['member', 'p3'], lapsed: ['member', 'p4'], other: ['member', 'p5'], nopid: ['member'], trainee: ['trainee', 'p3'] };
const MEMBERS = ['leader', 'recorder', 'joined', 'lapsed'];
const OUT = ['other', 'nopid', 'trainee', 'stranger'];
const SUBS = { marks: 'm1', routes: 'r1', photos: 'ph1', photoFull: 'ph1', tracks: 't1', handshakes: 'h1', history: 'v1' };
const bytes = (n) => Bytes.fromUint8Array(new Uint8Array(n));
const acl = { aclLeaders: ['p1'], aclRecorders: ['p2'], aclPeople: ['p1', 'p2', 'p3', 'p4'], aclNames: { p1: '甲' } };
const route = () => encode({ name: 'A', points: [[23.9, 121.3], [23.91, 121.31]] });
const photo = (by) => ({ thumb: bytes(4), split: true, by });
const track = (by) => ({ name: '航跡', data: {}, pointCount: 2, by });
const shake = (by) => ({ name: '台A', mask: bytes(4), by });

let env;
const as = (n) => env.authenticatedContext(n, { email: mail(n), email_verified: true }).firestore();
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const at = (n, ...p) => doc(as(n), 'cases', ...p);
const setMode = (cases) => seed((db) => (cases ? setDoc(doc(db, 'settings', 'access'), { cases }) : deleteDoc(doc(db, 'settings', 'access'))));
// 切換後改案件或路線都要附上修改歷史（細節在 history.test.mjs）。more：同一批的其他寫入
let revs = 0;
const save = (n, id, data, { kind = 'edit', create = false, more } = {}) => {
  const [db, rev] = [as(n), `rev${++revs}`];
  const [b, ref] = [writeBatch(db), (...p) => doc(db, 'cases', id, ...p)];
  create ? b.set(ref(), { ...data, lastRev: rev }) : b.update(ref(), { ...data, lastRev: rev });
  b.set(ref('history', rev), { by: mail(n), byName: '', at: serverTimestamp(), kind, changes: [{ path: ['report'], after: 'x' }], routes: [] });
  more?.(b, ref);
  return b.commit();
};
const patch = (id, data) => seed((db) => updateDoc(doc(db, 'cases', id), data));

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-access',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    for (const [n, [role, personId]] of Object.entries(PEOPLE)) {
      await setDoc(doc(db, 'members', mail(n)), { role, ...(personId ? { personId } : {}), validUntil: Timestamp.fromMillis(Date.now() + (n === 'lapsed' ? -DAY : DAY)) });
    }
    await setDoc(doc(db, 'settings', 'access'), { cases: 'restricted' });
    await setDoc(doc(db, 'cases', 'mine'), { id: 'mine', meta: { name: '示範山', status: '搜索中' }, report: 'a', ...acl });
    await setDoc(doc(db, 'cases', 'old'), { id: 'old', meta: { name: '舊案' } }); // 還沒設定參與者
    await setDoc(doc(db, 'trainingCases', 'mine'), { id: 'mine', meta: { name: '練習' } });
    const by = mail('joined');
    for (const id of ['mine', 'old']) {
      await setDoc(doc(db, 'cases', id, 'routes', 'r1'), route());
      await setDoc(doc(db, 'cases', id, 'photos', 'ph1'), photo(by));
      await setDoc(doc(db, 'cases', id, 'photoFull', 'ph1'), { image: bytes(4), by });
      await setDoc(doc(db, 'cases', id, 'tracks', 't1'), track(by));
      await setDoc(doc(db, 'cases', id, 'handshakes', 'h1'), shake(by));
      await setDoc(doc(db, 'cases', id, 'history', 'v1'), { by });
    }
  });
});

test('不是參與者：案件與底下每一種資料，單筆和清單都讀不到', async () => {
  for (const n of OUT) {
    await assertFails(getDoc(at(n, 'mine')));
    for (const [sub, id] of Object.entries(SUBS)) {
      await assertFails(getDoc(at(n, 'mine', sub, id)));
      await assertFails(getDocs(collection(as(n), 'cases', 'mine', sub)));
    }
  }
});

test('參與者（包含過期的）：案件與底下每一種資料都讀得到；沒參與的舊案讀不到', async () => {
  for (const n of [...MEMBERS, 'staff', 'admin']) {
    await assertSucceeds(getDoc(at(n, 'mine')));
    for (const [sub, id] of Object.entries(SUBS)) {
      await assertSucceeds(getDoc(at(n, 'mine', sub, id)));
      await assertSucceeds(getDocs(collection(as(n), 'cases', 'mine', sub)));
    }
  }
  for (const n of MEMBERS) {
    await assertFails(getDoc(at(n, 'old')));
    for (const [sub, id] of Object.entries(SUBS)) await assertFails(getDoc(at(n, 'old', sub, id)));
  }
});

test('案件清單：隊員只能查自己參與的，幹部以上可以查全部', async () => {
  const mine = (n, pid) => getDocs(query(collection(as(n), 'cases'), where('aclPeople', 'array-contains', pid)));
  for (const n of [...MEMBERS, ...OUT]) await assertFails(getDocs(collection(as(n), 'cases')));
  assert.deepEqual((await assertSucceeds(mine('joined', 'p3'))).docs.map((d) => d.id), ['mine']);
  assert.equal((await assertSucceeds(mine('other', 'p5'))).size, 0);
  await assertFails(mine('other', 'p3')); // 拿別人的編號查
  await assertFails(mine('nopid', 'p3'));
  await assertFails(mine('nopid', null));
  for (const n of ['staff', 'admin']) assert.equal((await assertSucceeds(getDocs(collection(as(n), 'cases')))).size, 2);
});

test('參與者能改內容，不能改名單、結案時間；沒參與的什麼都不能寫', async () => {
  for (const n of ['recorder', 'joined', 'lapsed']) {
    await assertSucceeds(save(n, 'mine', { report: n }));
    for (const x of [{ aclPeople: ['p1', 'p2', 'p3', 'p4', 'p5'] }, { aclLeaders: ['p1', 'p3'] }, { aclRecorders: [] }, { aclNames: {} }, { closedAtMs: Date.now() }]) for (const kind of ['edit', 'access', 'close']) await assertFails(save(n, 'mine', x, { kind }));
    await assertFails(save(n, 'mine', { aclNames: deleteField() }, { kind: 'access' }));
  }
  const by = (n) => mail(n);
  await assertSucceeds(save('joined', 'mine', {}, { more: (b, ref) => b.set(ref('routes', 'r2'), route()) }));
  await assertSucceeds(setDoc(at('joined', 'mine', 'tracks', 't2'), track(by('joined'))));
  await assertSucceeds(setDoc(at('joined', 'mine', 'handshakes', 'h2'), shake(by('joined'))));
  for (const n of OUT) {
    await assertFails(save(n, 'mine', { report: 'x' }));
    await assertFails(save(n, 'mine', {}, { more: (b, ref) => b.set(ref('routes', 'r3'), route()) }));
    await assertFails(save(n, 'mine', {}, { more: (b, ref) => b.delete(ref('routes', 'r1')) }));
    await assertFails(setDoc(at(n, 'mine', 'photos', 'ph3'), photo(by(n))));
    await assertFails(setDoc(at(n, 'mine', 'photoFull', 'ph3'), { image: bytes(4), by: by(n) }));
    await assertFails(setDoc(at(n, 'mine', 'tracks', 't3'), track(by(n))));
    await assertFails(setDoc(at(n, 'mine', 'handshakes', 'h3'), shake(by(n))));
  }
  await assertFails(save('joined', 'old', { aclPeople: ['p3'], aclLeaders: ['p3'] }, { kind: 'access' })); // 不能把自己加進舊案
});

test('帶隊官：可以改名單，至少留一位帶隊官，參與者一定包含帶隊官與記錄人', async () => {
  const set = (x) => save('leader', 'mine', x, { kind: 'access' });
  await assertSucceeds(set({ aclPeople: ['p1', 'p2', 'p3', 'p5'], aclNames: { p5: '戊' } }));
  await assertSucceeds(set({ aclLeaders: ['p1', 'p3'] }));
  await assertFails(set({ aclLeaders: [] }));
  await assertFails(set({ aclLeaders: deleteField() }));
  await assertFails(set({ aclLeaders: 'p1' }));
  await assertFails(set({ aclPeople: ['p2', 'p3'] }));
  await assertFails(set({ aclLeaders: ['p9'] }));
  await assertFails(set({ aclRecorders: ['p9'] }));
  await assertFails(set({ aclPeople: ['p1', 'p2', 'p3', null] }));
});

test('幹部：可以補舊案的名單，也可以整個清空；格式一樣要對', async () => {
  const set = (x) => save('staff', 'old', x, { kind: 'access' });
  await assertSucceeds(set({ ...acl, aclLeaders: ['p3'] }));
  await assertSucceeds(getDoc(at('joined', 'old')));
  await assertFails(set({ aclLeaders: [] })); // 有參與者就要有帶隊官
  await assertSucceeds(set({ aclLeaders: [], aclRecorders: [], aclPeople: [], aclNames: {} }));
  await assertFails(getDoc(at('joined', 'old')));
});

test('結案：帶隊官、幹部可以，時間要在伺服器時間前後 5 分鐘內；其他參與者不行', async () => {
  for (const n of ['recorder', 'joined', 'other']) await assertFails(save(n, 'mine', { closedAtMs: Date.now(), 'meta.status': '結案' }, { kind: 'close' }));
  for (const n of ['leader', 'staff']) {
    for (const v of [Date.now() - 6 * 60000, Date.now() + 6 * 60000, 'x', 0]) await assertFails(save(n, 'mine', { closedAtMs: v }, { kind: 'close' }));
    await assertSucceeds(save(n, 'mine', { closedAtMs: Date.now(), 'meta.status': '結案' }, { kind: 'close' }));
    await patch('mine', { closedAtMs: deleteField() });
  }
});

test('結案後：非幹部只能改行後檢討，而且 30 天內', async () => {
  await patch('mine', { closedAtMs: Date.now() - 29 * DAY });
  for (const n of ['leader', 'recorder', 'joined']) {
    const by = mail(n);
    await assertSucceeds(getDoc(at(n, 'mine')));
    await assertSucceeds(save(n, 'mine', { debrief: { cause: n }, updatedAt: 'x', updatedBy: by }));
    await assertFails(save(n, 'mine', { debrief: { cause: 'y' }, report: 'x' }));
    await assertFails(save(n, 'mine', { 'meta.name': 'x' }));
    await assertFails(save(n, 'mine', { aclPeople: ['p1', 'p2', 'p3'] }, { kind: 'access' }));
    for (const x of [{ closedAtMs: deleteField() }, { closedAtMs: null }, { closedAtMs: Date.now() }]) for (const kind of ['close', 'reopen']) await assertFails(save(n, 'mine', x, { kind })); // 不能重新開案，也不能延長
    await assertFails(setDoc(at(n, 'mine', 'photos', 'ph9'), photo(by)));
    await assertFails(setDoc(at(n, 'mine', 'photoFull', 'ph9'), { image: bytes(4), by }));
    await assertFails(save(n, 'mine', { debrief: { cause: 'z' } }, { more: (b, ref) => b.set(ref('routes', 'r1'), route()) }));
    await assertFails(save(n, 'mine', { debrief: { cause: 'z' } }, { more: (b, ref) => b.delete(ref('routes', 'r1')) }));
    await assertFails(setDoc(at(n, 'mine', 'tracks', 't9'), track(by)));
    await assertFails(updateDoc(at(n, 'mine', 'tracks', 't1'), { color: '#112233' }));
    await assertFails(deleteDoc(at(n, 'mine', 'tracks', 't1'))); // 自己的航跡，結案後也不能刪
    await assertFails(updateDoc(at(n, 'mine', 'handshakes', 'h1'), { at: null }));
  }
  await assertFails(updateDoc(at('joined', 'mine', 'photos', 'ph1'), { sensitive: true }));
  await assertFails(deleteDoc(at('joined', 'mine', 'photos', 'ph1')));
  await patch('mine', { closedAtMs: Date.now() - 30 * DAY - 1000 });
  await assertFails(save('joined', 'mine', { debrief: { cause: 'late' } }));
  await assertSucceeds(save('staff', 'mine', { report: '幹部仍可改' }, { more: (b, ref) => b.set(ref('routes', 'r1'), route()) }));
  await assertSucceeds(save('staff', 'mine', { closedAtMs: deleteField(), 'meta.status': '搜索中' }, { kind: 'reopen' }));
  await assertSucceeds(save('joined', 'mine', { report: '重新開案後又能改' }));
});

test('開案只有幹部以上；刪除只有管理員', async () => {
  const fresh = { id: 'new', meta: { name: '新案' } };
  for (const n of [...MEMBERS, ...OUT]) await assertFails(save(n, 'new', { ...fresh, aclLeaders: ['p1'], aclPeople: ['p1', 'p3', 'p5'] }, { create: true }));
  await assertSucceeds(save('staff', 'new', fresh, { create: true }));
  for (const n of [...MEMBERS, 'staff']) await assertFails(deleteDoc(at(n, 'mine')));
  await assertSucceeds(deleteDoc(at('admin', 'mine')));
  await assertSucceeds(deleteDoc(at('admin', 'mine', 'tracks', 't1'))); // 案件先刪了，底下的仍清得掉
});

test('同一批寫入案件與路線、照片，不會超過規則的讀取次數上限', async () => {
  for (const n of ['joined', 'leader', 'staff']) {
    await assertSucceeds(save(n, 'mine', { report: `批次 ${n}` }, { more: (b, ref) => { for (let i = 0; i < 2; i++) b.set(ref('routes', `b${i}`), route()); } }));
    await assertSucceeds(save(n, 'mine', { report: `照片 ${n}` }, {
      more: (b, ref) => {
        b.set(ref('photoFull', `f${n}`), { image: bytes(4), by: mail(n) });
        b.set(ref('photos', `f${n}`), photo(mail(n)));
        for (let i = 0; i < 8; i++) b.set(ref('routes', `c${i}`), route());
      },
    }));
  }
  await assertFails(save('other', 'mine', { report: 'x' }, { more: (b, ref) => b.set(ref('routes', 'z'), route()) }));
});

test('練習資料不受影響：學員與隊員照樣讀寫', async () => {
  for (const n of ['trainee', 'nopid', 'other', 'staff']) {
    const db = as(n);
    await assertSucceeds(getDocs(collection(db, 'trainingCases')));
    await assertSucceeds(updateDoc(doc(db, 'trainingCases', 'mine'), { report: n, aclPeople: ['x'], closedAtMs: 1 }));
    await assertSucceeds(setDoc(doc(db, 'trainingCases', `new-${n}`), { id: `new-${n}`, meta: { name: '練習' } }));
    await assertSucceeds(setDoc(doc(db, 'trainingCases', 'mine', 'routes', n), route()));
  }
});

for (const mode of [null, 'open']) {
  test(`還沒切換（${mode || '沒有設定'}）：隊員照樣讀寫全部；但不能先把自己加進名單或洗掉名單`, async () => {
    await setMode(mode);
    await patch('mine', { closedAtMs: 1 }); // 切回 open 時，結案也不擋
    for (const n of ['other', 'nopid', 'joined']) {
      assert.equal((await assertSucceeds(getDocs(collection(as(n), 'cases')))).size >= 2, true);
      await assertSucceeds(updateDoc(at(n, 'mine'), { report: n }));
      await assertSucceeds(updateDoc(at(n, 'old'), { report: n }));
      await assertSucceeds(setDoc(at(n, 'mine', 'routes', n), route()));
      await assertSucceeds(setDoc(at(n, `new-${n}`), { id: `new-${n}`, meta: { name: '新案' } }));
      await assertFails(updateDoc(at(n, 'old'), { aclPeople: ['p5'], aclLeaders: ['p5'] }));
      await assertFails(setDoc(at(n, 'mine'), { id: 'mine', meta: { name: '整份蓋掉' } }));
      await assertSucceeds(setDoc(at(n, 'old'), { id: 'old', meta: { name: '整份蓋掉' } }));
    }
    await assertSucceeds(updateDoc(at('staff', 'old'), acl)); // 切換前幹部先補名單
    for (const n of ['stranger', 'trainee']) await assertFails(getDoc(at(n, 'mine')));
  });
}

test('新增案件：隊員不能順便指定帶隊官或結案時間；幹部指定時格式要對', async () => {
  await setMode('open');
  const fresh = (id) => ({ id, meta: { name: '新案' } });
  for (const x of [{ aclLeaders: ['p3'], aclPeople: ['p3'] }, { aclNames: {} }, { closedAtMs: Date.now() }]) await assertFails(setDoc(at('joined', 'n1'), { ...fresh('n1'), ...x }));
  await assertSucceeds(setDoc(at('joined', 'n1'), fresh('n1')));
  await assertFails(setDoc(at('staff', 'n2'), { ...fresh('n2'), aclLeaders: ['p3'], aclPeople: [] }));
  await assertSucceeds(setDoc(at('staff', 'n2'), { ...fresh('n2'), ...acl }));
});

test('全隊標記、照片座標與航跡名稱沿用案件編輯權', async () => {
  const mark = (n) => ({ name: '營地', lat: 25, lng: 121, type: 'poi', by: mail(n), created: new Date().toISOString(), note: '' });
  const ref = (n) => at(n, 'mine', 'marks', 'm1');
  await assertSucceeds(setDoc(ref('joined'), mark('joined')));
  for (const n of ['other', 'joined']) {
    if (n === 'joined') await patch('mine', { closedAtMs: Date.now() });
    await assertFails(setDoc(at(n, 'mine', 'marks', 'm2'), mark(n)));
    await assertFails(updateDoc(ref(n), { name: '入口' }));
    await assertFails(deleteDoc(ref(n)));
    await assertFails(updateDoc(at(n, 'mine', 'tracks', 't1'), { name: '第一組' }));
    await assertFails(updateDoc(at(n, 'mine', 'photos', 'ph1'), { lat: 25, lng: 121 }));
  }
  await assertSucceeds(updateDoc(ref('staff'), { name: '入口' }));
  await assertSucceeds(deleteDoc(ref('staff')));
  await assertSucceeds(setDoc(doc(as('joined'), 'trainingCases', 'mine', 'marks', 'm1'), mark('joined')));
});
