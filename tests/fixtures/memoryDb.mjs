// 測試用：和 js/db.js 相同介面，資料放在記憶體
const stores = new Map();
const of = (name) => stores.get(name) || stores.set(name, new Map()).get(name);
const copy = (v) => (v === undefined ? undefined : structuredClone(v));
let auto = 0;
export const db = {
  all: async (name) => [...of(name).values()].map(copy),
  keys: async (name) => [...of(name).keys()],
  get: async (name, key) => copy(of(name).get(key)),
  put: async (name, value, key) => {
    const k = key ?? value.id ?? ++auto;
    of(name).set(k, copy(value));
    return k;
  },
  // 和 js/db.js 一樣：讀到寫之間不會被插隊；fn 回傳 undefined 就不寫，null 是刪掉
  update: async (name, key, fn) => {
    const next = fn(copy(of(name).get(key)));
    if (next === undefined) return false;
    if (next === null) of(name).delete(key);
    else of(name).set(key, copy(next));
    return true;
  },
  delete: async (name, key) => void of(name).delete(key),
  byCase: async (name, caseId) => [...of(name).values()].filter((v) => v.caseId === caseId).map(copy),
  deleteByCase: async (name, caseId) => {
    for (const [k, v] of of(name)) if (v.caseId === caseId) of(name).delete(k);
  },
};
export const kv = { get: (k) => db.get('kv', k), set: (k, v) => db.put('kv', v, k), del: (k) => db.delete('kv', k) };
export const resetDb = () => stores.clear();
