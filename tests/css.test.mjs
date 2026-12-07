import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');

// .btn 設了 display: inline-flex，會蓋過 hidden 屬性；要有這條規則，藏起來的按鈕才真的不顯示
// （例如匯出頁的「分享／儲存 PDF」在產生 PDF 之前要藏起來）
test('hidden buttons stay hidden', () => {
  assert.match(css, /\.btn\[hidden\]\s*\{\s*display:\s*none/);
});
