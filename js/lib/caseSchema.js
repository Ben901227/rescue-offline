// 案件 JSON 的最低限度驗證與正規化。欄位說明見 cases/schema.md。

import { distance } from './twd97.js';

export const SCHEMA_VERSION = 1;

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isCoord = (p) => isObj(p) && Number.isFinite(p.lat) && Number.isFinite(p.lng);

export function validateCase(data) {
  const errors = [];
  if (!isObj(data)) return ['檔案內容不是 JSON 物件'];
  if (!data.id || typeof data.id !== 'string') errors.push('缺少 id（案件代號，例如 mudanyan-2026-10）');
  if (!isObj(data.meta) || !data.meta.name) errors.push('缺少 meta.name（案件名稱）');

  for (const key of ['itinerary', 'log', 'teams', 'checklist', 'markers']) {
    const v = key === 'markers' ? data.area?.markers : data[key];
    if (v != null && !Array.isArray(v)) errors.push(`${key === 'markers' ? 'area.markers' : key} 必須是陣列`);
  }
  (data.area?.markers || []).forEach((m, i) => {
    if (m.lat == null && m.lng == null) return; // 座標待補
    if (!isCoord(m)) errors.push(`area.markers[${i}]（${m.name || '未命名'}）座標格式錯誤`);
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
    area: { markers: [], localContacts: [], ...data.area },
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
