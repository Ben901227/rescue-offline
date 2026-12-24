import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toParts, isSplit, createPhotoStore, createPhotoFeed, createCoverCache } from '../js/lib/photoStore.js';
import { SPLIT_PHOTOS } from '../js/config.js';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const photo = { kind: 'scene', caption: '岩壁', image: 'IMG', thumb: 'TH', by: 'a@example.com' };

// 假的 Firestore：server 是雲端，cache 是手機快取
function fake({ server = {}, cache = {}, offline = false } = {}) {
  const calls = [];
  const snap = (v) => ({ exists: () => v !== undefined, data: () => v });
  const fb = {
    doc: (fs, ...p) => p.join('/'),
    getDocFromCache: async (r) => {
      if (!(r in cache)) throw new Error('not cached');
      return snap(cache[r]);
    },
    getDoc: async (r) => {
      calls.push(['get', r]);
      if (offline) throw new Error('offline');
      return snap(server[r]);
    },
    setDoc: async (r, d) => void (calls.push(['set', r]), (server[r] = d)),
    deleteDoc: async (r) => void (calls.push(['delete', r]), delete server[r]),
    writeBatch: () => {
      const ops = [];
      return {
        set: (r, d) => ops.push(() => (server[r] = d)),
        delete: (r) => ops.push(() => delete server[r]),
        commit: async () => void (calls.push(['batch', ops.length]), ops.forEach((f) => f())),
      };
    },
  };
  return { fb, server, calls };
}

test('寫入預設是舊格式：舊版手機讀不到新格式的原圖，要等全隊更新才能打開', () => {
  assert.equal(SPLIT_PHOTOS, false);
});

test('toParts：舊格式一份，新格式拆成縮圖與原圖', () => {
  assert.deepEqual(toParts(photo, false), { photos: photo });
  const { image, ...rest } = photo;
  assert.deepEqual(toParts(photo, true), { photos: { ...rest, split: true }, photoFull: { image: 'IMG', by: photo.by } });
});

for (const split of [false, true]) {
  test(`${split ? '新' : '舊'}格式：寫入、讀原圖、刪除`, async () => {
    const f = fake();
    const store = createPhotoStore({ fb: f.fb });
    await store.put('cases', 'c', 'p', toParts(photo, split));
    assert.deepEqual(Object.keys(f.server), split ? ['cases/c/photos/p', 'cases/c/photoFull/p'] : ['cases/c/photos/p']);
    const p = { id: 'p', ...f.server['cases/c/photos/p'] };
    assert.equal(isSplit(p), split);
    assert.equal(await store.full('cases', 'c', p), 'IMG');
    const r = await store.remove('cases', 'c', p);
    await r.done;
    assert.equal(r.carried, false);
    assert.deepEqual(Object.keys(f.server), []);
    // 舊格式不能碰 photoFull：規則還沒部署時整批會被拒絕
    if (!split) assert.ok(!f.calls.some(([, x]) => String(x).includes('photoFull')));
  });
}

test('讀原圖：手機上有就不下載；同時要好幾次只下載一次；讀不到回傳 null', async () => {
  const p = { id: 'p', split: true, thumb: 'TH' };
  const key = 'cases/c/photoFull/p';
  const cached = fake({ cache: { [key]: { image: 'C' } } });
  assert.equal(await createPhotoStore({ fb: cached.fb }).full('cases', 'c', p), 'C');
  assert.equal(cached.calls.length, 0);
  const online = fake({ server: { [key]: { image: 'S' } } });
  const store = createPhotoStore({ fb: online.fb });
  assert.deepEqual(await Promise.all([store.full('cases', 'c', p), store.full('cases', 'c', p)]), ['S', 'S']);
  assert.equal(online.calls.length, 1);
  let err;
  const off = createPhotoStore({ fb: fake({ offline: true }).fb, onError: (e) => (err = e) });
  assert.equal(await off.full('cases', 'c', p), null);
  assert.equal(err.message, 'offline');
  assert.equal(await createPhotoStore({ fb: fake().fb }).full('cases', 'c', p), null);
  // 換雲端時還沒送出的原圖
  const carry = createPhotoStore({ fb: fake({ offline: true }).fb, getCarry: async (k) => k === key && { data: { image: 'M' } }, toBytes: (v) => `b:${v}` });
  assert.equal(await carry.full('cases', 'c', p), 'b:M');
});

test('withFull：補上原圖、順序不變，讀不到的標 imageMissing', async () => {
  const f = fake({ server: { 'cases/c/photoFull/n1': { image: 'N1' } } });
  const list = [{ id: 'o', image: 'O' }, { id: 'n1', split: true }, { id: 'n2', split: true, thumb: 'T' }];
  const out = await createPhotoStore({ fb: f.fb }).withFull('cases', 'c', list);
  assert.deepEqual(out, [{ id: 'o', image: 'O' }, { id: 'n1', split: true, image: 'N1' }, { id: 'n2', split: true, thumb: 'T', imageMissing: true }]);
});

test('清掉離線快取後 fs 會換新：之後的讀寫都用新的那一個', async () => {
  const f = fake();
  const used = [];
  let fs = 'old';
  const store = createPhotoStore({ fb: { ...f.fb, doc: (base, ...segs) => (used.push(base), f.fb.doc(base, ...segs)) }, fs: () => fs });
  await store.put('cases', 'c', 'p', toParts(photo, true));
  fs = 'new';
  await store.put('cases', 'c', 'q', toParts(photo, true));
  await store.full('cases', 'c', { id: 'q', split: true });
  assert.deepEqual([...new Set(used.slice(0, 2))], ['old']);
  assert.deepEqual([...new Set(used.slice(2))], ['new']);
});

test('刪除：換雲端時留在手機上的那份改記在手機，其餘直接送', async () => {
  const f = fake({ server: { 'cases/c/photos/p': {}, 'cases/c/photoFull/p': {} } });
  const store = createPhotoStore({ fb: f.fb, remember: async ([, , sub]) => sub === 'photos' });
  const r = await store.remove('cases', 'c', { id: 'p', split: true });
  await r.done;
  assert.equal(r.carried, true);
  assert.deepEqual(Object.keys(f.server), ['cases/c/photos/p']);
});

test('還原備份：已經有的不動，只有一份的新格式補上缺的', async () => {
  const run = async (server, split) => Object.keys(await createPhotoStore({ fb: fake({ server }).fb }).missingParts('cases', 'c', 'p', photo, split));
  const at = { photos: 'cases/c/photos/p', full: 'cases/c/photoFull/p' };
  assert.deepEqual(await run({}, false), ['photos']);
  assert.deepEqual(await run({}, true), ['photos', 'photoFull']);
  assert.deepEqual(await run({ [at.photos]: { image: 'x' } }, true), []);
  assert.deepEqual(await run({ [at.photos]: { split: true }, [at.full]: { image: 'x' } }, false), []);
  assert.deepEqual(await run({ [at.photos]: { split: true } }, false), ['photoFull']);
  // 縮圖那份不在、只剩來路不明的原圖：刪掉用備份的重建
  const orphan = { [at.full]: { image: 'x' } };
  assert.deepEqual(await run(orphan, true), ['photos', 'photoFull']);
  assert.deepEqual(orphan, {});
  // 補原圖時上傳者照原本那份
  const parts = await createPhotoStore({ fb: fake({ server: { [at.photos]: { split: true, by: 'b@example.com' } } }).fb }).missingParts('cases', 'c', 'p', photo, false);
  assert.equal(parts.photoFull.by, 'b@example.com');
});

function feedSetup(opt = {}) {
  const log = [];
  const live = {};
  const feed = createPhotoFeed({
    linger: 10,
    open: (root, caseId, onDocs, onError) => {
      const key = `${root}/${caseId}`;
      log.push(`open ${key}`);
      live[key] = { onDocs, onError };
      return () => log.push(`stop ${key}`);
    },
    ...opt,
  });
  return { feed, log, live };
}

test('即時更新：新照片會通知，內容沒變不通知，離開後停止監聽', async () => {
  const { feed, log, live } = feedSetup();
  const got = [];
  const stop = feed.watch('cases', 'c', (l) => got.push(l.map((p) => p.id).join()));
  live['cases/c'].onDocs([{ id: 'a' }]);
  await tick();
  live['cases/c'].onDocs([{ id: 'a' }]); // 只是伺服器確認過
  await tick();
  live['cases/c'].onDocs([{ id: 'a' }, { id: 'b' }]);
  await tick();
  live['cases/c'].onDocs([{ id: 'a' }, { id: 'b', sensitive: true }]);
  await tick();
  assert.deepEqual(got, ['a', 'a,b', 'a,b']);
  stop();
  await tick(20);
  assert.deepEqual(log, ['open cases/c', 'stop cases/c']);
  live['cases/c'].onDocs([]);
  await tick();
  assert.equal(got.length, 3);
});

test('即時更新：背景重畫整頁時沿用同一個監聽，不重新查詢，清單馬上就有', async () => {
  const { feed, log, live } = feedSetup();
  feed.watch('cases', 'c', () => {})();
  live['cases/c'].onDocs([{ id: 'a' }]);
  await tick();
  let now = null;
  const stop = feed.watch('cases', 'c', (l) => (now = l));
  assert.equal(now.length, 1);
  await tick(20);
  assert.deepEqual(log, ['open cases/c']);
  stop();
});

test('即時更新：換案件或切換練習模式就停掉前一個；close 立刻停', async () => {
  const { feed, log } = feedSetup();
  feed.watch('cases', 'c', () => {});
  feed.watch('trainingCases', 'c', () => {});
  feed.close();
  assert.deepEqual(log, ['open cases/c', 'stop cases/c', 'open trainingCases/c', 'stop trainingCases/c']);
});

test('即時更新：還沒讀到就不說「沒有照片」；監聽失敗後下次重來', async () => {
  const { feed, log, live } = feedSetup();
  const got = [];
  feed.watch('cases', 'c', (l) => got.push(l.length));
  feed.touch('c');
  await tick();
  assert.deepEqual(got, []);
  live['cases/c'].onError();
  await tick();
  assert.deepEqual(got, [0]);
  feed.watch('cases', 'c', () => {});
  assert.deepEqual(log, ['open cases/c', 'stop cases/c', 'open cases/c']);
  feed.close();
});

test('即時更新：手機上還沒送出的修改，touch 之後重算', async () => {
  let mark = false;
  const { feed, live } = feedSetup({ overlay: async (r, c, docs) => docs.map((d) => ({ ...d, sensitive: mark })) });
  const got = [];
  feed.watch('cases', 'c', (l) => got.push(l[0].sensitive));
  live['cases/c'].onDocs([{ id: 'a' }]);
  await tick();
  mark = true;
  feed.touch('other');
  feed.touch('c');
  await tick();
  assert.deepEqual(got, [false, true]);
  feed.close();
});

test('封面暫存：重畫不重查；照片改過、切換模式、過期才重查；讀取失敗不記住', async () => {
  let n = 0;
  let clock = 0;
  let fromCache = false;
  let fail = false;
  const cache = createCoverCache({
    ttl: 100,
    offlineTtl: 10,
    now: () => clock,
    load: async (root, id) => {
      n++;
      if (fail) throw new Error('x');
      return { photo: `${root}/${id}`, fromCache };
    },
  });
  assert.deepEqual(await Promise.all([cache.get('cases', 'c'), cache.get('cases', 'c')]), ['cases/c', 'cases/c']);
  assert.equal(n, 1);
  assert.equal(await cache.get('trainingCases', 'c'), 'trainingCases/c');
  assert.equal(n, 2);
  cache.drop('c');
  await cache.get('cases', 'c');
  assert.equal(n, 3);
  clock = 101;
  fromCache = true;
  await cache.get('cases', 'c');
  assert.equal(n, 4);
  clock = 112;
  await cache.get('cases', 'c');
  assert.equal(n, 5);
  cache.clear();
  fail = true;
  assert.equal(await cache.get('cases', 'c'), null);
  fail = false;
  assert.equal(await cache.get('cases', 'c'), 'cases/c');
  assert.equal(n, 7);
});

test('即時更新：還沒和雲端核對的清單標成 partial，核對後再通知一次', async () => {
  const { feed, live } = feedSetup();
  const got = [];
  feed.watch('cases', 'c', (l, partial) => got.push([l.length, partial]));
  live['cases/c'].onDocs([{ id: 'a' }], true);
  await tick();
  live['cases/c'].onDocs([{ id: 'a' }], false);
  await tick();
  assert.deepEqual(got, [[1, true], [1, false]]);
  feed.close();
});

test('即時更新：Firestore 已關閉、或讀不到手機待送內容，都不會讓頁面中斷', async () => {
  const errors = [];
  const onError = (e) => errors.push(e.message);
  const dead = feedSetup({ onError, open: () => { throw new Error('terminated'); } }).feed;
  const got = [];
  dead.watch('cases', 'c', (l, partial) => got.push([l.length, partial]))();
  dead.watch('cases', 'c', (l, partial) => got.push([l.length, partial]));
  await tick();
  assert.deepEqual(got, [[0, true]]);
  dead.close();
  const { feed, live } = feedSetup({ onError, overlay: async () => { throw new Error('idb'); } });
  let list = null;
  feed.watch('cases', 'c', (l) => (list = l));
  live['cases/c'].onDocs([{ id: 'a' }]);
  await tick();
  assert.equal(list.length, 1);
  assert.deepEqual(errors, ['terminated', 'terminated', 'idb']);
  feed.close();
});
