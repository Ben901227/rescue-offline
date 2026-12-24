// 綁定申請的權限：npm run test:rules。人物與號碼全部虛構
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, deleteField, serverTimestamp, Timestamp, query, where, writeBatch } from 'firebase/firestore';

const OWNER = 'ben901227@gmail.com';
const ADMIN = 'admin2@example.com';
const STAFF = 'staff@example.com';
const MEMBER = 'member@example.com';
const TRAINEE = 'trainee@example.com';
const ME = 'new@example.com';

let env;
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore();
const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const form = (x = {}) => ({ name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', status: 'pending', at: serverTimestamp(), ...x });
const mine = (who = ME, id = who) => doc(as(who), 'bindRequests', id);
const put = (x) => seed((db) => setDoc(doc(db, 'bindRequests', ME), { name: '王小明', cohort: 6, at: Timestamp.now(), ...x }));

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-bind',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'members', ADMIN), { role: 'admin' });
    await setDoc(doc(db, 'members', STAFF), { role: 'staff' });
    await setDoc(doc(db, 'members', MEMBER), { role: 'member' });
    await setDoc(doc(db, 'members', TRAINEE), { role: 'trainee' });
  });
});

test('登入的人都能送出自己的申請，不能替別人送', async () => {
  for (const who of [ME, MEMBER, STAFF, TRAINEE, OWNER]) await assertSucceeds(setDoc(mine(who), form()));
  await assertFails(setDoc(mine(ME, 'other@example.com'), form()));
  await assertFails(setDoc(doc(as(ME, false), 'bindRequests', ME), form()));
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'bindRequests', ME), form()));
});

test('Google 帳號有大寫時，用小寫的文件', async () => {
  await assertSucceeds(setDoc(mine('Big@Example.com', 'big@example.com'), form()));
});

test('送出時不能自己寫結果、次數、人員編號或其他欄位', async () => {
  for (const x of [{ status: 'linked' }, { status: 'mismatch' }, { status: 'manual' }, { attempts: 0 }, { attempts: -99 }, { personId: 'p1' }, { reason: 'x' }, { extra: 1 }]) {
    await assertFails(setDoc(mine(), form(x)));
  }
});

test('期別 0 到 20 都收', async () => {
  await assertSucceeds(setDoc(mine(), form({ cohort: 20 })));
  await assertSucceeds(setDoc(mine(MEMBER), form({ cohort: 0 })));
});

test('四個欄位的格式都要對，時間一定是伺服器時間', async () => {
  const bad = [
    { name: '' }, { name: 'x'.repeat(61) }, { name: 1 }, { cohort: '6' }, { cohort: -1 }, { cohort: 21 }, { cohort: 1.5 },
    { phone: '912345678' }, { phone: '0912-345-678' }, { phone: 912345678 }, { birthday: '1990/1/2' }, { birthday: 19900102 },
    { at: Timestamp.fromMillis(0) },
  ];
  for (const x of bad) await assertFails(setDoc(mine(), form(x)));
  for (const k of ['name', 'cohort', 'phone', 'birthday', 'status', 'at']) {
    const f = form();
    delete f[k];
    await assertFails(setDoc(mine(), f));
  }
});

test('資料不符可以重送，但洗不掉錯誤次數', async () => {
  await put({ status: 'mismatch', attempts: 2 });
  await assertFails(setDoc(mine(), form())); // 整份覆寫會洗掉次數
  await assertFails(updateDoc(mine(), form({ attempts: 0 })));
  await assertFails(updateDoc(mine(), form({ attempts: deleteField() })));
  await assertFails(updateDoc(mine(), form({ personId: 'p1' })));
  await assertFails(updateDoc(mine(), form({ status: 'linked' })));
  await assertFails(updateDoc(mine(), { status: 'pending', at: serverTimestamp() })); // 手機、生日已刪，要重填
  await assertFails(deleteDoc(mine()));
  await assertSucceeds(updateDoc(mine(), form()));
});

test('核對中、已綁定、已轉人工、已拒絕都不能改或重送', async () => {
  for (const status of ['pending', 'linked', 'manual', 'rejected']) {
    await put({ status, attempts: 1, phone: '0912345678', birthday: '1990-01-02' });
    await assertFails(updateDoc(mine(), form()));
    await assertFails(setDoc(mine(), form()));
    await assertFails(deleteDoc(mine()));
  }
});

test('只有本人和管理員讀得到申請，只有管理員能列出', async () => {
  await put({ status: 'pending', phone: '0912345678', birthday: '1990-01-02' });
  for (const who of [ME, ADMIN, OWNER]) await assertSucceeds(getDoc(doc(as(who), 'bindRequests', ME)));
  for (const who of [STAFF, MEMBER, TRAINEE, 'x@example.com']) {
    await assertFails(getDoc(doc(as(who), 'bindRequests', ME)));
    await assertFails(getDocs(collection(as(who), 'bindRequests')));
  }
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'bindRequests', ME)));
  await assertSucceeds(getDocs(collection(as(ADMIN), 'bindRequests')));
  await assertSucceeds(getDocs(query(collection(as(ADMIN), 'bindRequests'), where('status', '==', 'manual'))));
  await assertSucceeds(getDoc(mine('nobody@example.com'))); // 還沒申請過，也要能監聽自己的文件
});

test('管理員可以核准、拒絕、刪除；幹部和隊員不行', async () => {
  const ok = { status: 'linked', personId: 'p1', phone: deleteField(), birthday: deleteField() };
  await put({ status: 'manual', phone: '0912345678', birthday: '1990-01-02' });
  for (const who of [STAFF, MEMBER]) {
    await assertFails(updateDoc(doc(as(who), 'bindRequests', ME), ok));
    await assertFails(deleteDoc(doc(as(who), 'bindRequests', ME)));
  }
  await assertFails(updateDoc(doc(as(ADMIN), 'bindRequests', ME), { status: 'whatever' }));
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'bindRequests', ME), ok));
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'bindRequests', ME), { status: 'rejected' }));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'bindRequests', ME)));
});

test('settings/backend：只有幹部以上讀得到，只有管理員能寫', async () => {
  await seed((db) => setDoc(doc(db, 'settings', 'backend'), { lastRunAt: Timestamp.now() }));
  for (const who of [OWNER, ADMIN, STAFF]) await assertSucceeds(getDoc(doc(as(who), 'settings', 'backend')));
  for (const who of [MEMBER, TRAINEE, ME]) await assertFails(getDoc(doc(as(who), 'settings', 'backend')));
  for (const who of [STAFF, MEMBER, ME]) await assertFails(setDoc(doc(as(who), 'settings', 'backend'), { lastRunAt: Timestamp.now() }));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'settings', 'backend'), { lastRunAt: Timestamp.now() }));
});

// ---------- 管理員在 App 上核准、解除、移出 ----------
test('移出名單時可以留「不能自己申請」的記號，別的狀態不能憑空建立', async () => {
  const at = serverTimestamp();
  await assertSucceeds(setDoc(doc(as(ADMIN), 'bindRequests', ME), { status: 'rejected', at }));
  await assertFails(setDoc(mine(), form()));
  await assertFails(updateDoc(mine(), form()));
  await assertFails(setDoc(doc(as(STAFF), 'bindRequests', 'x@example.com'), { status: 'rejected', at }));
  await assertFails(setDoc(doc(as(ADMIN), 'bindRequests', 'x@example.com'), { status: 'linked', at }));
  await assertFails(setDoc(doc(as(ADMIN), 'bindRequests', 'x@example.com'), { status: 'rejected', at, name: '王小明' }));
});

const priv = (x = {}) => seed((db) => setDoc(doc(db, 'peoplePrivate', 'p1'), { email: '', phone: '0912345678', ...x }));
test('人員檔的 Gmail 不能直接換成另一個：兩個帳號搶同一人，後寫的整批失敗', async () => {
  const db = as(ADMIN);
  const approve = (email) => {
    const b = writeBatch(db);
    b.set(doc(db, 'members', email), { role: 'member', name: '王小明', personId: 'p1' });
    b.update(doc(db, 'peoplePrivate', 'p1'), { email });
    return b.commit();
  };
  await priv();
  await assertSucceeds(approve(ME));
  await assertFails(approve('b@example.com'));
  await assertSucceeds(updateDoc(doc(db, 'peoplePrivate', 'p1'), { phone: '0922222222' }));
  await assertSucceeds(updateDoc(doc(db, 'peoplePrivate', 'p1'), { email: deleteField() }));
  await assertSucceeds(approve('b@example.com'));
});

test('名單的人員編號不能直接換成另一個人，要先解除', async () => {
  const m = doc(as(ADMIN), 'members', MEMBER);
  await assertSucceeds(updateDoc(m, { personId: 'p1' }));
  await assertFails(updateDoc(m, { personId: 'p2' }));
  await assertSucceeds(updateDoc(m, { role: 'staff' }));
  await assertSucceeds(updateDoc(m, { personId: deleteField() }));
  await assertSucceeds(updateDoc(m, { personId: 'p2' }));
});

test('還綁著的申請不能改成沒通過；同一批解除就可以', async () => {
  const db = as(ADMIN);
  await put({ status: 'linked', personId: 'p1' });
  await seed((d) => setDoc(doc(d, 'members', ME), { role: 'member', personId: 'p1' }));
  const r = doc(db, 'bindRequests', ME);
  await assertFails(updateDoc(r, { status: 'rejected' }));
  const b = writeBatch(db);
  b.update(r, { status: 'rejected' });
  b.delete(doc(db, 'members', ME));
  await assertSucceeds(b.commit());
});

test('App 實際送出的三種批次：核准、解除、移出後留記號', async () => {
  const db = as(ADMIN);
  const log = (b, action, detail) => b.set(doc(collection(db, 'audit')), { at: serverTimestamp(), by: ADMIN, action, target: ME, detail });
  const gone = { phone: deleteField(), birthday: deleteField() };
  await priv({ bindFails: 5 });
  await put({ status: 'manual', phone: '0912345678', birthday: '1990-01-02', attempts: 5 });
  const a = writeBatch(db);
  a.set(doc(db, 'members', ME), { role: 'member', name: '王小明', via: 'bind', addedBy: ADMIN, addedAt: 'x', personId: 'p1', validUntil: new Date() });
  a.update(doc(db, 'peoplePrivate', 'p1'), { email: ME, bindFails: deleteField() });
  a.update(doc(db, 'bindRequests', ME), { status: 'linked', personId: 'p1', ...gone });
  log(a, 'bind.approve', { personId: 'p1' });
  await assertSucceeds(a.commit());
  const u = writeBatch(db);
  u.delete(doc(db, 'members', ME));
  u.update(doc(db, 'peoplePrivate', 'p1'), { email: deleteField() });
  u.update(doc(db, 'bindRequests', ME), { status: 'rejected', ...gone });
  log(u, 'bind.unlink', { personId: 'p1', removed: true });
  await assertSucceeds(u.commit());
  const mark = { status: 'rejected', at: serverTimestamp(), ...gone };
  await assertSucceeds(setDoc(doc(db, 'bindRequests', 'left@example.com'), mark, { merge: true })); // 沒申請過
  await seed((d) => setDoc(doc(d, 'bindRequests', 'half@example.com'), { name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', status: 'pending', at: Timestamp.now() }));
  await assertSucceeds(setDoc(doc(db, 'bindRequests', 'half@example.com'), mark, { merge: true })); // 申請到一半
});

test('移出名單：名單、記號、人員檔的標記、操作紀錄同一批', async () => {
  await seed((d) => setDoc(doc(d, 'peoplePrivate', 'p1'), { email: '', phone: '', emergency: {} }));
  const batch = (db) => writeBatch(db)
    .delete(doc(db, 'members', MEMBER))
    .set(doc(db, 'bindRequests', MEMBER), { status: 'rejected', at: serverTimestamp() })
    .update(doc(db, 'peoplePrivate', 'p1'), { bindHold: true })
    .set(doc(db, 'audit', 'x1'), { at: serverTimestamp(), by: ADMIN, action: 'member.remove', target: MEMBER, detail: { role: 'member' } });
  await assertFails(batch(as(STAFF)).commit());
  await assertSucceeds(batch(as(ADMIN)).commit());
});

test('人員檔還記著 Gmail 時，名單的人員編號不能單獨消失（舊版 App 整份覆寫）；同一批解除就可以', async () => {
  const db = as(ADMIN);
  await priv({ email: MEMBER });
  await seed((d) => setDoc(doc(d, 'members', MEMBER), { role: 'member', personId: 'p1' }));
  const m = doc(db, 'members', MEMBER);
  await assertFails(setDoc(m, { role: 'staff', addedBy: ADMIN }));
  await assertSucceeds(setDoc(m, { role: 'staff' }, { merge: true }));
  const b = writeBatch(db);
  b.update(m, { personId: deleteField() });
  b.update(doc(db, 'peoplePrivate', 'p1'), { email: deleteField() });
  await assertSucceeds(b.commit());
});
