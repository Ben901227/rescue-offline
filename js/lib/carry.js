// 換雲端專案時，把還沒上傳的內容帶到新專案。純邏輯，測試在 tests/carry.test.mjs。
// 照片與握手範圍只存在 Firestore 的離線快取，換專案後 SDK 讀不到舊快取，
// 所以直接讀快取裡「待送寫入」（IndexedDB 的 mutations，內容是 Firestore REST 格式）。

import { omitAccess } from './caseAccess.js';

const CARRY_SUBS = ['photos', 'photoFull', 'handshakes', 'tracks', 'marks'];

const fromBase64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function decodeValue(v) {
  if ('nullValue' in v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('bytesValue' in v) return typeof v.bytesValue === 'string' ? fromBase64(v.bytesValue) : new Uint8Array(v.bytesValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields);
  throw new Error(`看不懂的欄位格式：${Object.keys(v)}`);
}
const decodeFields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decodeValue(v)]));

const subPath = (name) => {
  const p = name.split('/documents/')[1]?.split('/') || [];
  return p.length === 4 && CARRY_SUBS.includes(p[2]) ? p.join('/') : null;
};

// 待送寫入 → 依順序的 [{ path, data, merge }] 或 [{ path, remove: true }]。案件與路線手機上另有一份，不用帶；
// 航跡本身也有，只帶「改顏色、隊伍、日期」與「刪除」
export function pendingUploads(rows) {
  const out = [];
  for (const row of [...rows].sort((a, b) => a.batchId - b.batchId)) {
    for (const m of row.mutations || []) {
      const path = subPath(m.update?.name || m.delete || '');
      if (!path) continue;
      if (m.delete) out.push({ path, remove: true });
      else if (m.updateMask || !path.includes('/tracks/')) out.push({ path, data: decodeFields(m.update.fields), merge: !!m.updateMask });
    }
  }
  return out;
}

// 還沒送出修改（含路線）的正式案件 ID。
// 手機上本來就有內容，只要標記起來，免得被舊專案拒絕寫入後改回去
export function pendingEdits(rows) {
  const cases = new Set();
  for (const m of rows.flatMap((r) => r.mutations || [])) {
    const p = (m.update?.name || m.delete || '').split('/documents/')[1]?.split('/') || [];
    if (p[0] === 'cases' && (p.length === 2 || p[2] === 'routes')) cases.add(p[1]);
  }
  return cases;
}

// 從待送寫入取出某個正式案件的內容：練習模式時正式案件不在手機的鏡像裡，只能靠這個留下來
export function pendingCase(rows, id) {
  let data = {};
  const routes = new Map();
  for (const row of [...rows].sort((a, b) => a.batchId - b.batchId)) {
    for (const m of row.mutations || []) {
      const p = (m.update?.name || '').split('/documents/')[1]?.split('/') || [];
      if (p[0] !== 'cases' || p[1] !== id) continue;
      if (p.length === 2) data = { ...data, ...decodeFields(m.update.fields) };
      else if (p[2] === 'routes') routes.set(p[3], { ...decodeFields(m.update.fields), id: p[3] });
    }
  }
  return Object.keys(data).length || routes.size ? { ...data, id, routes: [...routes.values()] } : null;
}

// 待送的「新分享航跡」（正式案件）。練習模式時不在手機的鏡像裡，要另外留下來。送出前又刪掉的不算
export function pendingTracks(rows) {
  const out = new Map();
  for (const row of [...rows].sort((a, b) => a.batchId - b.batchId)) {
    for (const m of row.mutations || []) {
      const p = (m.update?.name || m.delete || '').split('/documents/')[1]?.split('/') || [];
      if (p[0] !== 'cases' || p[2] !== 'tracks' || p.length !== 4) continue;
      const id = p[3];
      if (m.delete) out.delete(id);
      else if (!m.updateMask) out.set(id, { ...decodeFields(m.update.fields), id, caseId: p[1] });
      else if (out.has(id)) out.set(id, { ...out.get(id), ...decodeFields(m.update.fields) });
    }
  }
  return [...out.values()];
}

// 同一份文件前後兩次寫入合成一次
// patch：整份新增之後又改的欄位。新雲端已經有這一份時（例如搬資料搬到了），只補這些
export function combine(old, next) {
  if (next.merge && old?.remove) return old;
  if (!next.merge || !old) return { data: next.data, merge: !!next.merge };
  return { data: { ...old.data, ...next.data }, merge: old.merge, ...(old.merge ? {} : { patch: { ...old.patch, ...next.data } }) };
}

// 把手機上還沒送到新雲端的內容疊到從雲端讀到的清單。carried：[[id, { data, merge, patch } 或 { remove }]]
export function applyCarried(list, carried) {
  const out = new Map(list.map((x) => [x.id, x]));
  for (const [id, c] of carried) {
    if (c.remove) out.delete(id);
    else if (c.merge) out.has(id) && out.set(id, { ...out.get(id), ...c.data });
    else if (!out.has(id)) out.set(id, { ...c.data, id });
    else if (c.patch) out.set(id, { ...out.get(id), ...c.patch });
  }
  return [...out.values()];
}

// 欄位順序不影響比對
const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const body = ({ _sync, _pendingUpload, _localEdit, _base, routes, updatedAt, updatedBy, ...rest }) => omitAccess(rest);
const routeBody = ({ created, by, ...rest }) => rest;
const newer = (a, b) => String(a || '') > String(b || '');

// 手機上的案件有沒有新雲端沒有的內容。只是比較舊（別人後來改過、刪了路線）不算。
// unsure：待送的內容讀不出來，不知道多出來的路線是不是自己加的，寧可留著
export function hasPhoneEdits(phone, server, { unsure = false } = {}) {
  const theirs = new Map((server.routes || []).map((r) => [r.id, r]));
  const mine = phone.routes || [];
  const edited = !!phone._localEdit || !phone._sync || phone._sync.source === 'phone';
  if (edited || newer(phone.updatedAt, server.updatedAt)) {
    if (!same(body(phone), body(server))) return true;
  }
  // 手機上的路線從沒下載完整過，條數不同不代表自己改過
  if (edited && phone._sync?.loaded?.routes !== false && mine.length !== theirs.size) return true;
  return mine.some((r) => {
    const s = theirs.get(r.id);
    if (!s) return edited || unsure;
    return !same(routeBody(r), routeBody(s)) && (edited || newer(r.updated || r.created, s.updated || s.created));
  });
}
