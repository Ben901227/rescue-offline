import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareVersions, parseSw, updateView } from '../js/lib/minVersion.js';
import { APP_VERSION } from '../js/version.js';

const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('版本逐段比數字，不是比文字；四段的舊版號也能比', () => {
  assert.ok(compareVersions('v0.0.9', 'v0.0.31') < 0);
  assert.ok(compareVersions('v0.0.91', 'v0.1.0') < 0);
  assert.ok(compareVersions('v0.0.86.7', 'v0.0.86') > 0);
  assert.ok(compareVersions('v1.0.0', 'v0.10.3') > 0);
  assert.equal(compareVersions('v0.1.0', 'v0.1.0'), 0);
  assert.equal(compareVersions('v0.1', 'v0.1.0'), 0);
});

test('從 sw.js 讀出最新版與最低版本；沒寫最低版本就是 null', () => {
  assert.deepEqual(parseSw("const VERSION = 'v0.2.0';\nconst MIN_APP = 'v0.1.1';"), { latest: 'v0.2.0', min: 'v0.1.1' });
  assert.deepEqual(parseSw("const VERSION = 'v0.0.91';"), { latest: 'v0.0.91', min: null });
  assert.deepEqual(parseSw('<html>登入 Wi-Fi</html>'), { latest: null, min: null });
});

test('sw.js 的最低版本格式正確、不高於這一版，舊版 App 也不會把它當成最新版', () => {
  const { latest, min } = parseSw(sw);
  assert.equal(latest, APP_VERSION);
  assert.match(min, /^v\d+\.\d+\.\d+$/);
  assert.ok(compareVersions(min, latest) <= 0);
  // 舊版 App 用這個規則找最新版，只取第一個
  assert.equal(sw.match(/VERSION\s*=\s*'([^']+)'/)[1], APP_VERSION);
  assert.equal(sw.match(/VERSION\s*=\s*'/g).length, 1);
});

const at = (o) => updateView({ current: 'v0.1.1', latest: 'v0.2.0', min: 'v0.2.0', online: true, touched: false, skipped: false, later: false, ...o });

test('低於最低版本：沒在操作就擋住畫面', () => {
  assert.equal(at({}), 'gate');
  assert.equal(at({ later: true }), 'gate');
});

test('正在操作時不擋，只在上方提醒，而且不能按稍後', () => {
  assert.equal(at({ touched: true }), 'must');
  assert.equal(at({ touched: true, later: true }), 'must');
});

test('離線不擋，也不提醒：沒有網路沒辦法更新', () => {
  assert.equal(at({ online: false }), 'none');
});

test('更新失敗後選擇先用舊版：不再擋，留著提醒', () => {
  assert.equal(at({ skipped: true }), 'must');
});

test('沒有低於最低版本：和原本一樣，只提醒有新版，可以按稍後', () => {
  assert.equal(at({ min: 'v0.1.1' }), 'bar');
  assert.equal(at({ min: null }), 'bar');
  assert.equal(at({ min: 'v0.1.1', later: true }), 'none');
});

test('已是最新版、還沒查到版本：什麼都不顯示', () => {
  assert.equal(at({ current: 'v0.2.0' }), 'none');
  assert.equal(at({ latest: null, min: null }), 'none');
});

test('最低版本寫錯（比線上最新版還高）時不擋：更新了也過不了', () => {
  assert.equal(at({ min: 'v0.3.0' }), 'bar');
  assert.equal(at({ current: 'v0.2.0', min: 'v0.3.0' }), 'none');
});
