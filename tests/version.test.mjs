import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION } from '../js/version.js';
import { hashedSw, shellFiles } from '../tools/shell-hashes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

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
  const onlineOnly = ['icons/icon-maskable-512.png']; // 只有加到主畫面時才用，那時一定有網路
  const missing = ['index.html', 'guide.html', 'manifest.webmanifest', ...['js', 'css', 'vendor', 'icons', 'cases'].flatMap((dir) =>
    readdirSync(new URL(`../${dir}/`, import.meta.url), { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.(js|mjs|css|png|json|md)$/.test(f.name))
      .map((f) => relative(root, join(f.parentPath, f.name)).split(sep).join('/'))
  )].filter((f) => !shell.has(f) && !onlineOnly.includes(f));
  assert.deepEqual(missing, [], `請把這些檔案加進 sw.js 的 SHELL，再執行 npm run hashes：${missing.join('、')}`);
});
