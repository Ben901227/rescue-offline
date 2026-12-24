// 手機登記與待發通知的規則。npm run test:rules
import { test, before, after, beforeEach } from 'node:test';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { getDoc, getDocs, updateDoc, deleteDoc, collection, query, where, Timestamp } from 'firebase/firestore';
import * as kit from './calloutKit.mjs';
const { ref, mail, now, tweak, signup, approve, leave, approvedDocs, noticeOf, signupDoc } = kit;

let k;
before(async () => { k = await kit.open('demo-push'); });
after(() => k.env.cleanup());
beforeEach(() => k.reset());
const ok = (who, ops) => assertSucceeds(k.run(who, ops));
const no = (who, ops) => assertFails(k.run(who, ops));
const device = (n, x = {}) => [['set', 'devices/f1', { email: mail(n), at: now(), label: '虛構手機', ...x }]];
const job = (n, id, type, x = {}) => [['set', `pushJobs/${id}`, { type, caseId: 'c1', status: 'pending', at: now(), by: mail(n), ...x }]];

test('devices：只能登記、看、刪自己的；同一支手機可以換成自己；只有管理員能列出全部', async () => {
  await ok('fresh', device('fresh'));
  for (const x of [{ email: mail('other') }, { at: Timestamp.fromMillis(1) }, { label: 'x'.repeat(201) }, { token: 'x' }]) await no('fresh', device('fresh', x));
  await no('trainee', device('trainee'));
  await no(null, device('other'));
  await assertSucceeds(getDoc(ref(k.as('fresh'), 'devices/f1')));
  await assertSucceeds(getDocs(query(collection(k.as('fresh'), 'devices'), where('email', '==', mail('fresh')))));
  for (const n of ['other', 'staff', 'leader', null]) {
    await assertFails(getDoc(ref(k.as(n), 'devices/f1')));
    await assertFails(getDocs(collection(k.as(n), 'devices')));
    await assertFails(deleteDoc(ref(k.as(n), 'devices/f1')));
  }
  await assertSucceeds(getDocs(collection(k.as('admin'), 'devices')));
  await ok('other', device('other'));
  await assertFails(deleteDoc(ref(k.as('fresh'), 'devices/f1'))); // 已經是別人的
  await assertSucceeds(deleteDoc(ref(k.as('other'), 'devices/f1')));
  await assertSucceeds(deleteDoc(ref(k.as('other'), 'devices/f1'))); // 本來就沒有也算成功
});

test('召集通知：只有這個案件的帶隊官和幹部；召集要已發送；重送不會變兩筆', async () => {
  for (const n of ['fresh', 'recorder', 'joined', 'other', 'trainee', null]) await no(n, job(n, 'call~c1', 'call'));
  await no('leader', job('leader', 'call~again', 'call'));
  await no('leader', job('leader', 'call~c2', 'call', { caseId: 'c2' }));
  for (const x of [{ status: 'done' }, { at: Timestamp.fromMillis(1) }, { by: mail('staff') }, { title: '虛構' }, { to: ['p4'] }]) await no('leader', job('leader', 'call~c1', 'call', x));
  await ok('leader', job('leader', 'call~c1', 'call'));
  await no('leader', job('leader', 'call~c1', 'call'));
  await k.reset();
  await k.put({ 'notices/c1': noticeOf('leader', { status: 'draft' }) });
  await no('leader', job('leader', 'call~c1', 'call'));
  await ok('leader', [['update', 'notices/c1', { status: 'open', rev: 2, updatedAt: now(), by: mail('leader') }], ...job('leader', 'call~c1', 'call')]);
});

test('變更與取消通知：編號帶召集的版本，不能對同一版重發', async () => {
  await no('leader', job('leader', 'change~c1~9', 'change'));
  await ok('leader', [['update', 'notices/c1', { meetPlace: '新的地點', rev: 2, updatedAt: now(), by: mail('leader') }], ...job('leader', 'change~c1~2', 'change')]);
  await no('leader', job('leader', 'change~c1~2', 'change'));
  await no('leader', job('leader', 'cancel~c1', 'cancel')); // 還沒取消
  await no('fresh', job('fresh', 'change~c1~2', 'change'));
  await ok('leader', [['update', 'notices/c1', { status: 'cancelled', rev: 3, updatedAt: now(), by: mail('leader') }], ...job('leader', 'cancel~c1', 'cancel')]);
});

test('結果通知：帶隊官核准或移除時才能送，而且只能送給那個人', async () => {
  await no('leader', job('leader', 'result~c1~p5~1~1', 'result', { personId: 'p5' })); // 沒有報名
  await k.put({ 'cases/c1/signups/p4': signupDoc('fresh', 'p4') });
  await no('leader', job('leader', 'result~c1~p4~1~1', 'result', { personId: 'p4' })); // 還在等
  await no('leader', tweak(approve('leader', 'p4'), { pushJobs: { personId: 'p5' } }));
  await no('leader', tweak(approve('leader', 'p4'), { pushJobs: { amount: 700 } }));
  await ok('leader', approve('leader', 'p4'));
  await no('fresh', job('fresh', 'result~c1~p4~1~2', 'result', { personId: 'p4' }));
});

test('結果通知：核准、移除、再報名後不同意，編號都不同，不會因為重複而整批失敗', async () => {
  await ok('fresh', signup('fresh'));
  await ok('leader', approve('leader', 'p4'));
  await ok('leader', leave('leader', 'p4', { status: 'removed' }));
  await ok('fresh', signup('fresh').filter(([, p]) => !/contacts/.test(p)).map(([h, p, d]) => (/signups/.test(p) ? [h, p, { ...d, signSeq: 2 }] : [h, p.replace(/1$/, '2'), d])));
  await ok('leader', [['update', 'cases/c1/signups/p4', { status: 'removed', cancelReason: '名額已滿', updatedAt: now(), by: mail('leader') }], ...job('leader', 'result~c1~p4~2~3', 'result', { personId: 'p4' })]);
});

test('報名與取消通知：只有本人，而且要和自己的報名一起送', async () => {
  await no('fresh', job('fresh', 'signup~c1~p4~1', 'signup', { personId: 'p4' }));
  await no('leader', job('leader', 'signup~c1~p4~1', 'signup', { personId: 'p4' }));
  await ok('fresh', signup('fresh'));
  await no('fresh', job('fresh', 'signup~c1~p4~2', 'signup', { personId: 'p4' }));
  await no('other', job('other', 'signup~c1~p4~1', 'signup', { personId: 'p4' }));
  await no('fresh', job('fresh', 'withdraw~c1~p4~1', 'withdraw', { personId: 'p4' }));
  await k.reset();
  await k.put(approvedDocs('p4'));
  await ok('fresh', leave('fresh', 'p4'));
});

test('後端產生的通知（綁定、展延、到期），誰都不能從 App 新增', async () => {
  for (const type of ['bind', 'extend', 'expiring', 'other']) for (const n of ['fresh', 'leader', 'staff', 'admin']) await no(n, job(n, `${type}~c1`, type, { personId: 'p4' }));
});

test('pushJobs：該案帶隊官與管理員看得到，誰都不能改結果', async () => {
  await ok('leader', job('leader', 'call~c1', 'call'));
  for (const n of ['leader', 'staff', 'admin']) await assertSucceeds(getDoc(ref(k.as(n), 'pushJobs/call~c1')));
  for (const n of ['fresh', 'recorder', 'joined', 'other', null]) await assertFails(getDoc(ref(k.as(n), 'pushJobs/call~c1')));
  await k.put({ 'pushJobs/bind~x': { type: 'bind', personId: 'p4', status: 'pending' } });
  await assertFails(getDoc(ref(k.as('leader'), 'pushJobs/bind~x')));
  await assertSucceeds(getDocs(collection(k.as('admin'), 'pushJobs')));
  await assertFails(getDocs(collection(k.as('leader'), 'pushJobs')));
  for (const n of ['leader', 'admin']) await assertFails(updateDoc(ref(k.as(n), 'pushJobs/call~c1'), { status: 'done', sent: 1 }));
});
