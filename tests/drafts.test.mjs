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
