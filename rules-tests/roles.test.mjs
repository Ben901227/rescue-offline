// 幹部身分的權限，以及之後案件權限要用的共用規則函式：npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, deleteField, Bytes, Timestamp } from 'firebase/firestore';

const OWNER = 'ben901227@gmail.com';
const ADMIN = 'admin2@example.com';
const STAFF = 'staff@example.com';
const MEMBER = 'member@example.com';
const VALID = 'valid@example.com';
const LAPSED = 'lapsed@example.com';
const TRAINEE = 'trainee@example.com';
const STRANGER = 'stranger@example.com';
const DAY = 86400000;
const at = (ms) => Timestamp.fromMillis(Date.now() + ms);
const bytes = (n) => Bytes.fromUint8Array(new Uint8Array(n));

// 還沒有正式規則用到的共用函式，加幾條只在測試裡存在的規則來檢查
const PROBES = `
    match /probeValid/{x} { allow read: if isValid(); }
    match /probeInsurer/{x} { allow read: if isInsurer(); }
    match /probeRestricted/{x} { allow read: if restricted(); }
    match /probeOpen/{x} { allow read: if !restricted(); }
    match /probePid/{x} { allow read: if myPid() == x; }
    match /probeNoPid/{x} { allow read: if myPid() == null; }
`;
function withProbes(rules) {
  const end = rules.lastIndexOf('}', rules.lastIndexOf('}') - 1); // match /databases 的結尾
  return rules.slice(0, end) + PROBES + rules.slice(end);
}

let env;
const as = (email) => env.authenticatedContext(email, { email, email_verified: true }).firestore();
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const read = (who, path) => getDoc(doc(as(who), ...path.split('/')));

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-roles',
    firestore: { rules: withProbes(readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'members', ADMIN), { role: 'admin' });
    await setDoc(doc(db, 'members', STAFF), { role: 'staff', personId: 'p-staff' });
    await setDoc(doc(db, 'members', MEMBER), { role: 'member' });
    await setDoc(doc(db, 'members', VALID), { role: 'member', personId: 'p-valid', validUntil: at(DAY), insurer: true });
    await setDoc(doc(db, 'members', LAPSED), { role: 'member', personId: 'p-lapsed', validUntil: at(-1000) });
    await setDoc(doc(db, 'members', TRAINEE), { role: 'trainee', expiresAt: at(DAY), validUntil: at(DAY) });
    for (const root of ['cases', 'trainingCases']) {
      await setDoc(doc(db, root, 'c1'), { id: 'c1', meta: { name: '測試案' } });
      await setDoc(doc(db, root, 'c1', 'tracks', 't1'), { name: '航跡', data: {}, pointCount: 2, by: MEMBER });
      await setDoc(doc(db, root, 'c1', 'handshakes', 'h1'), { name: '台A', mask: bytes(4), by: MEMBER });
      await setDoc(doc(db, root, 'c1', 'photos', 'p1'), { thumb: bytes(4), split: true, by: MEMBER });
      await setDoc(doc(db, root, 'c1', 'photoFull', 'p1'), { image: bytes(4), by: MEMBER });
    }
    await setDoc(doc(db, 'logs', 'member-dev1'), { account: MEMBER, text: 'x' });
    await setDoc(doc(db, 'logTexts', 'member-dev1'), { account: MEMBER, text: 'x' });
  });
});

test('幹部：讀寫案件，刪別人的航跡、握手範圍、照片（正式與練習都可以）', async () => {
  const db = as(STAFF);
  await assertSucceeds(getDocs(collection(db, 'cases')));
  await assertSucceeds(setDoc(doc(db, 'cases', 'c2'), { id: 'c2', meta: { name: '新案' } }));
  for (const root of ['cases', 'trainingCases']) {
    await assertSucceeds(updateDoc(doc(db, root, 'c1'), { 'meta.name': '改名' }));
    await assertSucceeds(updateDoc(doc(db, root, 'c1', 'photos', 'p1'), { byName: '王小明' }));
    for (const [sub, id] of [['tracks', 't1'], ['handshakes', 'h1'], ['photoFull', 'p1'], ['photos', 'p1']]) await assertSucceeds(deleteDoc(doc(db, root, 'c1', sub, id)));
  }
});

test('幹部還原備份：別人照片缺的原圖可以補回去', async () => {
  await seed((db) => deleteDoc(doc(db, 'cases', 'c1', 'photoFull', 'p1')));
  await assertFails(setDoc(doc(as(VALID), 'cases', 'c1', 'photoFull', 'p1'), { image: bytes(4), by: MEMBER }));
  await assertSucceeds(setDoc(doc(as(STAFF), 'cases', 'c1', 'photoFull', 'p1'), { image: bytes(4), by: MEMBER }));
});

test('一般隊員仍不能刪別人的航跡、握手範圍、照片', async () => {
  for (const [sub, id] of [['tracks', 't1'], ['handshakes', 'h1'], ['photoFull', 'p1'], ['photos', 'p1']]) await assertFails(deleteDoc(doc(as(VALID), 'cases', 'c1', sub, id)));
});

test('幹部不能刪案件、看或改名單、看別人的使用記錄；可以寫自己的記錄', async () => {
  const db = as(STAFF);
  await assertFails(deleteDoc(doc(db, 'cases', 'c1')));
  await assertFails(deleteDoc(doc(db, 'trainingCases', 'c1')));
  await assertFails(getDocs(collection(db, 'members')));
  await assertFails(getDoc(doc(db, 'members', MEMBER)));
  await assertFails(setDoc(doc(db, 'members', 'new@example.com'), { role: 'member' }));
  await assertFails(deleteDoc(doc(db, 'members', MEMBER)));
  await assertFails(getDoc(doc(db, 'logs', 'member-dev1')));
  await assertFails(getDoc(doc(db, 'logTexts', 'member-dev1')));
  await assertFails(deleteDoc(doc(db, 'logs', 'member-dev1')));
  await assertSucceeds(setDoc(doc(db, 'logs', 'staff-dev1'), { account: STAFF, text: 'x' }));
});

test('幹部和隊員都不能替自己加權限', async () => {
  for (const who of [STAFF, MEMBER]) {
    const mine = doc(as(who), 'members', who);
    await assertSucceeds(getDoc(mine));
    await assertFails(updateDoc(mine, { role: 'admin' }));
    await assertFails(updateDoc(mine, { insurer: true }));
    await assertFails(updateDoc(mine, { personId: 'p-valid' }));
    await assertFails(updateDoc(mine, { validUntil: at(DAY * 999) }));
    await assertSucceeds(updateDoc(mine, { googleName: '自己的名字' }));
  }
});

test('管理員可以設定幹部；批次加入不能直接加幹部；批次加入的人之後改得了角色', async () => {
  const db = as(ADMIN);
  await assertSucceeds(setDoc(doc(db, 'members', MEMBER), { role: 'staff' }, { merge: true }));
  await assertFails(setDoc(doc(db, 'members', 'b1@example.com'), { role: 'staff', via: 'batch' }));
  const ref = doc(db, 'members', 'b2@example.com');
  await assertSucceeds(setDoc(ref, { role: 'member', via: 'batch' }));
  await assertFails(setDoc(ref, { role: 'staff' }, { merge: true })); // 標記還在就會被擋，所以 setMember 要一起清掉
  await assertSucceeds(setDoc(ref, { role: 'staff', via: deleteField() }, { merge: true }));
});

test('isValid：幹部以上、效期內的隊員才算；沒有效期資料、過期、學員、陌生人都不算', async () => {
  for (const who of [OWNER, ADMIN, STAFF, VALID]) await assertSucceeds(read(who, 'probeValid/x'));
  for (const who of [MEMBER, LAPSED, TRAINEE, STRANGER]) await assertFails(read(who, 'probeValid/x'));
});

test('isInsurer：第一位管理員，或名單上有標記的人', async () => {
  for (const who of [OWNER, VALID]) await assertSucceeds(read(who, 'probeInsurer/x'));
  for (const who of [ADMIN, STAFF, MEMBER, STRANGER]) await assertFails(read(who, 'probeInsurer/x'));
  // 學員就算有標記也不算
  await seed((db) => setDoc(doc(db, 'members', TRAINEE), { role: 'trainee', insurer: true }));
  await assertFails(read(TRAINEE, 'probeInsurer/x'));
});

test('myPid：名單上的人員編號，沒有就是 null（不在名單上的人也是）', async () => {
  await assertSucceeds(read(VALID, 'probePid/p-valid'));
  await assertFails(read(VALID, 'probePid/p-staff'));
  for (const who of [OWNER, MEMBER, STRANGER]) await assertSucceeds(read(who, 'probeNoPid/x'));
  await assertFails(read(VALID, 'probeNoPid/x'));
});

test('restricted：沒有設定、或設成 open 時是 false，不是錯誤；設成 restricted 才是 true', async () => {
  await assertSucceeds(read(MEMBER, 'probeOpen/x'));
  await assertFails(read(MEMBER, 'probeRestricted/x'));
  await seed((db) => setDoc(doc(db, 'settings', 'access'), { minVersion: 'v0.0.1' }));
  await assertSucceeds(read(MEMBER, 'probeOpen/x'));
  await seed((db) => setDoc(doc(db, 'settings', 'access'), { cases: 'open' }));
  await assertSucceeds(read(MEMBER, 'probeOpen/x'));
  await seed((db) => setDoc(doc(db, 'settings', 'access'), { cases: 'restricted' }));
  await assertSucceeds(read(MEMBER, 'probeRestricted/x'));
  await assertFails(read(MEMBER, 'probeOpen/x'));
});

test('settings：開放設定登入就讀得到，其他文件只有幹部以上；只有管理員能寫', async () => {
  await seed(async (db) => {
    await setDoc(doc(db, 'settings', 'access'), { cases: 'open' });
    await setDoc(doc(db, 'settings', 'other'), { x: 1 });
  });
  for (const who of [OWNER, ADMIN, STAFF, MEMBER, TRAINEE, STRANGER]) await assertSucceeds(read(who, 'settings/access'));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'settings', 'access')));
  for (const who of [OWNER, ADMIN, STAFF]) {
    await assertSucceeds(read(who, 'settings/other'));
    await assertSucceeds(getDocs(collection(as(who), 'settings')));
  }
  for (const who of [VALID, MEMBER, TRAINEE, STRANGER]) {
    await assertFails(read(who, 'settings/other'));
    await assertFails(getDocs(collection(as(who), 'settings')));
  }
  for (const who of [STAFF, VALID, STRANGER]) await assertFails(setDoc(doc(as(who), 'settings', 'access'), { cases: 'restricted' }));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'settings', 'access'), { cases: 'restricted', minVersion: 'v0.0.90' }));
  await assertFails(setDoc(doc(as(ADMIN), 'settings', 'access'), { cases: 'closed' }));
});

test('切換設定決定隊員看不看得到全部案件（細節在 access.test.mjs）', async () => {
  assert.equal((await assertSucceeds(getDocs(collection(as(MEMBER), 'cases')))).size, 1);
  await seed((db) => setDoc(doc(db, 'settings', 'access'), { cases: 'restricted' }));
  await assertFails(getDocs(collection(as(MEMBER), 'cases')));
  await seed((db) => setDoc(doc(db, 'settings', 'access'), { cases: 'open' }));
  assert.equal((await assertSucceeds(getDocs(collection(as(MEMBER), 'cases')))).size, 1);
});
