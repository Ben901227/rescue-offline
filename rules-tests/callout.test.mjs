// 召集、報名、審核、名單、聯絡資料的規則。寫入格式見 calloutKit.mjs。npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { getDoc, getDocs, setDoc, updateDoc, deleteDoc, deleteField, collection, query, where, increment, Timestamp } from 'firebase/firestore';
import * as kit from './calloutKit.mjs';
const { ref, mail, now, day, DATES, ACL, nameOf, pidOf, tweak, noticeOf, signup, signatureOps, signupDoc, addOps, approve, leave, approvedDocs, contactDoc, contactOf, insuranceOps } = kit;

let k;
before(async () => { k = await kit.open('demo-callout'); });
after(() => k.env.cleanup());
beforeEach(() => k.reset());
const ok = (who, ops) => assertSucceeds(k.run(who, ops));
const no = (who, ops) => assertFails(k.run(who, ops));
const S = (pid) => `cases/c1/signups/${pid}`;

// ---------- 召集 ----------
test('notices：有效隊員看得到已發送的；過期、學員、沒綁定、未登入都看不到；草稿只有帶隊官與幹部', async () => {
  for (const n of ['admin', 'staff', 'leader', 'fresh', 'insurer']) await assertSucceeds(getDoc(ref(k.as(n), 'notices/c1')));
  for (const n of ['lapsed', 'plain', 'trainee', null]) await assertFails(getDoc(ref(k.as(n), 'notices/c1')));
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }) });
  for (const n of ['staff', 'leader']) await assertSucceeds(getDoc(ref(k.as(n), 'notices/c1')));
  for (const n of ['fresh', 'recorder', 'joined', 'other']) await assertFails(getDoc(ref(k.as(n), 'notices/c1')));
});

test('notices：清單只查得到通知對象有自己的；演練不會出現在別人的清單', async () => {
  await k.put({ 'notices/c2': noticeOf('staff', { drill: true, audience: ['p5'] }), 'notices/c3': noticeOf('leader', { status: 'draft' }) });
  const list = (n) => getDocs(query(collection(k.as(n), 'notices'), where('audience', 'array-contains-any', ['all', pidOf(n)]), where('status', 'in', ['open', 'cancelled', 'ended'])));
  assert.deepEqual((await assertSucceeds(list('fresh'))).docs.map((d) => d.id), ['c1']);
  assert.deepEqual((await assertSucceeds(list('other'))).docs.map((d) => d.id), ['c1', 'c2']);
  await assertFails(list('lapsed'));
  await assertFails(getDocs(collection(k.as('fresh'), 'notices')));
  await assertFails(getDocs(query(collection(k.as('fresh'), 'notices'), where('audience', 'array-contains-any', ['all', 'p5']), where('status', 'in', ['open']))));
  await assertFails(getDoc(ref(k.as('fresh'), 'notices/c2')));
  await assertSucceeds(getDocs(collection(k.as('staff'), 'notices')));
});

test('notices：只有這個案件的帶隊官和幹部能發；版本每次加一，草稿可以不完整，發送要完整', async () => {
  await k.seed((db) => deleteDoc(ref(db, 'notices/c1')));
  const blank = { title: '', area: '', meetAt: '', meetPlace: '', startDate: '', endDate: '', category: '', leaderNames: [] };
  for (const n of ['fresh', 'joined', 'recorder', 'other', 'lapsed', 'trainee', null]) await no(n, [['set', 'notices/c1', noticeOf(n)]]);
  await no('leader', [['set', 'notices/c1', noticeOf('leader', blank)]]);
  await no('leader', [['set', 'notices/c1', noticeOf('leader', { status: 'draft', rev: 5 })]]);
  await no('leader', [['set', 'notices/c1', noticeOf('leader', { approved: { field: 1, support: 0, drone: 0 } })]]);
  await ok('leader', [['set', 'notices/c1', noticeOf('leader', { ...blank, status: 'draft' })]]);
  const up = (x) => [['update', 'notices/c1', { rev: 2, updatedAt: now(), by: mail('leader'), ...x }]];
  await no('leader', up({ status: 'open' }));
  const { approved, ...full } = noticeOf('leader', { rev: 2 });
  await no('leader', up({ ...full, rev: 3 }));
  await no('leader', up({ ...full, by: mail('staff') }));
  await no('leader', up({ ...full, updatedAt: Timestamp.fromMillis(1) }));
  await ok('leader', up(full));
  await no('leader', up({ status: 'draft', rev: 3 })); // 發出去就不能變回草稿
  await ok('staff', [['update', 'notices/c1', { status: 'cancelled', rev: 3, updatedAt: now(), by: mail('staff') }]]);
  await no('leader', up({ status: 'open', rev: 4 }));
  await ok('leader', up({ cancelReason: '人已平安下山', rev: 4 }));
  await no('leader', up({ cancelReason: 'x'.repeat(201), rev: 5 }));
  for (const n of ['leader', 'staff']) await assertFails(deleteDoc(ref(k.as(n), 'notices/c1')));
  await assertSucceeds(deleteDoc(ref(k.as('admin'), 'notices/c1')));
});

test('notices：內容不對、夾帶其他欄位（金額、失蹤者資料）都不收', async () => {
  const up = (x) => [['update', 'notices/c1', { rev: 2, updatedAt: now(), by: mail('leader'), ...x }]];
  for (const x of [{ title: '' }, { title: 'x'.repeat(61) }, { meetAt: '明天' }, { startDate: '2030/01/01' }, { endDate: day(1) }, { category: 'coach' }, { capDays: '3' }, { capDays: -1 }, { audience: ['p4'] }, { audience: [] },
    { groups: { field: { need: '2', note: '' } } }, { groups: { field: { need: 2, note: '', phone: '0900000000' } } }, { groups: { cook: { need: 2, note: '' } } }, { allowance: 700 }, { missing: '虛構' }, { approved: { field: -1, support: 0, drone: 0 } }]) await no('leader', up(x));
  for (const mapUrl of ['https://example.com/maps', 'http://maps.app.goo.gl/a', 'https://maps.app.goo.gl.example.com/a', 'https://www.google.com/search?q=a', 'javascript:alert(1)', 'https://maps.app.goo.gl/a b', `https://maps.app.goo.gl/${'a'.repeat(500)}`, 3]) await no('leader', up({ mapUrl }));
  await ok('leader', up({ meetPlace: '新的地點', mapUrl: 'https://maps.app.goo.gl/AbC123' }));
  await ok('leader', up({ mapUrl: '', rev: 3 }));
});

test('notices：演練只有幹部能設定，發出後不能換成演練或改對象；還沒切換成 restricted 不能發送', async () => {
  const up = (n, x) => [['update', 'notices/c1', { rev: 2, updatedAt: now(), by: mail(n), ...x }]];
  await no('staff', up('staff', { drill: true, audience: ['p4'] }));
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }) });
  await no('leader', up('leader', { drill: true, audience: ['p4'] }));
  await no('staff', up('staff', { drill: true, audience: ['p4', 'all'] }));
  await ok('staff', up('staff', { drill: true, audience: ['p4'], status: 'open' }));
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }), 'settings/access': { cases: 'open' } });
  await no('leader', up('leader', { status: 'open' }));
  await ok('leader', up('leader', { title: '改案名' }));
});

// ---------- 報名 ----------
test('報名：有效隊員能替自己報名；過期、別人的編號、學員、沒綁定都不行', async () => {
  await ok('fresh', signup('fresh'));
  await ok('leader', signup('leader')); // 帶隊官自己也要報名
  await ok('staff', signup('staff'));
  await no('lapsed', signup('lapsed'));
  await no('fresh', signup('fresh', { pid: 'p5' }));
  await no('trainee', signup('trainee'));
  await no('plain', signup('plain', { pid: 'p5' }));
  await no(null, signup('other'));
});

test('報名：草稿、取消、結束的召集，或演練對象沒有自己，都不行', async () => {
  for (const x of [{ status: 'draft' }, { status: 'cancelled' }, { status: 'ended' }, { drill: true, audience: ['p5'] }]) {
    await k.put({ 'notices/c1': noticeOf('leader', x) });
    await no('fresh', signup('fresh'));
  }
  await k.put({ 'notices/c1': noticeOf('leader', { drill: true, audience: ['p4'] }) });
  await ok('fresh', signup('fresh'));
});

test('報名：保險不齊全、沒有電話或緊急聯絡親友、沒有簽名，各自失敗', async () => {
  for (const status of [{ filled: false, at: Timestamp.now() }, null]) {
    await k.seed((db) => (status ? setDoc(ref(db, 'insuranceStatus/p4'), status) : deleteDoc(ref(db, 'insuranceStatus/p4'))));
    await no('fresh', signup('fresh'));
  }
  for (const bad of [{ phone: '' }, { emergency: { name: '', phone: '0900000001', relation: '' } }, { emergency: { name: '虛構親友', phone: '', relation: '' } }]) {
    await k.reset();
    await k.put({ 'peoplePrivate/p4': { ...kit.privOf('p4'), ...bad } });
    await no('fresh', tweak(signup('fresh'), { contacts: bad }));
  }
  await k.reset();
  for (const col of ['signatures', 'signatureImages', 'contacts']) await no('fresh', tweak(signup('fresh'), { [col]: null }));
  await ok('fresh', signup('fresh'));
});

test('報名：簽名的日期、人、案件、帳號、時間都要對得上', async () => {
  for (const x of [{ dates: DATES.slice(0, 2) }, { personId: 'p5' }, { caseId: 'c2' }, { by: mail('other') }, { at: Timestamp.fromMillis(1) }, { onBehalf: true }, { consentText: '' }, { consentVersion: '1' }, { idNo: kit.ID1 }]) await no('fresh', tweak(signup('fresh'), { signatures: x }));
  for (const x of [{ caseId: 'c2' }, { image: '' }, { image: `data:image/png;base64,${'A'.repeat(400 * 1024)}` }, { image: 'javascript:alert(1)' }, { by: 'x' }]) await no('fresh', tweak(signup('fresh'), { signatureImages: x }));
});

test('報名：自己不能填已核准、出勤、別人的姓名；日期要在召集期間內', async () => {
  for (const x of [{ status: 'approved' }, { approvedDates: DATES }, { actual: { [DATES[0]]: 'field' } }, { name: '別人' }, { kind: 'added' }, { personId: 'p5' }, { by: mail('other') }, { at: Timestamp.fromMillis(1) }, { signSeq: 2 }, { group: 'drone' }, { group: 'cook' }, { phone: '0900000000' }]) await no('fresh', tweak(signup('fresh'), { signups: x }));
  for (const dates of [[], [day(1), DATES[0]], [DATES[2], day(9)], [DATES[0], DATES[0]], ['明天'], [DATES[1], DATES[0]]]) await no('fresh', signup('fresh', { dates }));
});

test('改日期：增加要重新簽，減少不用；取消後不能沿用舊簽名', async () => {
  const two = DATES.slice(0, 2);
  await ok('fresh', signup('fresh', { dates: two }));
  const edit = (x) => ['update', S('p4'), { updatedAt: now(), by: mail('fresh'), ...x }];
  await no('fresh', [edit({ dates: DATES })]);
  await no('fresh', [edit({ dates: DATES, signedDates: DATES })]);
  await no('fresh', [edit({ dates: DATES, signedDates: DATES, signSeq: 2 })]);
  await no('fresh', [edit({ dates: DATES, signedDates: DATES, signSeq: 3 }), ...signatureOps('fresh', 'p4', { seq: 3 })]);
  await ok('fresh', [edit({ dates: [DATES[1]] })]);
  await ok('fresh', [edit({ dates: DATES, signedDates: DATES, signSeq: 2 }), ...signatureOps('fresh', 'p4', { seq: 2 })]);
  await ok('fresh', [edit({ status: 'cancelled', cancelReason: '臨時有事' })]);
  const again = { status: 'pending', approvedDates: [], cancelReason: deleteField(), at: now(), submitId: 's2' };
  await no('fresh', [edit({ ...again })]);
  await no('fresh', [edit({ ...again, signSeq: 3 })]);
  await ok('fresh', [edit({ ...again, signSeq: 3 }), ...signatureOps('fresh', 'p4', { seq: 3 })]);
});

test('簽名：重送同一份是「已存在」，不能改也不能刪；別人讀不到', async () => {
  await ok('fresh', signup('fresh'));
  for (const col of ['signatures', 'signatureImages']) {
    const path = `${col}/c1_p4_1`;
    for (const n of ['fresh', 'insurer', 'owner']) await assertSucceeds(getDoc(ref(k.as(n), path)));
    for (const n of ['admin', 'staff', 'leader', 'other', 'trainee', null]) await assertFails(getDoc(ref(k.as(n), path)));
    for (const n of ['fresh', 'admin', 'insurer', 'owner', 'leader']) {
      await assertFails(updateDoc(ref(k.as(n), path), { caseId: 'c1', extra: 1 }));
      await assertFails(deleteDoc(ref(k.as(n), path)));
    }
  }
  await assertSucceeds(getDocs(query(collection(k.as('fresh'), 'signatures'), where('personId', '==', 'p4'))));
  await assertFails(getDocs(collection(k.as('fresh'), 'signatures')));
  // 沒有報名就不能單獨塞簽名
  await no('other', signatureOps('other', 'p5'));
});

test('簽名圖檔：案件結案後管理員可以刪，同意紀錄還在；重新開案就不能刪', async () => {
  await ok('fresh', signup('fresh'));
  const image = (n) => deleteDoc(ref(k.as(n), 'signatureImages/c1_p4_1'));
  await assertFails(image('admin'));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: 1000 }));
  for (const n of ['leader', 'staff', 'fresh', 'insurer']) await assertFails(image(n));
  await assertSucceeds(image('admin'));
  await assertFails(deleteDoc(ref(k.as('admin'), 'signatures/c1_p4_1')));
});

test('signups：本人、記錄人、帶隊官、幹部看得到；別的隊員與別案的帶隊官看不到', async () => {
  await ok('fresh', signup('fresh'));
  for (const n of ['fresh', 'recorder', 'leader', 'staff', 'admin']) await assertSucceeds(getDoc(ref(k.as(n), S('p4'))));
  for (const n of ['joined', 'other', 'lapsed', 'trainee', null]) await assertFails(getDoc(ref(k.as(n), S('p4'))));
  for (const n of ['recorder', 'leader', 'staff', 'insurer']) await assertSucceeds(getDocs(collection(k.as(n), 'cases/c1/signups')));
  for (const n of ['fresh', 'joined', 'other']) await assertFails(getDocs(collection(k.as(n), 'cases/c1/signups')));
  await assertSucceeds(getDoc(ref(k.as('other'), S('p5')))); // 還沒報名時也能確認自己沒有
});

test('30 天的召集：報名、重新報名、加日期、個別加入、核准、換組都不會超過規則的運算上限', async () => {
  const long = Array.from({ length: 30 }, (_, i) => day(i + 2));
  const notice = noticeOf('leader', { startDate: long[0], endDate: long[29] });
  await k.put({ 'notices/c1': notice });
  await ok('fresh', signup('fresh', { dates: long }));
  await ok('leader', addOps('leader', 'p6', { dates: long, x: { reason: '熟悉地形' } }));
  await ok('leader', approve('leader', 'p4', { dates: long }));
  await ok('leader', tweak(approve('leader', 'p4', { dates: long, group: 'support', was: 'field', rev: 3 }), { cases: null, history: null }));
  await k.put({ [S('p4')]: signupDoc('fresh', 'p4', { dates: long.slice(1), approvedDates: long.slice(1), status: 'approved' }) });
  await ok('fresh', [['update', S('p4'), { dates: long, signedDates: long, signSeq: 2, updatedAt: now(), by: mail('fresh') }], ...signatureOps('fresh', 'p4', { seq: 2, dates: long })]);
  for (const [a, b] of [[28, 29], [13, 14], [5, 6]]) { // 順序不對，不論在哪個位置都擋下
    const bad = [...long];
    [bad[a], bad[b]] = [bad[b], bad[a]];
    await no('other', signup('other', { dates: bad }));
  }
});

test('簽名圖檔：300 KB 以內可以', async () => {
  await ok('fresh', tweak(signup('fresh'), { signatureImages: { image: `data:image/png;base64,${'A'.repeat(300 * 1024 - 22)}` } }));
});

test('已核准的日期，本人不能自己拿掉；要取消整個報名或請帶隊官移除', async () => {
  await k.put(approvedDocs('p4'));
  await no('fresh', [['update', S('p4'), { dates: DATES.slice(0, 1), updatedAt: now(), by: mail('fresh') }]]);
});

test('名單與聯絡資料：報名還有效時，帶隊官和本人都不能單獨刪掉', async () => {
  await k.put(approvedDocs('p4'));
  for (const n of ['leader', 'fresh']) for (const col of ['team', 'contacts']) await no(n, [['delete', `cases/c1/${col}/p4`]]);
  await k.seed((db) => updateDoc(ref(db, S('p4')), { status: 'removed' }));
  for (const col of ['team', 'contacts']) await no('other', [['delete', `cases/c1/${col}/p4`]]);
  await ok('leader', [['delete', 'cases/c1/team/p4']]);
  // 聯絡資料跟著案件留著，只有管理員刪案件時才清
  for (const n of ['fresh', 'leader', 'staff']) await no(n, [['delete', 'cases/c1/contacts/p4']]);
  await ok('admin', [['delete', 'cases/c1/contacts/p4']]);
});

test('聯絡資料一個案件一份：寫的是已取消的那一梯時，另一梯還在等審核或已核准，本人和帶隊官都刪不掉', async () => {
  for (const status of ['pending', 'approved']) for (const [here, other] of [['p4', 'p4.2'], ['p4.2', 'p4']]) {
    const tripOf = (id) => (id === 'p4' ? {} : { trip: 'c1.2' });
    await k.reset();
    await k.put({ [S(here)]: signupDoc('fresh', 'p4', { status: 'cancelled' }), [S(other)]: signupDoc('fresh', 'p4', { status, approvedDates: status === 'approved' ? DATES : [] }), 'cases/c1/contacts/p4': { ...contactDoc('p4'), ...tripOf(here) } });
    for (const n of ['fresh', 'leader']) await no(n, [['delete', 'cases/c1/contacts/p4']]);
  }
});

// ---------- 聯絡資料 ----------
test('contacts：只能照抄自己目前的資料；帶隊官、保險承辦人、幹部看得到，其他人看不到', async () => {
  for (const x of [{ phone: '0900000006' }, { expiry: day(9999) }, { validFrom: '2020-01-01' }, { note: 'x' }]) await no('fresh', tweak(signup('fresh'), { contacts: x }));
  await no('fresh', [['set', 'cases/c1/contacts/p4', contactDoc('p4')]]); // 沒報名
  await k.put({ 'peoplePrivate/p4': { ...kit.privOf('p4'), validFrom: '2027-01-01' } });
  await no('fresh', signup('fresh')); // 漏抄恢復資格的日期
  await ok('fresh', tweak(signup('fresh'), { contacts: { validFrom: '2027-01-01' } }));
  for (const n of ['leader', 'staff', 'insurer', 'owner']) await assertSucceeds(getDoc(ref(k.as(n), 'cases/c1/contacts/p4')));
  for (const n of ['recorder', 'joined', 'other', 'lapsed', null]) await assertFails(getDoc(ref(k.as(n), 'cases/c1/contacts/p4')));
  await no('leader', [['set', 'cases/c1/contacts/p4', { ...contactDoc('p4'), validFrom: '2020-01-01' }]]);
});

test('contacts：改自己的電話時，同一批更新報名中的聯絡資料；幹部可以替個別加入的人補上', async () => {
  await ok('fresh', signup('fresh'));
  const phone = '0900000007';
  await no('fresh', [['update', 'cases/c1/contacts/p4', { phone }]]);
  await ok('fresh', [['update', 'peoplePrivate/p4', { phone }], ['update', 'cases/c1/contacts/p4', { phone }]]);
  await ok('leader', addOps('leader', 'p5'));
  await no('leader', [['set', 'cases/c1/contacts/p5', contactDoc('p5')]]);
  await no('staff', [['set', 'cases/c1/contacts/p5', { ...contactDoc('p5'), phone }]]);
  await ok('staff', [['set', 'cases/c1/contacts/p5', contactDoc('p5')]]);
});

// ---------- 個別加入 ----------
test('個別加入：帶隊官可以，過期的人也不用寫原因；一定要有保險資料、電話與當面簽名', async () => {
  await ok('leader', addOps('leader', 'p5'));
  for (const n of ['recorder', 'joined', 'fresh', 'other']) await no(n, addOps(n, 'p6', { x: { reason: '熟悉地形' } }));
  await no('leader', tweak(addOps('leader', 'p6', { x: { reason: '熟悉地形' } }), { signatures: null }));
  await no('leader', tweak(addOps('leader', 'p6', { x: { reason: '熟悉地形' } }), { signatures: { onBehalf: false } }));
  await no('leader', addOps('leader', 'p6', { x: { reason: 'x'.repeat(201) } }));
  await ok('leader', addOps('leader', 'p6'));
  await k.put({ 'insuranceStatus/p4': { filled: false, at: Timestamp.now() } });
  await no('leader', addOps('leader', 'p4'));
  await k.put({ 'insuranceStatus/p4': { filled: true, at: Timestamp.now() }, 'peoplePrivate/p4': { ...kit.privOf('p4'), phone: '' } });
  await no('leader', addOps('leader', 'p4'));
  await no('leader', tweak(addOps('leader', 'p3'), { signups: { status: 'approved', approvedDates: DATES } })); // 加入後要另外核准
});

const guest = (who, x = {}) => [
  ...addOps(who, 'guest-1', { x: { reason: '家屬指定的嚮導', name: '虛構嚮導' } }),
  ['set', 'cases/c1/contacts/guest-1', contactOf()],
  ...insuranceOps(who, 'guest-1', { x: { caseId: 'c1', ...x } }),
];
test('非搜救員：帶隊官一次寫好報名、聯絡、保險與簽名；缺一項、沒有原因都不行；核准後不會有案件權限', async () => {
  for (const col of ['contacts', 'insurance', 'insuranceStatus', 'signatures']) await no('leader', tweak(guest('leader'), { [col]: null }));
  await no('leader', tweak(guest('leader'), { signups: { reason: '' } }));
  await no('leader', tweak(guest('leader'), { signups: { kind: 'added' } }));
  await no('leader', tweak(guest('leader'), { contacts: { phone: '' } }));
  await no('fresh', guest('fresh'));
  await ok('leader', guest('leader'));
  const ops = tweak(approve('leader', 'guest-1'), { team: { name: '虛構嚮導' }, served: { name: '虛構嚮導' } });
  await no('leader', ops); // 不能放進案件的權限名單
  await ok('leader', tweak(ops, { cases: null, history: null }));
});

// ---------- 核准 ----------
test('核准：報名、名單、案件權限、人數、修改歷史、通知同一批寫入，沒有超過讀取次數上限', async () => {
  await ok('fresh', signup('fresh'));
  await assertFails(getDoc(ref(k.as('fresh'), 'cases/c1'))); // 只報名還看不到案情
  await assertFails(getDoc(ref(k.as('fresh'), 'cases/c1/team/p3')));
  await assertFails(getDocs(collection(k.as('fresh'), 'cases/c1/team')));
  await ok('leader', approve('leader', 'p4'));
  await assertSucceeds(getDoc(ref(k.as('fresh'), 'cases/c1')));
  await assertSucceeds(getDocs(collection(k.as('fresh'), 'cases/c1/team')));
  assert.equal((await k.read('notices/c1')).approved.field, 1);
});

test('核准：少寫任何一項、人數或名單對不上，整批都不寫', async () => {
  await ok('fresh', signup('fresh'));
  for (const x of [{ team: null }, { cases: null, history: null }, { history: null }, { notices: null }]) await no('leader', tweak(approve('leader', 'p4'), x));
  await no('leader', tweak(approve('leader', 'p4'), { team: { trips: { c1: { group: 'support', dates: DATES } } } }));
  await no('leader', tweak(approve('leader', 'p4'), { team: { name: '別人' } }));
  await no('leader', tweak(approve('leader', 'p4'), { team: { trips: { c1: { group: 'field', dates: DATES.slice(0, 1) } } } }));
  await no('leader', tweak(approve('leader', 'p4'), { team: { trips: { c1: { group: 'field', dates: DATES }, 'c1.2': { group: 'field', dates: DATES } } } })); // 不能順便加別梯
  await no('leader', tweak(approve('leader', 'p4'), { team: { trips: { xx: { group: 'field', dates: DATES } }, last: 'xx' } }));
  await no('leader', tweak(approve('leader', 'p4'), { team: { phone: '0900000000' } }));
  await no('leader', tweak(approve('leader', 'p4'), { notices: { 'approved.field': increment(2) } }));
  await no('leader', tweak(approve('leader', 'p4'), { signups: { approvedDates: [day(9)] }, team: { trips: { c1: { group: 'field', dates: [day(9)] } } } }));
  await no('leader', tweak(approve('leader', 'p4'), { signups: { approvedDates: [] }, team: { trips: { c1: { group: 'field', dates: [] } } } }));
  await no('leader', tweak(approve('leader', 'p4'), { served: { actual: { [DATES[0]]: 'field' } } }));
  await no('leader', tweak(approve('leader', 'p4'), { served: { name: '別人' } }));
  await no('leader', tweak(approve('leader', 'p4'), { signups: { signedDates: [day(9)] } }));
  assert.equal((await k.read(S('p4'))).status, 'pending');
});

test('核准：只有這個案件的帶隊官和幹部；沒有報名的人不能核准', async () => {
  await ok('fresh', signup('fresh'));
  for (const n of ['fresh', 'recorder', 'joined', 'other', 'insurer', 'trainee']) await no(n, approve(n, 'p4'));
  await no('leader', approve('leader', 'p5'));
  await ok('staff', approve('staff', 'p4'));
});

test('核准：帶隊官可以核准自己；兩位帶隊官同時核准，人數不會少算', async () => {
  await ok('leader', signup('leader'));
  await ok('fresh', signup('fresh'));
  await ok('other', signup('other'));
  await ok('leader', tweak(approve('leader', 'p1'), { cases: null, history: null })); // 本來就在案件裡，不用再改名單
  // 用同一個版本號核准的第二個人會被擋，重新讀取後再送就會成功（App 用交易自動重試）
  await ok('leader', approve('leader', 'p4', { rev: 3, people: ACL.aclPeople }));
  await no('staff', approve('staff', 'p5', { rev: 3, people: [...ACL.aclPeople, 'p4'] }));
  await ok('staff', approve('staff', 'p5', { rev: 4, people: [...ACL.aclPeople, 'p4'] }));
  assert.equal((await k.read('notices/c1')).approved.field, 3); // 名額 2，超額由畫面提醒，不擋
});

test('核准後：自己增加日期仍是已核准，新日期等審核；自己不能改核准日期或換組', async () => {
  await k.put(approvedDocs('p4', { dates: DATES.slice(0, 2) }));
  const edit = (x) => ['update', S('p4'), { updatedAt: now(), by: mail('fresh'), ...x }];
  await ok('fresh', [edit({ dates: DATES, signedDates: DATES, signSeq: 2 }), ...signatureOps('fresh', 'p4', { seq: 2 })]);
  assert.deepEqual([(await k.read(S('p4'))).status, (await k.read(S('p4'))).approvedDates], ['approved', DATES.slice(0, 2)]);
  await no('fresh', [edit({ approvedDates: DATES })]);
  await no('fresh', [edit({ group: 'support' })]);
  await no('fresh', [edit({ status: 'pending' })]);
  await ok('leader', approve('leader', 'p4', { dates: DATES, rev: 3, was: 'field', sign: 2 }));
  // 拒絕新日期：把報名日期縮回原本的，已核准的不受影響
  await k.put(approvedDocs('p4', { dates: DATES.slice(0, 2) }));
  await k.seed((db) => updateDoc(ref(db, S('p4')), { dates: DATES, signedDates: DATES }));
  await no('leader', [['update', S('p4'), { dates: DATES.slice(0, 1), updatedAt: now(), by: mail('leader') }]]);
  await ok('leader', [['update', S('p4'), { dates: DATES.slice(0, 2), updatedAt: now(), by: mail('leader') }]]);
});

test('核准人數：不能單獨亂改，也不能在核准時順便改別組或少加；一批只能核准一個人', async () => {
  await k.put(approvedDocs('p4'));
  await k.put({ [S('p5')]: signupDoc('other', 'p5') });
  const up = (x) => [['update', 'notices/c1', { rev: 3, updatedAt: now(), by: mail('leader'), ...x }]];
  for (const n of [0, 99]) for (const x of [{}, { last: 'p4' }]) await no('leader', up({ 'approved.field': n, ...x }));
  const people = [...ACL.aclPeople, 'p4'];
  await no('leader', tweak(approve('leader', 'p5', { rev: 3, people }), { notices: { 'approved.support': 9 } }));
  await no('leader', tweak(approve('leader', 'p5', { rev: 3, people }), { notices: { last: 'p4' } }));
  await k.put({ [S('p3')]: signupDoc('joined', 'p3') });
  await no('leader', [...approve('leader', 'p5', { rev: 3, people }), ...approve('leader', 'p3', { rev: 3, people }).filter(([, p]) => /signups|team/.test(p))]);
  await ok('leader', approve('leader', 'p5', { rev: 3, people }));
});

test('保險資料刪掉後不能核准；結案後不能再報名；過期的帶隊官不能把自己加入；不存在的日期不能報名', async () => {
  await ok('fresh', signup('fresh'));
  await k.seed((db) => deleteDoc(ref(db, 'insuranceStatus/p4')));
  await no('leader', approve('leader', 'p4'));
  await k.seed((db) => updateDoc(ref(db, `members/${mail('leader')}`), { validUntil: Timestamp.fromMillis(1) }));
  await no('leader', addOps('leader', 'p1', { x: { reason: '自己加自己' } }));
  await ok('leader', addOps('leader', 'p5'));
  await k.put({ 'notices/c1': noticeOf('leader', { startDate: '2027-02-20', endDate: '2027-03-05', meetAt: '2027-02-20T08:00' }) });
  await no('joined', signup('joined', { dates: ['2027-02-30'] }));
  await ok('joined', signup('joined', { dates: ['2027-02-28'] }));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: 1000 }));
  await no('recorder', signup('recorder', { dates: ['2027-02-28'] }));
});

test('換組：兩組的人數一起改', async () => {
  await k.put(approvedDocs('p4'));
  const move = approve('leader', 'p4', { group: 'support', was: 'field', rev: 3 });
  await no('leader', tweak(move, { notices: { 'approved.field': increment(0) } }));
  await ok('leader', move);
  assert.deepEqual((await k.read('notices/c1')).approved, { field: 0, support: 1, drone: 0 });
});

// ---------- 取消與移除 ----------
test('本人取消：移出名單與案件、人數減一、附修改歷史；取消後馬上看不到案情', async () => {
  await k.put(approvedDocs('p4'));
  await assertSucceeds(getDoc(ref(k.as('fresh'), 'cases/c1')));
  await ok('fresh', leave('fresh', 'p4'));
  await assertFails(getDoc(ref(k.as('fresh'), 'cases/c1')));
  await assertFails(getDoc(ref(k.as('fresh'), 'cases/c1/team/p3')));
  assert.equal((await k.read('notices/c1')).approved.field, 0);
});

test('本人取消：少做一項、順便改別的都不行', async () => {
  await k.put(approvedDocs('p4'));
  for (const x of [{ team: null }, { cases: null, history: null }, { history: null }, { notices: null }, { signups: null }]) await no('fresh', tweak(leave('fresh', 'p4'), x));
  await no('fresh', tweak(leave('fresh', 'p4'), { cases: { aclPeople: ['p1', 'p2'] } })); // 移除別人
  await no('fresh', tweak(leave('fresh', 'p4'), { cases: { aclPeople: [] } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { cases: { aclNames: {} } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { cases: { aclLeaders: ['p4'], aclPeople: [...ACL.aclPeople, 'p4'] } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { cases: { report: '改案情' } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { notices: { 'approved.field': increment(-2) } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { notices: { 'approved.support': increment(-1) } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { notices: { title: '改案名' } }));
  await no('fresh', tweak(leave('fresh', 'p4'), { signups: { cancelReason: '' } }));
  await no('other', leave('other', 'p4'));
  // 沒有取消報名，不能只動召集或案件名單
  await no('fresh', leave('fresh', 'p4').filter(([, p]) => p === 'notices/c1'));
  await no('fresh', leave('fresh', 'p4').filter(([, p]) => /^cases\/c1(\/history.*)?$/.test(p)));
  await no('fresh', [['delete', 'cases/c1/team/p4']]);
});

test('本人取消：第一個核准日的前一天可以，當天起不行；還沒核准隨時可以', async () => {
  const at = (n) => approvedDocs('p4', { dates: [day(n), day(n + 1)] });
  await k.put(at(1));
  await ok('fresh', leave('fresh', 'p4'));
  for (const n of [0, -1]) {
    await k.reset();
    await k.put(at(n));
    await no('fresh', leave('fresh', 'p4'));
    await ok('leader', leave('leader', 'p4', { status: 'removed' })); // 帶隊官仍可以移除
  }
  await k.reset();
  await ok('fresh', signup('fresh'));
  await no('other', [['update', S('p4'), { status: 'cancelled', cancelReason: '別人', updatedAt: now(), by: mail('other') }]]);
  await ok('fresh', [['update', S('p4'), { status: 'cancelled', cancelReason: '臨時有事', updatedAt: now(), by: mail('fresh') }]]);
});

test('帶隊官取消自己的報名後仍是帶隊官', async () => {
  await k.put(approvedDocs('p1', { people: ACL.aclPeople }));
  await ok('leader', tweak(leave('leader', 'p1'), { cases: null, history: null }));
  await assertSucceeds(getDoc(ref(k.as('leader'), 'cases/c1')));
});

test('移除：要填原因，而且一定要一起收回案件權限；已有出勤的人可以保留', async () => {
  await k.put(approvedDocs('p4'));
  const out = leave('leader', 'p4', { status: 'removed' });
  await no('leader', tweak(out, { signups: { cancelReason: '' } }));
  await no('leader', tweak(out, { cases: null, history: null }));
  await no('leader', tweak(out, { notices: null }));
  await no('recorder', leave('recorder', 'p4', { status: 'removed' }));
  await no('fresh', leave('fresh', 'p4', { status: 'removed' }));
  await ok('leader', out);
  await k.reset();
  await k.put(approvedDocs('p4', { actual: { [DATES[0]]: 'field' } }));
  await ok('leader', tweak(leave('leader', 'p4', { status: 'removed' }), { cases: null, history: null, team: null }));
});

test('team：只有核准的寫入能新增；參與的人看得到，其他人看不到', async () => {
  await no('leader', [['set', 'cases/c1/team/p5', kit.teamDoc('p5')]]);
  await k.put(approvedDocs('p4'));
  for (const n of ['fresh', 'joined', 'recorder', 'leader', 'staff']) await assertSucceeds(getDocs(collection(k.as(n), 'cases/c1/team')));
  for (const n of ['other', 'lapsed', 'trainee', null]) await assertFails(getDocs(collection(k.as(n), 'cases/c1/team')));
});

test('結案後：報名與名單仍讀得到；帶隊官不能再加人進案件', async () => {
  await k.put(approvedDocs('p4'));
  await k.put({ [S('p5')]: signupDoc('other', 'p5') });
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: Date.now() }));
  await assertSucceeds(getDocs(collection(k.as('leader'), 'cases/c1/signups')));
  await no('leader', approve('leader', 'p5', { rev: 3, people: [...ACL.aclPeople, 'p4'] }));
  await ok('staff', approve('staff', 'p5', { rev: 3, people: [...ACL.aclPeople, 'p4'] }));
});

test('刪除案件時，管理員可以清掉報名、名單、聯絡資料、單價與補貼；其他人不行', async () => {
  await k.put({ ...approvedDocs('p4'), 'cases/c1/allowances/p4': { days: 1, amount: 700 } });
  const all = ['signups/p4', 'team/p4', 'served/p4', 'contacts/p4', 'allowances/p4', 'finance/rate'];
  for (const n of ['staff', 'fresh', 'joined']) await no(n, all.map((p) => ['delete', `cases/c1/${p}`]));
  // 案件還在就不能刪報名：人數會對不上，那個人也不能再報名
  await no('admin', all.map((p) => ['delete', `cases/c1/${p}`]));
  await no('admin', [['delete', 'cases/c1/signups/p4']]);
  await ok('admin', [...all.map((p) => ['delete', `cases/c1/${p}`]), ['delete', 'cases/c1'], ['delete', 'notices/c1']]);
  await k.put({ 'cases/c1/signups/p5': signupDoc('other', 'p5') });
  await ok('admin', [['delete', 'cases/c1/signups/p5']]); // 案件先刪了，沒清完的可以再清
});

test('notices：last 只能是報名的人的編號，改內容時不能動', async () => {
  const edit = (n, x) => [['update', 'notices/c1', { rev: 2, updatedAt: now(), by: mail(n), ...x }]];
  await k.put({ [S('p4')]: signupDoc('fresh', 'p4') });
  for (const last of [{ name: '虛構' }, '失蹤者的描述', 'p5', 'x'.repeat(200), 5]) {
    await no('leader', edit('leader', { last }));
    await no('leader', edit('leader', { last, area: '別的山區' }));
  }
  await no('leader', edit('leader', { last: 'p4', area: '別的山區' }));
  await no('leader', [['set', 'notices/c3', noticeOf('leader', { last: 'p4' })]]);
  await no('staff', [['set', 'notices/c3', noticeOf('staff', { last: 'p4' })]]);
  await no('staff', [['set', 'notices/c3', noticeOf('staff')]]); // 沒有這個案件
  await k.put({ 'cases/c3': { id: 'c3', ...ACL } });
  await ok('staff', [['set', 'notices/c3', noticeOf('staff')]]);
  await ok('leader', edit('leader', { last: 'p4' }));
  await ok('leader', edit('leader', { area: '別的山區', rev: 3 })); // 原本就有的 last 留著
});

test('notices：保險承辦人看得到已發送的召集，包括演練、自己已過期時；草稿看不到', async () => {
  const sent = (n) => query(collection(k.as(n), 'notices'), where('status', 'in', ['open', 'cancelled', 'ended']));
  await k.seed((db) => updateDoc(ref(db, `members/${mail('insurer')}`), { validUntil: Timestamp.fromMillis(1) }));
  await k.put({ 'notices/c1': noticeOf('staff', { drill: true, audience: ['p4'] }) });
  await assertSucceeds(getDocs(sent('insurer')));
  await assertFails(getDocs(sent('other')));
  await assertFails(getDocs(sent('lapsed')));
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }) });
  await assertFails(getDoc(ref(k.as('insurer'), 'notices/c1')));
  await no('insurer', [['update', 'notices/c2', { rev: 2, area: 'x', updatedAt: now(), by: mail('insurer') }]]);
});

test('結案後加人：只有幹部能補加與核准還沒審核的，帶隊官不行；核准過的仍可以換組', async () => {
  const GUEST = [...addOps('leader', 'guest-1', { x: { reason: '志工' } }), ['set', 'cases/c1/contacts/guest-1', contactOf()], ...insuranceOps('leader', 'guest-1', { x: { caseId: 'c1' } })];
  const nod = (n, rev) => approve(n, 'guest-1', { rev }).filter(([, p]) => p !== 'cases/c1' && !p.includes('/history/'));
  await k.put({ [S('guest-2')]: signupDoc('leader', 'guest-2', { kind: 'guest', reason: '志工' }), 'insuranceStatus/guest-2': { filled: true, at: now() } });
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: 1000 }));
  await no('leader', GUEST);
  for (const pid of ['p3', 'p4']) await no('leader', addOps('leader', pid));
  const two = (n) => approve(n, 'guest-2').filter(([, p]) => p !== 'cases/c1' && !p.includes('/history/'));
  await no('leader', two('leader'));
  await ok('staff', addOps('staff', 'p5'));
  await ok('staff', two('staff'));
  await ok('leader', approve('leader', 'guest-2', { rev: 3, was: 'field', group: 'support' }).filter(([, p]) => p !== 'cases/c1' && !p.includes('/history/')));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: deleteField() }));
  await ok('leader', GUEST);
  await ok('leader', nod('leader', 4));
});

test('contacts：報名後本人不能把電話或緊急聯絡人清空', async () => {
  await ok('fresh', signup('fresh'));
  const full = contactOf();
  for (const x of [{ phone: '' }, { emergency: { ...full.emergency, name: '' } }, { emergency: { ...full.emergency, phone: '' } }]) await no('fresh', [['update', 'peoplePrivate/p4', x], ['update', 'cases/c1/contacts/p4', x]]);
});

test('本人取消：之前已有出勤的人保留檢視權；沒有出勤的一定要收回', async () => {
  const stay = () => tweak(leave('fresh', 'p4'), { cases: null, history: null });
  await k.put(approvedDocs('p4'));
  await no('fresh', stay());
  await k.reset();
  await k.put(approvedDocs('p4', { actual: { [day(-5)]: 'field' } }));
  await ok('fresh', stay());
  await assertSucceeds(getDoc(ref(k.as('fresh'), 'cases/c1')));
});

test('報名：把兩天接成一個字串、不存在的日期都不收', async () => {
  for (const dates of [[`${DATES[0]},2099-01-01`], [DATES[0], `${DATES[1]},2099-01-01`]]) await no('fresh', signup('fresh', { dates }));
  await k.put({ 'notices/c1': noticeOf('leader', { startDate: '2027-02-20', endDate: '2027-03-05', meetAt: '2027-02-20T08:00' }) });
  for (const mid of ['2027-02-29', '2027-02-30']) await no('fresh', signup('fresh', { dates: ['2027-02-28', mid, '2027-03-01'] }));
  await ok('fresh', signup('fresh', { dates: ['2027-02-28', '2027-03-01'] }));
  await k.put({ 'notices/c1': noticeOf('leader', { startDate: '2028-02-20', endDate: '2028-03-05', meetAt: '2028-02-20T08:00' }) });
  await ok('other', signup('other', { dates: ['2028-02-28', '2028-02-29', '2028-03-01'] }));
});

// ---------- 結案 ----------
test('結案：同一批可以一起結束召集；召集的 rev 對不上就整批不寫', async () => {
  const close = (rev) => [
    ['update', 'cases/c1', { closedAtMs: Date.now(), lastRev: 'close1' }],
    ['set', 'cases/c1/history/close1', { by: mail('leader'), byName: '', at: now(), kind: 'close', changes: [{ path: ['closedAtMs'], before: null, after: 1 }], routes: [] }],
    ['update', 'notices/c1', { status: 'ended', rev, updatedAt: now(), by: mail('leader') }],
  ];
  await no('leader', close(3));
  await ok('leader', close(2));
  assert.equal((await k.read('notices/c1')).status, 'ended');
});

test('封存：結案滿 30 天，非搜救員的聯絡與保險資料只有管理員讀得到；隊員的不受影響；重新開案就恢復', async () => {
  await ok('leader', guest('leader'));
  await ok('fresh', signup('fresh'));
  const G = ['cases/c1/contacts/guest-1', 'insurance/guest-1', 'insuranceMine/guest-1'];
  const read = (who, path) => getDoc(ref(k.as(who), path));
  const list = (who) => getDocs(collection(k.as(who), 'cases/c1/contacts'));
  const closed = async (days) => k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: days === null ? null : Date.now() - days * 86400000 }));
  for (const days of [null, 29, null]) {
    await closed(days);
    for (const p of G) await assertSucceeds(read('insurer', p));
    for (const who of ['leader', 'staff']) await assertSucceeds(read(who, G[0]));
    await assertSucceeds(list('leader'));
    await closed(31);
    for (const p of G) {
      await assertFails(read('insurer', p));
      await assertSucceeds(read('owner', p));
    }
    for (const who of ['leader', 'staff']) {
      await assertFails(read(who, G[0]));
      await assertFails(list(who));
      await assertSucceeds(read(who, 'cases/c1/contacts/p4'));
    }
    await assertSucceeds(list('owner'));
    await assertSucceeds(read('insurer', 'insurance/p4'));
  }
  await k.seed((db) => deleteDoc(ref(db, 'cases/c1')));
  await assertFails(read('insurer', 'insurance/guest-1'));
  await assertSucceeds(read('owner', 'insurance/guest-1'));
});

test('封存：保險承辦人不能把非搜救員換到別的案件，封存後也不能改、不能刪；管理員可以', async () => {
  await ok('leader', guest('leader'));
  await k.seed(async (db) => {
    await setDoc(ref(db, 'cases/c2'), { aclLeaders: ['p1'], aclPeople: ['p1'] });
  });
  const full = (who, caseId) => insuranceOps(who, 'guest-1', { x: { caseId } });
  const part = (who, caseId) => [['update', 'insurance/guest-1', { caseId, updatedAt: now(), by: mail(who) }], ['set', 'insuranceStatus/guest-1', { filled: false, at: now() }]];
  const wipe = ['insurance', 'insuranceMine', 'insuranceStatus'].map((c) => ['delete', `${c}/guest-1`]);
  await no('insurer', full('insurer', 'c2'));
  await no('insurer', part('insurer', 'c2'));
  await ok('insurer', full('insurer', 'c1')); // 沒封存時可以更正
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: Date.now() - 31 * 86400000 }));
  for (const c of ['c1', 'c2']) for (const f of [full, part]) await no('insurer', f('insurer', c));
  await no('insurer', wipe);
  await ok('owner', wipe);
});

test('已結案不能發送召集；結束報名後改集合地點仍可通知', async () => {
  const up = (x) => [['update', 'notices/c1', { updatedAt: now(), by: mail('leader'), ...x }]];
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }) });
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: Date.now() }));
  await no('leader', up({ status: 'open', rev: 2 }));
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: null }));
  await ok('leader', up({ status: 'open', rev: 2 }));
  await ok('leader', up({ status: 'ended', rev: 3 }));
  const job = (type, id) => ['set', `pushJobs/${id}`, { type, caseId: 'c1', status: 'pending', at: now(), by: mail('leader') }];
  await no('leader', [...up({ meetPlace: '新地點', rev: 4 }), job('call', 'call~c1')]);
  await ok('leader', [...up({ meetPlace: '新地點', rev: 4 }), job('change', 'change~c1~4')]);
});

test('要全程參加：本人報名、改報名要包含每一天；沒有勾的照舊；欄位只收是非', async () => {
  await k.put({ 'notices/c1': noticeOf('leader', { whole: true }) });
  await no('fresh', signup('fresh', { dates: DATES.slice(0, 2) }));
  await no('fresh', signup('fresh', { dates: DATES.slice(1) }));
  await ok('fresh', signup('fresh'));
  await no('fresh', [['update', S('p4'), { dates: DATES.slice(0, 1), updatedAt: now(), by: mail('fresh') }]]);
  await ok('fresh', [['update', S('p4'), { group: 'support', updatedAt: now(), by: mail('fresh') }]]);
  await no('leader', [['update', 'notices/c1', { whole: 'yes', rev: 2, updatedAt: now(), by: mail('leader') }]]);
  await ok('leader', [['update', 'notices/c1', { whole: false, rev: 2, updatedAt: now(), by: mail('leader') }]]);
  await ok('fresh', [['update', S('p4'), { dates: DATES.slice(0, 1), updatedAt: now(), by: mail('fresh') }]]);
});

test('notices：每一欄都填滿也不會超過規則的運算上限', async () => {
  const group = { need: 999, note: '說'.repeat(200) };
  const full = {
    title: '案'.repeat(60), area: '區'.repeat(60), meetPlace: '地'.repeat(100), mapUrl: `https://www.google.com.tw/maps/${'a'.repeat(460)}`, whole: true, batch: '梯'.repeat(20), info: '說'.repeat(300),
    groups: { field: group, support: group, drone: group }, leaderNames: Array.from({ length: 20 }, (_, i) => `虛構${i}`), capDays: 30,
  };
  const drill = { drill: true, audience: Array.from({ length: 200 }, (_, i) => `p${i}`) };
  for (const [who, x] of [['leader', {}], ['staff', drill], ['admin', drill]]) {
    await k.put({ 'notices/c1': noticeOf(who, { status: 'draft', ...x }) });
    const up = (rev, y) => [['update', 'notices/c1', { ...full, ...x, rev, updatedAt: now(), by: mail(who), ...y }]];
    for (const y of [{ batch: '梯'.repeat(21) }, { info: '說'.repeat(301) }, { info: 5 }]) await no(who, up(2, y));
    await ok(who, up(2, {}));
    await ok(who, up(3, { status: 'open' }));
    await ok(who, up(4, { area: '另一區' }));
    await ok(who, up(5, { status: 'cancelled', cancelReason: '原'.repeat(200) }));
    // 一次做最多事：一般草稿改成演練並發送、直接新增並發送
    await k.put({ 'notices/c1': noticeOf(who, { status: 'draft' }) });
    await ok(who, up(2, { status: 'open' }));
    for (const c of ['c4', 'c5', 'c6']) await k.put({ [`cases/${c}`]: { id: c, ...ACL } });
    await ok(who, [['set', `notices/${who === 'leader' ? 'c4' : who === 'staff' ? 'c5' : 'c6'}`, noticeOf(who, { ...full, ...x })]]);
  }
});

// 後勤：不附簽名，簽過的日期是空的
const bare = (ops) => tweak(ops, { signatures: null, signatureImages: null, signups: { signedDates: [], group: 'support' } });
test('後勤：沒有保險資料和簽名也能報名、加入、核准；其他組照舊要有', async () => {
  const none = Object.fromEntries(['p4', 'p5', 'p6'].map((p) => [`insuranceStatus/${p}`, { filled: false, at: Timestamp.now() }]));
  await k.put(none);
  await no('fresh', tweak(bare(signup('fresh')), { signups: { signedDates: [], group: 'field' } }));
  await no('fresh', tweak(bare(signup('fresh')), { signups: { signedDates: DATES, group: 'support' } })); // 不能假裝簽過
  for (const dates of [[], [DATES[0], DATES[0]], [`${DATES[0]},${DATES[1]}`], [DATES[0], '2030-02-30', DATES[1]], [DATES[0], day(9)]]) await no('fresh', tweak(bare(signup('fresh')), { signups: { signedDates: [], group: 'support', dates } }));
  await no('fresh', tweak(bare(signup('fresh')), { contacts: null }));
  await ok('fresh', bare(signup('fresh')));
  await no('other', bare(addOps('other', 'p6')));
  await ok('leader', bare(addOps('leader', 'p6')));
  await no('leader', approve('leader', 'p4', { group: 'field' })); // 不能藉著核准換到要投保的組
  await k.put({ 'insuranceStatus/p4': { filled: true, at: Timestamp.now() } });
  await no('leader', approve('leader', 'p4', { group: 'field' })); // 有保險資料但沒簽名，也不行
  await no('leader', tweak(approve('leader', 'p4', { group: 'support', dates: [DATES[1], DATES[0]] }), {})); // 順序不對不能核准
  await ok('leader', approve('leader', 'p4', { group: 'support' }));
  await no('leader', tweak(approve('leader', 'p4', { group: 'field', was: 'support', rev: 3 }), { cases: null, history: null }));
});

test('後勤：加日期不用簽；換到現場要簽；非搜救員不用保險資料', async () => {
  await ok('fresh', tweak(bare(signup('fresh')), { signups: { signedDates: [], group: 'support', dates: DATES.slice(0, 1) } }));
  const up = (x) => ['update', S('p4'), { updatedAt: now(), by: mail('fresh'), ...x }];
  await no('fresh', [up({ dates: DATES })]); // 日期增加要換號碼
  await ok('fresh', [up({ dates: DATES, signSeq: 2 })]);
  await no('fresh', [up({ group: 'field' })]);
  await no('fresh', [up({ group: 'field', signedDates: DATES, signSeq: 3 })]);
  await ok('fresh', [up({ group: 'field', signedDates: DATES, signSeq: 3 }), ...signatureOps('fresh', 'p4', { seq: 3 })]);
  await ok('fresh', [up({ group: 'support' })]);
  await ok('fresh', [up({ group: 'field', dates: DATES.slice(0, 2) })]); // 之前簽過的還能用
  const g = tweak(bare(guest('leader')), { insurance: null, insuranceMine: null, insuranceStatus: null });
  await no('leader', tweak(g, { contacts: null }));
  await ok('leader', g);
});

test('後勤：30 天、要全程參加，也不會超過規則的運算上限', async () => {
  const long = Array.from({ length: 30 }, (_, i) => day(i + 2));
  await k.put({ 'notices/c1': noticeOf('leader', { startDate: long[0], endDate: long[29], whole: true }) });
  await ok('fresh', tweak(signup('fresh', { dates: long }), { signatures: null, signatureImages: null, signups: { signedDates: [], group: 'support' } }));
  await ok('fresh', [['update', S('p4'), { group: 'field', signedDates: long, signSeq: 2, updatedAt: now(), by: mail('fresh') }], ...signatureOps('fresh', 'p4', { seq: 2, dates: long })]);
  await ok('leader', approve('leader', 'p4', { dates: long, sign: 2 }));
  await ok('leader', tweak(addOps('leader', 'p6', { dates: long }), { signatures: null, signatureImages: null, signups: { signedDates: [], group: 'support' } }));
});

// ---------- 同一個案件分好幾梯 ----------
const T2 = 'c1.2';
const N2 = `notices/${T2}`;
const at = Timestamp.fromMillis(Date.now() - 60000);
const second = (x = {}) => ({ [N2]: kit.laterNotice('leader', T2, { updatedAt: at, ...x }) });

test('分梯：帶隊官可以開第二梯；案件編號要對，第一梯要先發送過，演練要和第一梯一樣', async () => {
  const add = (who, x = {}, id = T2) => [['set', `notices/${id}`, kit.laterNotice(who, id, x)]];
  await no('fresh', add('fresh'));
  await no('other', add('other')); // 別案的帶隊官
  await no('other', add('other', { caseId: 'c2' })); // 冒充自己的案件
  await no('leader', add('leader', { caseId: 'c2' }));
  await no('leader', [['set', N2, noticeOf('leader')]]); // 沒寫是哪個案件
  await no('leader', [['set', 'notices/c1', noticeOf('leader', { caseId: 'c1', rev: 2 })]].map(([h, p, d]) => [h, p, { ...d, caseId: 'c2' }]));
  await no('staff', add('staff', { drill: true, audience: ['p5'] }));
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft', updatedAt: at }) });
  await no('leader', add('leader'));
  await ok('leader', add('leader', { status: 'draft' })); // 草稿可以先寫，發送時才檢查
  await no('leader', [['update', N2, { status: 'open', rev: 2, updatedAt: now(), by: mail('leader') }]]);
  for (const status of ['open', 'ended', 'cancelled']) {
    await k.put({ 'notices/c1': noticeOf('leader', { status, updatedAt: at }), ...second({ status: 'draft' }) });
    await ok('leader', [['update', N2, { status: 'open', rev: 2, updatedAt: now(), by: mail('leader') }]]);
  }
  await no('leader', [['update', N2, { caseId: 'c2', rev: 3, updatedAt: now(), by: mail('leader') }]]);
  await k.seed((db) => updateDoc(ref(db, 'cases/c1'), { closedAtMs: Date.now() }));
  await no('staff', add('staff', {}, 'c1.3'));
});

test('分梯：帶隊官查得到自己案件的每一梯（含草稿）；隊員看得到已發送的', async () => {
  await k.put({ ...second({ status: 'draft' }), 'notices/c1.3': kit.laterNotice('leader', 'c1.3', { updatedAt: at }) });
  const list = (n, c = 'c1') => getDocs(query(collection(k.as(n), 'notices'), where('caseId', '==', c)));
  for (const n of ['leader', 'staff']) assert.deepEqual((await assertSucceeds(list(n))).docs.map((d) => d.id), ['c1.2', 'c1.3']);
  for (const n of ['fresh', 'other', 'recorder']) await assertFails(list(n));
  await assertFails(list('leader', 'c2'));
  await assertFails(getDoc(ref(k.as('fresh'), N2)));
  await assertSucceeds(getDoc(ref(k.as('fresh'), 'notices/c1.3')));
  await assertSucceeds(getDoc(ref(k.as('leader'), 'notices/c1.9'))); // 還沒有的那一梯，建立前要先讀
  await assertFails(getDoc(ref(k.as('fresh'), 'notices/c1.9')));
});

test('分梯：同一個人各梯分開報名、簽名、核准；人數各算各的', async () => {
  await k.put({ ...approvedDocs('p4', { group: 'support' }), ...second() });
  await no('fresh', tweak(signup('fresh', { t: T2 }), { signatures: null })); // 第一梯是後勤，這一梯到現場要簽名
  await no('fresh', signup('fresh', { t: T2 }).map(([h, p, d]) => [h, p.replace('p4.2', 'p5.2'), d])); // 編號和人不符
  await no('fresh', signup('fresh', { t: 'c1.3' })); // 沒有這一梯
  await ok('fresh', signup('fresh', { t: T2 }));
  for (const n of ['fresh', 'leader', 'recorder', 'insurer']) await assertSucceeds(getDoc(ref(k.as(n), S('p4.2'))));
  await assertFails(getDoc(ref(k.as('other'), S('p4.2'))));
  const others = { c1: { group: 'support', dates: DATES } };
  const go = (x = {}) => approve('leader', 'p4', { t: T2, others, first: false, people: [...ACL.aclPeople, 'p4'], ...x });
  await no('leader', go({ others: {} })); // 不能把第一梯洗掉
  await no('leader', go({ others: { c1: { group: 'field', dates: DATES } } })); // 也不能順便改
  await no('leader', tweak(go(), { notices: null }));
  await no('leader', go().map(([h, p, d]) => [h, p === N2 ? 'notices/c1' : p, d])); // 人數要算在同一梯
  await ok('leader', tweak(go(), { cases: null, history: null }));
  assert.deepEqual([(await k.read(N2)).approved.field, (await k.read('notices/c1')).approved], [1, { field: 0, support: 1, drone: 0 }]);
  assert.deepEqual(Object.keys((await k.read('cases/c1/team/p4')).trips), ['c1', T2]);
});

const both = (x = {}) => ({
  ...approvedDocs('p4', x), ...second({ approved: { field: 1, support: 0, drone: 0 }, rev: 2 }),
  [S('p4.2')]: signupDoc('fresh', 'p4', { approvedDates: DATES, status: 'approved' }),
  'cases/c1/team/p4': kit.teamDoc('p4', { t: T2, others: { c1: { group: 'field', dates: DATES } } }),
});
test('分梯：離開其中一梯，另一梯和案件權限不受影響；最後一梯也離開才移出案件', async () => {
  for (const [who, status] of [['fresh', 'cancelled'], ['leader', 'removed']]) {
    await k.reset();
    await k.put(both());
    const left = { c1: { group: 'field', dates: DATES } };
    await no(who, leave(who, 'p4', { status, t: T2 })); // 還有第一梯，名單不能整份刪掉
    await no(who, leave(who, 'p4', { status, t: T2, others: { [T2]: { group: 'field', dates: DATES } } })); // 拿掉的要是離開的那一梯
    await no(who, leave(who, 'p4', { status, t: T2, others: { c1: { group: 'field', dates: [DATES[0]] } } })); // 不能順便改別梯
    await no('other', leave('other', 'p4', { status, t: T2, others: left }));
    await ok(who, leave(who, 'p4', { status, t: T2, others: left }));
    await assertSucceeds(getDoc(ref(k.as('fresh'), 'cases/c1')));
    await no(who, tweak(leave(who, 'p4', { status }), { cases: null, history: null })); // 最後一梯，要一起移出案件
    await ok(who, leave(who, 'p4', { status }));
    await assertFails(getDoc(ref(k.as('fresh'), 'cases/c1')));
    assert.deepEqual([(await k.read(N2)).approved.field, (await k.read('notices/c1')).approved.field], [0, 0]);
  }
});

test('分梯：還在別梯時，不能自己單獨移出案件；聯絡資料憑任何一梯都能寫，但編號不能亂填', async () => {
  await k.put(both());
  await no('fresh', leave('fresh', 'p4').filter(([, p]) => /^cases.c1$|history/.test(p)));
  const copy = (trip) => [['set', 'cases/c1/contacts/p4', { ...contactDoc('p4'), ...(trip ? { trip } : {}) }]];
  await ok('fresh', copy());
  await ok('fresh', copy(T2));
  await no('fresh', copy('c1.9'));
  await no('fresh', copy('c2'));
  await no('fresh', [['delete', 'cases/c1/contacts/p4']]);
});

test('分梯：第二梯的每一欄都填滿、30 天、核准第三梯，都不會超過規則的運算上限', async () => {
  const group = { need: 999, note: '說'.repeat(200) };
  const full = {
    title: '案'.repeat(60), area: '區'.repeat(60), meetPlace: '地'.repeat(100), mapUrl: `https://www.google.com.tw/maps/${'a'.repeat(460)}`, whole: true, batch: '梯'.repeat(20), info: '說'.repeat(300),
    groups: { field: group, support: group, drone: group }, leaderNames: Array.from({ length: 20 }, (_, i) => `虛構${i}`), capDays: 30,
  };
  const drill = { drill: true, audience: Array.from({ length: 200 }, (_, i) => `p${i}`) };
  for (const [who, x] of [['leader', {}], ['staff', drill], ['admin', drill]]) {
    await k.reset();
    await k.put({ 'notices/c1': noticeOf(who, { ...x, updatedAt: at }) });
    await ok(who, [['set', N2, kit.laterNotice(who, T2, { ...full, ...x })]]);
    await k.put(second({ status: 'draft' }));
    await ok(who, [['update', N2, { ...full, ...x, status: 'open', rev: 2, updatedAt: now(), by: mail(who) }]]);
    await ok(who, [['update', N2, { status: 'cancelled', cancelReason: '原'.repeat(200), rev: 3, updatedAt: now(), by: mail(who) }]]);
  }
  await k.reset();
  const dates = Array.from({ length: 30 }, (_, i) => day(i + 2));
  const T3 = 'c1.3';
  await k.put({ ...both(), [`notices/${T3}`]: kit.laterNotice('leader', T3, { startDate: dates[0], endDate: dates[29], meetAt: `${dates[0]}T08:00`, whole: true, updatedAt: at }) });
  await ok('fresh', signup('fresh', { t: T3, dates }));
  const others = { c1: { group: 'field', dates: DATES }, [T2]: { group: 'field', dates: DATES } };
  await ok('leader', tweak(approve('leader', 'p4', { t: T3, dates, others, first: false }), { cases: null, history: null }));
  await ok('fresh', leave('fresh', 'p4', { t: T3, others }));
  await ok('leader', addOps('leader', 'p5', { t: T3, dates }));
  await ok('leader', approve('leader', 'p5', { t: T3, dates, rev: 4 }));
});

test('分梯：取消第二梯、改集合地點的通知用自己的編號', async () => {
  await k.put(both());
  const job = (type, id, x = {}) => ['set', `pushJobs/${id}`, { type, caseId: 'c1', trip: T2, status: 'pending', at: now(), by: mail('leader'), ...x }];
  const move = ['update', N2, { meetPlace: '虛構登山口', rev: 3, updatedAt: now(), by: mail('leader') }];
  await no('leader', [move, job('change', 'change~c1~3')]);
  await no('leader', [move, job('change', `change~${T2}~3`, { caseId: 'c2' })]);
  await no('leader', [job('call', `call~${T2}`, { trip: 'c2' })]);
  await ok('leader', [move, job('change', `change~${T2}~3`)]);
  await ok('leader', [job('call', `call~${T2}`)]);
  await ok('leader', [['update', N2, { status: 'cancelled', cancelReason: '天候', rev: 4, updatedAt: now(), by: mail('leader') }], job('cancel', `cancel~${T2}`)]);
  assert.equal((await k.read('notices/c1')).status, 'open');
});

test('分梯：第一梯的人數不能拿別梯的報名來改', async () => {
  await k.put({ ...second(), [`cases/c1/signups/p4.2`]: signupDoc('fresh', 'p4') });
  const ops = approve('leader', 'p4', { t: T2 });
  await no('leader', [...ops, ['update', 'notices/c1', { 'approved.field': increment(50), last: 'p4.2', rev: 2, updatedAt: now(), by: mail('leader') }]]);
  await ok('leader', ops);
});

test('分梯：人員編號帶梯次的名單、保險、簽名都不收；代填保險的梯次要屬於這個案件', async () => {
  await k.put(both());
  await no('leader', [['set', 'cases/c1/team/p4.2', kit.teamDoc('p4')]]);
  await k.seed(async (db) => { for (const c of ['insurance', 'insuranceMine', 'insuranceStatus']) await deleteDoc(ref(db, `${c}/p4`)); });
  await k.put({ 'cases/c1/signups/p44': signupDoc('fresh', 'p44'), 'cases/c1/signups/p4': signupDoc('fresh', 'p4', { status: 'cancelled', cancelReason: '有事' }) });
  await no('leader', kit.insuranceOps('leader', 'p4', { x: { caseId: 'c1', trip: 'c14' } }));
  await no('leader', kit.insuranceOps('leader', 'p4.2', { x: { caseId: 'c1' } }));
  await ok('leader', kit.insuranceOps('leader', 'p4', { x: { caseId: 'c1', trip: T2 } }));
});

test('分梯：梯次編號只收 .2 以後的整數', async () => {
  for (const t of ['c1.', 'c1.1', 'c1.02', 'c1.x', 'c1.2.3', 'c1.2~9', 'c1..']) await no('leader', [['set', `notices/${t}`, kit.laterNotice('leader', t)]]);
  for (const t of [T2, 'c1.10']) await ok('leader', [['set', `notices/${t}`, kit.laterNotice('leader', t)]]);
});

test('分梯：離開最後一梯時，有出勤的留空名單和案件權限；沒有出勤的不能留', async () => {
  for (const [worked, who, status] of [[true, 'leader', 'removed'], [false, 'leader', 'removed'], [false, 'fresh', 'cancelled']]) {
    await k.reset();
    await k.put(kit.approvedDocs('p4', { actual: worked ? { [day(-1)]: 'field' } : {} }));
    const ops = tweak(leave(who, 'p4', { status, others: {} }), {});
    await (worked ? ok : no)(who, ops);
  }
});

// ---------- 已核准的後勤申請換到現場、空拍 ----------
const approvedSupport = (x = {}, docs = {}) => ({ ...approvedDocs('p4', { group: 'support', ...docs }), [S('p4')]: signupDoc('fresh', 'p4', { group: 'support', status: 'approved', dates: docs.dates || DATES, approvedDates: docs.dates || DATES, signedDates: [], ...x }) });
const swap = (who, { want = 'field', dates = DATES, seq = 2, x = {} } = {}) => [
  ['update', S('p4'), { group: 'support', wantGroup: want, dates, signedDates: dates, signSeq: seq, submitId: `s${seq}`, updatedAt: now(), by: mail(who), ...x }],
  ...signatureOps(who, 'p4', { seq, dates }),
  ['set', `pushJobs/signup~c1~p4~${seq}`, { type: 'signup', caseId: 'c1', personId: 'p4', status: 'pending', at: now(), by: mail(who) }],
];
const settled = (ops, change = { wantGroup: deleteField() }) => tweak(ops, { signups: change });
const needDrone = { groups: { field: { need: 2, note: '' }, support: { need: 1, note: '' }, drone: { need: 1, note: '' } } };

test('後勤申請換組：要有保險資料、重新簽名；核准前組別、名單、人數都還是後勤', async () => {
  await k.put(approvedSupport());
  await no('fresh', tweak(swap('fresh'), { signatures: null, signatureImages: null }));
  await no('fresh', swap('fresh', { x: { signSeq: 1 } }));
  await no('fresh', swap('fresh', { x: { group: 'field' } })); // 不能自己直接換過去
  await no('fresh', swap('fresh', { x: { approvedDates: [] } }));
  await no('fresh', swap('fresh', { want: 'support' }));
  await no('fresh', swap('fresh', { want: 'cook' }));
  await no('fresh', swap('fresh', { want: 'drone' })); // 這次不需要空拍
  await no('other', swap('other'));
  await k.put({ 'insuranceStatus/p4': { filled: false, at: new Date() } });
  await no('fresh', swap('fresh'));
  await k.put({ 'insuranceStatus/p4': { filled: true, at: new Date() } });
  await ok('fresh', swap('fresh'));
  assert.deepEqual([(await k.read(S('p4'))).group, (await k.read('cases/c1/team/p4')).trips.c1.group, (await k.read('notices/c1')).approved], ['support', 'support', { field: 0, support: 1, drone: 0 }]);
});

test('後勤申請換組：以前在現場簽過名、被改成後勤的人，也要重新簽名', async () => {
  await k.put(approvedSupport({ signedDates: DATES }));
  await no('fresh', [['update', S('p4'), { wantGroup: 'field', updatedAt: now(), by: mail('fresh') }]]);
  await ok('fresh', swap('fresh'));
});

test('只有已核准的後勤能申請換組：等審核的、已核准在現場的、新報名都不行', async () => {
  await k.put({ [S('p4')]: signupDoc('fresh', 'p4', { group: 'support', signedDates: [] }), 'cases/c1/contacts/p4': contactDoc('p4') });
  await no('fresh', swap('fresh'));
  await k.put({ ...approvedDocs('p4'), 'notices/c1': noticeOf('leader', { ...needDrone, approved: { field: 1, support: 0, drone: 0 } }) });
  await no('fresh', swap('fresh', { want: 'drone', x: { group: 'field' } }));
  await k.reset();
  await no('fresh', tweak(signup('fresh', { group: 'support' }), { signups: { wantGroup: 'field' } }));
});

test('申請中：可以改選另一組、收回，或連同新日期一起申請', async () => {
  await k.put({ ...approvedSupport(), 'notices/c1': noticeOf('leader', { ...needDrone, approved: { field: 0, support: 1, drone: 0 } }) });
  await ok('fresh', swap('fresh'));
  await ok('fresh', [['update', S('p4'), { wantGroup: 'drone', updatedAt: now(), by: mail('fresh') }]]);
  await ok('fresh', [['update', S('p4'), { wantGroup: deleteField(), updatedAt: now(), by: mail('fresh') }]]);
  await no('fresh', [['update', S('p4'), { wantGroup: 'field', updatedAt: now(), by: mail('fresh') }]]);
  await k.reset();
  await k.put(approvedSupport({}, { dates: DATES.slice(0, 1) }));
  await no('fresh', swap('fresh', { x: { signedDates: DATES.slice(0, 1) } }));
  await ok('fresh', swap('fresh'));
});

test('核准換組：後勤減一、新的組加一，申請要一起清掉；不同意就維持後勤', async () => {
  const ready = { wantGroup: 'field', signedDates: DATES, signSeq: 2 };
  await k.put(approvedSupport(ready));
  const go = (x) => approve('leader', 'p4', { group: 'field', was: 'support', rev: 3, sign: 2, ...x });
  await no('leader', go()); // 沒有清掉申請
  await no('leader', settled(tweak(go(), { notices: { 'approved.support': increment(0) } })));
  await no('joined', settled(approve('joined', 'p4', { group: 'field', was: 'support', rev: 3, sign: 2 })));
  await ok('leader', settled(go()));
  assert.deepEqual([(await k.read('notices/c1')).approved, (await k.read(S('p4'))).wantGroup], [{ field: 1, support: 0, drone: 0 }, undefined]);

  await k.reset();
  await k.put(approvedSupport(ready));
  await ok('leader', [
    ['update', S('p4'), { wantGroup: deleteField(), updatedAt: now(), by: mail('leader') }],
    ['update', 'notices/c1', { last: 'p4', rev: 3, updatedAt: now(), by: mail('leader') }],
    ['set', 'pushJobs/result~c1~p4~2~3', { type: 'result', caseId: 'c1', personId: 'p4', status: 'pending', at: now(), by: mail('leader') }],
  ]);
});

test('申請換組中取消或被移除：扣的是後勤的人數；再報名時不能留著舊的申請', async () => {
  await k.put(approvedSupport({ wantGroup: 'field', signedDates: DATES, signSeq: 2 }));
  await no('fresh', leave('fresh', 'p4', { group: 'field', sign: 2 }));
  await ok('fresh', leave('fresh', 'p4', { group: 'support', sign: 2 }));
  const again = { ...signupDoc('fresh', 'p4', { signSeq: 3, submitId: 's3' }) };
  const ops = (doc) => [['set', S('p4'), doc], ...signatureOps('fresh', 'p4', { seq: 3 })];
  await no('fresh', ops({ ...again, wantGroup: 'field' }));
  await ok('fresh', ops(again));
});

test('換組：30 天、第二梯都不會超過規則的運算上限', async () => {
  const long = Array.from({ length: 30 }, (_, i) => day(i + 1));
  await k.put({ ...approvedSupport({}, { dates: long }), 'notices/c1': noticeOf('leader', { startDate: long[0], endDate: long[29], whole: true, approved: { field: 0, support: 1, drone: 0 }, rev: 2 }) });
  await ok('fresh', swap('fresh', { dates: long }));
  await ok('leader', settled(approve('leader', 'p4', { group: 'field', was: 'support', rev: 3, sign: 2, dates: long })));
});
