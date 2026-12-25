import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// 打包檔是壓縮過的，合併衝突時只能選一邊；少了任何一個名稱，整個 App 會打不開。
// 這裡失敗時：把 vendor/firebase/README.txt 的清單補齊、重新打包，再跑 npm run hashes
test('App 從 firebase.js 匯入的名稱都存在', () => {
  const root = new URL('../js/', import.meta.url);
  const bundle = readFileSync(new URL('../vendor/firebase/firebase.js', import.meta.url), 'utf8');
  const exported = new Set([...bundle.matchAll(/export\s*\{([^}]+)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
  const seen = new Set();
  const lacking = [];
  for (const file of readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const src = readFileSync(new URL(file, root), 'utf8');
    for (const m of src.matchAll(/import\s*\{([^}]+)\}\s*from\s*'[^']*vendor\/firebase\/firebase\.js'/g)) {
      seen.add(file);
      const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
      lacking.push(...names.filter((n) => !exported.has(n)).map((n) => `${file}：${n}`));
    }
  }
  assert.ok(seen.has('cloud.js') && seen.has('photos.js'));
  assert.deepEqual(lacking, []);
});

test('js/push.js 用到的名稱，推播套件裡都有', () => {
  const bundle = readFileSync(new URL('../vendor/firebase/messaging.js', import.meta.url), 'utf8');
  const exported = new Set([...bundle.matchAll(/export\s*\{([^}]+)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
  const used = readFileSync(new URL('../js/push.js', import.meta.url), 'utf8').match(/const \{([^}]+)\} = await import\('\.\.\/vendor\/firebase\/messaging\.js'\)/)[1].split(',').map((s) => s.trim());
  assert.ok(used.length >= 4);
  assert.deepEqual(used.filter((n) => !exported.has(n)), []);
});
