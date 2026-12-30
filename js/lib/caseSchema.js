// 案件 JSON 的最低限度驗證與正規化。欄位說明見 cases/schema.md。

import { distance } from './twd97.js';

export const SCHEMA_VERSION = 1;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isCoord = (p) => isObj(p) && Number.isFinite(p.lat) && Number.isFinite(p.lng);

export function validateCase(data) {
  const errors = [];
  if (!isObj(data)) return ['檔案內容不是 JSON 物件'];
  if (!data.id || typeof data.id !== 'string') errors.push('缺少 id（案件代號，例如 shifanshan-2026-10）');
  if (!isObj(data.meta) || !data.meta.name) errors.push('缺少 meta.name（案件名稱）');

  for (const key of ['itinerary', 'log', 'teams', 'checklist', 'markers']) {
    const v = key === 'markers' ? data.area?.markers : data[key];
    if (v != null && !Array.isArray(v)) errors.push(`${key === 'markers' ? 'area.markers' : key} 必須是陣列`);
  }
  (data.area?.markers || []).forEach((m, i) => {
    if (m.lat == null && m.lng == null) return; // 座標待補
    if (!isCoord(m)) errors.push(`area.markers[${i}]（${m.name || '未命名'}）座標格式錯誤`);
  });
  if (data.area?.signalPoints != null && !Array.isArray(data.area.signalPoints)) errors.push('area.signalPoints 必須是陣列');
  (Array.isArray(data.area?.signalPoints) ? data.area.signalPoints : []).forEach((m, i) => {
    if (!isObj(m) || (m.lat == null && m.lng == null)) return; // 座標選填
    if (!isCoord(m)) errors.push(`area.signalPoints[${i}]（${m.name || '未命名'}）座標格式錯誤`);
  });
  if (data.found?.lat != null && !isCoord(data.found)) errors.push('found 座標格式錯誤');
  if (data.routes != null && !Array.isArray(data.routes)) errors.push('routes 必須是陣列');
  (Array.isArray(data.routes) ? data.routes : []).forEach((r, i) => {
    const ok = Array.isArray(r?.points) && r.points.length >= 2 && r.points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (!r?.id || !ok) errors.push(`routes[${i}]（${r?.name || '未命名'}）需要 id 與至少兩個 [緯度, 經度] 點`);
  });
  (data.checklist || []).forEach((g, i) => {
    if (!Array.isArray(g.items)) errors.push(`checklist[${i}].items 必須是陣列`);
  });
  return errors;
}

// 補上預設值，讓畫面不用到處判斷 undefined
export function normalizeCase(data) {
  return {
    schemaVersion: SCHEMA_VERSION,
    ...data,
    meta: { ...data.meta },
    report: data.report || '',
    subject: { ...data.subject },
    clothing: data.clothing || [],
    gear: data.gear || [],
    ipp: { ...data.ipp },
    itinerary: data.itinerary || [],
    area: { markers: [], localContacts: [], signalPoints: [], ...data.area },
    teams: data.teams || [],
    routes: data.routes || [],
    radio: { ...data.radio },
    checklist: (data.checklist || []).map((g, gi) => ({
      ...g,
      items: (g.items || []).map((it, ii) => (typeof it === 'string' ? { id: `${gi}-${ii}`, text: it } : { id: it.id || `${gi}-${ii}`, ...it })),
    })),
    log: data.log || [],
    found: data.found || null,
    debrief: data.debrief || null,
  };
}

// 案件狀態：填了發現座標，而狀態是「搜索中」或沒設定時，就是已尋獲；
// 手動設的「暫停」「結案」照原樣。沒設定狀態的舊資料，有發現資料也算已尋獲。
export function caseStatus(c) {
  const s = c.meta?.status || '';
  if ((s === '' || s === '搜索中') && isCoord(c.found)) return '已尋獲';
  if (s) return s;
  return c.found ? '已尋獲' : '搜索中';
}

// 「2026-10-13 11:36」「2026/10/13」「2026 年 10 月 13 日」→ 從 1970 起算的天數；沒有完整年月日或日期不存在回傳 null
function dayNumber(v) {
  const mt = String(v ?? '').match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/);
  if (!mt) return null;
  const [y, m, d] = mt.slice(1).map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.getTime() / 86400000 : null;
}

// 搜索第幾天：通報當天是第 1 天。today 用台灣日期（todayTW）。沒填、看不懂或還沒到，回傳 null
export function searchDay(reportDate, today) {
  const from = dayNumber(reportDate);
  const to = dayNumber(today);
  return from == null || to == null || to < from ? null : to - from + 1;
}

// 尋獲天數：從失蹤日期算到發現時間（當天是第 1 天，和「搜索第 N 天」同一種算法）。
// 沒填失蹤日期改用通報日期，並寫明是「通報後」。還在搜索或算不出來回傳空字串。
export function foundDays(c) {
  if (!isObj(c?.found) || caseStatus(c) === '搜索中') return '';
  const end = dayNumber(c.found.time);
  const missing = dayNumber(c.meta?.missingDate);
  const start = missing ?? dayNumber(c.meta?.reportDate);
  if (end == null || start == null || end < start) return '';
  return `${missing != null ? '失蹤' : '通報'}後第 ${end - start + 1} 天尋獲`;
}

// IPP 座標：先看 ipp 欄位，沒有就用地圖標記裡類型為 IPP 的那一個
export function ippCoord(c) {
  if (isCoord(c?.ipp)) return { lat: c.ipp.lat, lng: c.ipp.lng };
  const m = Array.isArray(c?.area?.markers) ? c.area.markers.find((x) => isObj(x) && x.type === 'ipp' && isCoord(x)) : null;
  return m ? { lat: m.lat, lng: m.lng } : null;
}

// 發現點距 IPP 的直線距離。手動填的優先；沒填而兩個座標都有時，用座標算。
// 回傳 { text, auto }，算不出來回傳 null。
export function foundDistance(c) {
  const f = c?.found;
  if (!isObj(f)) return null;
  const manual = typeof f.distanceFromIpp === 'string' ? f.distanceFromIpp.trim() : f.distanceFromIpp;
  if (manual != null && manual !== '') return { text: String(manual), auto: false };
  const ipp = ippCoord(c);
  if (!ipp || !isCoord(f)) return null;
  const m = distance(ipp.lat, ipp.lng, f.lat, f.lng);
  return { text: m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`, auto: true };
}

// 行後檢討（debrief）的欄位。舊資料可能是 null 或一段純文字。
export const DEBRIEF_KEYS = ['cause', 'lessons', 'source', 'url', 'news'];
const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.every(blank)) || (isObj(v) && Object.values(v).every(blank));

// 給編輯頁用：一律轉成物件。純文字的舊資料放進「經驗與建議」（一行一則），內容不會掉。
export function debriefForEdit(d) {
  const base = { cause: '', lessons: [], source: '', url: '', news: '' };
  if (typeof d === 'string') return { ...base, lessons: d.split('\n').map((x) => x.trim()).filter(Boolean) };
  // 手改的 JSON 可能直接寫成清單：當成「經驗與建議」
  if (Array.isArray(d)) return { ...base, lessons: d.filter((x) => x != null && !isObj(x) && !Array.isArray(x)).map(String) };
  if (!isObj(d)) return base;
  const lessons = Array.isArray(d.lessons) ? d.lessons.filter((x) => x != null).map(String) : typeof d.lessons === 'string' ? d.lessons.split('\n') : [];
  // 連結、新聞若寫成清單，改成一行一則的文字
  const lines = (v) => (Array.isArray(v) ? v.filter((x) => x != null).map(String).join('\n') : (v ?? ''));
  return { ...base, ...d, url: lines(d.url), news: lines(d.news), lessons };
}

// 存檔前：什麼都沒填就存 null，摘要與匯出才不會多出空的一節
export function debriefForSave(d) {
  if (typeof d === 'string') return d.trim() || null;
  if (Array.isArray(d)) return debriefForSave(debriefForEdit(d));
  return isObj(d) && !blank(d) ? d : null;
}

// 有沒有行後檢討的內容（摘要頁用）
export const hasDebrief = (d) => debriefForSave(d) != null;

// 可通訊／訊號點：只留物件，其餘（舊資料、手改的 JSON）略過
// 每筆附上 key（SIG1、SIG2…，依原本的順序編號），地圖標記與「在地圖上看」（#/map?sig=SIG1）用同一個；hasCoord 表示座標是有效數字
export const signalPoints = (c) =>
  (Array.isArray(c?.area?.signalPoints) ? c.area.signalPoints : [])
    .map((p, i) => ({ p, key: `SIG${i + 1}` }))
    .filter(({ p }) => isObj(p) && !blank(p))
    .map(({ p, key }) => ({ ...p, key, hasCoord: isCoord(p) }));

// 存檔前：整筆都沒填的訊號點拿掉
export const tidySignalPoints = (list) => (Array.isArray(list) ? list.filter((p) => !isObj(p) || !blank(p)) : list);
