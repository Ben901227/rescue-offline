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

export const CLUSTER_CELL = 44; // 合併格子的邊長（像素），約一個手指寬
export const CLUSTER_MIN = 60; // 航點總數不超過這個就不合併
export const CLUSTER_MAX_ZOOM = 16; // 放大到這一層（含）以上各自顯示，除非畫面附近還是太多
export const CLUSTER_NEAR_MAX = 200; // 畫面附近超過這個數量就繼續合併（有的航跡每幾公尺就有一個航點，全放上去手機會卡）

// total：全部航點數；near：畫面附近的航點數；maxZoom：地圖能放到的最大層級，到底了就各自顯示，才點得到每一個
export const shouldCluster = (total, zoom, near = 0, maxZoom = Infinity) =>
  total > CLUSTER_MIN && zoom < maxZoom && (zoom < CLUSTER_MAX_ZOOM || near > CLUSTER_NEAR_MAX);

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
