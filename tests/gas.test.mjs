// 後端程式不連網路的部分：合成、定時執行、公開網址、失敗時的處理。讀寫資料庫的測試在 rules-tests/gas.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildGas, toScript } from '../scripts/build-gas.mjs';
import { loadGas, isPush } from './fixtures/gasEnv.mjs';

const manifest = JSON.parse(readFileSync(new URL('../gas/appsscript.json', import.meta.url), 'utf8'));
const readTime = '2026-12-25T01:00:00.000000Z';
const ok = (body) => ({ status: 200, text: JSON.stringify(body) });
// 資料庫是空的
const empty = ({ kind, body }) => ok(kind === 'runQuery' ? [{ readTime }] : kind === 'batchGet' ? body.documents.map((missing) => ({ missing, readTime })) : {});

test('合成的一份沒有 import／export，兩份共用公式都在裡面', () => {
  const code = buildGas();
  assert.doesNotMatch(code, /^\s*(import|export)\b/m);
  for (const f of ['settle', 'decideBind', 'normName', 'doPost', 'runPending', 'setup', 'teardown']) assert.equal(typeof loadGas({ fetch: empty }).ctx[f], 'function', f);
});

test('合成時遇到處理不了的寫法就停下來', () => {
  assert.equal(toScript('export const a = 1;\nexport function b() {}'), 'const a = 1;\nfunction b() {}');
  for (const s of ["import x from './x.js';", 'export default 1;', 'export { a };', "export * from './x.js';"]) assert.throws(() => toScript(s));
});

test('程式裡沒有帳號、專案代號或金鑰', () => {
  const code = buildGas();
  assert.doesNotMatch(code, /[\w.]+@[\w.]+/);
  assert.doesNotMatch(code, /AIza|eastern-rescue|escue-offline/);
  assert.throws(() => loadGas({ fetch: empty, project: '' }).ctx.runPending(), /PROJECT_ID/);
});

test('只要求發通知、讀寫資料庫、唯讀表單、連網、定時執行的權限', () => {
  assert.deepEqual(manifest.oauthScopes.map((s) => s.split('/').pop()).sort(), ['datastore', 'firebase.messaging', 'forms.body.readonly', 'forms.responses.readonly', 'script.external_request', 'script.scriptapp']);
  assert.deepEqual(manifest.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
  assert.equal(manifest.timeZone, 'Asia/Taipei');
});

test('setup 只留一個定時執行；teardown 只刪定時執行，設定與別的排程留著', () => {
  const g = loadGas({ fetch: empty, daily: true });
  g.triggers.push({ f: 'other', getHandlerFunction: () => 'other' });
  g.ctx.setup();
  g.ctx.setup();
  assert.deepEqual(g.triggers.map((t) => [t.f, t.m]), [['other', undefined], ['runPending', 5]]);
  g.store.set('POINTS', 'x');
  g.ctx.teardown();
  assert.deepEqual(g.triggers.map((t) => t.f), ['other']);
  assert.deepEqual([...g.store.keys()], ['PROJECT_ID', 'POINTS']);
});

test('setup 連不到資料庫時說明原因，不建立定時執行', () => {
  const g = loadGas({ fetch: () => ({ status: 403, text: '{"error":{"status":"PERMISSION_DENIED","message":"no"}}' }) });
  assert.throws(() => g.ctx.setup(), /403 PERMISSION_DENIED/);
  assert.equal(g.triggers.length, 0);
});

test('doPost 不看內容，做的事和 runPending 一樣，回應沒有任何資料', () => {
  const steps = (run) => {
    const g = loadGas({ fetch: empty });
    g.ctx.setClock(() => Date.parse(readTime));
    const out = run(g.ctx);
    return { out, calls: g.calls.map((c) => [c.kind, JSON.stringify(c.body)]) };
  };
  const base = steps((c) => c.runPending()).calls;
  for (const e of [undefined, {}, { postData: { contents: '{"action":"approve","email":"a@example.com"}' } }, { postData: { contents: 'x'.repeat(5000) }, parameter: { run: 'setup' } }]) {
    const r = steps((c) => c.doPost(e));
    assert.deepEqual(r.calls, base);
    assert.equal(r.out, '{"ok":true}');
  }
});

test('整次失敗時：doPost 只回失敗，不說原因；不更新執行時間', () => {
  const secret = '王小明 0912345678 1990-01-02';
  for (const text of [`{"error":{"status":"INTERNAL","message":"${secret}"}}`, secret]) {
    const g = loadGas({ fetch: () => ({ status: 500, text }) });
    assert.equal(g.ctx.doPost({}), '{"ok":false}');
    assert.throws(() => g.ctx.runPending(), (e) => !/王小明|0912|1990/.test(e.message));
    assert.ok(!g.calls.some((c) => c.kind === 'commit'));
    assert.doesNotMatch(g.logs.join('\n'), /王小明|0912|1990/);
    assert.equal(g.store.get('POINTS'), undefined);
  }
});

test('回應不是 JSON 時，錯誤訊息不帶出內容', () => {
  const g = loadGas({ fetch: () => ({ status: 200, text: '王小明 0912345678' }) });
  assert.throws(() => g.ctx.runPending(), (e) => !/王小明|0912/.test(e.message));
  assert.doesNotMatch(g.logs.join('\n'), /王小明|0912/);
});

test('上一次還沒跑完就不重複執行', () => {
  const g = loadGas({ fetch: empty, locked: true });
  assert.equal(g.ctx.doPost({}), '{"ok":true}');
  assert.equal(g.calls.length, 0);
});

test('回應是 200 但中途夾帶錯誤、或少了內容：當成失敗，不能當成沒有資料', () => {
  const bad = [
    ({ kind }) => kind === 'runQuery' && ok([{ readTime }, { error: { status: 'UNAVAILABLE', message: '王小明' } }]),
    ({ kind }) => kind === 'runQuery' && ok([]),
  ];
  for (const f of bad) assert.throws(() => loadGas({ fetch: (c) => f(c) || empty(c) }).ctx.runPending(), (e) => !/王小明/.test(e.message));
  assert.throws(() => loadGas({ fetch: ({ kind }) => ok(kind === 'batchGet' ? [] : [{ readTime }]) }).ctx.setup(), /不完整/);
});

test('setup 會確認能不能發通知，只驗證、不真的發出；沒有權限就說明，不建立定時執行', () => {
  const reply = (status, text) => loadGas({ fetch: (c) => (isPush(c) ? { status, text } : empty(c)) });
  const g = reply(200, '{}');
  g.ctx.setup();
  const checks = g.calls.filter(isPush);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].body.validate_only, true);
  const bad = reply(403, '{"error":{"status":"PERMISSION_DENIED","message":"no"}}');
  assert.throws(() => bad.ctx.setup(), /通知.*403/);
  assert.equal(bad.triggers.length, 0);
  const none = reply(404, '{}'); // 檢查用的假編號找不到手機是正常的，代表授權已經通
  none.ctx.setup();
  assert.equal(none.triggers.length, 1);
});
