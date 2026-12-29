// App 呼叫轉接程式：只送需要的內容，出錯只回代碼。網路是假的。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';

const { auth } = await import('../js/cloud.js');
const { extract, openModels, hasLineAi } = await import('../js/lineAi.js');
const { settingsFor, useProject } = await import('../js/config.js');
const { PROD_HOST, TEST_HOST, siteFor } = await import('../js/lib/site.js');
const real = globalThis.fetch;
const before = auth.currentUser;
afterEach(() => {
  globalThis.fetch = real;
  auth.currentUser = before;
});
const ask = (signal) => extract({ caseId: 'demo', model: 'gpt-oss-120b', text: '08:00 隊員 A：出發', signal });
const login = () => (auth.currentUser = { uid: 'u1', getIdToken: async () => 'tok' });

test('送出案件、模型和文字；憑證放在標頭', async () => {
  login();
  let got;
  globalThis.fetch = async (url, init) => ((got = { url, init }), Response.json({ text: '好', cut: false }));
  assert.deepEqual(await ask(), { text: '好', cut: false });
  assert.match(got.url, /\/extract$/);
  assert.equal(got.init.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(got.init.body), { caseId: 'demo', model: 'gpt-oss-120b', text: '08:00 隊員 A：出發' });
});

test('沒登入、斷線、取消、奇怪的回應：都只回代碼', async () => {
  auth.currentUser = null;
  globalThis.fetch = async () => assert.fail('不應該送出');
  assert.deepEqual(await ask(), { error: 'signin' });
  login();
  for (const [code, error] of [['auth/network-request-failed', 'offline'], ['auth/user-token-expired', 'signin']]) {
    auth.currentUser = { getIdToken: async () => { throw Object.assign(new Error('x'), { code }); } };
    assert.deepEqual(await ask(), { error });
  }
  login();
  globalThis.fetch = async () => new Response('<html>', { status: 502 });
  assert.deepEqual(await ask(), { error: 'failed' });
  globalThis.fetch = async () => { throw new TypeError('對話內容'); };
  assert.deepEqual(await ask(), { error: 'offline' });
  globalThis.fetch = async () => Response.json({ error: 'quota' }, { status: 429 });
  assert.deepEqual(await ask(), { error: 'quota' });
  globalThis.fetch = async () => Response.json(null);
  assert.deepEqual(await ask(), { error: 'failed' });
  const stop = new AbortController();
  globalThis.fetch = (u, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
  setTimeout(() => stop.abort(), 5);
  assert.deepEqual(await ask(stop.signal), { error: 'stopped' });
});

test('能選的模型：只留認得的；連不上是 null', async () => {
  globalThis.fetch = async () => Response.json({ open: ['other', 'gpt-oss-120b'] });
  assert.deepEqual(await openModels(), { open: ['gpt-oss-120b'], free: [] });
  globalThis.fetch = async () => Response.json({ open: ['gpt-oss-120b', 'gemini-3.5-flash-lite'], free: ['other', 'gemini-3.5-flash-lite'] });
  assert.deepEqual((await openModels()).free, ['gemini-3.5-flash-lite']);
  globalThis.fetch = async () => { throw new TypeError('x'); };
  assert.equal(await openModels(), null);
});

test('有填網址的站才顯示 AI 整理；網址是 https，結尾沒有 /', () => {
  for (const host of [PROD_HOST, TEST_HOST]) {
    const url = settingsFor(host).lineAi;
    assert.match(url, /^$|^https:\/\/[a-z0-9.-]+$/);
    useProject(siteFor(host).project, false);
    assert.equal(hasLineAi(), url !== '');
  }
  useProject(siteFor(undefined).project, false);
});
