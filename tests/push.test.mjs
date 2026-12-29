// 開啟與關閉通知：跑真正的 js/push.js，推播套件與雲端是假的。帳號都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { phone, resetPhone, fromSw } from './fixtures/pushEnv.mjs';
import { remote, signInAs } from './fixtures/fakeFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { db, kv, resetDb } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const push = await import('../js/push.js');
cloud.start({ current: null, reload: async () => {} });

const A = 'ming@example.com';
const B = 'hua@example.com';
const DEV = `devices/${'F'.repeat(22)}`;
const signIn = async (mail) => {
  cloud.auth.currentUser = mail ? { uid: `uid-${mail}`, email: mail, getIdToken: async () => 'T' } : null;
  await signInAs(mail);
  await settle();
};
const devices = () => remote.ids('devices').map((id) => [id, remote.get(`devices/${id}`).email]);

beforeEach(async () => {
  navigator.onLine = true;
  resetRest();
  await cloud.signOut();
  await signIn(null);
  remote.reset();
  resetDb();
  resetPhone();
  await push.reloadPush();
  remote.set(`members/${A}`, { role: 'member', personId: 'p1' });
  remote.set(`members/${B}`, { role: 'member', personId: 'p2' });
  await signIn(A);
});

test('開啟：問過權限才登記，雲端只記帳號、時間、手機種類', async () => {
  assert.equal(push.pushState(), 'off');
  await push.enablePush();
  assert.equal(push.pushState(), 'on');
  const { at, label, ...rest1 } = remote.get(DEV);
  assert.ok(at);
  assert.equal(typeof label, 'string');
  assert.deepEqual(rest1, { email: A });
  assert.equal(phone.options.vapidKey, 'TEST-PUBLIC-KEY');
  assert.equal(phone.options.serviceWorkerRegistration.scope, 'http://localhost/'); // 用 App 自己的，不另外裝
});

test('一按就問權限，中間不等任何東西（iPhone 不然不會跳出視窗）', () => {
  const p = push.enablePush();
  assert.equal(phone.asked, 1);
  return p;
});

test('沒有允許：不登記，也不載入推播套件；封鎖時狀態是 blocked', async () => {
  const before = phone.loads;
  phone.answer = 'denied';
  await assert.rejects(push.enablePush(), /沒有允許/);
  assert.equal(push.pushState(), 'blocked');
  assert.equal(phone.loads, before);
  assert.deepEqual(devices(), []);
});

test('登記失敗：說看得懂的話，不帶內部訊息；狀態不能顯示已開啟', async () => {
  phone.failRegister = true;
  await assert.rejects(push.enablePush(), (e) => /再試/.test(e.message) && !/FID|內部/.test(e.message));
  assert.equal(push.pushState(), 'off');
  phone.failRegister = false;
  rest.deny = () => true;
  await assert.rejects(push.enablePush());
  assert.equal(push.pushState(), 'off');
});

test('登出先刪登記，手機也停止接收；再開啟時會重新訂閱', async () => {
  await push.enablePush();
  await cloud.signOut();
  assert.deepEqual(devices(), []);
  assert.equal(phone.subscribed, false);
  await signIn(A);
  assert.equal(push.pushState(), 'off');
  await push.enablePush();
  assert.equal(phone.subscribed, true);
});

test('離線登出：雲端刪不掉，但手機已經收不到；下一個人開啟後只登記新帳號', async () => {
  await push.enablePush();
  rest.mode = 'offline';
  await cloud.signOut();
  assert.equal(phone.subscribed, false);
  rest.mode = null;
  await signIn(B);
  assert.equal(push.pushState(), 'off');
  await push.enablePush();
  assert.deepEqual(devices(), [['F'.repeat(22), B]]);
  assert.equal(phone.subscribed, true);
});

test('沒有登出就換了帳號：不會顯示已開啟，前一個帳號的通知停掉', async () => {
  await push.enablePush();
  await signIn(B);
  assert.equal(push.pushState(), 'off');
  await push.refreshDevice();
  assert.equal(phone.subscribed, false);
});

test('手機編號改變：登記新的、刪掉舊的', async () => {
  await push.enablePush();
  phone.fid = 'G'.repeat(22);
  await kv.set('pushDevice', { ...(await kv.get('pushDevice')), at: 0 });
  await push.reloadPush();
  await push.refreshDevice();
  assert.deepEqual(devices(), [['G'.repeat(22), A]]);
});

test('每次打開不會都重新登記；訂閱不見了或過了一天才做', async () => {
  await push.enablePush();
  phone.log.length = 0;
  await push.refreshDevice();
  assert.deepEqual(phone.log, []);
  phone.subscribed = false;
  await push.refreshDevice();
  assert.deepEqual(phone.log, ['unregister', 'register']);
  assert.equal(phone.subscribed, true);
});

test('沒開啟過的人，打開 App 不會問權限也不會載入套件', async () => {
  const before = phone.loads;
  await push.refreshDevice();
  assert.equal(phone.asked, 0);
  assert.equal(phone.loads, before);
});

test('關閉：雲端登記和手機訂閱都拿掉；離線也關得掉', async () => {
  await push.enablePush();
  await push.disablePush();
  assert.equal(push.pushState(), 'off');
  assert.deepEqual(devices(), []);
  assert.equal(phone.subscribed, false);
  await push.enablePush();
  rest.mode = 'offline';
  await push.disablePush();
  assert.equal(push.pushState(), 'off');
  assert.equal(phone.subscribed, false);
});

test('被移出名單、改成學員：手機不再接收', async () => {
  await push.enablePush();
  remote.set(`members/${A}`, { role: 'trainee' });
  await settle();
  await settle();
  assert.equal(phone.subscribed, false);
  assert.equal(push.pushOffered(), false);
});

test('使用記錄裡沒有手機編號', async () => {
  await push.enablePush();
  phone.failRegister = true;
  phone.subscribed = false;
  await push.refreshDevice();
  await settle();
  assert.doesNotMatch(JSON.stringify(await db.all('logs')), /FFFF|FID/);
});

test('iPhone 還沒加到主畫面：needs-install；不支援的瀏覽器：unsupported', () => {
  const { Notification: N, PushManager: P } = globalThis;
  delete globalThis.Notification;
  delete globalThis.PushManager;
  assert.equal(push.pushState(), 'unsupported');
  navigator.userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)';
  assert.equal(push.pushState(), 'needs-install');
  navigator.standalone = true;
  assert.equal(push.pushState(), 'unsupported');
  Object.assign(navigator, { userAgent: 'node', standalone: undefined });
  Object.assign(globalThis, { Notification: N, PushManager: P });
});

test('點通知：畫面切到指定的頁，並回覆已處理；不是 App 內的位置不理', () => {
  const said = [];
  globalThis.location.hash = '#/list';
  fromSw({ type: 'open', url: '#/callout?id=c1' }, { postMessage: (m) => said.push(m) });
  assert.equal(globalThis.location.hash, '#/callout?id=c1');
  assert.deepEqual(said, ['ok']);
  for (const url of ['https://example.com', 'javascript:alert(1)', null]) fromSw({ type: 'open', url });
  fromSw(null);
  assert.equal(globalThis.location.hash, '#/callout?id=c1');
});

test('Firebase 那邊的登記刪不掉，也能重新開啟', async () => {
  await push.enablePush();
  await cloud.signOut();
  await signIn(A);
  phone.failUnregister = true;
  await push.enablePush();
  assert.equal(phone.subscribed, true);
  assert.equal(push.pushState(), 'on');
});

test('在另一個分頁關閉後，這個分頁不會自己再打開', async () => {
  await push.enablePush();
  await kv.del('pushDevice'); // 另一個分頁關閉通知
  remote.delete(DEV);
  phone.subscribed = false;
  phone.log.length = 0;
  await push.refreshDevice();
  assert.deepEqual(phone.log, []);
  assert.deepEqual(devices(), []);
  assert.equal(push.pushState(), 'off');
});
