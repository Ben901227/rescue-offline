import { test } from 'node:test';
import assert from 'node:assert/strict';
import { valueText, onlyChanged, groupChanges } from '../js/lib/historyText.js';

const label = (k) => ({ date: '日期', entries: '搜救紀錄', text: '', by: null })[k] ?? (k === 'by' ? null : k);

test('文字、清單、每日紀錄都變成看得懂的文字；代號與隱藏欄位不列', () => {
  assert.equal(valueText(undefined), '');
  assert.equal(valueText(41), '41');
  assert.equal(valueText(['a', 'b']), '・a\n・b');
  assert.equal(valueText([23.9, 121.4]), '23.9, 121.4');
  assert.equal(valueText([{ id: 'i1', text: '主繩', by: 'x' }], label), '・主繩');
  assert.equal(valueText([{ date: '10/11', entries: ['出發', '折返'], note: '' }], label), '・日期：10/11\n　搜救紀錄：\n　・出發\n　・折返');
});

test('清單只列不一樣的項目', () => {
  assert.deepEqual(onlyChanged(['a', 'b', 'c'], ['a', 'B', 'c']), { before: ['b'], after: ['B'], same: 2 });
  assert.deepEqual(onlyChanged(['a', 'a'], ['a']), { before: ['a'], after: [], same: 1 });
  assert.deepEqual(onlyChanged(['a', 'b'], ['b', 'a']), { before: ['a', 'b'], after: ['b', 'a'], same: 0 });
  assert.deepEqual(onlyChanged(undefined, ['a']), { before: undefined, after: ['a'], same: 0 });
  assert.deepEqual(onlyChanged('x', 'y'), { before: 'x', after: 'y', same: 0 });
});

test('緯度、經度合成一項一起還原', () => {
  const g = groupChanges([{ path: ['ipp', 'lat'], before: 1, after: 3 }, { path: ['report'], after: 'x' }, { path: ['ipp', 'lng'], before: 2, after: 2 }]);
  assert.deepEqual(g[0], { paths: [['ipp', 'lat'], ['ipp', 'lng']], path: ['ipp'], coord: true, before: '1, 2', after: '3, 2' });
  assert.deepEqual(g[1], { paths: [['report']], path: ['report'], before: undefined, after: 'x' });
});
