// 地圖上常駐顯示座標的重要點（IPP、發現點），不用點標記就看得到。純函式，可在 node 下測試。
import { wgs84ToTwd97 } from './twd97.js';

const PINNED = { ipp: 'IPP', found: '發現點' };

// 回傳要常駐顯示的兩行文字，其他類型或沒座標回傳 null
export function pinnedLabel(m) {
  const title = PINNED[m?.type];
  if (!title || !Number.isFinite(m.lat) || !Number.isFinite(m.lng)) return null;
  const t = wgs84ToTwd97(m.lat, m.lng);
  return { title, coord: `${Math.round(t.x)} ${Math.round(t.y)}` };
}
