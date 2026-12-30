import { toHalfWidth } from './twd97.js';

// 地圖上畫航跡與航點用的計算（不碰地圖物件，方便測試）。

// 航跡內容的指紋：畫面上會用到的東西（顏色、名稱、標籤、座標）都一樣，就不用重畫
export function trackSig(t, color, tags = '') {
  let h = 17;
  let n = 0;
  const add = (v) => {
    h = (Math.imul(h, 31) + Math.round(v * 1e6)) | 0;
    n++;
  };
  for (const tr of t.data.tracks) {
    add(tr.points.length);
    for (const p of tr.points) {
      add(p[0]);
      add(p[1]);
    }
  }
  return JSON.stringify([color, t.name, tags, t.data.tracks.map((tr) => tr.name || ''), n, h]);
}

export const CLUSTER_CELL = 72; // 密集區留出足夠間隔，減少數字遮住路線
export const WPT_DOT_ZOOM = 13;
export const WPT_LABEL_ZOOM = 15;
export const WPT_LABEL_MAX = 60;
export const CLUSTER_MAX_ZOOM = 16; // 點擊聚合數字時，第一次最多跳到這層
export const CLUSTER_NEAR_MAX = 200;

export const isNumberName = (name) => /^[0-9]+$/.test(toHalfWidth(name).trim());

export function waypointMode({ zoom, near, maxZoom }) {
  if (zoom < WPT_DOT_ZOOM) return 'none';
  if (near > CLUSTER_NEAR_MAX && zoom < maxZoom) return 'cluster';
  return zoom >= WPT_LABEL_ZOOM && near <= WPT_LABEL_MAX ? 'label' : 'dot';
}

// 把靠在一起的航點併成一組。points：[{ id, x, y, … }]，x、y 是整張地圖在這個縮放層級的像素座標，
// 所以平移時分組不會變。merge = false 時每個航點各自一組。
export function groupWaypoints(points, { zoom, merge, cell = CLUSTER_CELL }) {
  if (!merge) return points.map((p) => ({ key: `w|${p.id}`, items: [p] }));
  const cells = new Map();
  for (const p of points) {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.y / cell)}`;
    if (cells.has(k)) cells.get(k).push(p);
    else cells.set(k, [p]);
  }
  return [...cells].map(([k, items]) =>
    items.length === 1 ? { key: `w|${items[0].id}`, items } : { key: `c|${zoom}|${k}|${items.map((p) => p.id).join(',')}`, items }
  );
}
