import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { APP_VERSION } from '../js/version.js';
import { hashedSw, shellFiles } from '../tools/shell-hashes.mjs';

test('js/version.js 與 sw.js 的版本一致', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.equal(sw.match(/VERSION\s*=\s*'([^']+)'/)[1], APP_VERSION);
});

test('sw.js 的檔案雜湊是最新的（不對的話手機裝不了新版：執行 npm run hashes）', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw === hashedSw(sw), '請執行 npm run hashes');
});

test('sw.js 的 SHELL 包含所有 App 檔案（漏掉的話離線會打不開）', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const shell = new Set(shellFiles(sw));
  // 這裡列的是 App 離線時用不到的東西；其他檔案（包含新資料夾）一律要在 SHELL 裡
  const notApp = [
    /^\./, /^(node_modules|tests|rules-tests|tools|scripts|gas|ai-worker|docs|private|test-data)(\/|$)/,
    /^(README\.md|LICENSE|NOTICE|THIRD_PARTY_NOTICES\.txt|package(-lock)?\.json|eslint\.config\.mjs|firebase\.json|firestore\.rules)$/,
    /^firestore-debug\.log$|^firebase-debug\.log$|(^|\/)\.DS_Store$/,
    /^vendor\/[^/]+\/(LICENSE|README\.txt)$/,
    /^sw\.js$/, // 瀏覽器自己管理，不放進快取
    /^icons\/icon-maskable-512\.png$/, // 只有加到主畫面時才用，那時一定有網路
  ];
  const walk = (dir) =>
    readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true }).flatMap((f) => {
      const path = `${dir}${f.name}${f.isDirectory() ? '/' : ''}`;
      if (notApp.some((re) => re.test(path))) return [];
      return f.isDirectory() ? walk(path) : [path];
    });
  const missing = walk('').filter((f) => !shell.has(f));
  assert.deepEqual(missing, [], `請把這些檔案加進 sw.js 的 SHELL，再執行 npm run hashes：${missing.join('、')}`);
});
