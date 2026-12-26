import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// iOS 的 decimal／numeric／tel 鍵盤沒有逗號也沒有空白，要填兩個以上數字的欄位不能用（Android 有逗號，測不出來）
test('要用逗號或空白隔開數字的欄位，不指定只有數字的鍵盤', () => {
  const dir = new URL('../js/views/', import.meta.url);
  const bad = readdirSync(dir).filter((f) => f.endsWith('.js')).flatMap((f) =>
    readFileSync(new URL(f, dir), 'utf8').split('\n').flatMap((line, i) =>
      /inputmode="(decimal|numeric|tel)"/.test(line) && /placeholder="[^"]*[,，][^"]*"/.test(line) ? [`${f}:${i + 1}`] : []));
  assert.deepEqual(bad, []);
});
