import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinnedLabel } from '../js/lib/mapLabels.js';

test('IPP 與發現點顯示 TWD97 座標', () => {
  assert.deepEqual(pinnedLabel({ type: 'found', lat: 23.4903, lng: 121.055133 }), { title: '發現點', coord: '255631 2598578' });
  assert.equal(pinnedLabel({ type: 'ipp', lat: 23.4903, lng: 121.055133 }).title, 'IPP');
});

test('其他類型或沒座標不顯示', () => {
  assert.equal(pinnedLabel({ type: 'camp', lat: 23.49, lng: 121.05 }), null);
  assert.equal(pinnedLabel({ type: 'ipp', lat: null, lng: null }), null);
  assert.equal(pinnedLabel(null), null);
});
