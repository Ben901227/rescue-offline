// IndexedDB 小包裝。所有案件資料只存在本機。
//   cases  : 案件 JSON（keyPath id）
//   tracks : 匯入的 GPX/KML（caseId 索引）
//   points : 使用者打點／長按加的標記（caseId 索引）
//   kv     : 其他設定，例如檢查清單勾選、標記補座標
//   logs   : 使用記錄（錯誤、同步上傳、更新），只留最近幾百筆

const DB_NAME = 'rescue-offline';
const DB_VERSION = 2;
let dbPromise;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const has = (n) => db.objectStoreNames.contains(n);
      if (!has('cases')) db.createObjectStore('cases', { keyPath: 'id' });
      if (!has('tracks')) db.createObjectStore('tracks', { keyPath: 'id', autoIncrement: true }).createIndex('caseId', 'caseId');
      if (!has('points')) db.createObjectStore('points', { keyPath: 'id', autoIncrement: true }).createIndex('caseId', 'caseId');
      if (!has('kv')) db.createObjectStore('kv');
      if (!has('logs')) db.createObjectStore('logs', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => {
      // 新版 App 要升級資料庫時，舊分頁讓出連線
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

async function store(name, mode = 'readonly') {
  return (await open()).transaction(name, mode).objectStore(name);
}

export const db = {
  async all(name) { return wrap((await store(name)).getAll()); },
  async keys(name) { return wrap((await store(name)).getAllKeys()); },
  async get(name, key) { return wrap((await store(name)).get(key)); },
  async put(name, value, key) { return wrap((await store(name, 'readwrite')).put(value, key)); },
  // 讀出、改、寫回在同一個交易裡，中間不會被別的寫入插隊（另一個視窗也是）。
  // fn(現在的值) 回傳新的值；回傳 undefined 就不寫，null 是刪掉。回傳有沒有改
  async update(name, key, fn) {
    const s = await store(name, 'readwrite');
    const next = fn(await wrap(s.get(key)));
    if (next === undefined) return false;
    await wrap(next === null ? s.delete(key) : s.keyPath ? s.put(next) : s.put(next, key));
    return true;
  },
  async delete(name, key) { return wrap((await store(name, 'readwrite')).delete(key)); },
  async byCase(name, caseId) { return wrap((await store(name)).index('caseId').getAll(caseId)); },
  async deleteByCase(name, caseId) {
    const s = await store(name, 'readwrite');
    const keys = await wrap(s.index('caseId').getAllKeys(caseId));
    await Promise.all(keys.map((k) => wrap(s.delete(k))));
  },
};

export const kv = {
  get: (key) => db.get('kv', key),
  set: (key, value) => db.put('kv', value, key),
  del: (key) => db.delete('kv', key),
  // 一次寫好幾筆 [[key, 值]]，undefined 是刪掉。在同一個交易裡，寫不進去時原本的都還在
  async setAll(entries) {
    const s = await store('kv', 'readwrite');
    // 空間不足有時到交易最後才發現，所以要等整個交易完成，不能只看每一筆
    const done = new Promise((resolve, reject) => {
      s.transaction.oncomplete = () => resolve();
      s.transaction.onabort = () => reject(s.transaction.error || new Error('寫入中斷'));
    });
    try {
      for (const [key, value] of entries) value === undefined ? s.delete(key) : s.put(value, key);
    } catch (e) {
      done.catch(() => {}); // 下面直接回報原本的錯誤
      s.transaction.abort();
      throw e;
    }
    await done;
  },
};
