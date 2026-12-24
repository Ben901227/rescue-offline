import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderTile, withBox, pixelToLatLng } from '../js/lib/handshakeTile.js';
import { wgs84ToTwd97 } from '../js/lib/twd97.js';

const z = 13;
const world = 256 * 2 ** z;
const tx = Math.floor(((121 + 180) / 360) * 2 ** z) * 256;
const r = (23.5 * Math.PI) / 180;
const ty = Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z) * 256;
const at = { x: tx, y: ty, z, size: 256 };
const o = wgs84ToTwd97(23.5, 121);
// 以 (23.5, 121) 為中心、邊長 20 km 的格網；只有左半邊看得到
const half = (rgb) => {
  const [w, h, cell] = [100, 100, 200];
  const bits = new Uint8Array((w * h) / 8 + 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w / 2; x++) bits[(y * w + x) >> 3] |= 1 << ((y * w + x) & 7);
  return withBox({ grid: { x0: o.x - 10000, y0: o.y + 10000, cell, w, h }, bits, rgb, alpha: 128 });
};
const px = (d, x, y) => [...d.subarray((y * 256 + x) * 4, (y * 256 + x) * 4 + 4)];

test('像素換經緯度：世界中心與已知位置', () => {
  const c = pixelToLatLng(world / 2, world / 2, z);
  assert.ok(Math.abs(c.lat) < 1e-9 && Math.abs(c.lng) < 1e-9);
  const p = pixelToLatLng(((121 + 180) / 360) * world, ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * world, z);
  assert.ok(Math.abs(p.lat - 23.5) < 1e-9 && Math.abs(p.lng - 121) < 1e-9);
});

test('範圍外的圖磚回傳 null', () => {
  assert.equal(renderTile([half([255, 0, 0])], { ...at, x: at.x + 256 * 200 }), null);
  assert.equal(renderTile([], at), null);
});

test('每個像素的顏色和直接查座標一致', () => {
  const d = renderTile([half([10, 20, 30])], at);
  for (const [x, y] of [[3, 3], [60, 200], [128, 128], [200, 40], [252, 252]]) {
    const ll = pixelToLatLng(at.x + x + 0.5, at.y + y + 0.5, z);
    const seen = wgs84ToTwd97(ll.lat, ll.lng).x < o.x;
    assert.deepEqual(px(d, x, y), seen ? [10, 20, 30, 128] : [0, 0, 0, 0], `${x},${y}`);
  }
});

test('兩筆重疊的地方兩種顏色輪流出現', () => {
  const d = renderTile([half([255, 0, 0]), half([0, 0, 255])], { ...at, x: at.x - 256 });
  const colors = new Set();
  for (let x = 0; x < 256; x++) colors.add(px(d, x, 100).join());
  assert.ok(colors.has('255,0,0,128') && colors.has('0,0,255,128'));
});
