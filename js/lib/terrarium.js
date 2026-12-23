// 線上 DEM：Mapzen Terrarium 高程圖磚（AWS Open Data，台灣是 SRTM 30 m）。
//   圖磚是 Web Mercator 的 256×256 PNG，高程 = R×256 + G + B/256 − 32768（公尺）。
//   視域照舊在 TWD97 20 m 格網上算：每個格心換成墨卡托像素，從拼好的圖磚雙線性取樣。
import { twd97ToWgs84 } from './twd97.js';

export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
// z12 一個像素約 35 m，原始資料只有 30 m，抓更細只會更大、不會更準
export const TERRARIUM_ZOOM = 12;
export const DEM_CELL = 20;
// 半徑上限：40 km 是 4001×4001 格，計算時約 250 MB；50 km 要 400 MB，手機可能直接當掉
export const MAX_DISTANCE = 40000;

export const tileUrl = (z, x, y) => TERRARIUM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y);

// RGBA（Uint8ClampedArray）→ 高程。海上是海底深度（負值），當成海面 0 m
export function decodeTerrarium(rgba) {
  const out = new Float32Array(rgba.length / 4);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, rgba[i * 4] * 256 + rgba[i * 4 + 1] + rgba[i * 4 + 2] / 256 - 32768);
  return out;
}

// 經緯度 → 縮放 z 的全球墨卡托像素座標（256 px 圖磚）
export function mercatorPx(lat, lng, z) {
  const n = 256 * 2 ** z;
  const l = (lat * Math.PI) / 180;
  return { px: ((lng + 180) / 360) * n, py: ((1 - Math.log(Math.tan(l) + 1 / Math.cos(l)) / Math.PI) / 2) * n };
}

// 以基地台（TWD97）為中心、半徑 maxDistance 的格網；觀測點在正中間那一格
export function gridAround(station, maxDistance, cell = DEM_CELL) {
  const R = Math.floor(maxDistance / cell);
  const x0 = Math.floor(station.x / cell) * cell - R * cell;
  const y0 = Math.floor(station.y / cell) * cell + (R + 1) * cell;
  return { grid: { x0, y0, cell, w: 2 * R + 1, h: 2 * R + 1 }, ox: R, oy: R };
}

// 格網每個格心的墨卡托像素座標。全部格子都做投影太慢：每 STEP 格算一次，中間線性內插（誤差遠小於 1 像素）
const STEP = 16;
function pixelLattice({ x0, y0, cell, w, h }, z) {
  const gw = Math.ceil((w - 1) / STEP) + 1;
  const gh = Math.ceil((h - 1) / STEP) + 1;
  const px = new Float64Array(gw * gh);
  const py = new Float64Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const ll = twd97ToWgs84(x0 + (i * STEP + 0.5) * cell, y0 - (j * STEP + 0.5) * cell);
      const m = mercatorPx(ll.lat, ll.lng, z);
      px[j * gw + i] = m.px;
      py[j * gw + i] = m.py;
    }
  }
  return { gw, gh, px, py };
}

// 需要哪些圖磚：回傳 { z, tx0, ty0, tw, th }（含雙線性取樣要用到的鄰近像素）
export function tilesFor(grid, z = TERRARIUM_ZOOM) {
  const { px, py } = pixelLattice(grid, z);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let k = 0; k < px.length; k++) {
    minX = Math.min(minX, px[k]);
    maxX = Math.max(maxX, px[k]);
    minY = Math.min(minY, py[k]);
    maxY = Math.max(maxY, py[k]);
  }
  const tx0 = Math.floor((minX - 1) / 256);
  const ty0 = Math.floor((minY - 1) / 256);
  return { z, tx0, ty0, tw: Math.floor((maxX + 1) / 256) - tx0 + 1, th: Math.floor((maxY + 1) / 256) - ty0 + 1 };
}

// tiles：tilesFor 的結果；mosaic：(tw×256)×(th×256) 的高程（row-major，左上是 tx0, ty0 圖磚的左上角）
// 回傳格網上的高程（Float32Array，w×h）
export function sampleGrid(grid, tiles, mosaic) {
  const { w, h } = grid;
  const { z, tx0, ty0, tw } = tiles;
  const mw = tw * 256;
  const { gw, px, py } = pixelLattice(grid, z);
  const bx = tx0 * 256 + 0.5; // 像素值代表像素中心
  const by = ty0 * 256 + 0.5;
  const out = new Float32Array(w * h);
  for (let r = 0; r < h; r++) {
    const j = Math.floor(r / STEP);
    const fy = (r - j * STEP) / STEP;
    for (let c = 0; c < w; c++) {
      const i = Math.floor(c / STEP);
      const fx = (c - i * STEP) / STEP;
      const k = j * gw + i;
      // fx 或 fy 為 0 時不用右邊／下面的粗格點（gw、gh 已多留一個，這裡只是不讀用不到的點）
      const k1 = fx ? k + 1 : k;
      const k2 = fy ? k + gw : k;
      const k3 = fx ? k2 + 1 : k2;
      const x = (px[k] * (1 - fx) + px[k1] * fx) * (1 - fy) + (px[k2] * (1 - fx) + px[k3] * fx) * fy - bx;
      const y = (py[k] * (1 - fx) + py[k1] * fx) * (1 - fy) + (py[k2] * (1 - fx) + py[k3] * fx) * fy - by;
      const X = Math.floor(x);
      const Y = Math.floor(y);
      const ax = x - X;
      const ay = y - Y;
      const q = Y * mw + X;
      out[r * w + c] = (mosaic[q] * (1 - ax) + mosaic[q + 1] * ax) * (1 - ay) + (mosaic[q + mw] * (1 - ax) + mosaic[q + mw + 1] * ax) * ay;
    }
  }
  return out;
}
