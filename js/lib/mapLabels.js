// 地圖上常駐顯示座標的重要點（IPP、發現點），不用點標記就看得到。純函式，可在 node 下測試。
import { wgs84ToTwd97, distance } from './twd97.js';

const PINNED = { ipp: 'IPP', found: '發現點' };

// 回傳要常駐顯示的兩行文字，其他類型或沒座標回傳 null
export function pinnedLabel(m) {
  const title = PINNED[m?.type];
  if (!title || !Number.isFinite(m.lat) || !Number.isFinite(m.lng)) return null;
  const t = wgs84ToTwd97(m.lat, m.lng);
  return { title, coord: `${Math.round(t.x)} ${Math.round(t.y)}` };
}

const ok = (m) => m && Number.isFinite(m.lat) && Number.isFinite(m.lng);

// IPP 到發現點的連線與直線距離；兩點都有座標才回傳，否則 null
export function ippFoundLink(markers) {
  const ipp = (markers || []).find((m) => m?.type === 'ipp' && ok(m));
  const found = (markers || []).find((m) => m?.type === 'found' && ok(m));
  if (!ipp || !found) return null;
  const meters = distance(ipp.lat, ipp.lng, found.lat, found.lng);
  return {
    points: [[ipp.lat, ipp.lng], [found.lat, found.lng]],
    mid: [(ipp.lat + found.lat) / 2, (ipp.lng + found.lng) / 2],
    meters,
    text: meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`,
  };
}

// IPP 距離圈：沒設定時用 2 km、5 km；只有搜索中、暫停的案件畫
export const DEFAULT_RINGS = [2, 5];
const RING_MAX = 100;
const RING_COUNT = 6;

export function ringsOf(c) {
  const r = c?.ipp?.rings;
  return Array.isArray(r) ? r.filter((x) => Number.isFinite(x) && x > 0) : DEFAULT_RINGS;
}

export const showRings = (status) => status === '搜索中' || status === '暫停';

// 解析使用者輸入的半徑（公里），例如「2, 5」「1 3 10」；留空表示不畫圈
export function parseRings(text) {
  const parts = String(text ?? '').split(/[\s,，、;；]+/).filter(Boolean);
  const nums = parts.map((p) => Number(p.replace(/km$/i, '')));
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return { error: '半徑要填大於 0 的數字（公里），用逗號隔開' };
  if (nums.some((n) => n > RING_MAX)) return { error: `半徑最多 ${RING_MAX} 公里` };
  const rings = [...new Set(nums.map((n) => +n.toFixed(2)))].sort((a, b) => a - b);
  if (rings.length > RING_COUNT) return { error: `最多 ${RING_COUNT} 個圈` };
  return { rings };
}
