import { db, kv } from './db.js';
import { signalPoints } from './lib/caseSchema.js';

export const TYPE_LABEL = { ipp: 'IPP 初始搜索計畫點', pls: 'PLS 最後目擊位置', lkp: 'LKP 最後已知位置', found: '發現點', camp: '營地', cp: '指揮所', poi: '地點', signal: '可通訊／訊號點', mark: '自訂標記', gps: 'GPS 打點', wpt: '航點' };

const overrideKey = (caseId) => `coords:${caseId}`;

// 舊點沒有記錄模式，只顯示在正式模式，不能直接分享給練習案件。
export async function localPoints(c) {
  const root = c._sync?.root || 'cases';
  return (await db.byCase('points', c.id)).filter((p) => (p.root || 'cases') === root);
}

export async function deleteLocalPoints(c) {
  const points = await localPoints(c);
  await Promise.all(points.map((p) => db.delete('points', p.id)));
}

// 案件內建標記 + 本機補上的座標 + 發現點 + 使用者自己加的點
export async function caseMarkers(c, marks = []) {
  const overrides = (await kv.get(overrideKey(c.id))) || {};
  const list = [];
  // 地圖標記裡有 IPP 類型的就用它；它沒座標時借用 IPP 欄位的座標，不另外畫一個
  const ippMarker = c.area.markers.find((m) => m.type === 'ipp');
  if (!ippMarker && (c.ipp.lat != null || overrides['IPP'])) {
    const o = overrides['IPP'] || c.ipp;
    list.push({ key: 'IPP', name: TYPE_LABEL.ipp, type: 'ipp', lat: o.lat, lng: o.lng, note: c.ipp.lastSeen, source: 'case' });
  }
  for (const m of c.area.markers) {
    const o = overrides[m.name];
    // 「座標待補」之類的備註不再適用，改顯示最後目擊
    if (!o && m === ippMarker && m.lat == null && c.ipp.lat != null) {
      list.push({ key: m.name, ...m, lat: c.ipp.lat, lng: c.ipp.lng, note: c.ipp.lastSeen, patched: false, source: 'case' });
      continue;
    }
    list.push({ key: m.name, ...m, lat: o?.lat ?? m.lat, lng: o?.lng ?? m.lng, patched: !!o, source: 'case' });
  }
  // PLS、LKP 各一個，存在 ipp.pls、ipp.lkp
  for (const t of ['pls', 'lkp']) {
    const p = c.ipp?.[t];
    if (p?.lat != null && p?.lng != null) list.push({ key: t.toUpperCase(), name: TYPE_LABEL[t], type: t, lat: p.lat, lng: p.lng, note: p.note, source: 'case' });
  }
  if (c.found?.lat != null) {
    list.push({ key: '發現點', name: '發現點', type: 'found', lat: c.found.lat, lng: c.found.lng, note: c.found.time, source: 'case' });
  }
  // 可通訊／訊號點：座標是有效數字的才畫。排在案件其他標記後面，名稱相同時 focus 先找到原本的標記
  for (const p of signalPoints(c)) {
    if (p.hasCoord) list.push({ key: p.key, name: p.name || '訊號點', type: 'signal', lat: p.lat, lng: p.lng, note: [p.via, p.note].filter(Boolean).join('・'), source: 'case' });
  }
  for (const p of await localPoints(c)) {
    if (p.exportOnly) continue;
    list.push({ key: `p${p.id}`, id: p.id, name: p.name, type: p.type, lat: p.lat, lng: p.lng, note: p.note, time: p.time, ele: p.ele, acc: p.acc, source: 'user' });
  }
  for (const m of marks) list.push({ ...m, source: 'mark', key: 'k' + m.id });
  return list;
}

export async function setMarkerCoords(caseId, key, lat, lng) {
  const all = (await kv.get(overrideKey(caseId))) || {};
  all[key] = { lat, lng };
  await kv.set(overrideKey(caseId), all);
}

export async function clearMarkerCoords(caseId, key) {
  const all = (await kv.get(overrideKey(caseId))) || {};
  delete all[key];
  await kv.set(overrideKey(caseId), all);
}

export const addPoint = (p) => db.put('points', p);
export const deletePoint = (id) => db.delete('points', id);

// 0–360 方位角
export function bearing(lat1, lng1, lat2, lng2) {
  const r = Math.PI / 180;
  const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}

export const compass = (deg) => ['北', '東北', '東', '東南', '南', '西南', '西', '西北'][Math.round(deg / 45) % 8];

export const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
