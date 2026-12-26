import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pinnedLabel, ippFoundLink, foundLinks, ringsOf, showRings, parseRings, DEFAULT_RINGS, RING_PALETTE, ringColor, KEY_POINTS, pointLabel } from '../js/lib/mapLabels.js';
import { distance } from '../js/lib/twd97.js';

test('IPP 與發現點顯示 TWD97 座標', () => {
  assert.deepEqual(pinnedLabel({ type: 'found', lat: 25.0296, lng: 121.5354 }), { title: '發現點', coord: '304031 2769163' });
  assert.equal(pinnedLabel({ type: 'ipp', lat: 25.0296, lng: 121.5354 }).title, 'IPP');
});

test('其他類型或沒座標不顯示', () => {
  assert.equal(pinnedLabel({ type: 'camp', lat: 25.03, lng: 121.53 }), null);
  assert.equal(pinnedLabel({ type: 'ipp', lat: null, lng: null }), null);
  assert.equal(pinnedLabel(null), null);
});

test('IPP 到發現點的連線與距離', () => {
  const ipp = { type: 'ipp', lat: 25.0296, lng: 121.5354 };
  const found = { type: 'found', lat: 25.03125, lng: 121.5339 };
  const r = ippFoundLink([{ type: 'camp', lat: 25.02, lng: 121.53 }, found, ipp]);
  assert.deepEqual(r.points, [[25.0296, 121.5354], [25.03125, 121.5339]]);
  assert.equal(r.meters, distance(25.0296, 121.5354, 25.03125, 121.5339));
  assert.match(r.text, /^\d+ m$/); // 約 240 公尺
  const far = ippFoundLink([ipp, { type: 'found', lat: 25.06, lng: 121.54 }]);
  assert.match(far.text, /^\d+\.\d{2} km$/);
});

test('少一個點或沒座標就不畫線', () => {
  assert.equal(ippFoundLink([{ type: 'ipp', lat: 25.03, lng: 121.53 }]), null);
  assert.equal(ippFoundLink([{ type: 'ipp', lat: 25.03, lng: 121.53 }, { type: 'found', lat: null, lng: null }]), null);
  assert.equal(ippFoundLink(null), null);
});

test('距離圈：沒設定用 1.6、3 km，設定了照設定', () => {
  assert.deepEqual(ringsOf({ ipp: {} }), [1.6, 3]);
  assert.deepEqual(ringsOf({ ipp: { rings: [2, 5] } }), [2, 5]); // 已經存過的照舊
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

test('距離圈顏色：預設紅色，只接受調色盤裡的顏色', () => {
  assert.equal(ringColor(null), '#dc2626');
  assert.equal(ringColor('#2563eb'), '#2563eb');
  assert.equal(ringColor('red; background:url(x)'), '#dc2626');
  assert.equal(RING_PALETTE[0], '#dc2626');
});

test('PLS、LKP 也常駐顯示座標，定義齊全', () => {
  assert.equal(pinnedLabel({ type: 'pls', lat: 25.03, lng: 121.53 }).title, 'PLS');
  assert.equal(pinnedLabel({ type: 'lkp', lat: 25.03, lng: 121.53 }).title, 'LKP');
  for (const t of ['ipp', 'pls', 'lkp']) for (const k of ['short', 'name', 'en', 'q', 'desc']) assert.ok(KEY_POINTS[t][k], `${t}.${k}`);
  assert.equal(pointLabel('ipp'), 'IPP 初始搜索計畫點');
  assert.equal(pointLabel('camp'), null);
});

test('PLS、LKP 也各自連到發現點', () => {
  const found = { type: 'found', lat: 25.03125, lng: 121.5339 };
  const ipp = { type: 'ipp', lat: 25.0296, lng: 121.5354 };
  const pls = { type: 'pls', lat: 25.028, lng: 121.537 };
  const lkp = { type: 'lkp', lat: 25.0315, lng: 121.532 };
  const links = foundLinks([lkp, found, pls, ipp]);
  assert.deepEqual(links.map((l) => l.label), ['IPP → 發現點', 'PLS → 發現點', 'LKP → 發現點']);
  const p = links.find((l) => l.type === 'pls');
  assert.equal(p.meters, distance(pls.lat, pls.lng, found.lat, found.lng));
  assert.deepEqual(p.points, [[pls.lat, pls.lng], [found.lat, found.lng]]);
  assert.notEqual(p.color, links[0].color);
  // 缺的點跳過；沒有發現點就不畫
  assert.deepEqual(foundLinks([found, lkp]).map((l) => l.type), ['lkp']);
  assert.deepEqual(foundLinks([ipp, pls, lkp]), []);
  assert.deepEqual(foundLinks([found, { type: 'pls', lat: null, lng: null }]), []);
});

test('focusMarker：?sig 只找訊號點，名稱叫 SIG1 的地圖標記不會搶走', async () => {
  const { focusMarker } = await import('../js/lib/mapLabels.js');
  const named = { key: 'SIG1', name: 'SIG1', type: 'poi', lat: 23.9, lng: 121.5 };
  const sig = { key: 'SIG1', name: '鞍部', type: 'signal', lat: 23.91, lng: 121.51 };
  const found = { key: '發現點', name: '發現點', type: 'found', lat: 23.92, lng: 121.52 };
  const sigNamedFound = { key: 'SIG2', name: '發現點', type: 'signal', lat: 23.93, lng: 121.53 };
  const list = [named, found, sig, sigNamedFound, { key: 'SIG3', name: '沒座標', type: 'signal', lat: null, lng: null }];
  assert.equal(focusMarker(list, { sig: 'SIG1' }), sig);
  assert.equal(focusMarker(list, { sig: 'SIG2' }), sigNamedFound);
  assert.equal(focusMarker(list, { sig: 'SIG3' }), null);
  assert.equal(focusMarker(list, { sig: 'SIG9' }), null);
  assert.equal(focusMarker(list, { focus: '發現點' }), found);
  assert.equal(focusMarker(list, { focus: 'SIG1' }), named);
  assert.equal(focusMarker(list, {}), null);
  assert.equal(focusMarker(null, { focus: 'x' }), null);
});

test('parseRings 接受中文鍵盤打出的全形標點與數字', () => {
  assert.deepEqual(parseRings('1。6，３').rings, [1.6, 3]);
});
