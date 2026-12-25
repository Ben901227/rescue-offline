// 人員、活動、積分、個資與操作紀錄的權限：npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, query, where, setDoc, updateDoc, deleteDoc, deleteField, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';
import { RATES } from '../js/lib/points.js';

const OWNER = 'ben901227@gmail.com';
const ADMIN = 'admin2@example.com';
const STAFF = 'staff@example.com';
const INSURER = 'insurer@example.com';
const VALID = 'valid@example.com';
const OTHER = 'other@example.com';
const LAPSED = 'lapsed@example.com';
const PLAIN = 'plain@example.com'; // 隊員，還沒有人員編號和效期
const TRAINEE = 'trainee@example.com';
const STRANGER = 'stranger@example.com';
const DAY = 86400000;
const at = (ms) => Timestamp.fromMillis(Date.now() + ms);

let env;
const as = (email) => env.authenticatedContext(email, { email, email_verified: true }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const ref = (db, path) => doc(db, ...path.split('/'));

const person = (name, x = {}) => ({ name, cohort: 3, note: '', points: 0, periodPoints: 0, updatedAt: at(0), ...x });
const priv = (email) => ({ email, phone: '0912345678', emergency: { name: '王太太', phone: '0987654321', relation: '配偶' }, base: { start: '2025-01-01', expiry: '2028-01-01', reason: '' }, start: '2025-01-01', expiry: '2028-01-01' });
const activity = (by, x = {}) => ({ name: '秋季複訓', date: '2026-10-10', category: 'retrain', days: 2, by, at: serverTimestamp(), ...x });
const point = (by, x = {}) => ({ personId: 'p-valid', activityId: 'a2', name: '秋季複訓', date: '2026-10-10', category: 'retrain', days: 2, points: 2, by, at: serverTimestamp(), changedAt: serverTimestamp(), ...x });
const voiding = (by, x = {}) => ({ voidedAt: serverTimestamp(), voidedBy: by, voidReason: '登記錯人', changedAt: serverTimestamp(), ...x });
const audit = (by, x = {}) => ({ at: serverTimestamp(), by, action: 'point.void', target: 'a1_p-valid', detail: { reason: '登記錯人' }, ...x });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-people',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(ref(db, `members/${ADMIN}`), { role: 'admin' });
    await setDoc(ref(db, `members/${STAFF}`), { role: 'staff', personId: 'p-staff' });
    await setDoc(ref(db, `members/${INSURER}`), { role: 'member', insurer: true, validUntil: at(DAY) });
    await setDoc(ref(db, `members/${VALID}`), { role: 'member', personId: 'p-valid', validUntil: at(DAY) });
    await setDoc(ref(db, `members/${OTHER}`), { role: 'member', personId: 'p-other', validUntil: at(DAY) });
    await setDoc(ref(db, `members/${LAPSED}`), { role: 'member', personId: 'p-lapsed', validUntil: at(-1000) });
    await setDoc(ref(db, `members/${PLAIN}`), { role: 'member' });
    await setDoc(ref(db, `members/${TRAINEE}`), { role: 'trainee', expiresAt: at(DAY) });
    for (const [pid, mail] of [['p-valid', VALID], ['p-other', OTHER], ['p-lapsed', LAPSED]]) {
      await setDoc(ref(db, `people/${pid}`), person(`虛構${pid}`));
      await setDoc(ref(db, `peoplePrivate/${pid}`), priv(mail));
      await setDoc(ref(db, `insurance/${pid}`), { birthday: '1990-01-01' });
    }
    await setDoc(ref(db, 'activities/a1'), { ...activity(STAFF), at: at(-DAY) });
    await setDoc(ref(db, 'activities/a2'), { ...activity(STAFF), at: at(-DAY) });
    await setDoc(ref(db, 'points/a1_p-valid'), { ...point(STAFF, { activityId: 'a1' }), at: at(-DAY), changedAt: at(-DAY) });
    await setDoc(ref(db, 'audit/x1'), { ...audit(ADMIN), at: at(-DAY) });
  });
});

for (const col of ['people', 'activities', 'points']) {
  const id = { people: 'p-valid', activities: 'a1', points: 'a1_p-valid' }[col];
  test(`${col}：有效搜救員和幹部以上讀得到；過期、沒有效期資料、學員、陌生人、未登入都讀不到`, async () => {
    for (const who of [OWNER, ADMIN, STAFF, VALID]) {
      await assertSucceeds(getDoc(ref(as(who), `${col}/${id}`)));
      await assertSucceeds(getDocs(collection(as(who), col)));
    }
    for (const db of [LAPSED, PLAIN, TRAINEE, STRANGER].map(as).concat(anon())) {
      await assertFails(getDoc(ref(db, `${col}/${id}`)));
      await assertFails(getDocs(collection(db, col)));
    }
  });
}

test('積分可以只查某一個人的', async () => {
  const mine = (who) => getDocs(query(collection(as(who), 'points'), where('personId', '==', 'p-valid')));
  assert.equal((await assertSucceeds(mine(OTHER))).size, 1);
  await assertFails(mine(LAPSED));
});

test('people：只有管理員能新增、修改；欄位不對、夾帶電話或 Gmail 都會被擋', async () => {
  for (const who of [OWNER, ADMIN]) {
    await assertSucceeds(updateDoc(ref(as(who), 'people/p-valid'), { name: '王小明', cohort: 4 }));
    await assertSucceeds(setDoc(ref(as(who), 'people/p-new'), person('林小華', { cohort: null })));
  }
  for (const who of [STAFF, VALID, LAPSED, TRAINEE, STRANGER]) {
    await assertFails(updateDoc(ref(as(who), 'people/p-valid'), { points: 99 }));
    await assertFails(setDoc(ref(as(who), 'people/p-new'), person('林小華')));
    await assertFails(deleteDoc(ref(as(who), 'people/p-valid')));
  }
  await assertFails(updateDoc(ref(as(ADMIN), 'people/p-valid'), { name: '' }));
  await assertFails(updateDoc(ref(as(ADMIN), 'people/p-valid'), { cohort: '3' }));
  await assertFails(updateDoc(ref(as(ADMIN), 'people/p-valid'), { phone: '0912345678' }));
});

test('新增人員：管理員可以一次寫好名冊、效期和操作紀錄；幹部和隊員不行，也不會只寫進一部分', async () => {
  const add = (who, pid) => {
    const db = as(who);
    const b = writeBatch(db);
    b.set(ref(db, `people/${pid}`), { ...person('周小山'), updatedAt: serverTimestamp() });
    b.set(ref(db, `peoplePrivate/${pid}`), priv(''));
    b.set(ref(db, `audit/add-${pid}`), audit(who, { action: 'person.add', target: pid }));
    return b.commit();
  };
  await assertSucceeds(add(ADMIN, 'n1'));
  await assertSucceeds(add(OWNER, 'n2'));
  for (const who of [STAFF, VALID, TRAINEE]) await assertFails(add(who, 'n3'));
  await seed(async (db) => assert.equal((await getDoc(ref(db, 'audit/add-n3'))).exists(), false));
});

test('peoplePrivate：本人和幹部以上讀得到；別人讀不到，也不能整批列出', async () => {
  for (const who of [OWNER, ADMIN, STAFF, VALID]) await assertSucceeds(getDoc(ref(as(who), 'peoplePrivate/p-valid')));
  await assertSucceeds(getDoc(ref(as(LAPSED), 'peoplePrivate/p-lapsed'))); // 過期的人仍看得到自己的效期
  await assertSucceeds(getDocs(collection(as(STAFF), 'peoplePrivate')));
  for (const db of [OTHER, INSURER, LAPSED, PLAIN, TRAINEE, STRANGER].map(as).concat(anon())) {
    await assertFails(getDoc(ref(db, 'peoplePrivate/p-valid')));
    await assertFails(getDocs(collection(db, 'peoplePrivate')));
  }
});

test('peoplePrivate：本人只能改電話與緊急聯絡人', async () => {
  const mine = ref(as(VALID), 'peoplePrivate/p-valid');
  await assertSucceeds(updateDoc(mine, { phone: '0911222333', emergency: { name: '王大明', phone: '0922333444', relation: '兄' } }));
  await assertSucceeds(updateDoc(ref(as(LAPSED), 'peoplePrivate/p-lapsed'), { phone: '0911222333' }));
  for (const bad of [
    { expiry: '2099-01-01' }, { start: '2020-01-01' }, { base: { start: '2025-01-01', expiry: '2099-01-01', reason: '' } }, { email: 'x@example.com' }, { extendedAt: serverTimestamp() },
    { phone: '0911222333', expiry: '2099-01-01' }, { phone: 123 }, { phone: '9'.repeat(40) }, { emergency: '王大明' }, { emergency: { name: '王大明', phone: '0922333444', relation: '兄', memo: 'x' } }, { emergency: { name: 'x'.repeat(200), phone: '', relation: '' } },
  ]) await assertFails(updateDoc(mine, bad));
  await assertFails(deleteDoc(mine));
  await assertFails(updateDoc(ref(as(OTHER), 'peoplePrivate/p-valid'), { phone: '0911222333' }));
  await assertFails(updateDoc(ref(as(STAFF), 'peoplePrivate/p-valid'), { phone: '0911222333' }));
  await assertFails(updateDoc(ref(as(STAFF), 'peoplePrivate/p-valid'), { expiry: '2099-01-01' }));
  await assertSucceeds(updateDoc(ref(as(ADMIN), 'peoplePrivate/p-valid'), { expiry: '2031-01-01', extendedAt: serverTimestamp() }));
});

test('peoplePrivate：本人不能替自己建一份', async () => {
  await seed((db) => deleteDoc(ref(db, 'peoplePrivate/p-valid')));
  await assertFails(setDoc(ref(as(VALID), 'peoplePrivate/p-valid'), { phone: '0911222333', emergency: { name: '', phone: '', relation: '' } }));
});

test('insurance：只有保險承辦人讀得到完整資料，本人、幹部、其他管理員都讀不到；不完整的資料只有保險承辦人能寫', async () => {
  for (const who of [OWNER, INSURER]) await assertSucceeds(getDoc(ref(as(who), 'insurance/p-valid')));
  await assertSucceeds(getDocs(collection(as(OWNER), 'insurance')));
  await assertFails(getDocs(collection(as(INSURER), 'insurance'))); // 裡面有封存的非搜救員，只能一個一個讀
  for (const who of [ADMIN, STAFF, VALID, OTHER, LAPSED, TRAINEE, STRANGER]) {
    await assertFails(getDoc(ref(as(who), 'insurance/p-valid')));
    await assertFails(getDocs(collection(as(who), 'insurance')));
  }
  await assertSucceeds(setDoc(ref(as(INSURER), 'insurance/p-valid'), { birthday: '1991-01-01' }));
  for (const who of [ADMIN, STAFF, VALID, STRANGER]) await assertFails(setDoc(ref(as(who), 'insurance/p-valid'), { birthday: '1991-01-01' }));
});

test('activities：幹部以上能新增，登記人和時間不能造假；之後不能改也不能刪', async () => {
  for (const who of [OWNER, ADMIN, STAFF]) await assertSucceeds(setDoc(ref(as(who), `activities/n-${who.length}-${who[0]}`), activity(who)));
  await assertSucceeds(setDoc(ref(as(STAFF), 'activities/leap'), activity(STAFF, { date: '2028-02-29' })));
  for (const who of [VALID, LAPSED, TRAINEE, STRANGER]) await assertFails(setDoc(ref(as(who), 'activities/n'), activity(who)));
  for (const bad of [{ by: ADMIN }, { at: at(-DAY) }, { name: '' }, { date: '2026/10/10' }, { date: '2026-99-99' }, { date: '2026-02-30' }, { date: '2026-04-31' }, { date: '2027-02-29' }, { date: '2026-00-10' }, { category: 'party' }, { days: 0 }, { days: '2' }, { extra: 1 }]) await assertFails(setDoc(ref(as(STAFF), 'activities/n'), activity(STAFF, bad)));
  for (const who of [STAFF, ADMIN]) {
    await assertFails(updateDoc(ref(as(who), 'activities/a1'), { days: 5 }));
    await assertFails(deleteDoc(ref(as(who), 'activities/a1')));
  }
});

test('points：幹部以上能新增；編號要對、登記人和 changedAt 不能自己填、不能一開始就作廢', async () => {
  for (const who of [OWNER, ADMIN, STAFF]) {
    const pid = `p-${who[0]}`;
    await assertSucceeds(setDoc(ref(as(who), `points/a2_${pid}`), point(who, { personId: pid })));
  }
  for (const who of [VALID, LAPSED, TRAINEE, STRANGER]) await assertFails(setDoc(ref(as(who), 'points/a2_p-valid'), point(who)));
  for (const bad of [{ by: ADMIN }, { changedAt: at(-DAY) }, { changedAt: deleteField }, { at: at(-DAY) }, { personId: 'p-other' }, { points: 0 }, { points: '2' }, { points: 9999 }, { points: 200 }, { points: 3 }, { category: 'party' }, { days: 5, points: 5 }, { category: 'coach', points: 6 }, { date: '2026-10-11' }, { name: '別的活動' }, { activityId: 'nope' }, { voidedAt: serverTimestamp() }]) {
    const data = point(STAFF, bad);
    if (bad.changedAt === deleteField) delete data.changedAt;
    await assertFails(setDoc(ref(as(STAFF), 'points/a2_p-valid'), data));
  }
});

test('points：七種類別都能登記，分數要等於類別分數乘天數', async () => {
  for (const [category, rate] of Object.entries(RATES)) {
    await seed((db) => setDoc(ref(db, `activities/c-${category}`), { ...activity(STAFF, { category, days: 3 }), at: at(-DAY) }));
    const data = (points) => point(STAFF, { activityId: `c-${category}`, category, days: 3, points });
    await assertFails(setDoc(ref(as(STAFF), `points/c-${category}_p-valid`), data(rate * 3 + 1)));
    await assertSucceeds(setDoc(ref(as(STAFF), `points/c-${category}_p-valid`), data(rate * 3)));
  }
});

test('points：不能改分數、不能刪；只能作廢一次，而且不能復原', async () => {
  const mine = ref(as(STAFF), 'points/a1_p-valid');
  for (const bad of [
    { points: 9, changedAt: serverTimestamp() }, { personId: 'p-other', changedAt: serverTimestamp() }, { changedAt: serverTimestamp() },
    voiding(STAFF, { points: 9 }), voiding(STAFF, { voidedBy: ADMIN }), voiding(STAFF, { voidReason: '' }), voiding(STAFF, { changedAt: at(0) }), voiding(STAFF, { voidedAt: at(0) }), { voidedAt: serverTimestamp(), voidedBy: STAFF, voidReason: '錯' },
  ]) await assertFails(updateDoc(mine, bad));
  for (const who of [OWNER, ADMIN, STAFF, VALID]) await assertFails(deleteDoc(ref(as(who), 'points/a1_p-valid')));
  await assertFails(updateDoc(ref(as(VALID), 'points/a1_p-valid'), voiding(VALID)));
  await assertSucceeds(updateDoc(mine, voiding(STAFF)));
  await assertFails(updateDoc(mine, voiding(STAFF, { voidReason: '改原因' })));
  await assertFails(updateDoc(mine, { voidedAt: deleteField(), voidedBy: deleteField(), voidReason: deleteField(), changedAt: serverTimestamp() }));
  await assertFails(setDoc(mine, point(STAFF, { activityId: 'a1' }))); // 作廢後也不能用同一個編號重新登記
});

test('audit：幹部以上只能新增自己的；只有管理員讀得到；誰都不能改或刪', async () => {
  for (const who of [OWNER, ADMIN, STAFF]) await assertSucceeds(setDoc(ref(as(who), `audit/n-${who[0]}`), audit(who)));
  for (const who of [VALID, TRAINEE, STRANGER]) await assertFails(setDoc(ref(as(who), 'audit/n'), audit(who)));
  for (const bad of [{ by: ADMIN }, { at: at(-DAY) }, { action: '' }, { extra: 1 }]) await assertFails(setDoc(ref(as(STAFF), 'audit/n'), audit(STAFF, bad)));
  for (const who of [OWNER, ADMIN]) await assertSucceeds(getDocs(collection(as(who), 'audit')));
  for (const who of [STAFF, VALID, STRANGER]) await assertFails(getDoc(ref(as(who), 'audit/x1')));
  for (const who of [OWNER, ADMIN, STAFF]) {
    await assertFails(updateDoc(ref(as(who), 'audit/x1'), { detail: {} }));
    await assertFails(deleteDoc(ref(as(who), 'audit/x1')));
  }
});

test('一批寫到上限也不會超過規則的讀取次數：登記 499 人、結算 160 人', async () => {
  const db = as(STAFF);
  const b = writeBatch(db);
  b.set(ref(db, 'activities/big'), activity(STAFF));
  for (let i = 0; i < 499; i++) b.set(ref(db, `points/big_p${i}`), point(STAFF, { activityId: 'big', personId: `p${i}` }));
  await assertSucceeds(b.commit());

  await seed(async (raw) => {
    const s = writeBatch(raw);
    for (let i = 0; i < 160; i++) {
      s.set(ref(raw, `people/p${i}`), person(`虛構${i}`));
      s.set(ref(raw, `peoplePrivate/p${i}`), priv(`m${i}@example.com`));
      s.set(ref(raw, `members/m${i}@example.com`), { role: 'member', personId: `p${i}`, via: i % 2 ? 'batch' : 'bind' });
    }
    await s.commit();
  });
  const adb = as(ADMIN);
  const w = writeBatch(adb);
  for (let i = 0; i < 160; i++) {
    w.update(ref(adb, `people/p${i}`), { points: 12, periodPoints: 0, updatedAt: serverTimestamp() });
    w.update(ref(adb, `peoplePrivate/p${i}`), { start: '2028-01-01', expiry: '2031-01-01', extendedAt: serverTimestamp() });
    w.update(ref(adb, `members/m${i}@example.com`), { validUntil: at(DAY), ...(i % 2 ? { via: deleteField() } : {}) });
  }
  w.set(ref(adb, 'audit/s1'), audit(ADMIN, { action: 'settle' }));
  await assertSucceeds(w.commit());
});
