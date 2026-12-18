import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// handshakes.js 在 node 裡載不起來（要瀏覽器），所以直接對文字檢查：
// 從 vendor 打包檔匯入的名稱都要真的有匯出，不然整個地圖頁會載不起來
test('handshakes.js 從 firebase.js 匯入的名稱都存在', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const names = /import \{([^}]+)\} from '\.\.\/vendor\/firebase\/firebase\.js'/.exec(read('../js/handshakes.js'))[1].split(',').map((s) => s.trim());
  const exported = new Set([...read('../vendor/firebase/firebase.js').matchAll(/export\s*\{([^}]+)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
  assert.ok(exported.size > 0);
  for (const n of names) assert.ok(exported.has(n), `firebase.js 沒有匯出 ${n}`);
});
