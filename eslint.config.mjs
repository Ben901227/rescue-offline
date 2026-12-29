// 只開「抓錯」的規則（未定義的名稱、import 了不存在的東西…），不管排版。執行：npm run lint
/* global URL */
import js from '@eslint/js';
import globals from 'globals';
import importX from 'eslint-plugin-import-x';
import { readFileSync } from 'node:fs';
import { SOURCES } from './scripts/build-gas.mjs';

const topNames = (file) => [...readFileSync(new URL(file, import.meta.url), 'utf8').matchAll(/^(?:export )?(?:const|let|function|async function|class) (\w+)/gm)].map((m) => m[1]);

// 背景執行的程式和它引用的模組：沒有 window、document
const worker = ['js/handshakeWorker.js', 'js/handshakeTileWorker.js', 'js/lib/handshakeTile.js', 'js/lib/viewshed.js', 'js/lib/mask.js', 'js/lib/terrarium.js'];

export default [
  { ignores: ['vendor/', 'node_modules/', 'private/', 'test-data/', '.claude/', 'docs/', 'gas/dist/'] },
  js.configs.recommended,
  {
    plugins: { 'import-x': importX },
    rules: {
      'import-x/no-unresolved': 'error',
      'import-x/named': 'error',
      'import-x/default': 'error',
      'import-x/namespace': 'error', // import * as log 之後用了不存在的 log.xxx
      // 這些只是寫法問題，不會讓 App 壞掉（全形空格是中文排版要用的）
      'no-irregular-whitespace': 'off',
      'no-control-regex': 'off',
      'no-useless-escape': 'off',
      'no-unused-vars': 'off',
      'no-useless-assignment': 'off',
    },
  },
  {
    files: ['js/**/*.js'],
    ignores: worker,
    languageOptions: { globals: { ...globals.browser, L: 'readonly' } }, // L：index.html 先載入的 Leaflet
    // 瀏覽器本來就有這些全域名稱，忘了宣告變數時 no-undef 抓不到
    rules: { 'no-restricted-globals': ['error', 'name', 'event', 'status', 'length', 'parent', 'top', 'find', 'stop', 'closed', 'open', 'close', 'origin', 'self', 'print', 'focus', 'blur', 'scroll', 'external'] },
  },
  { files: worker, languageOptions: { globals: globals.worker } },
  { files: ['sw.js'], languageOptions: { globals: globals.serviceworker, sourceType: 'script' } },
  // Cloudflare Worker。不能用 console：對話內容不能進記錄
  { files: ['ai-worker/**/*.js'], languageOptions: { globals: globals.serviceworker }, rules: { 'no-console': 'error' } },
  // Apps Script 後端：沒有模組，幾個檔案由 scripts/build-gas.mjs 合在同一份裡，互相用得到對方的頂層名稱
  ...SOURCES.filter((f) => f.startsWith('gas/')).map((file) => ({
    files: [file],
    languageOptions: {
      sourceType: 'script',
      globals: Object.fromEntries(['console', 'ContentService', 'LockService', 'PropertiesService', 'ScriptApp', 'UrlFetchApp', 'Utilities', ...SOURCES.filter((f) => f !== file).flatMap(topNames)].map((k) => [k, 'readonly'])),
    },
  })),
  { files: ['tests/**', 'rules-tests/**', 'tools/**', 'scripts/**'], languageOptions: { globals: globals.node } },
];
