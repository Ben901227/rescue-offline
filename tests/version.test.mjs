import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../js/version.js';
import { hashedSw } from '../tools/shell-hashes.mjs';

test('js/version.js 與 sw.js 的版本一致', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.equal(sw.match(/VERSION\s*=\s*'([^']+)'/)[1], APP_VERSION);
});

test('sw.js 的檔案雜湊是最新的（不對的話手機裝不了新版：執行 npm run hashes）', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw === hashedSw(sw), '請執行 npm run hashes');
});

test('sw.js 的預快取清單包含所有 js 檔', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  for (const f of ['js/version.js', 'js/update.js', 'js/log.js', 'js/lib/logFormat.js', 'js/cloud.js', 'js/photos.js', 'js/lib/fsCodec.js', 'js/views/admin.js', 'js/views/casesettings.js', 'js/views/directory.js', 'vendor/firebase/firebase.js', 'guide.html', 'js/views/backup.js', 'js/caseBackup.js', 'js/lib/caseBackup.js', 'js/lib/zip.js', 'js/lib/report.js', 'js/export/docx.js', 'js/views/report.js', 'vendor/docx/docx.mjs', 'js/export/pdf.js', 'js/export/pdfRender.js', 'vendor/html2canvas/html2canvas.esm.js', 'js/lib/trackTags.js', 'js/tracks.js', 'js/tour.js', 'js/lib/tours.js', 'vendor/driver/driver.js.mjs', 'vendor/driver/driver.css']) assert.ok(sw.includes(`'${f}'`), f);
});
