// 改成員角色時，不能洗掉名單上的其他欄位；以及登入後的角色判斷。跑真正的 js/cloud.js
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs } from './fixtures/fakeFirebase.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';

const { OWNER_EMAIL } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
cloud.start({ current: null, reload: async () => {} });

const WHO = 'who@example.com';
const PATH = `members/${WHO}`;

beforeEach(async () => {
  await signInAs(null);
  remote.reset();
  resetDb();
  await settle();
});

test('setMember：改角色時保留名字、人員編號、效期、保險承辦人、測試人員', async () => {
  const keep = { name: '王小明', googleName: 'Ming', personId: 'p1', validUntil: '2030-01-01', insurer: true, tester: true };
  remote.set(PATH, { role: 'member', ...keep });
  await cloud.setMember(' Who@Example.com ', { role: 'staff' });
  const got = remote.get(PATH);
  assert.equal(got.role, 'staff');
  for (const [k, v] of Object.entries(keep)) assert.equal(got[k], v, k);
});

test('setMember：清掉批次加入的標記，不然規則不讓改', async () => {
  remote.set(PATH, { role: 'member', via: 'batch' });
  await cloud.setMember(WHO, { role: 'staff' });
  assert.equal('via' in remote.get(PATH), false);
});

test('setMember：學員改成隊員後沒有到期日；學員沒選日期就是不會到期', async () => {
  remote.set(PATH, { role: 'trainee', expiresAt: '2026-01-01' });
  await cloud.setMember(WHO, { role: 'member' });
  assert.equal('expiresAt' in remote.get(PATH), false);
  await cloud.setMember(WHO, { role: 'trainee', expiresAt: '2027-01-01' });
  assert.equal(remote.get(PATH).expiresAt, '2027-01-01');
  await cloud.setMember(WHO, { role: 'trainee' });
  assert.equal('expiresAt' in remote.get(PATH), false);
});

test('setMember：新加入的人；填了名字才寫名字，沒填不會蓋掉原本的', async () => {
  await cloud.setMember(WHO, { role: 'member', name: '王小明' });
  assert.equal(remote.get(PATH).name, '王小明');
  await cloud.setMember(WHO, { role: 'member', name: '' });
  assert.equal(remote.get(PATH).name, '王小明');
});

test('isStaff／isAdmin／isInsurer：依名單上的身分', async () => {
  const roles = async (mail, member) => {
    if (member) remote.set(`members/${mail}`, member);
    await signInAs(mail);
    await settle();
    return [cloud.isAdmin(), cloud.isStaff(), cloud.isInsurer()];
  };
  assert.deepEqual(await roles('a@example.com', { role: 'admin' }), [true, true, false]);
  assert.deepEqual(await roles('s@example.com', { role: 'staff' }), [false, true, false]);
  assert.deepEqual(await roles('m@example.com', { role: 'member', insurer: true }), [false, false, true]);
  assert.deepEqual(await roles('t@example.com', { role: 'trainee', insurer: true }), [false, false, false]);
  assert.deepEqual(await roles(OWNER_EMAIL), [true, true, true]);
  await signInAs(null);
  assert.deepEqual([cloud.isAdmin(), cloud.isStaff(), cloud.isInsurer()], [false, false, false]);
});

test('角色標籤：幹部有中文名稱', () => assert.match(cloud.roleChipHtml('staff'), /幹部/));

test('listMembers：管理員在最前面，接著是幹部，再來是其他人', async () => {
  for (const [m, role] of [['b@x.com', 'member'], ['a@x.com', 'trainee'], ['z@x.com', 'staff'], ['y@x.com', 'admin']]) remote.set(`members/${m}`, { role });
  const list = await cloud.listMembers();
  assert.deepEqual(list.filter((m) => !m.owner).map((m) => m.role), ['admin', 'staff', 'member', 'trainee']);
});

const memberLogs = () => remote.ids('audit').map((id) => remote.get(`audit/${id}`)).filter((x) => x.action.startsWith('member.'));
test('改名單會留操作紀錄：誰、哪個帳號、改前改後的身分，不記姓名', async () => {
  await signInAs(OWNER_EMAIL);
  await settle();
  await cloud.setMember(WHO, { role: 'member', name: '王小明' });
  await cloud.setMember(WHO, { role: 'staff' }, { from: 'member' });
  const logs = memberLogs();
  assert.deepEqual(logs.map((x) => [x.by, x.action, x.target, x.detail]).sort((a, b) => a[1].localeCompare(b[1])), [
    [OWNER_EMAIL, 'member.add', WHO, { role: 'member' }],
    [OWNER_EMAIL, 'member.role', WHO, { from: 'member', role: 'staff' }],
  ]);
  assert.ok(logs.every((x) => x.at));
});

test('批次加入：每個人各留一筆，一個人失敗不影響其他人', async () => {
  await signInAs(OWNER_EMAIL);
  await settle();
  const r = await cloud.addMembers([{ email: 'x1@example.com', name: '甲' }, { email: 'x2@example.com', name: '乙' }]);
  assert.equal(r.ok.length, 2);
  assert.deepEqual(memberLogs().map((x) => [x.action, x.target, x.detail]).sort((a, b) => a[1].localeCompare(b[1])), [
    ['member.add', 'x1@example.com', { role: 'member', via: 'batch' }],
    ['member.add', 'x2@example.com', { role: 'member', via: 'batch' }],
  ]);
});

test('離線時不能改身分，要說明，不能默默排隊', async () => {
  remote.set(PATH, { role: 'member' });
  navigator.onLine = false;
  try {
    await assert.rejects(cloud.setMember(WHO, { role: 'staff' }, { from: 'member' }), /離線/);
  } finally {
    navigator.onLine = true;
  }
  assert.equal(remote.get(PATH).role, 'member');
});
