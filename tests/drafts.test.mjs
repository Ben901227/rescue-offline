import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftSlots, draftRevoked } from '../js/lib/drafts.js';

const [a, b, c] = ['a', 'b', 'c'].map((key) => ({ key }));

test('draftSlots：最多留兩份，新的在前，空的位置清掉', () => {
  assert.deepEqual(draftSlots(null, []), [['editorDraft', undefined], ['editorDraftOld', undefined]]);
  assert.deepEqual(draftSlots(a, []), [['editorDraft', a], ['editorDraftOld', undefined]]);
  assert.deepEqual(draftSlots(a, [b, c]), [['editorDraft', a], ['editorDraftOld', b]]);
  assert.deepEqual(draftSlots(null, [b, c]), [['editorDraft', b], ['editorDraftOld', c]]);
});

test('draftRevoked：雲端案件和另存版本的草稿要清，自己新增的留著', () => {
  const cloud = (root) => ({ key: 'x', base: { _sync: { source: 'cloud', root } } });
  assert.equal(draftRevoked(cloud(), { ids: [] }), true);
  assert.equal(draftRevoked(cloud('trainingCases'), { ids: [], root: 'cases' }), false);
  assert.equal(draftRevoked(cloud(), { ids: [], root: 'cases' }), true);
  assert.equal(draftRevoked({ key: 'x-phone', base: null }, { ids: ['x-phone'] }), true);
  assert.equal(draftRevoked({ key: '__new', base: null }, { ids: ['x-phone'] }), false);
  assert.equal(draftRevoked(undefined, { ids: [] }), false);
});

test('draftRevoked：只是不在一個案件時，只清那個案件自己的草稿', () => {
  const cloud = (key, me) => ({ key, me, base: { id: key, _sync: { source: 'cloud' } } });
  const what = { ids: ['x'], only: true, me: 'a@example.com' };
  assert.equal(draftRevoked(cloud('x', 'a@example.com'), what), true);
  assert.equal(draftRevoked(cloud('x'), what), true);
  assert.equal(draftRevoked(cloud('y', 'a@example.com'), what), false);
  assert.equal(draftRevoked(cloud('x', 'b@example.com'), what), false);
  assert.equal(draftRevoked({ key: '__new', base: null }, what), false);
  assert.equal(draftRevoked(undefined, what), false);
});

test('draftRevoked：舊版草稿沒有記 base，看案件代號判斷', () => {
  const old = { key: 'x' };
  assert.equal(draftRevoked(old, { ids: ['x'], known: ['x'] }), true); // 手機上還是雲端案件
  assert.equal(draftRevoked(old, { ids: [], known: [] }), true); // 案件已經不在手機上，打不開也還原不了
  assert.equal(draftRevoked({ key: 'x', base: null }, { ids: [], known: [] }), true); // 還原後再存過的舊草稿
  assert.equal(draftRevoked(old, { ids: [], known: ['x'] }), false); // 自己新增的案件
  assert.equal(draftRevoked(old, { ids: [], known: [], root: 'cases' }), false); // 只清正式案件時，可能是還沒下載的練習案件
  assert.equal(draftRevoked({ key: '__new', base: null }, { ids: [], known: [] }), false);
});
