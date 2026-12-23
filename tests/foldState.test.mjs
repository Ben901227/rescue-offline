import test from 'node:test';
import assert from 'node:assert/strict';
import { createFoldState } from '../js/lib/foldState.js';

const fakeStorage = (init) => {
  const m = new Map(init ? [['summaryFolds', init]] : []);
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) };
};

test('兩個分頁各改一區，不會互相蓋掉', () => {
  const s = fakeStorage();
  const a = createFoldState(() => s);
  const b = createFoldState(() => s);
  a.load();
  b.load();
  a.set('gear', false);
  b.set('status', false);
  assert.deepEqual(a.load(), { gear: false, status: false });
  assert.deepEqual(b.load(), { gear: false, status: false });
});

test('重新讀取會拿到另一個分頁剛改的狀態', () => {
  const s = fakeStorage('{"ipp":false}');
  const a = createFoldState(() => s);
  assert.deepEqual(a.load(), { ipp: false });
  createFoldState(() => s).set('ipp', true);
  assert.deepEqual(a.load(), { ipp: true });
});

test('存的內容壞掉或不是物件時當作沒設定', () => {
  for (const bad of ['{', 'null', '[1]', '3']) assert.deepEqual(createFoldState(() => fakeStorage(bad)).load(), {});
});

test('storage 不能用時只記在記憶體，不會丟例外', () => {
  const f = createFoldState(() => {
    throw new Error('SecurityError');
  });
  f.set('ipp', false);
  assert.deepEqual(f.load(), { ipp: false });
});
