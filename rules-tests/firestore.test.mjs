// Firestore 權限規則測試：npm run test:rules（需要 Java，會啟動本機模擬器）
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, collection, setDoc, updateDoc, deleteDoc, deleteField, FieldPath, disableNetwork, enableNetwork, getDocFromCache, writeBatch, query, orderBy, limit, startAfter, where, Bytes, Timestamp } from 'firebase/firestore';
import { createPhotoStore, toParts } from '../js/lib/photoStore.js';
import { encode } from '../js/lib/fsCodec.js';
import { buildCaseBackup, parseBackup, trackToJson, handshakeToJson, photoToJson, trackDoc, handshakeDoc, photoDoc } from '../js/lib/caseBackup.js';

const OWNER = 'ben901227@gmail.com';
const ADMIN = 'admin2@example.com';
const MEMBER = 'member@example.com';
const OTHER = 'other@example.com';
const STRANGER = 'stranger@example.com';
const TRAINEE = 'trainee@example.com';
const EXPIRED = 'expired@example.com';

let env;
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore();
const caseData = { id: 'c1', meta: { name: '測試案' } };
const bytes = (n) => Bytes.fromUint8Array(new Uint8Array(n));

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-rescue',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'members', ADMIN), { role: 'admin' });
    await setDoc(doc(db, 'members', MEMBER), { role: 'member' });
    await setDoc(doc(db, 'members', OTHER), { role: 'member' });
    await setDoc(doc(db, 'members', TRAINEE), { role: 'trainee', expiresAt: Timestamp.fromMillis(Date.now() + 86400000) });
    await setDoc(doc(db, 'members', EXPIRED), { role: 'trainee', expiresAt: Timestamp.fromMillis(Date.now() - 1000) });
    await setDoc(doc(db, 'cases', 'c1'), caseData);
    await setDoc(doc(db, 'trainingCases', 't1'), { id: 't1', meta: { name: '練習案' } });
    await setDoc(doc(db, 'logs', 'member-dev1'), { account: MEMBER, text: 'x' });
  });
});

test('未登入、非成員、email 未驗證都讀不到案件', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'cases', 'c1')));
  await assertFails(getDoc(doc(as(STRANGER), 'cases', 'c1')));
  await assertFails(getDoc(doc(as(MEMBER, false), 'cases', 'c1')));
});

test('成員可讀寫案件，但不能刪除；管理員可刪除', async () => {
  await assertSucceeds(getDoc(doc(as(MEMBER), 'cases', 'c1')));
  await assertSucceeds(setDoc(doc(as(MEMBER), 'cases', 'c2'), { id: 'c2', meta: { name: '新案' } }));
  await assertFails(setDoc(doc(as(MEMBER), 'cases', 'c3'), { id: 'wrong', meta: { name: 'x' } }));
  await assertFails(deleteDoc(doc(as(MEMBER), 'cases', 'c1')));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'cases', 'c1')));
});

test('第一位管理員不在名單內也有權限', async () => {
  await assertSucceeds(getDoc(doc(as(OWNER), 'cases', 'c1')));
  await assertSucceeds(setDoc(doc(as(OWNER), 'members', 'new@example.com'), { role: 'member' }));
});

test('只有管理員能改成員名單，且不能動到第一位管理員', async () => {
  await assertFails(setDoc(doc(as(MEMBER), 'members', STRANGER), { role: 'member' }));
  await assertFails(setDoc(doc(as(MEMBER), 'members', MEMBER), { role: 'admin' }));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'members', STRANGER), { role: 'member' }));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 'x@example.com'), { role: 'boss' }));
  await assertFails(deleteDoc(doc(as(ADMIN), 'members', OWNER)));
  await assertSucceeds(getDoc(doc(as(MEMBER), 'members', MEMBER)));
  await assertFails(getDoc(doc(as(MEMBER), 'members', ADMIN)));
});

test('批次加入只能建立隊員，不能蓋掉既有成員', async () => {
  const batch = (name) => ({ role: 'member', name, via: 'batch' });
  await assertSucceeds(setDoc(doc(as(ADMIN), 'members', 'b1@example.com'), batch('新隊員')));
  // 已在名單內的（管理員、隊員、剛批次加入的）都不能再被批次寫入
  await assertFails(setDoc(doc(as(OWNER), 'members', ADMIN), batch('想改名')));
  await assertFails(setDoc(doc(as(ADMIN), 'members', MEMBER), batch('想改名')));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 'b1@example.com'), batch('再一次')));
  // 批次不能直接建立管理員
  await assertFails(setDoc(doc(as(ADMIN), 'members', 'b2@example.com'), { role: 'admin', via: 'batch' }));
  // 批次加入的人，之後仍可用一般方式改角色
  await assertSucceeds(setDoc(doc(as(ADMIN), 'members', 'b1@example.com'), { role: 'admin', name: '新隊員' }));
  await assertFails(setDoc(doc(as(MEMBER), 'members', 'b3@example.com'), batch('x')));
});

test('批次加入學員：可以建立並帶到期日，不能蓋掉既有成員（不會把隊員降成學員）', async () => {
  const stu = { role: 'trainee', name: '學員甲', via: 'batch', expiresAt: Timestamp.fromMillis(Date.now() + 86400000) };
  await assertSucceeds(setDoc(doc(as(ADMIN), 'members', 's1@example.com'), stu));
  await assertFails(setDoc(doc(as(ADMIN), 'members', MEMBER), stu));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 's1@example.com'), stu));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 's2@example.com'), { ...stu, expiresAt: '2099-01-01' }));
  // 批次加入的學員一定要有還沒過的到期日
  const { expiresAt, ...noExp } = stu;
  await assertFails(setDoc(doc(as(ADMIN), 'members', 's4@example.com'), noExp));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 's5@example.com'), { ...stu, expiresAt: Timestamp.fromMillis(Date.now() - 1000) }));
  await assertFails(setDoc(doc(as(TRAINEE), 'members', 's3@example.com'), stu));
});

test('被移出名單後立刻讀不到', async () => {
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'members', MEMBER)));
  await assertFails(getDoc(doc(as(MEMBER), 'cases', 'c1')));
});

test('路線至少兩點', async () => {
  const ref = doc(as(MEMBER), 'cases', 'c1', 'routes', 'r1');
  await assertSucceeds(setDoc(ref, encode({ name: 'A', points: [[23.9, 121.3], [23.91, 121.31]] })));
  await assertFails(setDoc(ref, encode({ name: 'A', points: [[23.9, 121.3]] })));
});

test('照片大小限制、只能用自己的名義上傳、只能刪自己的', async () => {
  const ref = (who) => doc(as(who), 'cases', 'c1', 'photos', 'p1');
  await assertFails(setDoc(ref(MEMBER), { image: bytes(800 * 1024), thumb: bytes(10), by: MEMBER }));
  await assertFails(setDoc(ref(MEMBER), { image: bytes(1000), thumb: bytes(10), by: ADMIN }));
  await assertSucceeds(setDoc(ref(MEMBER), { image: bytes(300 * 1024), thumb: bytes(20 * 1024), by: MEMBER, caption: 'a' }));
  // 敏感標記：任何成員都能改（不動圖片）；不能藉機換掉圖片
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm3@example.com'), { role: 'member' }));
  await assertSucceeds(setDoc(ref('m3@example.com'), { sensitive: true }, { merge: true }));
  await assertFails(setDoc(ref('m3@example.com'), { sensitive: false, image: bytes(5) }, { merge: true }));
  await assertFails(deleteDoc(doc(as(ADMIN.replace('admin2', 'other')), 'cases', 'c1', 'photos', 'p1')));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm2@example.com'), { role: 'member' }));
  await assertFails(deleteDoc(doc(as('m2@example.com'), 'cases', 'c1', 'photos', 'p1')));
  await assertSucceeds(deleteDoc(doc(as(MEMBER), 'cases', 'c1', 'photos', 'p1')));
});

// App 實際用的讀寫程式（js/lib/photoStore.js），接到模擬器
const store = (who) => {
  const db = as(who); // 每次 as() 都是新的連線，同一批寫入要用同一個
  return createPhotoStore({ fb: { doc, getDoc, getDocFromCache, setDoc, deleteDoc, writeBatch }, fs: () => db });
};
const newPhoto = (by, extra = {}) => ({ kind: 'scene', caption: 'a', sensitive: false, image: bytes(300 * 1024), thumb: bytes(20 * 1024), by, created: 'x', ...extra });

for (const root of ['cases', 'trainingCases']) {
  for (const split of [false, true]) {
    test(`照片${split ? '新' : '舊'}格式（${root}）：上傳、讀原圖、標敏感、刪除`, async () => {
      const id = root === 'cases' ? 'c1' : 't1';
      const s = store(MEMBER);
      await assertSucceeds(s.put(root, id, 'p1', toParts(newPhoto(MEMBER), split)));
      const got = await getDocs(query(collection(as(ADMIN), root, id, 'photos'), where('kind', '==', 'scene')));
      const p = { id: 'p1', ...got.docs[0].data() };
      assert.equal('image' in p, !split);
      assert.equal((await store(ADMIN).full(root, id, p)).toUint8Array().length, 300 * 1024);
      await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm3@example.com'), { role: 'member' }));
      await assertSucceeds(setDoc(doc(as('m3@example.com'), root, id, 'photos', 'p1'), { sensitive: true }, { merge: true }));
      // 不是上傳者刪不掉，兩份都還在
      await assertFails((await store('m3@example.com').remove(root, id, p)).done);
      await assertSucceeds((await s.remove(root, id, p)).done);
      assert.ok(!(await getDoc(doc(as(ADMIN), root, id, 'photos', 'p1'))).exists());
      assert.ok(!(await getDoc(doc(as(ADMIN), root, id, 'photoFull', 'p1'))).exists());
    });
  }
}

test('照片新格式：格式要對，圖片不能事後換掉', async () => {
  const at = (who, sub, id = 'n1') => doc(as(who), 'cases', 'c1', sub, id);
  const { photos: small, photoFull: big } = toParts(newPhoto(MEMBER), true);
  // 縮圖那份：不能同時有 image、不能沒有 split、縮圖大小、上傳者
  await assertFails(setDoc(at(MEMBER, 'photos'), { ...small, image: bytes(10) }));
  await assertFails(setDoc(at(MEMBER, 'photos'), { ...small, split: false }));
  const { split, ...noSplit } = small;
  await assertFails(setDoc(at(MEMBER, 'photos'), noSplit));
  await assertFails(setDoc(at(MEMBER, 'photos'), { ...small, thumb: bytes(81 * 1024) }));
  await assertFails(setDoc(at(MEMBER, 'photos'), { ...small, by: ADMIN }));
  // 原圖那份：大小、型別、上傳者、不能多帶欄位
  await assertFails(setDoc(at(MEMBER, 'photoFull'), { ...big, image: bytes(701 * 1024) }));
  await assertFails(setDoc(at(MEMBER, 'photoFull'), { ...big, image: 'x' }));
  await assertFails(setDoc(at(MEMBER, 'photoFull'), { ...big, by: ADMIN }));
  await assertFails(setDoc(at(MEMBER, 'photoFull'), { ...big, note: 'x' }));
  await assertFails(setDoc(at(STRANGER, 'photoFull'), { ...big, by: STRANGER }));
  await assertSucceeds(store(MEMBER).put('cases', 'c1', 'n1', { photos: small, photoFull: big }));
  await assertFails(setDoc(at(MEMBER, 'photos'), { image: bytes(5) }, { merge: true }));
  await assertFails(setDoc(at(MEMBER, 'photos'), { thumb: bytes(5) }, { merge: true }));
  await assertFails(setDoc(at(MEMBER, 'photos'), { split: false }, { merge: true }));
  await assertFails(setDoc(at(ADMIN, 'photoFull'), { image: bytes(5) }, { merge: true }));
  await assertFails(getDoc(at(STRANGER, 'photoFull')));
  await assertFails(deleteDoc(at(STRANGER, 'photoFull')));
  await assertFails(getDocs(collection(as(TRAINEE), 'cases', 'c1', 'photoFull')));
  await assertFails(getDoc(at(TRAINEE, 'photoFull')));
});

test('照片新格式：原圖那份不在也刪得掉；管理員補原圖後，原上傳者仍能刪', async () => {
  const data = newPhoto(MEMBER);
  const { photos: small } = toParts(data, true);
  const p = { id: 'n1', ...small };
  await assertSucceeds(store(MEMBER).put('cases', 'c1', 'n1', { photos: small }));
  await assertSucceeds((await store(MEMBER).remove('cases', 'c1', p)).done);
  await assertSucceeds(store(MEMBER).put('cases', 'c1', 'n1', { photos: small }));
  const lacking = await store(ADMIN).missingParts('cases', 'c1', 'n1', { ...data, by: ADMIN }, false);
  assert.deepEqual(Object.keys(lacking), ['photoFull']);
  // 缺原圖時，別的隊員不能放自己的圖進去；上傳者本人可以補
  const full = (who) => doc(as(who), 'cases', 'c1', 'photoFull', 'n1');
  await assertFails(setDoc(full(OTHER), { image: bytes(9), by: OTHER }));
  await assertSucceeds(setDoc(full(MEMBER), { image: bytes(9), by: MEMBER }));
  await assertSucceeds(deleteDoc(full(MEMBER)));
  // 換雲端補傳是一份一份送，原圖會先到
  await assertSucceeds(setDoc(doc(as(MEMBER), 'cases', 'c1', 'photoFull', 'n2'), { image: bytes(9), by: MEMBER }));
  // 照片刪掉後被別人占用同一個 ID：管理員還原時換回備份的原圖
  await assertSucceeds(setDoc(doc(as(OTHER), 'cases', 'c1', 'photoFull', 'n3'), { image: bytes(9), by: OTHER }));
  await assertSucceeds(store(ADMIN).put('cases', 'c1', 'n3', await store(ADMIN).missingParts('cases', 'c1', 'n3', { ...data, by: ADMIN }, true)));
  assert.equal((await getDoc(doc(as(ADMIN), 'cases', 'c1', 'photoFull', 'n3'))).data().image.toUint8Array().length, data.image.toUint8Array().length);
  await assertSucceeds(store(ADMIN).put('cases', 'c1', 'n1', lacking));
  await assertSucceeds((await store(MEMBER).remove('cases', 'c1', p)).done);
});

test('照片上傳者名字：上傳時可帶自己的名字；只有管理員能改名字或上傳者', async () => {
  const ref = (who, id = 'pn') => doc(as(who), 'cases', 'c1', 'photos', id);
  const img = { image: bytes(1000), thumb: bytes(10) };
  await assertFails(setDoc(ref(MEMBER, 'pn0'), { ...img, by: MEMBER, byName: 'x'.repeat(61) }));
  await assertFails(setDoc(ref(MEMBER, 'pn0'), { ...img, by: MEMBER, byName: 123 }));
  await assertSucceeds(setDoc(ref(MEMBER), { ...img, by: MEMBER, byName: '小明' }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm4@example.com'), { role: 'member' }));
  await assertFails(setDoc(ref('m4@example.com'), { byName: '冒名' }, { merge: true }));
  await assertFails(setDoc(ref('m4@example.com'), { by: 'm4@example.com' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { byName: '改名' }, { merge: true }));
  await assertSucceeds(setDoc(ref('m4@example.com'), { caption: '說明' }, { merge: true }));
  await assertSucceeds(setDoc(ref(ADMIN), { byName: '王小明' }, { merge: true }));
  await assertFails(setDoc(ref(ADMIN), { byName: 'y'.repeat(61) }, { merge: true }));
});

test('握手範圍：成員可讀、可新增，只有管理員能刪除，不能整份覆蓋', async () => {
  const data = (by, n = 10) => ({ name: '台A', source: 'import', grid: { x0: 0, y0: 0, cell: 20, w: 1, h: 1 }, mask: bytes(n), by, created: 'x' });
  const ref = (who, id = 'h1') => doc(as(who), 'cases', 'c1', 'handshakes', id);
  await assertSucceeds(setDoc(ref(MEMBER, 'hm'), data(MEMBER)));
  await assertFails(setDoc(ref(STRANGER, 'hs'), data(STRANGER)));
  await assertSucceeds(setDoc(ref(ADMIN), data(ADMIN)));
  await assertSucceeds(getDoc(ref(MEMBER)));
  await assertFails(getDoc(ref(STRANGER)));
  await assertFails(setDoc(ref(ADMIN, 'h2'), data(MEMBER)));
  await assertFails(setDoc(ref(ADMIN, 'h3'), data(ADMIN, 701 * 1024)));
  await assertFails(setDoc(ref(ADMIN), { ...data(ADMIN), name: '改名' }));
  await assertFails(deleteDoc(ref(MEMBER)));
  await assertSucceeds(deleteDoc(ref(ADMIN)));
});

test('握手範圍：連線時間可在建立時填，事後只能改連線時間，名稱、遮罩等不可變', async () => {
  const data = (by, extra = {}) => ({ name: '台A', source: 'import', station: null, params: null, grid: { x0: 0, y0: 0, cell: 20, w: 1, h: 1 }, mask: bytes(10), by, created: 'x', ...extra });
  const ref = (who, id = 'h1') => doc(as(who), 'cases', 'c1', 'handshakes', id);
  // 建立：at 可以沒有、null、或 YYYY-MM-DDTHH:mm
  await assertSucceeds(setDoc(ref(ADMIN, 'old'), data(ADMIN)));
  await assertSucceeds(setDoc(ref(ADMIN, 'nul'), data(ADMIN, { at: null })));
  await assertSucceeds(setDoc(ref(ADMIN), data(ADMIN, { at: '2026-10-19T08:30' })));
  await assertFails(setDoc(ref(ADMIN, 'bad1'), data(ADMIN, { at: '昨天下午' })));
  await assertFails(setDoc(ref(ADMIN, 'bad2'), data(ADMIN, { at: 1760000000 })));
  // 修改：別的成員也能補時間、清空（舊資料沒有 at 欄位也可以補）
  await assertSucceeds(updateDoc(ref(MEMBER, 'old'), { at: '2026-10-18T22:05' }));
  await assertSucceeds(updateDoc(ref(MEMBER), { at: null }));
  // App 實際用的寫法：setDoc merge（vendor 的 Firebase 打包檔沒有 updateDoc）
  await assertSucceeds(setDoc(ref(MEMBER), { at: '2026-10-20T06:00' }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER, 'old'), { at: null }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { at: '2026-10-20T06:30', name: '改名' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER, 'gone'), { at: '2026-10-20T06:30' }, { merge: true }));
  await assertSucceeds(updateDoc(ref(MEMBER), { at: '2026-10-20T07:00' }));
  await assertFails(updateDoc(ref(STRANGER), { at: '2026-10-21T07:00' }));
  await assertFails(updateDoc(ref(MEMBER), { at: 'abc' }));
  await assertFails(updateDoc(ref(MEMBER), { at: 20261020 }));
  // 名稱、遮罩、格網、基地台、來源、參數、上傳者、建立時間都不能動；夾帶別的欄位、整份覆蓋也不行
  await assertFails(updateDoc(ref(ADMIN), { name: '改名' }));
  await assertFails(updateDoc(ref(ADMIN), { at: '2026-10-21T07:00', name: '改名' }));
  await assertFails(updateDoc(ref(ADMIN), { mask: bytes(11) }));
  await assertFails(updateDoc(ref(ADMIN), { grid: { x0: 1, y0: 0, cell: 20, w: 1, h: 1 } }));
  await assertFails(updateDoc(ref(ADMIN), { station: { lat: 23.5, lng: 121 } }));
  await assertFails(updateDoc(ref(ADMIN), { source: 'compute' }));
  await assertFails(updateDoc(ref(ADMIN), { params: { maxDistance: 1 } }));
  await assertFails(updateDoc(ref(ADMIN), { by: MEMBER }));
  await assertFails(updateDoc(ref(ADMIN), { created: 'y' }));
  await assertFails(updateDoc(ref(ADMIN), { color: '#fff' }));
  await assertFails(setDoc(ref(ADMIN), { name: '台A', at: null }));
  const after = (await getDoc(ref(ADMIN))).data();
  assert.equal(after.name, '台A');
  assert.equal(after.at, '2026-10-20T07:00');
  assert.equal(after.by, ADMIN);
  assert.equal(after.mask.toUint8Array().length, 10);
});

test('航跡：點數上限、只能用自己的名義上傳、可改名稱與顏色、只能刪自己的', async () => {
  const ref = (who) => doc(as(who), 'cases', 'c1', 'tracks', 't1');
  const track = (by, pointCount = 2) => encode({ name: 'D2', data: { tracks: [{ name: '', points: [[23.9, 121.3, null], [23.91, 121.31, 2800]] }], waypoints: [] }, pointCount, by });
  await assertFails(setDoc(ref(MEMBER), track(ADMIN)));
  await assertFails(setDoc(ref(MEMBER), track(MEMBER, 10001)));
  await assertFails(setDoc(ref(STRANGER), track(STRANGER)));
  await assertSucceeds(setDoc(ref(MEMBER), track(MEMBER)));
  await assertSucceeds(getDoc(ref(ADMIN)));
  await assertFails(setDoc(ref(MEMBER), track(MEMBER, 3)));
  // 顏色：隊員都能改，可改名稱與顏色、格式要對
  await assertSucceeds(setDoc(ref(MEMBER), { color: '#2563eb' }, { merge: true }));
  await assertSucceeds(setDoc(ref(ADMIN), { color: '#E11D48' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { color: 'red' }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER), { color: '#2563eb', name: '改名' }, { merge: true }));
  await assertFails(setDoc(ref(STRANGER), { color: '#2563eb' }, { merge: true }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm2@example.com'), { role: 'member' }));
  await assertFails(deleteDoc(doc(as('m2@example.com'), 'cases', 'c1', 'tracks', 't1')));
  await assertSucceeds(deleteDoc(ref(MEMBER)));
});

test('航跡：隊伍與日期隊員都能改，格式要對，不能順便改別的', async () => {
  const ref = (who, id = 't1') => doc(as(who), 'cases', 'c1', 'tracks', id);
  const track = (by, extra = {}) => encode({ name: 'D2', data: { tracks: [{ name: '', points: [[23.9, 121.3, null], [23.91, 121.31, 2800]] }], waypoints: [] }, pointCount: 2, by, ...extra });
  // 建立時可以帶隊伍與日期，也可以不帶（舊版 App、舊航跡）
  await assertSucceeds(setDoc(ref(MEMBER), track(MEMBER)));
  await assertSucceeds(setDoc(ref(MEMBER, 't2'), track(MEMBER, { team: '第一組', date: '2026-10-12' })));
  await assertFails(setDoc(ref(MEMBER, 't3'), track(MEMBER, { date: '10/12' })));
  await assertFails(setDoc(ref(MEMBER, 't4'), track(MEMBER, { team: 'x'.repeat(61) })));
  await assertFails(setDoc(ref(MEMBER, 't5'), track(MEMBER, { team: 5 })));
  // 顏色在建立時也要是 #rrggbb（清單會把它放進 style）
  await assertSucceeds(setDoc(ref(MEMBER, 't6'), track(MEMBER, { color: '#16a34a' })));
  await assertFails(setDoc(ref(MEMBER, 't7'), track(MEMBER, { color: "red' onmouseover='x" })));
  // 沒有這兩項的舊航跡：別的隊員也能補上、修改、清空
  await assertSucceeds(setDoc(ref(ADMIN), { team: '第二組', date: '2026-10-13' }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER), { team: '', date: '' }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER), { team: '第一組' }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER), { color: '#2563eb' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { date: '2026/10/12' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { date: 20261012 }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { team: 'x'.repeat(61) }, { merge: true }));
  await assertSucceeds(setDoc(ref(MEMBER), { team: '第一組', name: '改名' }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { team: '第一組', by: ADMIN }, { merge: true }));
  await assertFails(setDoc(ref(MEMBER), { team: '第一組', pointCount: 1 }, { merge: true }));
  await assertFails(setDoc(ref(STRANGER), { team: '第一組' }, { merge: true }));
});

test('使用記錄：只能寫自己的；隊員看不到別人的，管理員看得到全部', async () => {
  await assertSucceeds(setDoc(doc(as(MEMBER), 'logs', 'member-dev2'), { account: MEMBER, text: 'hi' }));
  await assertFails(setDoc(doc(as(MEMBER), 'logs', 'fake'), { account: ADMIN, text: 'hi' }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'm2@example.com'), { role: 'member' }));
  await assertFails(setDoc(doc(as('m2@example.com'), 'logs', 'member-dev1'), { account: 'm2@example.com', text: 'overwrite' }));
  await assertFails(getDoc(doc(as('m2@example.com'), 'logs', 'member-dev1')));
  await assertSucceeds(getDoc(doc(as(MEMBER), 'logs', 'member-dev1')));
  await assertSucceeds(getDoc(doc(as(ADMIN), 'logs', 'member-dev1')));
});

const splitEntry = (account, more = {}) => ({ account, device: 'iOS 26.1 Safari', version: 'v0.0.73（測試版）', updatedAt: '2026-12-24T00:00:00.000Z', errorCount: 1, split: true, ...more });
const sendSplit = (who, key, entry, body) => {
  const db = as(who);
  return writeBatch(db).set(doc(db, 'logs', key), entry).set(doc(db, 'logTexts', key), body).commit();
};

test('使用記錄新格式：清單資訊與全文一起寫，舊格式的 text 會移除；舊版手機仍能寫回舊格式', async () => {
  const key = `${MEMBER}_dev1`;
  await assertSucceeds(setDoc(doc(as(MEMBER), 'logs', key), { account: MEMBER, device: 'x', version: 'v0.0.70', text: '舊', updatedAt: 'x' }));
  await assertSucceeds(sendSplit(MEMBER, key, splitEntry(MEMBER), { account: MEMBER, text: '新' }));
  const saved = (await getDoc(doc(as(ADMIN), 'logs', key))).data();
  assert.deepEqual(saved, splitEntry(MEMBER));
  assert.equal((await getDoc(doc(as(ADMIN), 'logTexts', key))).data().text, '新');
  await assertSucceeds(setDoc(doc(as(MEMBER), 'logs', key), { account: MEMBER, device: 'x', version: 'v0.0.70', text: '舊', updatedAt: 'x' }));
  // 學員也能上傳自己的；過期學員、非成員不行
  await assertSucceeds(sendSplit(TRAINEE, `${TRAINEE}_d`, splitEntry(TRAINEE), { account: TRAINEE, text: 'x' }));
  await assertFails(sendSplit(EXPIRED, `${EXPIRED}_d`, splitEntry(EXPIRED), { account: EXPIRED, text: 'x' }));
  await assertFails(sendSplit(STRANGER, `${STRANGER}_d`, splitEntry(STRANGER), { account: STRANGER, text: 'x' }));
});

test('使用記錄新格式：清單資訊不能夾帶全文或其他欄位，型別與長度要對', async () => {
  const ref = doc(as(MEMBER), 'logs', `${MEMBER}_dev1`);
  await assertSucceeds(setDoc(ref, splitEntry(MEMBER)));
  for (const bad of [{ text: 'x' }, { extra: 1 }, { split: false }, { errorCount: -1 }, { errorCount: '1' }, { device: 'x'.repeat(201) }, { version: 5 }, { updatedAt: 'x'.repeat(41) }]) {
    await assertFails(setDoc(ref, splitEntry(MEMBER, bad)));
  }
  const { errorCount, ...missing } = splitEntry(MEMBER);
  await assertFails(setDoc(ref, missing));
});

test('使用記錄全文：只能寫自己的、上限 300 KB；隊員看不到別人的，管理員看得到全部', async () => {
  const M2 = 'm2@example.com';
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', M2), { role: 'member' }));
  const key = `${MEMBER}_dev1`;
  const mine = doc(as(MEMBER), 'logTexts', key);
  // 還沒有內容時，別人也不能先占用這個位置
  await assertFails(setDoc(doc(as(M2), 'logTexts', key), { account: M2, text: '占用' }));
  await assertFails(setDoc(doc(as(M2), 'logs', key), splitEntry(M2)));
  await assertSucceeds(setDoc(mine, { account: MEMBER, text: '字'.repeat(300 * 1024) }));
  await assertFails(setDoc(mine, { account: MEMBER, text: 'x'.repeat(300 * 1024 + 1) }));
  await assertFails(setDoc(mine, { account: MEMBER, text: 1 }));
  await assertFails(setDoc(mine, { account: ADMIN, text: 'x' }));
  await assertFails(setDoc(mine, { account: MEMBER, text: 'x', extra: 1 }));
  await assertFails(setDoc(doc(as(M2), 'logTexts', key), { account: M2, text: '蓋掉' }));
  await assertFails(getDoc(doc(as(M2), 'logTexts', key)));
  await assertFails(getDocs(collection(as(M2), 'logTexts')));
  await assertFails(getDoc(doc(as(TRAINEE), 'logTexts', key)));
  await assertSucceeds(getDoc(mine));
  await assertSucceeds(getDoc(doc(as(ADMIN), 'logTexts', key)));
  await assertFails(deleteDoc(mine));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'logTexts', key)));
});

test('使用記錄清單：管理員分批讀，接著上一批往下，不重複不遺漏', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    // 其中幾筆時間相同，剛好跨在兩批的交界
    for (let i = 0; i < 5; i++) await setDoc(doc(db, 'logs', `p${i}`), splitEntry(MEMBER, { updatedAt: i < 3 ? 'B' : 'A' }));
  });
  const logs = collection(as(ADMIN), 'logs');
  const a = await getDocs(query(logs, orderBy('updatedAt', 'desc'), limit(2)));
  const b = await getDocs(query(logs, orderBy('updatedAt', 'desc'), startAfter(a.docs.at(-1)), limit(10)));
  assert.equal(new Set([...a.docs, ...b.docs].map((d) => d.id)).size, 5);
  assert.equal(b.size, 3);
  // 讀第一批之後才上傳的手機，用「第一批最新的時間以後」補得到
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'logs', 'p4'), splitEntry(MEMBER, { updatedAt: 'C' })));
  const since = query(logs, where('updatedAt', '>=', a.docs[0].data().updatedAt), orderBy('updatedAt', 'desc'));
  assert.equal((await getDocs(since)).docs[0].id, 'p4');
  await assertFails(getDocs(query(collection(as(MEMBER), 'logs'), orderBy('updatedAt', 'desc'), limit(2))));
});

test('還原備份：管理員照備份檔重建別人上傳的照片、握手範圍、航跡', async () => {
  const b64 = (n) => bytes(n);
  const backup = JSON.parse(
    JSON.stringify(
      buildCaseBackup(
        { ...caseData, routes: [{ id: 'r1', name: '稜線', points: [[23.9, 121.5], [23.91, 121.51]] }] },
        {
          tracks: { status: 'included', list: [trackToJson({ cloudId: 't1', name: '航跡', data: { waypoints: [], tracks: [{ name: 'a', points: [[23.9, 121.5, 800], [23.91, 121.51, 810]] }] }, pointCount: 2, added: '2026-10-12T00:00:00.000Z', by: MEMBER, color: '#e11d48' })] },
          handshakes: { status: 'included', list: [handshakeToJson({ id: 'h1', name: '基地台', source: 'compute', station: { lat: 23.9, lng: 121.5 }, params: null, grid: { w: 2, h: 2 }, mask: b64(64), by: MEMBER, created: '2026-10-12T00:00:00.000Z' })] },
          photos: { status: 'included', list: [photoToJson({ id: 'p1', kind: 'scene', caption: '現場', lat: null, lng: null, sensitive: true, w: 4, h: 3, image: b64(1000), thumb: b64(100), by: MEMBER, created: '2026-10-12T00:00:00.000Z' })] },
        },
        { exportedAt: new Date(), exportedBy: ADMIN, appVersion: 'test' }
      )
    )
  );
  const { caseData: c, tracks, handshakes, photos } = parseBackup(backup);
  const toBytes = (s) => Bytes.fromBase64String(s);
  const db = as(ADMIN);
  const { routes, ...body } = c;
  await assertSucceeds(setDoc(doc(db, 'cases', 'c1'), encode(body)));
  await assertSucceeds(setDoc(doc(db, 'cases', 'c1', 'routes', 'r1'), encode(routes[0])));
  await assertSucceeds(setDoc(doc(db, 'cases', 'c1', 'tracks', tracks[0].id), trackDoc(tracks[0], ADMIN)));
  await assertSucceeds(setDoc(doc(db, 'cases', 'c1', 'handshakes', handshakes[0].id), handshakeDoc(handshakes[0], ADMIN, toBytes)));
  await assertSucceeds(setDoc(doc(db, 'cases', 'c1', 'photos', photos[0].id), photoDoc(photos[0], ADMIN, toBytes)));
  const got = (await getDoc(doc(db, 'cases', 'c1', 'photos', 'p1'))).data();
  if (got.by !== ADMIN || got.origBy !== MEMBER || got.image.toBase64() !== photos[0].image || got.sensitive !== true) throw new Error('還原的照片內容不對');
  // 已經存在的握手範圍不能覆蓋（只能改連線時間 at；所以還原時同 id 一律略過）
  await assertFails(setDoc(doc(db, 'cases', 'c1', 'handshakes', handshakes[0].id), { ...handshakeDoc(handshakes[0], ADMIN, toBytes), name: '改名' }));
  // 上傳者照抄別人會被規則擋下
  await assertFails(setDoc(doc(db, 'cases', 'c1', 'photos', 'p2'), { ...photoDoc(photos[0], ADMIN, toBytes), by: MEMBER }));
});

test('本人只能改自己的 Google 名字這一欄，不能改角色、到期日或別人的', async () => {
  await assertSucceeds(updateDoc(doc(as(MEMBER), 'members', MEMBER), { googleName: '王小明' }));
  await assertSucceeds(updateDoc(doc(as(TRAINEE), 'members', TRAINEE), { googleName: '林小美' }));
  await assertFails(updateDoc(doc(as(MEMBER), 'members', MEMBER), { googleName: '王小明', role: 'admin' }));
  await assertFails(updateDoc(doc(as(TRAINEE), 'members', TRAINEE), { expiresAt: Timestamp.fromMillis(Date.now() + 9e10) }));
  await assertFails(updateDoc(doc(as(MEMBER), 'members', ADMIN), { googleName: 'x' }));
  await assertFails(updateDoc(doc(as(MEMBER), 'members', MEMBER), { googleName: 'x'.repeat(61) }));
  await assertFails(setDoc(doc(as(STRANGER), 'members', STRANGER), { googleName: 'x' }));
});

test('學員：完全讀寫不到正式案件與其子資料', async () => {
  const t = as(TRAINEE);
  await assertFails(getDoc(doc(t, 'cases', 'c1')));
  await assertFails(getDocs(collection(t, 'cases')));
  await assertFails(setDoc(doc(t, 'cases', 'c9'), { id: 'c9', meta: { name: 'x' } }));
  await assertFails(getDocs(collection(t, 'cases', 'c1', 'routes')));
  await assertFails(getDocs(collection(t, 'cases', 'c1', 'photos')));
  await assertFails(getDocs(collection(t, 'cases', 'c1', 'handshakes')));
  await assertFails(getDocs(collection(t, 'cases', 'c1', 'tracks')));
  await assertFails(setDoc(doc(t, 'cases', 'c1', 'routes', 'r1'), { points: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }] }));
});

test('學員：可讀寫練習案件與路線，但不能刪案件、看不到成員名單與別人的記錄', async () => {
  const t = as(TRAINEE);
  await assertSucceeds(getDocs(collection(t, 'trainingCases')));
  await assertSucceeds(setDoc(doc(t, 'trainingCases', 't2'), { id: 't2', meta: { name: '學員的案' } }));
  await assertSucceeds(setDoc(doc(t, 'trainingCases', 't1', 'routes', 'r1'), { points: [{ lat: 0, lng: 0 }, { lat: 1, lng: 1 }] }));
  await assertSucceeds(setDoc(doc(t, 'trainingCases', 't1', 'tracks', 'k1'), { name: 'a', data: {}, pointCount: 2, by: TRAINEE }));
  await assertFails(deleteDoc(doc(t, 'trainingCases', 't1')));
  await assertFails(getDoc(doc(t, 'members', MEMBER)));
  await assertSucceeds(getDoc(doc(t, 'members', TRAINEE)));
  await assertFails(getDoc(doc(t, 'logs', 'member-dev1')));
  await assertSucceeds(setDoc(doc(t, 'logs', 'trainee-dev1'), { account: TRAINEE, text: 'x' }));
});

test('學員：過期後什麼都讀不到；沒有到期時間的學員一直可用', async () => {
  await assertFails(getDoc(doc(as(EXPIRED), 'trainingCases', 't1')));
  await assertFails(setDoc(doc(as(EXPIRED), 'logs', 'exp-dev1'), { account: EXPIRED, text: 'x' }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', 'open@example.com'), { role: 'trainee' }));
  await assertSucceeds(getDoc(doc(as('open@example.com'), 'trainingCases', 't1')));
  await assertFails(getDoc(doc(as('open@example.com'), 'cases', 'c1')));
});

test('練習資料：隊員與管理員都能用，管理員能刪；非成員不行', async () => {
  await assertSucceeds(getDoc(doc(as(MEMBER), 'trainingCases', 't1')));
  await assertFails(deleteDoc(doc(as(MEMBER), 'trainingCases', 't1')));
  await assertFails(getDoc(doc(as(STRANGER), 'trainingCases', 't1')));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'trainingCases', 't1')));
  // 其他沒列出的最上層集合一律不開放
  await assertFails(getDoc(doc(as(ADMIN), 'whatever', 'x')));
  await assertFails(setDoc(doc(as(MEMBER), 'whatever', 'x'), { id: 'x', meta: { name: 'x' } }));
});

test('成員名單：管理員能加學員並設到期時間；案件規則不會讓人刪到成員名單或記錄', async () => {
  await assertSucceeds(setDoc(doc(as(ADMIN), 'members', 'stu@example.com'), { role: 'trainee', expiresAt: Timestamp.fromMillis(Date.now() + 1000) }));
  await assertFails(setDoc(doc(as(ADMIN), 'members', 'stu2@example.com'), { role: 'trainee', expiresAt: 'tomorrow' }));
  await assertFails(setDoc(doc(as(TRAINEE), 'members', TRAINEE), { role: 'member' }));
  // 管理員也不能透過案件那段規則刪掉第一位管理員
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), 'members', OWNER), { role: 'admin' }));
  await assertFails(deleteDoc(doc(as(ADMIN), 'members', OWNER)));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'logs', 'member-dev1')));
  await assertFails(deleteDoc(doc(as(MEMBER), 'logs', 'member-dev1')));
});

// App 儲存案件時只送有改的欄位（js/cloud.js 的 saveAndUpload）
test('案件部分更新：成員與學員可以只改幾個欄位，案件短名不能清空', async () => {
  const ref = doc(as(MEMBER), 'cases', 'c1');
  await assertSucceeds(updateDoc(ref, new FieldPath('subject', 'age'), 41, new FieldPath('report'), 'r', 'updatedBy', MEMBER));
  await assertSucceeds(updateDoc(ref, new FieldPath('report'), deleteField(), 'updatedBy', MEMBER));
  assert.deepEqual((await getDoc(ref)).data(), { ...caseData, subject: { age: 41 }, updatedBy: MEMBER });
  await assertFails(updateDoc(ref, new FieldPath('meta', 'name'), ''));
  await assertSucceeds(updateDoc(doc(as(TRAINEE), 'trainingCases', 't1'), new FieldPath('subject', 'age'), 41));
  await assertFails(updateDoc(doc(as(TRAINEE), 'cases', 'c1'), new FieldPath('subject', 'age'), 41));
});

test('案件部分更新：離線排隊，連線後只改自己的欄位；案件已被刪除時不會重新出現', async () => {
  const mine = as(MEMBER);
  const other = as(ADMIN);
  const ref = doc(mine, 'cases', 'c1');
  await getDoc(ref);
  await disableNetwork(mine);
  const first = updateDoc(ref, new FieldPath('subject', 'age'), 41);
  await updateDoc(doc(other, 'cases', 'c1'), new FieldPath('subject', 'hair'), '長髮');
  await enableNetwork(mine);
  await first;
  assert.deepEqual((await getDoc(doc(other, 'cases', 'c1'))).data().subject, { age: 41, hair: '長髮' });

  await disableNetwork(mine);
  const second = updateDoc(ref, new FieldPath('subject', 'age'), 42).then(() => 'ok', (e) => e.code);
  await deleteDoc(doc(other, 'cases', 'c1'));
  await enableNetwork(mine);
  assert.equal(await second, 'permission-denied', '規則先擋下，所以不是 not-found（js/cloud.js 的 gone 會再讀一次確認）');
  assert.equal((await getDoc(doc(other, 'cases', 'c1'))).exists(), false);
});

test('全隊標記限制欄位，原始來源不授予刪除權', async () => {
  const at = (who) => doc(as(who), 'cases/c1/marks/m1');
  const m = { by: MEMBER, origBy: OTHER, created: new Date().toISOString(), type: 'poi', lat: 25, lng: 121, name: '入口', note: '' };
  for (const bad of [{ by: OTHER }, { type: 'ipp' }, { lat: 91 }, { lat: '25' }, { lng: -181 }, { name: '' }, { extra: 1 }, { created: 42 }, { note: 'x'.repeat(1001) }]) {
    await assertFails(setDoc(at(MEMBER), { ...m, ...bad }));
  }
  await assertSucceeds(setDoc(at(MEMBER), m));
  await assertSucceeds(updateDoc(at(OTHER), { name: '集合處', lat: 24, note: '東側' }));
  for (const patch of [{ by: ADMIN }, { created: 'x' }, { origBy: ADMIN }, { origBy: deleteField() }, { name: deleteField() }]) await assertFails(updateDoc(at(ADMIN), patch));
  await assertFails(deleteDoc(at(OTHER)));
  await assertSucceeds(deleteDoc(at(MEMBER)));
});

test('照片座標成對，解除關聯後才能清空', async () => {
  const ref = (who) => doc(as(who), 'cases/c1/photos/p');
  const data = { by: MEMBER, split: true, thumb: bytes(3), markId: 'm1' };
  await assertFails(setDoc(ref(MEMBER), data));
  await assertSucceeds(setDoc(ref(MEMBER), { ...data, lat: 25, lng: 121 }));
  await assertSucceeds(updateDoc(ref(OTHER), { caption: '入口', lat: 24, lng: 120 }));
  for (const patch of [{ lat: 'x' }, { lng: null }, { markId: '' }, { lat: null, lng: null }]) await assertFails(updateDoc(ref(OTHER), patch));
  await assertSucceeds(updateDoc(ref(OTHER), { lat: null, lng: null, markId: deleteField() }));
});

test('允許改航跡名及恢復配色，舊長檔名不擋其他修改', async () => {
  const ref = (who) => doc(as(who), 'cases/c1/tracks/a');
  await assertSucceeds(setDoc(ref(MEMBER), { by: MEMBER, data: {}, pointCount: 1, name: 'a'.repeat(200) }));
  await assertSucceeds(updateDoc(ref(OTHER), { color: '#abcdef' }));
  await assertSucceeds(updateDoc(ref(OTHER), { color: deleteField() }));
  await assertSucceeds(updateDoc(ref(OTHER), { name: '第一組 上午' }));
  for (const name of ['', 'x'.repeat(121), deleteField()]) await assertFails(updateDoc(ref(MEMBER), { name }));
});

test('離線建立標記與兩張附圖，另一人刪點後不復活、照片不消失', async () => {
  const db = as(MEMBER);
  const admin = as(ADMIN);
  const mark = doc(db, 'cases/c1/marks/demo');
  const team = doc(admin, mark.path);
  const place = { lat: 25, lng: 121 };
  await disableNetwork(db);
  const writes = [setDoc(mark, { ...place, name: '路口', note: '', type: 'mark', by: MEMBER, created: new Date().toISOString() })];
  for (const id of ['a', 'b']) {
    const ref = doc(db, 'cases/c1/photos/' + id);
    writes.push(setDoc(ref, { ...place, by: MEMBER, image: bytes(16), thumb: bytes(4), markId: mark.id }));
    assert.equal((await getDocFromCache(ref)).data().markId, mark.id);
  }
  await enableNetwork(db);
  await Promise.all(writes);
  await updateDoc(team, { lat: 26 });
  await disableNetwork(db);
  const editing = assertFails(updateDoc(mark, { name: '改名' }));
  await deleteDoc(team);
  await enableNetwork(db);
  await editing;
  assert.equal((await getDoc(team)).exists(), false);
  for (const id of ['a', 'b']) {
    const photo = (await getDoc(doc(admin, 'cases/c1/photos/' + id))).data();
    assert.equal(photo.lat, 25);
    assert.equal(photo.markId, mark.id);
  }
});
