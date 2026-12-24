// 還原演練（本機）：npm run test:rules 會一起跑（需要 Java，會啟動本機模擬器）。
// 用虛構案件走一遍 App 真正的「匯出全部案件 → 雲端清空 → 換一台裝置匯入」，核對路線、航跡、握手範圍、照片的筆數與內容。
// js/caseBackup.js 與 js/cloud.js 都是原本的程式；只把打包好的 Firebase 換成連本機模擬器的版本、IndexedDB 換成記憶體，
// 所以不會連到任何雲端專案。
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDocs, collection, setDoc, deleteDoc, Bytes } from 'firebase/firestore';
import { fullCase } from '../tests/fixtures/archiveCase.mjs';
import { encode, decode } from '../js/lib/fsCodec.js';
import { validateBackup, parseBackup, missingParts } from '../js/lib/caseBackup.js';

const ADMIN = 'admin2@example.com';
const MEMBER = 'member@example.com';
const SUBS = ['routes', 'tracks', 'handshakes', 'photos'];

// ---- 瀏覽器環境的替身 ----
const mem = new Map(['cases', 'tracks', 'points', 'kv', 'logs'].map((n) => [n, new Map()]));
let autoId = 0;
const table = (n) => mem.get(n);
const memoryDb = {
  all: async (n) => structuredClone([...table(n).values()]),
  keys: async (n) => [...table(n).keys()],
  get: async (n, k) => structuredClone(table(n).get(k)),
  put: async (n, v, k) => {
    const key = k ?? v.id ?? ++autoId;
    table(n).set(key, structuredClone(k == null ? { ...v, id: key } : v));
    return key;
  },
  update: async (n, k, fn) => {
    const next = fn(structuredClone(table(n).get(k)));
    if (next === undefined) return false;
    table(n).set(k, structuredClone(next));
    return true;
  },
  delete: async (n, k) => void table(n).delete(k),
  byCase: async (n, id) => structuredClone([...table(n).values()].filter((x) => x.caseId === id)),
  deleteByCase: async (n, id) => table(n).forEach((x, k) => x.caseId === id && table(n).delete(k)),
};
const wipeDevice = () => mem.forEach((t) => t.clear());

const stub = (src) => ({ format: 'module', shortCircuit: true, source: src });
registerHooks({
  load(url, context, next) {
    if (url.endsWith('/vendor/firebase/firebase.js')) {
      return stub(`
        export * from ${JSON.stringify(import.meta.resolve('firebase/firestore'))};
        const none = () => {};
        export const initializeApp = none, initializeAuth = none, indexedDBLocalPersistence = null, signInWithCredential = none, onAuthStateChanged = (auth, cb) => void (globalThis.__drill.signedIn = cb), signOut = none;
        export const GoogleAuthProvider = {};
        export const initializeFirestore = () => globalThis.__drill.fs;
        export const persistentLocalCache = none, persistentMultipleTabManager = none;`);
    }
    if (url.endsWith('/js/db.js')) {
      return stub(`
        export const db = globalThis.__drill.db;
        export const kv = { get: (k) => db.get('kv', k), set: (k, v) => db.put('kv', v, k), del: (k) => db.delete('kv', k) };`);
    }
    return next(url, context);
  },
});
const define = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
define('location', { hash: '', hostname: 'localhost', origin: 'http://localhost', pathname: '/', search: '' });
define('navigator', { onLine: true, userAgent: 'node' });
define('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
// App 等上傳用的 15、30 秒計時器，不要讓測試跑完後還在等
const later = globalThis.setTimeout;
define('setTimeout', (fn, ms, ...a) => {
  const t = later(fn, ms, ...a);
  if (ms >= 15000) t.unref();
  return t;
});
define('window', new EventTarget());
define('addEventListener', globalThis.window.addEventListener.bind(globalThis.window));
define('document', { getElementById: () => ({}), querySelector: () => null, querySelectorAll: () => [] }); // toast 會用到
define('matchMedia', () => ({ matches: false }));

// ---- 虛構資料 ----
const bytes = (...a) => Bytes.fromUint8Array(Uint8Array.from(a));
const line = (n, lng) => Array.from({ length: n }, (_, i) => [Number((23.9 + i / 1000).toFixed(6)), lng, 800 + i]);
const photo = (o) => ({ kind: 'scene', caption: '現場', lat: null, lng: null, sensitive: false, w: 4, h: 3, image: bytes(255, 216, 1, 0, 250), thumb: bytes(255, 216, 2), by: MEMBER, created: '2026-10-13T09:00:00.000Z', ...o });

// 雲端有兩個案件：示範山什麼都有，測試溪只有一條路線。回傳 { [案件代號]: { 案件欄位…, subs } }
function cloudCases() {
  const { routes, ...a } = fullCase();
  const at = { updatedAt: '2026-10-13T12:00:00.000Z', updatedBy: MEMBER };
  return {
    [a.id]: {
      body: { ...a, ...at },
      subs: {
        routes: Object.fromEntries(routes.map((r, i) => [r.id, { ...r, created: `2026-10-12T0${i}:00:00.000Z`, by: MEMBER }])),
        tracks: {
          t1: { name: 'A 隊 10/12', data: { waypoints: [{ name: '營地', lat: 23.91, lng: 121.51, ele: 810 }], tracks: [{ name: 'a', points: line(3, 121.5) }, { name: 'b', points: line(2, 121.6) }] }, pointCount: 5, added: '2026-10-12T10:00:00.000Z', by: MEMBER, color: '#e11d48', team: 'A 隊', date: '2026-10-12' },
          t2: { name: 'B 隊 10/13', data: { waypoints: [], tracks: [{ name: 'c', points: line(4, 121.7) }] }, pointCount: 4, added: '2026-10-13T10:00:00.000Z', by: ADMIN },
        },
        handshakes: { h1: { name: '基地台甲', source: 'compute', station: { lat: 23.9, lng: 121.5 }, params: { height: 30 }, grid: { x0: 1, y0: 2, cell: 20, w: 4, h: 4 }, mask: bytes(1, 2, 0, 250), at: '2026-10-11T18:30', by: MEMBER, created: '2026-10-12T09:00:00.000Z' } },
        photos: { p1: photo({ kind: 'subject', caption: '失聯者照片', by: ADMIN }), p2: photo({ sensitive: true, lat: 23.92, lng: 121.52 }), p3: photo({ caption: '路線圖', image: bytes(9, 8, 7) }) },
      },
    },
    '2026-11-02-wxyz': {
      body: { id: '2026-11-02-wxyz', meta: { name: '測試溪' }, ...at },
      subs: { routes: { r9: { id: 'r9', name: '溪床', points: [[24, 121.4], [24.01, 121.41]], created: '2026-11-02T01:00:00.000Z', by: MEMBER } }, tracks: {}, handshakes: {}, photos: {} },
    },
  };
}

let env, app, cloud;
const raw = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
const addAdmin = () => raw((db) => setDoc(doc(db, 'members', ADMIN), { role: 'admin' }));
const wipeCloud = async () => {
  await env.clearFirestore();
  await addAdmin();
};
const plain = (o) => Object.fromEntries(Object.entries(decode(o)).map(([k, v]) => [k, v?.toBase64 ? v.toBase64() : v]));

// 直接從模擬器讀出整個雲端，不經過 App 的程式
async function readCloud() {
  const out = {};
  await raw(async (db) => {
    for (const c of (await getDocs(collection(db, 'cases'))).docs) {
      out[c.id] = { body: plain(c.data()), subs: {} };
      for (const s of SUBS) out[c.id].subs[s] = Object.fromEntries((await getDocs(collection(db, 'cases', c.id, s))).docs.map((d) => [d.id, plain(d.data())]));
    }
  });
  return out;
}
const counts = (cloud) => Object.fromEntries(Object.entries(cloud).map(([id, c]) => [id, SUBS.map((s) => Object.keys(c.subs[s]).length)]));

// 還原時照設計會變的欄位：案件的更新時間與更新者；航跡、握手範圍、照片的上傳者換成匯入的人，原本的記在 origBy
function expected(cloud) {
  const out = structuredClone(cloud);
  for (const c of Object.values(out)) {
    delete c.body.updatedAt;
    delete c.body.updatedBy;
    for (const s of ['tracks', 'handshakes', 'photos']) {
      for (const x of Object.values(c.subs[s])) if (x.by !== ADMIN) Object.assign(x, { origBy: x.by, by: ADMIN });
    }
  }
  return out;
}
const comparable = (cloud) => {
  const out = structuredClone(cloud);
  for (const c of Object.values(out)) {
    assert.equal(c.body.updatedBy, ADMIN);
    assert.match(c.body.lastRev, /^[A-Za-z0-9]+$/); // 還原也會留一筆修改歷史
    delete c.body.lastRev;
    delete c.body.updatedAt;
    delete c.body.updatedBy;
  }
  return out;
};

async function seed() {
  const cases = cloudCases();
  await raw(async (db) => {
    for (const [id, c] of Object.entries(cases)) {
      await setDoc(doc(db, 'cases', id), encode(c.body));
      for (const s of SUBS) for (const [k, v] of Object.entries(c.subs[s])) await setDoc(doc(db, 'cases', id, s, k), encode(v));
    }
  });
  await syncDevice();
}

// 代替 App 的即時同步：把雲端的案件與路線寫進裝置
async function syncDevice() {
  for (const c of Object.values(await readCloud())) await memoryDb.put('cases', { ...c.body, routes: Object.values(c.subs.routes), _sync: { source: 'cloud', root: 'cases', updatedAt: c.body.updatedAt } });
}

// 案件還在雲端時，App 匯入前會先等即時同步讀到雲端現在的路線：用 App 真正的登入與監聽
async function syncLive(id) {
  await globalThis.__drill.signedIn({ email: ADMIN });
  assert.equal(await cloud.freshRoutes(id), true, '即時同步沒有讀到雲端的路線');
}

// 選檔案 → 逐案檢查 → 匯入，和「匯入案件 JSON」同樣的步驟
async function importFile({ name, blob }) {
  const results = [];
  for (const entry of await app.openBackupFile(new File([blob], name))) {
    const data = await entry.load();
    assert.deepEqual(validateBackup(data), []);
    results.push(await app.importBackup(data));
  }
  return results;
}

before(async () => {
  // 另用一個虛構專案代號，和規則測試的資料分開
  env = await initializeTestEnvironment({
    projectId: 'demo-restore',
    firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
  globalThis.__drill = { db: memoryDb, fs: env.authenticatedContext(ADMIN, { email: ADMIN, email_verified: true }).firestore() };
  app = await import('../js/caseBackup.js');
  cloud = await import('../js/cloud.js');
  cloud.start({ reload: async () => {} });
});
after(() => env.cleanup());
afterEach(() => globalThis.__drill.signedIn(null)); // 停止監聽，免得清空雲端時被當成移出名單
beforeEach(async () => {
  Object.assign(cloud.state, { user: { email: ADMIN }, role: 'admin', status: 'synced' });
  wipeDevice();
  await wipeCloud();
  await seed();
});

test('還原演練：匯出全部 → 雲端清空 → 新裝置匯入，筆數與內容都相同', async () => {
  await memoryDb.put('tracks', { caseId: '2026-11-02-wxyz', name: '還沒分享的航跡', data: { waypoints: [], tracks: [{ name: 'x', points: line(3, 121.4) }] }, added: '2026-11-02T03:00:00.000Z' });
  const original = await readCloud();
  const file = await app.exportAll();
  assert.deepEqual(file.failed, []);
  assert.deepEqual(file.items.map((i) => i.missing), [[], []], '完整備份不能有缺漏');

  await wipeCloud();
  wipeDevice();
  assert.deepEqual(await readCloud(), {});

  const results = await importFile(file);
  assert.ok(results.every((r) => r.uploaded && Object.values(r.parts || {}).every((p) => !p.failed && !p.pending)), JSON.stringify(results));
  const restored = await readCloud();
  assert.deepEqual(counts(restored), { '2026-10-11-abcd': [2, 2, 1, 3], '2026-11-02-wxyz': [1, 1, 0, 0] });

  // 原本只在那支手機、沒分享的航跡，還原後變成雲端的一份
  const [[localId, shared]] = Object.entries(restored['2026-11-02-wxyz'].subs.tracks);
  assert.deepEqual([shared.name, shared.pointCount, shared.by], ['還沒分享的航跡', 3, ADMIN]);
  delete restored['2026-11-02-wxyz'].subs.tracks[localId];
  assert.deepEqual(comparable(restored), expected(original));

  // 同一個檔再匯入一次：不會變成兩份
  const again = await importFile(file);
  assert.ok(again.every((r) => Object.values(r.parts || {}).every((p) => p.added === 0 && p.failed === 0)));
  assert.deepEqual(counts(await readCloud()), { '2026-10-11-abcd': [2, 2, 1, 3], '2026-11-02-wxyz': [1, 1, 0, 0] });
});

test('覆蓋還在雲端的案件：案件與路線回到備份當時，附帶資料只補缺的、不動現有的', async () => {
  const id = '2026-10-11-abcd';
  const original = (await readCloud())[id];
  const file = await app.exportCase(id);
  await raw(async (db) => {
    const c = (...p) => doc(db, 'cases', id, ...p);
    await setDoc(c(), { meta: { name: '改壞的名字' } }, { merge: true });
    await setDoc(c('routes', 'r1'), { name: '改壞的路線', points: [{ a: [0, 0] }, { a: [1, 1] }] }, { merge: true });
    await setDoc(c('routes', 'later'), { id: 'later', name: '備份後才加的', points: [{ a: [23.9, 121.5] }, { a: [23.8, 121.5] }] });
    await deleteDoc(c('photos', 'p2'));
    await setDoc(c('photos', 'p1'), { caption: '備份後改的說明' }, { merge: true });
    await setDoc(c('photos', 'p9'), photo({ caption: '備份後才加的' }));
  });
  await syncLive(id); // 匯入前先同步完成，App 才知道雲端哪些內容和檔案不同
  const [r] = await importFile(file);
  assert.deepEqual([r.parts.photos.added, r.parts.photos.skipped], [1, 2]);
  const now = (await readCloud())[id];
  assert.equal(now.body.meta.name, '示範山');
  assert.deepEqual(now.subs.routes, original.subs.routes, '改壞的路線回到備份當時，備份後才加的會被刪掉');
  assert.deepEqual(Object.keys(now.subs.photos), ['p1', 'p2', 'p3', 'p9']);
  assert.equal(now.subs.photos.p1.caption, '備份後改的說明', '還在雲端的照片不會改回備份當時的樣子');
});

test('這台裝置沒有這個案件、雲端還有：照樣換回備份的路線，清掉多餘的', async () => {
  const id = '2026-10-11-abcd';
  const original = (await readCloud())[id];
  const file = await app.exportCase(id);
  await raw((db) => setDoc(doc(db, 'cases', id, 'routes', 'later'), { id: 'later', name: '備份後才加的', points: [{ a: [23.9, 121.5] }, { a: [23.8, 121.5] }] }));
  wipeDevice();
  await importFile(file);
  assert.deepEqual((await readCloud())[id].subs.routes, original.subs.routes);
});

test('只補回不見的附件：先匯出現況，匯入舊備份，再匯入現況，較新的案件與路線會留著', async () => {
  const id = '2026-10-11-abcd';
  const old = await app.exportCase(id);
  await raw(async (db) => {
    const c = (...p) => doc(db, 'cases', id, ...p);
    await setDoc(c(), { report: '備份後更新的經過' }, { merge: true });
    await setDoc(c('routes', 'later'), encode({ id: 'later', name: '備份後才加的', points: [[23.9, 121.5], [23.8, 121.5]], created: '2026-10-14T00:00:00.000Z', by: MEMBER }));
    await deleteDoc(c('photos', 'p2'));
    await deleteDoc(c('tracks', 't1'));
  });
  await syncLive(id);
  const before = (await readCloud())[id];
  const current = await app.exportCase(id);
  assert.deepEqual(current.missing, []);
  await importFile(old);
  await importFile(current);
  const now = (await readCloud())[id];
  assert.equal(now.body.report, '備份後更新的經過');
  assert.deepEqual(now.subs.routes, before.subs.routes);
  assert.deepEqual(SUBS.map((s) => Object.keys(now.subs[s]).length), [3, 2, 1, 3]);
});

test('不含照片的備份會標明不完整，還原後就是沒有照片', async () => {
  const id = '2026-10-11-abcd';
  const file = await app.exportCase(id, { withPhotos: false });
  assert.deepEqual(file.missing, ['photos']);
  const data = JSON.parse(await file.blob.text());
  assert.deepEqual([missingParts(data), parseBackup(data).photos], [['photos'], []]);
  await wipeCloud();
  wipeDevice();
  await importFile(file);
  assert.deepEqual(counts(await readCloud()), { [id]: [2, 2, 1, 0] });
});
