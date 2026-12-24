// 修改歷史規則：切換成 restricted 後改案件一定要附上自己的紀錄；紀錄不能改、不能冒名、不能單獨刪。npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';
import { encode } from '../js/lib/fsCodec.js';

const mail = (n) => `${n}@example.com`;
const PEOPLE = { admin: ['admin'], staff: ['staff', 'p-staff'], leader: ['member', 'p1'], joined: ['member', 'p3'], other: ['member', 'p5'], trainee: ['trainee'] };
const acl = { aclLeaders: ['p1'], aclRecorders: [], aclPeople: ['p1', 'p3'], aclNames: {} };
const route = () => encode({ name: 'A', points: [[23.9, 121.3], [23.91, 121.31]] });

let env;
const as = (n) => env.authenticatedContext(n, { email: mail(n), email_verified: true }).firestore();
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const setMode = (cases) => seed((db) => setDoc(doc(db, 'settings', 'access'), { cases }));
const rev = (n, x = {}) => ({ by: mail(n), byName: '甲', at: serverTimestamp(), kind: 'edit', changes: [{ path: ['report'], before: 'a', after: 'b' }], routes: [], ...x });
// 一般的儲存：案件、路線、紀錄放在同一批。extra 可以再加別的寫入
const save = (n, revId, { data = { report: n }, r = {}, id = 'mine', extra } = {}) => {
  const db = as(n);
  const b = writeBatch(db).update(doc(db, 'cases', id), { ...data, lastRev: revId }).set(doc(db, 'cases', id, 'history', revId), rev(n, r));
  extra?.(b, (...p) => doc(db, 'cases', id, ...p));
  return b.commit();
};

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-history',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    for (const [n, [role, personId]] of Object.entries(PEOPLE)) await setDoc(doc(db, 'members', mail(n)), { role, ...(personId ? { personId } : {}) });
    await setDoc(doc(db, 'settings', 'access'), { cases: 'restricted' });
    for (const root of ['cases', 'trainingCases']) await setDoc(doc(db, root, 'mine'), { id: 'mine', meta: { name: '示範山' }, report: 'a', ...acl });
    await setDoc(doc(db, 'cases', 'mine', 'routes', 'r1'), route());
  });
});

test('切換後：改案件要附上自己的新紀錄，幹部也一樣', async () => {
  for (const n of ['joined', 'leader', 'staff', 'admin']) {
    const ref = doc(as(n), 'cases', 'mine');
    await assertFails(updateDoc(ref, { report: 'x' }));
    await assertFails(updateDoc(ref, { report: 'x', lastRev: 'none' }));
    await assertSucceeds(save(n, `v${n}`));
    await assertFails(updateDoc(ref, { report: 'y' })); // 沿用上一筆紀錄不算
    await assertFails(updateDoc(ref, { report: 'y', lastRev: `v${n}` }));
  }
  await assertFails(updateDoc(doc(as('joined'), 'cases', 'mine'), { report: 'z', lastRev: 'vjoined' })); // 指回自己以前的紀錄
  await assertFails(updateDoc(doc(as('joined'), 'cases', 'mine'), { report: 'z', lastRev: deleteField() }));
  await assertFails(updateDoc(doc(as('joined'), 'cases', 'mine'), { report: 'z', lastRev: 'a/b' }));
  await assertFails(save('other', 'vother'));
});

test('紀錄的內容：不能冒名、不能自己填時間、不能多塞欄位、種類要對', async () => {
  let i = 0;
  for (const r of [{ by: mail('staff') }, { at: Timestamp.now() }, { at: 'x' }, { extra: 1 }, { kind: 'x' }, { changes: 'x' }, { changes: [] }, { routes: 'x' }, { byName: 1 }, { byName: 'x'.repeat(61) }]) {
    await assertFails(save('joined', `bad${i++}`, { r }));
  }
  for (const kind of ['edit', 'restore']) await assertSucceeds(save('joined', `ok${kind}`, { r: { kind } }));
  await assertSucceeds(save('joined', 'short', { r: { truncated: true } }));
});

test('結案、名單、重新開案的紀錄種類，要和實際改的一致', async () => {
  const now = { closedAtMs: Date.now(), 'meta.status': '結案' };
  for (const kind of ['access', 'close', 'reopen']) await assertFails(save('joined', `fake${kind}`, { r: { kind } }));
  await assertFails(save('leader', 'c0', { data: now })); // 結案卻寫成一般修改
  await assertSucceeds(save('leader', 'a1', { data: { aclPeople: ['p1', 'p3', 'p5'] }, r: { kind: 'access' } }));
  await assertSucceeds(save('leader', 'c1', { data: now, r: { kind: 'close' } }));
  await assertFails(save('staff', 'o0', { data: { closedAtMs: deleteField() }, r: { kind: 'close' } }));
  await assertSucceeds(save('staff', 'o1', { data: { closedAtMs: deleteField() }, r: { kind: 'reopen' } }));
});

test('紀錄不能單獨新增、不能改、案件還在時不能刪', async () => {
  await assertSucceeds(save('joined', 'v1'));
  for (const n of ['joined', 'leader', 'staff', 'admin']) {
    const at = (id) => doc(as(n), 'cases', 'mine', 'history', id);
    await assertSucceeds(getDoc(at('v1')));
    await assertFails(setDoc(at('alone'), rev(n)));
    await assertFails(updateDoc(at('v1'), { byName: '乙' }));
    await assertFails(setDoc(at('v1'), rev(n)));
    await assertFails(deleteDoc(at('v1')));
  }
  await assertFails(getDoc(doc(as('other'), 'cases', 'mine', 'history', 'v1')));
  // 同一批只能新增 lastRev 指到的那一筆
  await assertFails(save('joined', 'v2', { extra: (b, at) => b.set(at('history', 'v3'), rev('joined')) }));
  // 不能趁儲存時蓋掉以前的紀錄
  await assertFails(save('leader', 'v1'));
});

test('切換後改路線也要附紀錄；管理員刪案件時可以直接刪路線', async () => {
  const at = (n, id) => doc(as(n), 'cases', 'mine', 'routes', id);
  for (const n of ['joined', 'staff']) {
    await assertFails(setDoc(at(n, 'r1'), route()));
    await assertFails(setDoc(at(n, 'r2'), route()));
  }
  await assertFails(deleteDoc(at('joined', 'r1')));
  await assertFails(deleteDoc(at('staff', 'r1')));
  // 剛剛才存過也不行：紀錄要和路線在同一批
  await assertSucceeds(save('joined', 'v1', { data: {}, extra: (b, ref) => b.set(ref('routes', 'r2'), route()).delete(ref('routes', 'r1')) }));
  await assertFails(setDoc(at('joined', 'r2'), route()));
  await assertSucceeds(deleteDoc(at('admin', 'r2')));
});

test('案件、很多條路線和紀錄放在同一批，不會超過規則的讀取次數上限', async () => {
  for (const n of ['joined', 'leader', 'staff']) {
    await assertSucceeds(save(n, `v${n}`, { extra: (b, ref) => { for (let i = 0; i < 60; i++) b.set(ref('routes', `b${i}`), route()); } }));
  }
});

test('開案：切換後幹部要附紀錄', async () => {
  const fresh = { id: 'new', meta: { name: '新案' } };
  const db = as('staff');
  await assertFails(setDoc(doc(db, 'cases', 'new'), fresh));
  await assertSucceeds(writeBatch(db).set(doc(db, 'cases', 'new'), { ...fresh, lastRev: 'v1' }).set(doc(db, 'cases', 'new', 'history', 'v1'), rev('staff')).commit());
});

test('結案後補檢討：附紀錄就可以', async () => {
  await seed((db) => updateDoc(doc(db, 'cases', 'mine'), { closedAtMs: Date.now() - 1000 }));
  await assertSucceeds(save('joined', 'v1', { data: { debrief: { cause: 'x' } } }));
  await assertFails(save('joined', 'v2', { data: { report: 'x' } }));
  await assertFails(save('joined', 'v3', { data: { debrief: { cause: 'y' } }, extra: (b, ref) => b.set(ref('routes', 'r1'), route()) }));
});

test('刪除：只有管理員，和案件同一批，或案件已經不在', async () => {
  for (const v of ['v1', 'v2', 'v3']) await assertSucceeds(save('joined', v));
  const batch = (n) => {
    const db = as(n);
    return writeBatch(db).delete(doc(db, 'cases', 'mine')).delete(doc(db, 'cases', 'mine', 'history', 'v1')).delete(doc(db, 'cases', 'mine', 'history', 'v2'));
  };
  await assertFails(batch('staff').commit());
  await assertSucceeds(batch('admin').commit());
  await assertFails(deleteDoc(doc(as('staff'), 'cases', 'mine', 'history', 'v3')));
  await assertSucceeds(deleteDoc(doc(as('admin'), 'cases', 'mine', 'history', 'v3')));
});

test('一次刪案件和 499 筆紀錄', async () => {
  await seed(async (db) => {
    const b = writeBatch(db);
    for (let i = 0; i < 499; i++) b.set(doc(db, 'cases', 'mine', 'history', `h${i}`), { by: 'x' });
    await b.commit();
  });
  const db = as('admin');
  const b = writeBatch(db).delete(doc(db, 'cases', 'mine'));
  for (let i = 0; i < 499; i++) b.delete(doc(db, 'cases', 'mine', 'history', `h${i}`));
  await assertSucceeds(b.commit());
});

test('還沒切換：舊版不附紀錄仍能存，新版附了也能存；但不能只改 lastRev 造假', async () => {
  await setMode('open');
  for (const n of ['other', 'staff']) {
    await assertSucceeds(updateDoc(doc(as(n), 'cases', 'mine'), { report: n }));
    await assertSucceeds(setDoc(doc(as(n), 'cases', 'mine', 'routes', 'r1'), route()));
    await assertSucceeds(save(n, `v${n}`));
    await assertSucceeds(updateDoc(doc(as(n), 'cases', 'mine'), { report: `${n}2` })); // 新版存過之後，舊版還是能存
    await assertFails(updateDoc(doc(as(n), 'cases', 'mine'), { lastRev: 'fake' }));
    await assertFails(setDoc(doc(as(n), 'cases', 'mine', 'history', 'fake'), rev(n)));
    const db = as(n);
    await assertSucceeds(writeBatch(db).set(doc(db, 'cases', `n${n}`), { id: `n${n}`, meta: { name: 'x' }, lastRev: 'v1' }).set(doc(db, 'cases', `n${n}`, 'history', 'v1'), rev(n)).commit());
  }
  await seed((db) => setDoc(doc(db, 'cases', 'plain'), { id: 'plain', meta: { name: 'x' }, lastRev: 'v1' }));
  await assertSucceeds(setDoc(doc(as('other'), 'cases', 'plain'), { id: 'plain', meta: { name: '舊版整份覆寫' } }));
});

test('練習資料沒有修改歷史，照舊能存', async () => {
  for (const n of ['trainee', 'joined']) {
    const db = as(n);
    await assertSucceeds(updateDoc(doc(db, 'trainingCases', 'mine'), { report: n }));
    await assertFails(setDoc(doc(db, 'trainingCases', 'mine', 'history', 'v1'), rev(n)));
  }
});
