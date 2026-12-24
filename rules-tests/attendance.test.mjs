// 出勤、任務積分、補貼單價與金額的規則。金額是假的。npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { getDoc, getDocs, updateDoc, deleteDoc, collection, query, where, deleteField, Timestamp } from 'firebase/firestore';
import * as kit from './calloutKit.mjs';
const { ref, mail, now, day, tweak, leave, approvedDocs, noticeOf, finalize, attendanceDoc, pointDoc, pointOp, voidOp, contactDoc, signupDoc, RATE } = kit;

let k;
before(async () => { k = await kit.open('demo-attendance'); });
after(() => k.env.cleanup());
const DATES = [day(-2), day(-1), day(0)];
const ACTUAL = { [DATES[0]]: 'field', [DATES[1]]: 'support', [DATES[2]]: 'drone' };
beforeEach(async () => {
  await k.reset();
  await k.put(approvedDocs('p4', { actual: ACTUAL }));
});
const ok = (who, ops) => assertSucceeds(k.run(who, ops));
const no = (who, ops) => assertFails(k.run(who, ops));
// 補貼照 ACTUAL 的組別
const allowanceDoc = (who, dates, rev, x) => kit.allowanceDoc(who, dates, rev, x, ACTUAL);
// 記錄實際出勤
const log = (who, actual) => ['update', 'cases/c1/signups/p4', { actual, actualBy: mail(who), updatedAt: now() }];

test('實際出勤：記錄人、帶隊官、幹部能填，結案後也可以；本人和其他人不行', async () => {
  const set = (n, x = {}) => [['update', 'cases/c1/signups/p4', { actual: { [DATES[0]]: 'support' }, actualBy: mail(n), updatedAt: now(), ...x }]];
  for (const n of ['recorder', 'leader', 'staff']) await ok(n, set(n));
  for (const n of ['fresh', 'joined', 'other', 'trainee', null]) await no(n, set(n));
  for (const x of [{ actual: { [DATES[0]]: 'cook' } }, { actual: { 明天: 'field' } }, { actualBy: mail('staff') }, { approvedDates: [DATES[0]] }, { status: 'cancelled' }]) await no('recorder', set('recorder', x));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: 1000 }));
  await ok('recorder', set('recorder'));
});

test('核定：出勤、每天的積分、補貼同一批寫入；結案後也可以；記錄人與隊員不行', async () => {
  for (const n of ['recorder', 'fresh', 'joined', 'other']) await no(n, finalize(n, 'p4', ACTUAL));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: 1000 }));
  await ok('leader', finalize('leader', 'p4', ACTUAL));
  assert.deepEqual((await k.read('attendance/c1_p4')).days, 3);
});

test('核定 30 天的出勤，不會超過規則的讀取次數', async () => {
  const actual = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [day(-i), 'field']));
  await k.put(approvedDocs('p4', { actual }));
  await ok('leader', finalize('leader', 'p4', actual));
});

test('attendance：要和記錄的實際出勤、召集一致；演練與非搜救員不行', async () => {
  const one = (x, rev = 1) => [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL, rev, x)]];
  for (const x of [{ actual: { ...ACTUAL, [day(5)]: 'field' }, days: 4 }, { days: 9 }, { category: 'official' }, { title: '別的' }, { personId: 'p5' }, { caseId: 'c2' }, { by: mail('staff') }, { at: Timestamp.fromMillis(1) }, { rev: 2 }, { amount: 700 }]) await no('leader', one(x));
  await k.put({ 'notices/c1': noticeOf('staff', { drill: true, audience: ['p4'] }) });
  await no('leader', one({}));
  await k.put({ 'notices/c1': noticeOf('leader'), 'cases/c1/signups/guest-1': signupDoc('leader', 'guest-1', { actual: ACTUAL, status: 'approved', kind: 'guest' }) });
  await no('leader', [['set', 'attendance/c1_guest-1', attendanceDoc('leader', 'guest-1', ACTUAL)]]);
  await ok('leader', one({}));
  await no('leader', one({}, 1)); // 再核定一定要加一，兩個人同時核定只有一個成功
  await no('leader', one({}, 3));
  await ok('leader', one({}, 2));
  for (const n of ['leader', 'staff', 'admin']) await assertFails(deleteDoc(ref(k.as(n), 'attendance/c1_p4')));
});

test('attendance：有效隊員都看得到；過期的人只看得到自己的', async () => {
  await k.put({ 'attendance/c1_p4': attendanceDoc('leader', 'p4', ACTUAL), 'attendance/c1_p6': attendanceDoc('leader', 'p6', ACTUAL) });
  for (const n of ['fresh', 'other', 'staff']) await assertSucceeds(getDocs(collection(k.as(n), 'attendance')));
  await assertSucceeds(getDocs(query(collection(k.as('lapsed'), 'attendance'), where('personId', '==', 'p6'))));
  await assertFails(getDoc(ref(k.as('lapsed'), 'attendance/c1_p4')));
  await assertFails(getDocs(collection(k.as('lapsed'), 'attendance')));
  for (const n of ['trainee', 'plain', null]) await assertFails(getDoc(ref(k.as(n), 'attendance/c1_p4')));
});

test('任務積分：帶隊官只能替自己的案件加；日期、類別、分數、次數都要對', async () => {
  const D = DATES[0];
  await no('leader', [pointOp('leader', 'p4', D)]); // 還沒核定
  await ok('leader', [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL)]]);
  for (const x of [{ points: 3 }, { days: 2, points: 4 }, { category: 'official' }, { category: 'coach', points: 3 }, { date: day(8) }, { caseId: 'c2' }, { personId: 'p5' }, { by: mail('staff') }, { changedAt: Timestamp.fromMillis(1) }, { name: '別的' }, { amount: 700 }]) await no('leader', [pointOp('leader', 'p4', D, 1, x)]);
  await no('leader', [pointOp('leader', 'p4', day(8))]);
  await no('leader', [pointOp('leader', 'p4', D, 2)]);
  await no('other', [pointOp('other', 'p4', D)]); // 別案的帶隊官
  await no('recorder', [pointOp('recorder', 'p4', D)]);
  // 帶隊官不能登記一般活動的積分
  const act = { name: '複訓', date: '2026-10-10', category: 'retrain', days: 1, by: mail('leader'), at: now() };
  await no('leader', [['set', 'activities/a1', act], ['set', 'points/a1_p4', { ...act, personId: 'p4', activityId: 'a1', points: 1, changedAt: now() }]]);
  await ok('leader', [pointOp('leader', 'p4', D)]);
  await no('leader', [pointOp('leader', 'p4', D)]); // 不能覆寫
  await ok('staff', [pointOp('staff', 'p4', DATES[1])]);
});

test('任務積分：重複核定不能再加一次；未來的日期不能加；更正時補上的新日期可以', async () => {
  await ok('leader', finalize('leader', 'p4', ACTUAL));
  await no('leader', finalize('leader', 'p4', ACTUAL, { rev: 2 }));
  await no('leader', [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL, 2)], pointOp('leader', 'p4', DATES[0], 2)]);
  const more = { ...ACTUAL, [day(-3)]: 'field', [day(1)]: 'field' };
  await ok('recorder', [log('recorder', more)]);
  const old = await k.read('cases/c1/allowances/p4');
  const again = (n, paid, rev) => ['set', 'cases/c1/allowances/p4', allowanceDoc(n, paid, rev, { log: [{ days: old.days, dates: old.dates, amount: old.amount, by: old.by, at: old.at }] })];
  const att = ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', more, 2)];
  const pay = again('leader', old.dates, 2);
  await no('leader', [att, pay, pointOp('leader', 'p4', day(1))]);
  await no('leader', [att, pay, pointOp('leader', 'p4', day(-3), 2)]); // 平常的編號一律是 1，不然同一天可以有兩筆
  await ok('leader', [att, pay, pointOp('leader', 'p4', day(-3))]);
  await no('leader', [pointOp('leader', 'p4', DATES[0], 2)]);
});

test('任務積分：帶隊官切換類別、或把出勤清空再補回，都不能讓同一天多一筆', async () => {
  await ok('leader', finalize('leader', 'p4', ACTUAL).slice(0, -1)); // 不附補貼
  const D = DATES[0];
  // 換類別
  await ok('leader', [['update', 'notices/c1', { category: 'official', rev: 3, updatedAt: now(), by: mail('leader') }]]);
  const official = ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL, 2, { category: 'official' })];
  for (const n of [1, 2]) await no('leader', [official, pointOp('leader', 'p4', D, n, { category: 'official' })]);
  await ok('leader', [official]);
  await ok('leader', [['update', 'notices/c1', { category: 'mission', rev: 4, updatedAt: now(), by: mail('leader') }]]);
  await no('leader', [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL, 3)], pointOp('leader', 'p4', D, 3)]);
  // 清空再補回
  await ok('leader', [log('leader', {}), ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', {}, 3)]]);
  const back = [log('leader', ACTUAL), ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL, 4)]];
  for (const n of [1, 4]) await no('leader', [...back, pointOp('leader', 'p4', D, n)]);
  // 作廢之後要補回來，由幹部做，編號用這次核定的 rev
  await ok('leader', [voidOp('leader', `mission~c1~${D}~1_p4`)]);
  await no('leader', [...back, pointOp('leader', 'p4', D, 4)]);
  await no('staff', [log('staff', ACTUAL), ['set', 'attendance/c1_p4', attendanceDoc('staff', 'p4', ACTUAL, 4)], pointOp('staff', 'p4', D, 3)]);
  await ok('staff', [log('staff', ACTUAL), ['set', 'attendance/c1_p4', attendanceDoc('staff', 'p4', ACTUAL, 4)], pointOp('staff', 'p4', D, 4)]);
});

test('幹部更正類別：30 天的舊積分作廢、照新類別補，不會超過規則的讀取次數', async () => {
  const actual = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [day(-i), 'field']));
  await k.put(approvedDocs('p4', { actual }));
  await ok('leader', finalize('leader', 'p4', actual).slice(0, -1));
  await k.put({ 'notices/c1': noticeOf('leader', { category: 'official' }) });
  const fix = (n) => [['set', 'attendance/c1_p4', attendanceDoc(n, 'p4', actual, 2, { category: 'official' })],
    ...Object.keys(actual).flatMap((d) => [voidOp(n, `mission~c1~${d}~1_p4`), pointOp(n, 'p4', d, 2, { category: 'official' })])];
  await no('leader', fix('leader'));
  await ok('staff', fix('staff'));
});

test('核定：取消的召集若已有人出勤，仍可以核定；被移除但有出勤的人，聯絡資料補得回來', async () => {
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'cancelled' }) });
  await k.seed(async (db) => { await updateDoc(ref(db, 'cases/c1/signups/p4'), { status: 'removed' }); await deleteDoc(ref(db, 'cases/c1/contacts/p4')); });
  await ok('staff', [['set', 'cases/c1/contacts/p4', contactDoc('p4')]]);
  await no('fresh', [['delete', 'cases/c1/contacts/p4']]);
  await ok('leader', finalize('leader', 'p4', ACTUAL));
});

test('作廢：帶隊官只能作廢自己案件的任務積分', async () => {
  const D = DATES[0];
  const id = `mission~c1~${D}~1_p4`;
  await k.put({ [`points/${id}`]: pointDoc('leader', 'p4', D), 'points/mission~c2~x~1_p4': pointDoc('other', 'p4', D, 1, { caseId: 'c2' }), 'points/a1_p4': { personId: 'p4', activityId: 'a1', name: '複訓', date: D, category: 'retrain', days: 1, points: 1 } });
  await no('leader', [voidOp('leader', 'mission~c2~x~1_p4')]);
  await no('leader', [voidOp('leader', 'a1_p4')]);
  for (const n of ['recorder', 'fresh', 'other']) await no(n, [voidOp(n, id)]);
  await no('leader', tweak([voidOp('leader', id)], { points: { points: 9 } }));
  await no('leader', tweak([voidOp('leader', id)], { points: { caseId: 'c2' } }));
  await ok('leader', [voidOp('leader', id)]);
  await no('leader', [voidOp('leader', id)]);
});

test('改天數：核定次數加一，作廢拿掉的那天並重算補貼，紀錄留下改之前的金額', async () => {
  await ok('leader', finalize('leader', 'p4', ACTUAL));
  const less = { [DATES[0]]: 'field' };
  await ok('recorder', [['update', 'cases/c1/signups/p4', { actual: less, actualBy: mail('recorder'), updatedAt: now() }]]);
  const was = { days: 2, dates: [DATES[0], DATES[2]], amount: 1000, by: mail('leader'), at: (await k.read('cases/c1/allowances/p4')).at };
  const again = (x) => [
    ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', less, 2)],
    voidOp('leader', `mission~c1~${DATES[1]}~1_p4`), voidOp('leader', `mission~c1~${DATES[2]}~1_p4`),
    ['set', 'cases/c1/allowances/p4', allowanceDoc('leader', [DATES[0]], 2, { log: [was], ...x })],
  ];
  for (const log of [[], [{ ...was, amount: 5 }], [{ ...was, days: 1 }], [{ ...was, dates: [DATES[0]] }], [{ ...was, by: mail('staff') }], [{ ...was, at: Timestamp.fromMillis(1) }], [was, was]]) await no('leader', again({ log }));
  await ok('leader', again({}));
});

test('補貼：金額要等於單價算出來的，不能超過天數上限；沒有單價、過期未知、演練都不能寫', async () => {
  const FIELD = [DATES[0], DATES[2]]; // DATES[1] 是後勤
  const pay = (n, x = {}, rev = 1) => [['set', 'cases/c1/allowances/p4', allowanceDoc('leader', FIELD.slice(0, n), rev, x)]];
  await no('leader', pay(1)); // 還沒核定出勤
  await ok('leader', [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL)]]);
  for (const x of [{ amount: 701 }, { amount: 0 }, { amount: '700' }, { by: mail('staff') }, { note: 'x' }, { log: [{ days: 1, amount: 1 }] }]) await no('leader', pay(1, x));
  await k.seed((db) => updateDoc(ref(db, 'notices/c1'), { capDays: 1 }));
  await no('leader', pay(2)); // 上限 1 天
  await k.seed((db) => updateDoc(ref(db, 'notices/c1'), { capDays: 9 }));
  await no('leader', [['set', 'cases/c1/allowances/p4', allowanceDoc('leader', DATES)]]); // 三天裡有一天是後勤
  await no('leader', pay(1, {}, 2));
  await no('leader', pay(1, { days: -1, amount: 400 }));
  for (const n of ['recorder', 'fresh', 'joined', 'other']) await no(n, pay(1, { by: mail(n) }));
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/finance/rate')));
  await no('leader', pay(1));
  await k.put({ 'cases/c1/finance/rate': { ...RATE } });
  await k.seed((db) => updateDoc(ref(db, 'cases/c1/contacts/p4'), { expiry: deleteField() }));
  await no('leader', pay(1));
  await ok('leader', pay(0));
  // 整段召集都不在效期內
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/allowances/p4')));
  for (const x of [{ expiry: day(-400) }, { expiry: day(400), validFrom: day(30) }]) {
    await k.put({ 'cases/c1/contacts/p4': { ...contactDoc('p4'), ...x } });
    await no('leader', pay(1));
  }
  await k.put({ 'cases/c1/contacts/p4': contactDoc('p4') });
  await k.seed((db) => updateDoc(ref(db, 'attendance/c1_p4'), { actual: { [DATES[0]]: 'support', [DATES[1]]: 'support' } }));
  await no('leader', pay(1)); // 後勤沒有補貼
});

test('金額：隊員與記錄人讀不到，包括自己的；帶隊官、幹部讀得到自己權限內的', async () => {
  await k.put({ 'cases/c1/allowances/p4': allowanceDoc('leader', [DATES[0]]), 'cases/c1/allowances/p2': allowanceDoc('leader', [DATES[0]]) });
  const paths = [['cases/c1/allowances', 'p4'], ['cases/c1/allowances', 'p2'], ['cases/c1/finance', 'rate'], ['settings', 'allowance']];
  for (const n of ['fresh', 'recorder', 'joined', 'other', 'insurer', 'lapsed', 'trainee', null]) {
    for (const [col, id] of paths) {
      await assertFails(getDoc(ref(k.as(n), `${col}/${id}`)));
      await assertFails(getDocs(collection(k.as(n), col)));
    }
  }
  for (const [col, id] of paths.slice(0, 3)) for (const n of ['leader', 'staff', 'admin']) {
    await assertSucceeds(getDoc(ref(k.as(n), `${col}/${id}`)));
    await assertSucceeds(getDocs(collection(k.as(n), col)));
  }
  await assertFails(getDoc(ref(k.as('leader'), 'settings/allowance'))); // 帶隊官只看該案的
  await assertSucceeds(getDoc(ref(k.as('staff'), 'settings/allowance')));
});

test('單價：管理員設定；幹部只能照抄到案件，抄過就不能改', async () => {
  const set = (n, x) => [['set', 'settings/allowance', { first: 800, next: 400, updatedAt: now(), by: mail(n), ...x }]];
  for (const n of ['staff', 'leader', 'fresh']) await no(n, set(n));
  for (const x of [{ first: '800' }, { first: -1 }, { next: deleteField }]) await no('admin', x.next ? [['set', 'settings/allowance', { first: 800 }]] : set('admin', x));
  await ok('admin', set('admin'));
  const copy = (n, x = {}) => [['set', 'cases/c1/finance/rate', { first: 800, next: 400, at: now(), by: mail(n), ...x }]];
  await no('staff', copy('staff')); // 已經有了，之後調整不影響舊案件
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/finance/rate')));
  await no('staff', copy('staff', { first: 9999 }));
  await no('leader', copy('leader'));
  await no('staff', [['set', 'cases/c1/finance/other', { first: 800, next: 400, at: now(), by: mail('staff') }]]);
  await ok('staff', copy('staff'));
});

test('contacts 的效期更新後，可以用同一次核定重算補貼', async () => {
  await ok('leader', finalize('leader', 'p4', ACTUAL, { paid: [DATES[0]] }));
  await no('fresh', [['set', 'cases/c1/contacts/p4', { ...contactDoc('p4'), expiry: day(999) }]]);
  await ok('leader', [['set', 'cases/c1/allowances/p4', allowanceDoc('leader', [DATES[0], DATES[2]], 1, { log: [{ days: 1, dates: [DATES[0]], amount: 700, by: mail('leader'), at: (await k.read('cases/c1/allowances/p4')).at }] })]]);
});

test('補貼：每一天都要有出勤、在效期內；先改召集日期也不能替過期的人寫補貼', async () => {
  await ok('leader', [['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', ACTUAL)]]);
  const pay = (dates, x) => [['set', 'cases/c1/allowances/p4', allowanceDoc('leader', dates, 1, x)]];
  const limits = (x) => k.put({ 'cases/c1/contacts/p4': { ...contactDoc('p4'), ...x } });
  await limits({ expiry: DATES[0] }); // 第一天就到期：當天有，之後沒有
  await no('leader', pay([DATES[0], DATES[2]]));
  await no('leader', pay([DATES[2]]));
  for (const bad of [[day(-9)], [DATES[2], DATES[0]], [DATES[0], DATES[0]], ['x'], [1], 'x', { 0: DATES[0] }]) await no('leader', pay([DATES[0]], { dates: bad, days: bad.length ?? 1, amount: bad.length === 2 ? 1000 : 700 }));
  await no('leader', pay([DATES[0]], { dates: [] }));
  await no('leader', pay([], { dates: [DATES[0]] }));
  await ok('leader', pay([DATES[0]]));
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/allowances/p4')));
  await limits({ validFrom: DATES[2] }); // 恢復資格以前的日子沒有
  await no('leader', pay([DATES[0], DATES[2]]));
  await limits({ expiry: day(-400) });
  await ok('leader', [['update', 'notices/c1', { startDate: day(-410), endDate: day(-400), meetAt: `${day(-410)}T08:00`, rev: 3, updatedAt: now(), by: mail('leader') }]]);
  await no('leader', pay([DATES[0], DATES[2]]));
  await no('leader', pay([DATES[0]]));
  await ok('leader', pay([]));
});

test('日期：把兩天接成一個字串、不存在的日期，出勤與補貼都不收', async () => {
  const D = DATES[0];
  for (const bad of [`${D},${D}`, `${D},${DATES[1]}`, '2026-02-30', '2026-04-31', '2027-02-29', '2026-13-01']) await no('recorder', [log('recorder', { [D]: 'field', [bad]: 'field' })]);
  await ok('recorder', [log('recorder', { '2024-02-29': 'field', '2024-12-31': 'field' })]);
  const twice = { [D]: 'field', [`${D},${D}`]: 'field' };
  await k.put({ 'attendance/c1_p4': attendanceDoc('leader', 'p4', twice) });
  await no('leader', [['set', 'cases/c1/allowances/p4', kit.allowanceDoc('leader', Object.keys(twice))]]);
  const feb = { '2026-02-28': 'field', '2026-02-30': 'field', '2026-03-01': 'field' };
  await k.put({ 'attendance/c1_p4': attendanceDoc('leader', 'p4', feb), 'notices/c1': noticeOf('leader', { capDays: 5 }) });
  await no('leader', [['set', 'cases/c1/allowances/p4', kit.allowanceDoc('leader', Object.keys(feb))]]);
});

test('補貼：不能拿後勤的日子抵、不能是未來的日期', async () => {
  const pay = (dates, actual, x) => [['set', 'cases/c1/allowances/p4', kit.allowanceDoc('leader', dates, 1, x, actual)]];
  const mixed = { [DATES[0]]: 'support', [DATES[1]]: 'field' };
  await k.put({ 'attendance/c1_p4': attendanceDoc('leader', 'p4', mixed), 'cases/c1/contacts/p4': { ...contactDoc('p4'), expiry: DATES[0] } });
  await no('leader', pay([DATES[0]], mixed));
  await no('leader', pay([DATES[0]], { [DATES[0]]: 'field' })); // 組別要和出勤相同
  await k.put({ 'cases/c1/contacts/p4': contactDoc('p4') });
  for (const paid of [{}, { [DATES[0]]: 'support' }, { ...mixed, [DATES[1]]: 'drone' }, mixed]) await no('leader', pay([DATES[1]], mixed, { paid }));
  await ok('leader', pay([DATES[1]], mixed));
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/allowances/p4')));
  const later = { [DATES[0]]: 'field', [day(20)]: 'field' };
  await k.put({ 'attendance/c1_p4': attendanceDoc('leader', 'p4', later) });
  await no('leader', pay([DATES[0], day(20)], later));
  await ok('leader', pay([DATES[0]], later));
});

test('重新核定：已經有補貼的，要在同一批一起更新，舊金額不能留著', async () => {
  await ok('leader', finalize('leader', 'p4', ACTUAL));
  const was = await k.read('cases/c1/allowances/p4');
  const empty = [log('leader', {}), ['set', 'attendance/c1_p4', attendanceDoc('leader', 'p4', {}, 2)]];
  await no('leader', empty);
  const before = { days: was.days, dates: was.dates, amount: was.amount, by: was.by, at: was.at };
  await ok('leader', [...empty, ['set', 'cases/c1/allowances/p4', allowanceDoc('leader', [], 2, { log: [before] })]]);
});

test('核定 30 天並補貼 30 天，之後再更正，都不會超過規則的上限', async () => {
  const list = Array.from({ length: 30 }, (_, i) => day(i - 29));
  const actual = Object.fromEntries(list.map((d) => [d, 'field']));
  await k.put(approvedDocs('p4', { actual }));
  await k.seed((db) => updateDoc(ref(db, 'notices/c1'), { capDays: 30 }));
  await ok('leader', finalize('leader', 'p4', actual, { paid: list }));
  const { days, dates, amount, by, at } = await k.read('cases/c1/allowances/p4');
  await ok('staff', [['set', 'attendance/c1_p4', attendanceDoc('staff', 'p4', actual, 2)], ...list.flatMap((d) => [voidOp('staff', `mission~c1~${d}~1_p4`), pointOp('staff', 'p4', d, 2)]),
    ['set', 'cases/c1/allowances/p4', kit.allowanceDoc('staff', list, 2, { log: [{ days, dates, amount, by, at }] })]]);
});

test('有出勤的人自己取消後，出勤仍可以更正；沒有出勤的不行', async () => {
  await k.put(approvedDocs('p4', { dates: [day(3)], actual: ACTUAL }));
  await ok('fresh', leave('fresh', 'p4'));
  await ok('recorder', [log('recorder', { [DATES[0]]: 'field' })]);
  await k.reset();
  await k.put(approvedDocs('p4', { dates: [day(3)] }));
  await ok('fresh', leave('fresh', 'p4'));
  await no('recorder', [log('recorder', { [DATES[0]]: 'field' })]);
});

test('幹部可以在同一批補聯絡資料並核定', async () => {
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1/contacts/p4')));
  const copy = ['set', 'cases/c1/contacts/p4', contactDoc('p4')];
  await no('leader', [copy, ...finalize('leader', 'p4', ACTUAL)]);
  await ok('staff', [copy, ...finalize('staff', 'p4', ACTUAL)]);
});
