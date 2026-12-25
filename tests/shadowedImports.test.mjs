// 頁面裡的函式不能和匯入的函式同名：裡面呼叫的會變成自己，按「儲存」就沒有作用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

test('匯入的名稱沒有被同一個檔案裡的函式蓋住', () => {
  const root = new URL('../js/', import.meta.url);
  const bad = [];
  for (const f of readdirSync(root, { recursive: true }).filter((x) => x.endsWith('.js'))) {
    const s = readFileSync(new URL(f, root), 'utf8');
    const names = [...s.matchAll(/^import \{([^}]*)\} from/gm)].flatMap((m) => m[1].split(',').map((x) => x.trim().split(' as ').pop())).filter(Boolean);
    for (const n of names) if (new RegExp(`function ${n.replace('$', '\\$')}\\(`).test(s)) bad.push(`${f}: ${n}`);
  }
  assert.deepEqual(bad, []);
});
