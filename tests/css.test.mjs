import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app.css', import.meta.url), 'utf8');

// .btn 設了 display: inline-flex，會蓋過 hidden 屬性；要有這條規則，藏起來的按鈕才真的不顯示
// （例如匯出頁的「分享／儲存 PDF」在產生 PDF 之前要藏起來）
test('hidden buttons stay hidden', () => {
  assert.match(css, /\.btn\[hidden\]\s*\{\s*display:\s*none/);
  // 整排按鈕（.btn-row 是 display: flex）也一樣，例如管理頁的「載入更多」
  assert.match(css, /\.btn-row\[hidden\]\s*\{\s*display:\s*none/);
});

// 存檔版的敏感照片在畫面上要先遮住：選擇器要比 `.report figure img`（設了 display: block）更具體才蓋得過
test('sensitive photos in the archive preview stay covered', () => {
  assert.match(css, /\.report \.report-sens img\s*\{\s*display:\s*none/);
  assert.match(css, /\.report \.report-sens\.revealed img\s*\{\s*display:\s*block/);
});

// html2canvas（iPhone 產生 PDF）不支援 object-fit，照片框要照原比例縮放，不然直的照片會被壓扁
test('report photos keep their shape without object-fit', () => {
  const rule = css.match(/\.report figure img \{([^}]*)\}/)[1];
  assert.ok(!/object-fit/.test(rule), rule);
  assert.match(rule, /width:\s*auto/);
  assert.match(rule, /height:\s*auto/);
  assert.match(rule, /max-width:\s*100%/);
});
