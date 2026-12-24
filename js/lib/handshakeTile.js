// 算一張握手範圍圖磚的像素。背景執行緒（handshakeTileWorker.js）用，背景不能用時主畫面也直接用。
// 遮罩在 TWD97 格網上，地圖是 Web Mercator：每張圖磚切成 16×16 小格，
// 小格角點換算 TWD97 後內插到像素，再查遮罩，任何縮放層級位置都準。
import { wgs84ToTwd97 } from './twd97.js';
import { maskAt } from './mask.js';

const STEP = 16;
const STRIPE = 6; // 斜紋每條的寬度（像素）

const boundsOf = ({ grid }) => ({ minX: grid.x0, maxX: grid.x0 + grid.w * grid.cell, minY: grid.y0 - grid.h * grid.cell, maxY: grid.y0 });
export const withBox = (m) => ({ ...m, box: boundsOf(m) });

// Web Mercator 像素座標 → 經緯度（與 Leaflet 的 map.unproject 相同）
export function pixelToLatLng(px, py, z) {
  const world = 256 * 2 ** z;
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * py) / world))) * 180) / Math.PI, lng: (px / world) * 360 - 180 };
}

// masks：[{ grid, bits, rgb, alpha, box }]；x、y 是圖磚左上角的像素座標。
// 回傳 RGBA（Uint8ClampedArray），整張沒有東西時回傳 null
export function renderTile(masks, { x, y, z, size }) {
  const n = size / STEP + 1;
  const pts = [];
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const ll = pixelToLatLng(x + i * STEP, y + j * STEP, z);
      pts.push(wgs84ToTwd97(ll.lat, ll.lng));
    }
  }
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const tile = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  const hits = masks.filter(({ box }) => box.minX < tile.maxX && box.maxX > tile.minX && box.minY < tile.maxY && box.maxY > tile.minY);
  if (!hits.length) return null;

  const data = new Uint8ClampedArray(size * size * 4);
  const on = [];
  for (let py = 0; py < size; py++) {
    const j = Math.floor(py / STEP);
    const fy = (py + 0.5 - j * STEP) / STEP;
    for (let px = 0; px < size; px++) {
      const i = Math.floor(px / STEP);
      const fx = (px + 0.5 - i * STEP) / STEP;
      const a = pts[j * n + i];
      const b = pts[j * n + i + 1];
      const c = pts[(j + 1) * n + i];
      const d = pts[(j + 1) * n + i + 1];
      const tx = (a.x * (1 - fx) + b.x * fx) * (1 - fy) + (c.x * (1 - fx) + d.x * fx) * fy;
      const ty = (a.y * (1 - fx) + b.y * fx) * (1 - fy) + (c.y * (1 - fx) + d.y * fx) * fy;
      let k = 0;
      for (const m of hits) if (maskAt(m, tx, ty)) on[k++] = m;
      if (!k) continue;
      // 斜紋用整張地圖的像素座標算，跨圖磚才接得起來
      const { rgb, alpha } = k === 1 ? on[0] : on[Math.floor((x + px + y + py) / STRIPE) % k];
      const o = (py * size + px) * 4;
      data[o] = rgb[0];
      data[o + 1] = rgb[1];
      data[o + 2] = rgb[2];
      data[o + 3] = alpha;
    }
  }
  return data;
}
