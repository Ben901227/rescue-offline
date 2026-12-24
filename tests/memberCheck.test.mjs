// 直接向伺服器查名單：網路用假的，只看判斷和逾時
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.location ??= { hostname: 'localhost' };
const { checkAccess } = await import('../js/memberCheck.js');
const user = { getIdToken: async () => 'token' };
const answer = (t, status, body) => t.mock.method(globalThis, 'fetch', async () => ({ status, ok: status === 200, json: async () => body }));

test('在名單上、不在名單、看不出來', async (t) => {
  answer(t, 200, { fields: { role: { stringValue: 'member' } } });
  assert.equal(await checkAccess(user, 'a@example.com'), true);
  t.mock.restoreAll();
  answer(t, 404);
  assert.equal(await checkAccess(user, 'a@example.com'), false);
  t.mock.restoreAll();
  answer(t, 401);
  assert.equal(await checkAccess(user, 'a@example.com'), null);
});

test('離線、取得登入憑證卡住：時間到就當作看不出來', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline'); });
  assert.equal(await checkAccess(user, 'a@example.com'), null);
  assert.equal(await checkAccess({ getIdToken: () => new Promise(() => {}) }, 'a@example.com', 20), null);
});
