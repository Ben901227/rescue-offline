// 換雲端專案時，把還沒上傳的內容帶到新專案。純邏輯，測試在 tests/carry.test.mjs。
// 照片與握手範圍只存在 Firestore 的離線快取，換專案後 SDK 讀不到舊快取，
// 所以直接讀快取裡「待送寫入」（IndexedDB 的 mutations，內容是 Firestore REST 格式）。

const CARRY_SUBS = ['photos', 'handshakes'];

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

// 待送寫入 → 依順序的 [{ path, data, merge }] 或 [{ path, remove: true }]；其他集合（案件、路線、航跡）手機上另有一份，不用帶
export function pendingUploads(rows) {
  const out = [];
  for (const row of [...rows].sort((a, b) => a.batchId - b.batchId)) {
    for (const m of row.mutations || []) {
      const path = subPath(m.update?.name || m.delete || '');
      if (!path) continue;
      if (m.delete) out.push({ path, remove: true });
      else out.push({ path, data: decodeFields(m.update.fields), merge: !!m.updateMask });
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

// 同一份文件前後兩次寫入合成一次
export function combine(old, next) {
  if (!next.merge || !old) return { data: next.data, merge: !!next.merge };
  return { data: { ...old.data, ...next.data }, merge: old.merge };
}

// 欄位順序不影響比對
const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const body = ({ _sync, _pendingUpload, _localEdit, routes, updatedAt, updatedBy, ...rest }) => rest;
const routeBody = ({ created, by, ...rest }) => rest;
const newer = (a, b) => String(a || '') > String(b || '');

// 手機上的案件有沒有新雲端沒有的內容。只是比較舊（別人後來改過）不算
export function hasPhoneEdits(phone, server) {
  const theirs = new Map((server.routes || []).map((r) => [r.id, r]));
  const mine = phone.routes || [];
  const edited = !!phone._localEdit || !phone._sync;
  if (edited || newer(phone.updatedAt, server.updatedAt)) {
    if (!same(body(phone), body(server))) return true;
  }
  if (edited && mine.length !== theirs.size) return true;
  return mine.some((r) => {
    const s = theirs.get(r.id);
    if (!s) return true;
    return !same(routeBody(r), routeBody(s)) && (edited || newer(r.updated || r.created, s.updated || s.created));
  });
}
