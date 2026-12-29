// 保險資料的規則：完整資料只有保險承辦人讀得到，三份資料要一起寫而且相符。npm run test:rules
import assert from 'node:assert/strict';
import { test, before, after, beforeEach } from 'node:test';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { getDoc, getDocs, setDoc, deleteDoc, collection, query, where, Timestamp } from 'firebase/firestore';
import * as kit from './calloutKit.mjs';
const { ref, mail, tweak, insuranceOps, addOps, contactOf, now, ID1, ID2 } = kit;

let k;
before(async () => { k = await kit.open('demo-insurance'); });
after(() => k.env.cleanup());
beforeEach(() => k.reset());
const ok = (who, ops) => assertSucceeds(k.run(who, ops));
const no = (who, ops) => assertFails(k.run(who, ops));
const three = (pid) => ['insurance', 'insuranceMine', 'insuranceStatus'].map((c) => ['delete', `${c}/${pid}`]);
const clear = (pid) => k.seed(async (db) => { for (const [, p] of three(pid)) await deleteDoc(ref(db, p)); });

test('完整資料：只有保險承辦人讀得到；幹部、其他管理員、帶隊官、本人都讀不到', async () => {
  for (const n of ['insurer', 'owner']) await assertSucceeds(getDoc(ref(k.as(n), 'insurance/p4')));
  await assertSucceeds(getDocs(collection(k.as('owner'), 'insurance')));
  await assertFails(getDocs(collection(k.as('insurer'), 'insurance'))); // 裡面有封存的非搜救員，只能一個一個讀
  for (const n of ['admin', 'staff', 'leader', 'fresh', 'other', 'lapsed', 'trainee', null]) {
    await assertFails(getDoc(ref(k.as(n), 'insurance/p4')));
    await assertFails(getDocs(collection(k.as(n), 'insurance')));
  }
});

test('末四碼那份：本人和保險承辦人讀得到，過期也可以；其他人不行', async () => {
  for (const [n, pid] of [['fresh', 'p4'], ['lapsed', 'p6'], ['insurer', 'p4'], ['owner', 'p4']]) await assertSucceeds(getDoc(ref(k.as(n), `insuranceMine/${pid}`)));
  for (const n of ['admin', 'staff', 'leader', 'other', 'trainee', null]) await assertFails(getDoc(ref(k.as(n), 'insuranceMine/p4')));
  await assertFails(getDocs(collection(k.as('fresh'), 'insuranceMine')));
});

test('已填未填：有效隊員可以單筆查，不能列出；本人過期也查得到自己的', async () => {
  for (const n of ['fresh', 'other', 'leader', 'staff']) await assertSucceeds(getDoc(ref(k.as(n), 'insuranceStatus/p4')));
  await assertSucceeds(getDoc(ref(k.as('lapsed'), 'insuranceStatus/p6')));
  for (const n of ['lapsed', 'trainee', null]) await assertFails(getDoc(ref(k.as(n), 'insuranceStatus/p5')));
  for (const n of ['fresh', 'leader']) await assertFails(getDocs(collection(k.as(n), 'insuranceStatus')));
  for (const n of ['staff', 'admin']) await assertSucceeds(getDocs(collection(k.as(n), 'insuranceStatus')));
});

test('本人可以新增、修改，三份一起寫；過期的人也可以；不能寫別人的', async () => {
  await ok('fresh', insuranceOps('fresh', 'p4'));
  await clear('p4');
  await ok('fresh', insuranceOps('fresh', 'p4'));
  await ok('lapsed', insuranceOps('lapsed', 'p6'));
  await no('fresh', insuranceOps('fresh', 'p5'));
  for (const n of ['admin', 'staff', 'leader', 'trainee', null]) await no(n, insuranceOps(n, 'p4'));
  await ok('insurer', insuranceOps('insurer', 'p4'));
});

test('三份要相符，少一份、對不上、格式不對都不收', async () => {
  await clear('p4');
  for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) await no('fresh', tweak(insuranceOps('fresh', 'p4'), { [c]: null }));
  for (const x of [{ last4: '9999' }, { birthday: '1991-01-01' }, { beneficiary: '別人' }, { beneficiaryLast4: '9999' }, { consentVersion: '1' }, { consentAt: Timestamp.fromMillis(1) }, { idNo: ID1 }]) await no('fresh', insuranceOps('fresh', 'p4', { mine: x }));
  await no('fresh', insuranceOps('fresh', 'p4', { filled: false }));
  for (const x of [{ idNo: 'a100000001' }, { idNo: '' }, { by: mail('other') }, { updatedAt: Timestamp.fromMillis(1) }, { phone: '0900000000' }]) await no('fresh', insuranceOps('fresh', 'p4', { x }));
  // 兩份一起改，確認是內容本身不對
  for (const [x, mine] of [[{ beneficiaryId: ID1 }, { beneficiaryLast4: ID1.slice(-4) }], [{ beneficiary: '' }, { beneficiary: '' }], [{ birthday: '1990/01/01' }, { birthday: '1990/01/01' }]]) await no('fresh', insuranceOps('fresh', 'p4', { x, mine }));
});

test('資料不完整時，不能標成已填；承辦人改成不完整時，已填要一起取消', async () => {
  await no('fresh', [['set', 'insuranceStatus/p4', { filled: true, at: now() }]]);
  await no('insurer', [['set', 'insurance/p4', { birthday: '1990-01-01' }]]);
  await ok('insurer', [['set', 'insurance/p4', { birthday: '1990-01-01' }], ['set', 'insuranceStatus/p4', { filled: false, at: now() }]]);
  await no('insurer', [['set', 'insuranceStatus/p4', { filled: true, at: now() }]]);
});

test('刪除：本人、承辦人、管理員可以，三份要一起刪；幹部、帶隊官、別人不行', async () => {
  for (const c of [0, 1, 2]) await no('fresh', three('p4').filter((_, i) => i !== c));
  for (const n of ['staff', 'leader', 'other', 'trainee', null]) await no(n, three('p4'));
  await ok('fresh', three('p4'));
  await ok('fresh', three('p4')); // 本來就沒有也不會失敗
  await ok('insurer', three('p5'));
  await ok('admin', three('p3')); // 離隊：能刪，但讀不到
});

test('帶隊官代填：只能替自己案件裡、完全沒有資料的人新增；填完讀不回來，也不能改', async () => {
  const fill = (n, pid, x = {}) => insuranceOps(n, pid, { x: { caseId: 'c1', ...x } });
  await no('leader', fill('leader', 'p5')); // 已經有資料
  await clear('p5');
  await no('leader', fill('leader', 'p5')); // 沒有加入這個案件
  const add = addOps('leader', 'p5');
  await no('leader', [...add, ...insuranceOps('leader', 'p5')]); // 沒寫是哪個案件
  await no('leader', [...add, ...fill('leader', 'p5', { caseId: 'c2' })]);
  await no('recorder', [...addOps('recorder', 'p5'), ...fill('recorder', 'p5')]);
  await ok('leader', [...add, ...fill('leader', 'p5')]);
  await assertFails(getDoc(ref(k.as('leader'), 'insurance/p5')));
  await assertFails(getDoc(ref(k.as('leader'), 'insuranceMine/p5')));
  await no('leader', fill('leader', 'p5', { beneficiary: '改掉' }));
  await no('leader', three('p5'));
});

test('audit：保險承辦人只能留下「查看投保名單」，內容固定；不能藉此寫其他紀錄', async () => {
  const view = (n, x = {}) => [['set', 'audit/v1', { action: 'insurance.view', target: 'c1', detail: {}, by: mail(n), at: kit.now(), ...x }]];
  for (const n of ['fresh', 'leader', 'lapsed', 'trainee', null]) await no(n, view(n));
  for (const x of [{ action: 'point.void' }, { action: 'insurance.view2' }, { target: 'c9' }, { target: '' }, { target: 5 }, { target: 'c1/x' }, { detail: { note: 'x' } }, { detail: 'x' }, { by: mail('staff') }, { at: new Date(0) }, { extra: 1 }]) await no('insurer', view('insurer', x));
  await ok('insurer', view('insurer'));
  await no('insurer', view('insurer')); // 不能改
  await no('insurer', [['delete', 'audit/v1']]);
  await assertFails(getDoc(ref(k.as('insurer'), 'audit/v1')));
});

test('audit：匯出投保名單只有保險承辦人能寫，內容只有人數和記號；承辦人只讀得到這一種', async () => {
  const put = (n, id, x = {}) => [['set', `audit/${id}`, { action: 'insurance.export', target: 'c1', detail: { count: 3, mark: '0a1b2c3d' }, by: mail(n), at: kit.now(), ...x }]];
  for (const n of ['admin', 'staff', 'fresh', 'leader', 'lapsed', 'trainee', null]) await no(n, put(n, 'e1'));
  const bad = [{}, 'x', { count: 3 }, { count: 0, mark: '0a1b2c3d' }, { count: '3', mark: '0a1b2c3d' }, { count: 3, mark: '王小明' }, { count: 3, mark: '0a1b2c3d', names: ['x'] }];
  for (const x of [...bad.map((detail) => ({ detail })), { target: 'c9' }, { by: mail('staff') }, { at: new Date(0) }, { extra: 1 }]) await no('insurer', put('insurer', 'e1', x));
  await ok('insurer', put('insurer', 'e1'));
  await no('insurer', put('insurer', 'e1')); // 不能改
  await no('insurer', [['delete', 'audit/e1']]);
  const list = (n, ...w) => getDocs(query(collection(k.as(n), 'audit'), ...w));
  const mine = [where('action', '==', 'insurance.export'), where('target', '==', 'c1')];
  for (const n of ['insurer', 'owner', 'admin']) assert.equal((await list(n, ...mine)).size, 1);
  for (const n of ['staff', 'leader', 'fresh', 'trainee', null]) await assertFails(list(n, ...mine));
  await ok('insurer', [['set', 'audit/v2', { action: 'insurance.view', target: 'c1', detail: {}, by: mail('insurer'), at: kit.now() }]]);
  await assertFails(list('insurer')); // 其他紀錄仍然看不到
  await assertFails(list('insurer', where('target', '==', 'c1')));
  await assertFails(getDoc(ref(k.as('insurer'), 'audit/v2')));
});
