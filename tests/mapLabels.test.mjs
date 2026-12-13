import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinnedLabel, ippFoundLink, ringsOf, showRings, parseRings, DEFAULT_RINGS } from '../js/lib/mapLabels.js';
import { distance } from '../js/lib/twd97.js';

test('IPP 與發現點顯示 TWD97 座標', () => {
  assert.deepEqual(pinnedLabel({ type: 'found', lat: 23.4903, lng: 121.055133 }), { title: '發現點', coord: '255631 2598578' });
  assert.equal(pinnedLabel({ type: 'ipp', lat: 23.4903, lng: 121.055133 }).title, 'IPP');
});

test('其他類型或沒座標不顯示', () => {
  assert.equal(pinnedLabel({ type: 'camp', lat: 23.49, lng: 121.05 }), null);
  assert.equal(pinnedLabel({ type: 'ipp', lat: null, lng: null }), null);
  assert.equal(pinnedLabel(null), null);
});

test('IPP 到發現點的連線與距離', () => {
  const ipp = { type: 'ipp', lat: 23.4903, lng: 121.055133 };
  const found = { type: 'found', lat: 23.492411, lng: 121.053519 };
  const r = ippFoundLink([{ type: 'camp', lat: 23.48, lng: 121.05 }, found, ipp]);
  assert.deepEqual(r.points, [[23.4903, 121.055133], [23.492411, 121.053519]]);
  assert.equal(r.meters, distance(23.4903, 121.055133, 23.492411, 121.053519));
  assert.match(r.text, /^\d+ m$/); // 約 290 公尺
  const far = ippFoundLink([ipp, { type: 'found', lat: 23.52, lng: 121.06 }]);
  assert.match(far.text, /^\d+\.\d{2} km$/);
});

test('少一個點或沒座標就不畫線', () => {
  assert.equal(ippFoundLink([{ type: 'ipp', lat: 23.49, lng: 121.05 }]), null);
  assert.equal(ippFoundLink([{ type: 'ipp', lat: 23.49, lng: 121.05 }, { type: 'found', lat: null, lng: null }]), null);
  assert.equal(ippFoundLink(null), null);
});

test('距離圈：沒設定用 2、5 km，設定了照設定', () => {
  assert.deepEqual(ringsOf({ ipp: {} }), [2, 5]);
  assert.deepEqual(ringsOf(null), DEFAULT_RINGS);
  assert.deepEqual(ringsOf({ ipp: { rings: [1, 3, 10] } }), [1, 3, 10]);
  assert.deepEqual(ringsOf({ ipp: { rings: [] } }), []); // 清空＝不畫
});

test('只有搜索中、暫停畫圈', () => {
  assert.equal(showRings('搜索中'), true);
  assert.equal(showRings('暫停'), true);
  assert.equal(showRings('已尋獲'), false);
  assert.equal(showRings('結案'), false);
});

test('解析半徑輸入', () => {
  assert.deepEqual(parseRings('2, 5'), { rings: [2, 5] });
  assert.deepEqual(parseRings('10 1、3km'), { rings: [1, 3, 10] });
  assert.deepEqual(parseRings('5,5,2'), { rings: [2, 5] });
  assert.deepEqual(parseRings('0.5'), { rings: [0.5] });
  assert.deepEqual(parseRings(''), { rings: [] });
  assert.ok(parseRings('abc').error);
  assert.ok(parseRings('-1').error);
  assert.ok(parseRings('200').error);
  assert.ok(parseRings('1 2 3 4 5 6 7').error);
});
