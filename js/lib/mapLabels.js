// 地圖上常駐顯示座標的重要點（IPP、發現點），不用點標記就看得到。純函式，可在 node 下測試。
import { wgs84ToTwd97, distance, toHalfWidth } from './twd97.js';

// IPP、PLS、LKP 的定義（加拿大陸域搜救訓練標準及北美搜索管理教材）。地圖、編輯頁、摘要、圖例共用
export const KEY_POINTS = {
  ipp: { short: 'IPP', name: '初始搜索計畫點', en: 'Initial Planning Point', q: '最初從哪裡開始規劃搜索？', desc: '搜索管理人員綜合情資選定的地理基準，用來建立初始搜索範圍；原始紀錄保留。' },
  pls: { short: 'PLS', name: '最後目擊位置', en: 'Point Last Seen', q: '最後在哪裡看見人？', desc: '目擊者最後親眼看見失聯者的位置，依據是目擊證詞、監視器影像等。' },
  lkp: { short: 'LKP', name: '最後已知位置', en: 'Last Known Point', q: '最後有證據證明人在哪裡？', desc: '有可靠情資或物證（足跡、遺留物品、定位紀錄）支持失聯者曾經在的位置，可隨新情資更新。' },
};
export const pointLabel = (type) => (KEY_POINTS[type] ? `${KEY_POINTS[type].short} ${KEY_POINTS[type].name}` : null);

const PINNED = { ipp: 'IPP', pls: 'PLS', lkp: 'LKP', found: '發現點' };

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
  return foundLinks(markers).find((l) => l.type === 'ipp') || null;
}

// IPP、PLS、LKP 各自到發現點的連線與直線距離；有座標的才畫，沒有發現點就是空陣列
export const LINK_COLORS = { ipp: '#1c1917', pls: '#4f46e5', lkp: '#0d9488' };
export function foundLinks(markers) {
  const list = markers || [];
  const found = list.find((m) => m?.type === 'found' && ok(m));
  if (!found) return [];
  return Object.keys(LINK_COLORS).flatMap((type) => {
    const p = list.find((m) => m?.type === type && ok(m));
    if (!p) return [];
    const meters = distance(p.lat, p.lng, found.lat, found.lng);
    return [{
      type,
      label: `${PINNED[type]} → 發現點`,
      color: LINK_COLORS[type],
      points: [[p.lat, p.lng], [found.lat, found.lng]],
      mid: [(p.lat + found.lat) / 2, (p.lng + found.lng) / 2],
      meters,
      text: meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`,
    }];
  });
}

// IPP 距離圈：沒設定時用 1.6 km、3 km；只有搜索中、暫停的案件畫
export const DEFAULT_RINGS = [1.6, 3];
const RING_MAX = 100;
const RING_COUNT = 6;

export function ringsOf(c) {
  const r = c?.ipp?.rings;
  return Array.isArray(r) ? r.filter((x) => Number.isFinite(x) && x > 0) : DEFAULT_RINGS;
}

export const showRings = (status) => status === '搜索中' || status === '暫停';

// 解析使用者輸入的半徑（公里），例如「2, 5」「1 3 10」；留空表示不畫圈
export function parseRings(text) {
  const parts = toHalfWidth(text).split(/[\s,，、;；]+/).filter(Boolean);
  const nums = parts.map((p) => Number(p.replace(/km$/i, '')));
  if (nums.some((n) => !Number.isFinite(n) || n <= 0)) return { error: '半徑要填大於 0 的數字（公里），用逗號隔開' };
  if (nums.some((n) => n > RING_MAX)) return { error: `半徑最多 ${RING_MAX} 公里` };
  const rings = [...new Set(nums.map((n) => +n.toFixed(2)))].sort((a, b) => a - b);
  if (rings.length > RING_COUNT) return { error: `最多 ${RING_COUNT} 個圈` };
  return { rings };
}

// 距離圈可以挑的顏色（記在這支手機）；不認得的值一律用預設紅色
export const RING_PALETTE = ['#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#db2777', '#ca8a04', '#1c1917'];
export const ringColor = (saved) => (RING_PALETTE.includes(saved) ? saved : RING_PALETTE[0]);

// 網址指定要看哪個標記：?sig=SIG1 只找訊號點（地圖標記的 key 就是名稱，名稱剛好叫 SIG1 也不會搶走）；
// ?focus=名稱或 key 找第一個相符的。沒座標的不算。
export function focusMarker(markers, q) {
  const list = (Array.isArray(markers) ? markers : []).filter((m) => m && m.lat != null && m.lng != null);
  if (q?.sig) return list.find((m) => m.type === 'signal' && m.key === q.sig) || null;
  if (q?.focus) return list.find((m) => m.name === q.focus || m.key === q.focus) || null;
  return null;
}
