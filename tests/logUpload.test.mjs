import test from 'node:test';
import assert from 'node:assert/strict';
import { splitLog, sendLog, RETRY_MS } from '../js/lib/logUpload.js';

const LOG = { account: 'a@x.com', device: 'iPhone', version: 'v1', text: '[錯誤] x\n[資訊] y\n[錯誤] z', updatedAt: '2026-12-24T00:00:00.000Z' };
const denied = () => Object.assign(new Error('denied'), { code: 'permission-denied' });

// 模擬雲端：newRules 是規則有沒有更新，allowed 是帳號有沒有權限
function cloud({ newRules = true, allowed = true, refused } = {}) {
  const c = { calls: [], refused, newRules };
  c.opts = (now) => ({
    now,
    sendSplit: async (d) => {
      c.calls.push('split');
      if (!c.newRules || !allowed) throw denied();
      c.saved = d;
    },
    sendLegacy: async (d) => {
      c.calls.push('legacy');
      if (!allowed) throw denied();
      c.saved = d;
    },
    getRefused: async () => c.refused,
    setRefused: async (t) => (c.refused = t),
  });
  return c;
}

test('splitLog：清單資訊不含全文，錯誤數先算好', () => {
  const { entry, body } = splitLog(LOG);
  assert.deepEqual(entry, { account: 'a@x.com', device: 'iPhone', version: 'v1', updatedAt: LOG.updatedAt, errorCount: 2, split: true });
  assert.deepEqual(body, { account: 'a@x.com', text: LOG.text });
});

test('sendLog：規則已更新時只送新格式', async () => {
  const c = cloud();
  assert.equal(await sendLog(LOG, c.opts(1000)), 'split');
  assert.deepEqual(c.calls, ['split']);
  assert.equal(c.refused, undefined);
});

test('sendLog：規則還沒更新時改送舊格式，一天內不再試新格式，之後會自動換過去', async () => {
  const c = cloud({ newRules: false });
  const t = 1_000_000;
  assert.equal(await sendLog(LOG, c.opts(t)), 'legacy');
  assert.deepEqual(c.saved, LOG);
  assert.equal(await sendLog(LOG, c.opts(t + RETRY_MS - 1)), 'legacy');
  assert.deepEqual(c.calls, ['split', 'legacy', 'legacy']);
  assert.equal(c.refused, t, '沿用第一次被拒絕的時間，不會一直往後延');
  c.newRules = true;
  assert.equal(await sendLog(LOG, c.opts(t + RETRY_MS)), 'split');
});

test('sendLog：帳號沒有權限時丟出錯誤，不當成規則太舊', async () => {
  const c = cloud({ allowed: false });
  await assert.rejects(sendLog(LOG, c.opts(1000)), { code: 'permission-denied' });
  assert.equal(c.refused, undefined);
});

test('sendLog：不是權限問題（例如網路）就不改送舊格式', async () => {
  const c = cloud();
  const o = { ...c.opts(1000), sendSplit: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); } };
  await assert.rejects(sendLog(LOG, o), { code: 'unavailable' });
  assert.deepEqual(c.calls, []);
});

test('sendLog：手機時間曾經調到未來時照樣重試', async () => {
  const c = cloud({ refused: 9_999_999 });
  assert.equal(await sendLog(LOG, c.opts(1000)), 'split');
});
