import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeTerrarium, mercatorPx, gridAround, tilesFor, sampleGrid, tileUrl } from '../js/lib/terrarium.js';
import { wgs84ToTwd97, twd97ToWgs84 } from '../js/lib/twd97.js';

test('Terrarium 解碼：R×256 + G + B/256 − 32768，海底（負值）當海面 0 m', () => {
  const rgba = new Uint8ClampedArray([128, 0, 0, 255, 143, 112, 128, 255, 127, 255, 0, 255, 115, 50, 0, 255]);
  assert.deepEqual([...decodeTerrarium(rgba)], [0, 3952.5, 0, 0]);
});

test('圖磚網址', () => {
  assert.equal(tileUrl(12, 3424, 1773), 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/3424/1773.png');
});

test('墨卡托像素：玉山在 z12 的圖磚 3424/1773', () => {
  const { px, py } = mercatorPx(23.47, 120.957, 12);
  assert.equal(Math.floor(px / 256), 3424);
  assert.equal(Math.floor(py / 256), 1773);
  const o = mercatorPx(0, 0, 0);
  assert.deepEqual(o, { px: 128, py: 128 });
});

test('以基地台為中心的格網：觀測點在正中間那一格', () => {
  const s = { x: 250012.3, y: 2600031.9 };
  const { grid, ox, oy } = gridAround(s, 1000);
  assert.deepEqual(grid, { x0: 249000, y0: 2601040, cell: 20, w: 101, h: 101 });
  assert.equal(ox, 50);
  assert.equal(oy, 50);
  // 基地台落在 (ox, oy) 那一格裡
  assert.equal(Math.floor((s.x - grid.x0) / grid.cell), ox);
  assert.equal(Math.floor((grid.y0 - s.y) / grid.cell), oy);
});

test('取樣位置正確：高程設成全球像素 x / y，取回來就是格心的墨卡托座標', () => {
  const s = wgs84ToTwd97(23.47, 120.957);
  const { grid } = gridAround(s, 3000);
  const tiles = tilesFor(grid);
  assert.equal(tiles.z, 12);
  const mw = tiles.tw * 256;
  const mh = tiles.th * 256;
  const mx = new Float32Array(mw * mh);
  const my = new Float32Array(mw * mh);
  for (let y = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++) {
      // 像素中心的全球座標（減一個大數，避免 Float32 精度不夠）
      mx[y * mw + x] = tiles.tx0 * 256 + x + 0.5 - 876000;
      my[y * mw + x] = tiles.ty0 * 256 + y + 0.5 - 453000;
    }
  }
  const gx = sampleGrid(grid, tiles, mx);
  const gy = sampleGrid(grid, tiles, my);
  assert.equal(gx.length, grid.w * grid.h);
  let worst = 0;
  for (const [c, r] of [[0, 0], [grid.w - 1, 0], [0, grid.h - 1], [grid.w - 1, grid.h - 1], [150, 150], [37, 211]]) {
    const ll = twd97ToWgs84(grid.x0 + (c + 0.5) * grid.cell, grid.y0 - (r + 0.5) * grid.cell);
    const m = mercatorPx(ll.lat, ll.lng, 12);
    const i = r * grid.w + c;
    worst = Math.max(worst, Math.abs(gx[i] - (m.px - 876000)), Math.abs(gy[i] - (m.py - 453000)));
  }
  assert.ok(worst < 0.05, `取樣誤差 ${worst} 像素`);
  assert.ok(gx.every(Number.isFinite) && gy.every(Number.isFinite));
});
