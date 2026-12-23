import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ippCoord, foundDistance } from '../js/lib/caseSchema.js';
import { distance } from '../js/lib/twd97.js';

const base = () => ({ ipp: { lat: null, lng: null }, area: { markers: [] }, found: { lat: 23.92, lng: 121.52, distanceFromIpp: '' } });

test('IPP 座標：ipp 欄位優先，沒有就用 IPP 標記', () => {
  const c = base();
  assert.equal(ippCoord(c), null);
  c.area.markers.push({ name: 'IPP', type: 'ipp', lat: 23.9, lng: 121.5 });
  assert.deepEqual(ippCoord(c), { lat: 23.9, lng: 121.5 });
  c.ipp = { lat: 23.91, lng: 121.51 };
  assert.deepEqual(ippCoord(c), { lat: 23.91, lng: 121.51 });
});

test('沒有手動填時依座標自動算，超過 1 km 用 km', () => {
  const c = base();
  c.ipp = { lat: 23.9, lng: 121.5 };
  const r = foundDistance(c);
  assert.equal(r.auto, true);
  const m = distance(23.9, 121.5, 23.92, 121.52);
  assert.equal(r.text, `${(m / 1000).toFixed(2)} km`);
});

test('不到 1 km 用公尺', () => {
  const c = base();
  c.ipp = { lat: 23.92, lng: 121.517 };
  assert.match(foundDistance(c).text, /^\d+ m$/);
});

test('手動填的優先', () => {
  const c = base();
  c.ipp = { lat: 23.9, lng: 121.5 };
  c.found.distanceFromIpp = ' 約 2 公里 ';
  assert.deepEqual(foundDistance(c), { text: '約 2 公里', auto: false });
});

test('缺座標或沒有發現資料時回傳 null', () => {
  const c = base();
  assert.equal(foundDistance(c), null);
  c.ipp = { lat: 23.9, lng: 121.5 };
  c.found.lat = null;
  assert.equal(foundDistance(c), null);
  assert.equal(foundDistance({ found: null }), null);
  assert.equal(foundDistance({ found: '舊資料文字' }), null);
});
