// 照片在 Firestore 的兩種存法、目前案件的即時更新、案件目錄封面的暫存。
// Firebase 的函式由呼叫端傳入，node 測試與規則測試用的是同一份程式。
//
//   舊格式：photos/{id} 同時有 image（原圖）與 thumb（縮圖）
//   新格式：photos/{id} 只有縮圖與 split: true；原圖在 photoFull/{id}（image、by），兩份同一個 ID
//
// 讀取一律兩種都認得；寫哪一種看 config.js 的 SPLIT_PHOTOS。

export const FULL = 'photoFull';
export const isSplit = (p) => p?.split === true && !p.image;

// 一張照片（含原圖）→ 每個子集合要寫的內容
export function toParts(data, split) {
  if (!split) return { photos: data };
  const { image, ...rest } = data;
  return { photos: { ...rest, split: true }, [FULL]: { image, by: data.by } };
}

// fs：取得目前 Firestore 的函式。清掉離線快取後會換新的，不能先存起來
// fb：doc、getDoc、getDocFromCache、setDoc、deleteDoc、writeBatch
// getCarry／remember：換雲端時留在手機上、還沒送出的內容（js/carry.js）
export function createPhotoStore({ fb, fs = () => undefined, getCarry = async () => null, remember = async () => false, toBytes = (v) => v, onError = () => {}, timeout = 20000 }) {
  const ref = (root, caseId, sub, id) => fb.doc(fs(), root, caseId, sub, id);
  const commit = (list, one, many) => {
    if (list.length === 1) return one(...list[0]);
    const batch = fb.writeBatch(fs());
    list.forEach((x) => many(batch, ...x));
    return batch.commit();
  };

  // 寫入 toParts 的結果；兩份一起成功或一起失敗，離線時也會一起排隊
  const put = (root, caseId, id, parts) =>
    commit(
      Object.entries(parts).map(([sub, data]) => [ref(root, caseId, sub, id), data]),
      (r, d) => fb.setDoc(r, d),
      (b, r, d) => b.set(r, d)
    );

  // 原圖。先看手機上有沒有，沒有才下載（getDoc 每次都會重新下載）；讀不到回傳 null
  const loading = new Map(); // 同一張同時要好幾次（畫面、離線預存）只下載一次
  async function full(root, caseId, p) {
    if (p.image || !p.split) return p.image || null;
    const key = [root, caseId, p.id].join('/');
    if (!loading.has(key)) loading.set(key, read(root, caseId, p).finally(() => loading.delete(key)));
    return loading.get(key);
  }
  async function read(root, caseId, p) {
    const mine = (await getCarry([root, caseId, FULL, p.id].join('/')))?.data?.image;
    if (mine) return toBytes(mine);
    const r = ref(root, caseId, FULL, p.id);
    const cached = await fb.getDocFromCache(r).catch(() => null);
    if (cached?.exists()) return cached.data().image;
    let timer;
    try {
      const late = new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('等待逾時')), timeout)));
      const snap = await Promise.race([fb.getDoc(r), late]);
      return snap.exists() ? snap.data().image : null;
    } catch (e) {
      onError(e);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // 匯出用：每一張都補上原圖。讀不到的標 imageMissing，由呼叫端標示不完整。一次讀 4 張
  async function withFull(root, caseId, list) {
    const out = [...list];
    let next = 0;
    const work = async () => {
      while (next < list.length) {
        const i = next++;
        if (!isSplit(list[i])) continue;
        const image = await full(root, caseId, list[i]);
        out[i] = image ? { ...list[i], image } : { ...list[i], imageMissing: true };
      }
    };
    await Promise.all([work(), work(), work(), work()]);
    return out;
  }

  // 刪除：新格式兩份一起刪；舊格式只刪 photos。
  // carried：有內容改記在手機上，要由 flushCarry 送出；done：直接送出的刪除（沒有就是 null）
  async function remove(root, caseId, p) {
    const direct = [];
    let carried = false;
    for (const sub of isSplit(p) ? ['photos', FULL] : ['photos']) {
      if (await remember([root, caseId, sub, p.id], null, { remove: true })) carried = true;
      else direct.push([ref(root, caseId, sub, p.id)]);
    }
    return { carried, done: direct.length ? commit(direct, (r) => fb.deleteDoc(r), (b, r) => b.delete(r)) : null };
  }

  // 還原備份：還缺哪幾份要寫。已經在雲端的不動；新格式只有一份時補上缺的那份
  async function missingParts(root, caseId, id, data, split) {
    const cur = await fb.getDoc(ref(root, caseId, 'photos', id));
    const has = cur.exists() ? cur.data() : null;
    if (has && !isSplit(has)) return {};
    if (!has && !split) return toParts(data, false);
    let hasFull = (await fb.getDoc(ref(root, caseId, FULL, id))).exists();
    if (!has && hasFull) {
      // 縮圖那份不在、只剩原圖：不知道是誰放的，不能當成這張照片的原圖。刪掉用備份的重建（規則不允許直接改）
      await fb.deleteDoc(ref(root, caseId, FULL, id));
      hasFull = false;
    }
    const parts = has ? {} : { photos: toParts(data, true).photos };
    // 補原圖時上傳者跟著原本那份，之後本人才刪得掉
    if (!hasFull) parts[FULL] = { image: data.image, by: has?.by || data.by };
    return parts;
  }

  return { put, full, withFull, remove, missingParts };
}

// 畫面上看得到的內容有沒有變（上傳完成、伺服器確認之類的通知不用重畫）
const signature = (list) => JSON.stringify(list.map((p) => [p.id, p.kind, p.caption, !!p.sensitive, p.lat, p.lng, p.by, p.byName, p.created, !!p.image]));

// 目前案件的照片：頁面開著時即時更新，離開就停。同時只聽一個案件。
//   open(root, caseId, onDocs, onError)：開始監聽，回傳停止的函式。onDocs(docs, partial)：partial 是還沒和雲端核對過
//   watch 的 fn(list, partial)：partial 時清單可能不完整，不能說「沒有照片」
//   overlay(root, caseId, docs)：疊上手機裡還沒送出的內容
//   linger：離開頁面後多留一下。背景同步會重畫整頁（先離開再打開），不必因此重新查詢
export function createPhotoFeed({ open, overlay = async (r, c, docs) => docs, onList = () => {}, onError = () => {}, linger = 1000 }) {
  let cur = null;
  const close = (f = cur) => {
    if (!f) return;
    clearTimeout(f.timer);
    f.stop?.();
    f.subs.clear();
    f.closed = true;
    if (cur === f) cur = null;
  };
  async function emit(f) {
    const n = ++f.seq;
    const list = await overlay(f.root, f.caseId, f.docs).catch((e) => {
      onError(e); // 讀不到手機上待送的內容，至少顯示已經讀到的照片
      return f.docs;
    });
    if (f.closed || n !== f.seq) return;
    const sig = `${f.partial} ${signature(list)}`;
    if (sig === f.sig) return;
    f.sig = sig;
    f.list = list;
    onList(f.root, f.caseId, list);
    [...f.subs].forEach((fn) => fn(list, f.partial));
  }
  return {
    close: () => close(),
    watch(root, caseId, fn) {
      if (cur && (cur.root !== root || cur.caseId !== caseId || cur.failed)) close();
      let f = cur;
      if (f) clearTimeout(f.timer);
      else {
        f = cur = { root, caseId, docs: null, partial: false, subs: new Set(), seq: 0, list: null };
        const fail = () => {
          f.failed = true; // 監聽已經斷了，下次打開頁面再重來；先顯示手機上有的
          f.partial = true;
          f.docs ||= [];
          emit(f);
        };
        try {
          f.stop = open(
            root,
            caseId,
            (docs, partial = false) => {
              f.docs = docs;
              f.partial = partial;
              emit(f);
            },
            fail
          );
        } catch (e) {
          // 帳號沒有權限時 Firestore 已經關閉，會直接丟錯；不能讓整頁停在一半
          onError(e);
          fail();
        }
      }
      f.subs.add(fn);
      if (f.list) fn(f.list, f.partial);
      return () => {
        f.subs.delete(fn);
        if (f.subs.size || f.closed) return;
        clearTimeout(f.timer);
        f.timer = setTimeout(() => close(f), linger);
      };
    },
    // 自己新增、修改、刪除之後：還沒送出的那份雲端不會通知，自己重算一次
    touch(caseId) {
      if (cur?.caseId === caseId && cur.docs) emit(cur);
    },
  };
}

// 案件目錄的封面：每個案件查一次就記住，打字搜尋、重畫時不重查。
//   load(root, caseId)：回傳 { photo, fromCache }
//   ttl：別人改了封面或標成敏感時，最多隔這麼久會重查；離線讀到的可能不完整，更快重查
export function createCoverCache({ load, ttl = 5 * 60000, offlineTtl = 30000, now = Date.now }) {
  const map = new Map();
  return {
    get(root, caseId) {
      const key = `${root}/${caseId}`;
      const old = map.get(key);
      if (old && now() < old.until) return old.promise;
      const entry = { until: Infinity };
      entry.promise = load(root, caseId).then(
        ({ photo, fromCache }) => {
          entry.until = now() + (fromCache ? offlineTtl : ttl);
          return photo;
        },
        () => {
          if (map.get(key) === entry) map.delete(key);
          return null;
        }
      );
      map.set(key, entry);
      return entry.promise;
    },
    drop: (caseId) => [...map.keys()].filter((k) => k.endsWith(`/${caseId}`)).forEach((k) => map.delete(k)),
    clear: () => map.clear(),
  };
}
