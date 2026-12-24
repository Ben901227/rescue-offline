// 搜救路線：計算長度、顏色，以及儲存案件時要寫哪些、刪哪些路線。
import { distance } from './twd97.js';

export function routeLength(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) m += distance(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]);
  return m;
}

export const ROUTE_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2'];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 套用一條路線的變動：{ set: 路線 } 新增或取代同 id 的那一條；{ remove: id } 刪除
export function applyRouteChange(routes, { set, remove } = {}) {
  if (remove) return routes.filter((r) => r.id !== remove);
  if (!set) return routes;
  return routes.some((r) => r.id === set.id) ? routes.map((r) => (r.id === set.id ? set : r)) : [...routes, set];
}

// 儲存案件時，路線要怎麼處理。回傳 { routes: 存回本機的, write: 要寫上雲端的, remove: 要從雲端刪的 id }
//   current：本機目前的路線（背景同步會更新）；手機上還沒有這個案件時是 undefined
//   next：這次送出的案件裡的路線，可能是開頁時讀的舊資料，所以預設不拿來和 current 比對
//   fromCloud：案件已經在雲端
//   change：不給＝不動雲端路線；{ set } 或 { remove }＝只動那一條，也可以給好幾個 [{ set }, { remove }]；'all'＝以 next 為準，next 沒有的會刪掉（匯入備份）
export function planRoutes({ current, next = [], fromCloud, change }) {
  const before = current || [];
  if (change === 'all') {
    const old = new Map(before.map((r) => [r.id, r]));
    const keep = new Set(next.map((r) => r.id));
    return { routes: next, write: next.filter((r) => !fromCloud || !same(r, old.get(r.id))), remove: before.filter((r) => !keep.has(r.id)).map((r) => r.id) };
  }
  const list = change ? [change].flat() : [];
  const routes = list.reduce(applyRouteChange, current || next);
  const write = fromCloud ? list.flatMap((x) => x.set || []) : routes;
  return { routes, write, remove: list.flatMap((x) => x.remove || []) };
}
