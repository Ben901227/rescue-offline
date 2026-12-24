// 一般資料 ↔ Firestore 的 REST 格式。App（js/sensitive.js）與後端共用，測試在 tests/restValue.test.mjs。
// 時間寫入用 Date，讀出來是字串（伺服器的時間比 Date 精細，轉換會少掉尾數）。undefined 當成 null；用不到的型別讀成 null。
// 會和後端程式合成同一份，所以不 import 其他檔案，頂層名稱也不能重複。

export const encodeFields = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, encodeValue(v)]));
export const decodeFields = (fields) => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, decodeValue(v)]));

export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('數字不正確');
    return Number.isSafeInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (Object.prototype.toString.call(v) === '[object Date]') return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  return { mapValue: { fields: encodeFields(v) } };
}

export function decodeValue(v) {
  if ('integerValue' in v) return Number(v.integerValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields);
  for (const k of ['stringValue', 'booleanValue', 'doubleValue', 'timestampValue']) if (k in v) return v[k];
  return null;
}
