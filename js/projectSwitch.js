// 換 Firebase 專案的處理，App 啟動時（js/boot.js）在載入其他程式之前執行。
//   使用者按「切換」才換；在那之前沿用上一個專案（HELD），登入狀態、照片、握手範圍都照常能看。
//   不自動換：山上偶爾有一點訊號時換過去，會變成未登入、照片也看不到，而且換不回來。
//   舊專案的離線快取要等新專案同步完成才刪（dropOldCache，由 cloud.js 呼叫）。
import { db, kv } from './db.js';
import { FIREBASE, useProject } from './config.js';
import { changedFrom } from './lib/site.js';
import { pendingUploads, pendingEdits, pendingCase, pendingTracks } from './lib/carry.js';
import { decode } from './lib/fsCodec.js';
import { putCarry, STASH } from './carry.js';
import * as log from './log.js';

const cacheName = (project) => `firestore/[DEFAULT]/${project}/main`;
const within = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('等待逾時')), ms))]);

// 真的連得到 Google 登入頁才算有網路（山上常顯示連線中卻連不出去）
export async function cloudReachable() {
  if (!navigator.onLine) return false;
  try {
    await within(fetch('https://accounts.google.com/', { mode: 'no-cors', cache: 'no-store', credentials: 'omit' }), 5000);
    return true;
  } catch {
    return false;
  }
}

// 讀舊快取裡還沒送出的寫入。快取不存在就回傳空的，不要順便建一個
function readPending(project, { strict = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(cacheName(project));
    req.onupgradeneeded = () => req.transaction.abort();
    req.onerror = () => (req.error?.name === 'AbortError' ? resolve([]) : reject(req.error));
    req.onsuccess = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('mutations')) {
        d.close();
        if (strict) return reject(new Error('無法辨識離線快取格式'));
        return resolve([]);
      }
      const all = d.transaction('mutations').objectStore('mutations').getAll();
      all.onsuccess = () => {
        d.close();
        resolve(all.result);
      };
      all.onerror = () => {
        d.close();
        reject(all.error);
      };
    };
  });
}

// 現在這個專案還有沒有沒送出的寫入，不管是哪個帳號的。讀不出來就丟出錯誤
export const hasUnsent = async () => (await within(readPending(FIREBASE.projectId, { strict: true }), 5000)).length > 0;

// 回傳有沒有讀成功
async function savePending(project) {
  try {
    const rows = await within(readPending(project), 10000);
    for (const id of pendingEdits(rows)) {
      const c = await db.get('cases', id);
      if (c && (c._sync?.root || 'cases') === 'cases') {
        if (!c._localEdit) await db.put('cases', { ...c, _localEdit: true });
        continue;
      }
      // 練習模式中，正式案件不在手機的鏡像裡：放進待核對的備份（cloud.js 的 stash），不然會跟著舊快取一起刪掉。
      // 不放回案件清單：沿用舊雲端時還在練習模式，會被當成練習案件或清掉。登入新雲端後由 checkPhone 核對、還原
      const lost = pendingCase(rows, id);
      if (!lost || (await kv.get(STASH + id))) continue;
      const data = decode(lost);
      await kv.set(STASH + id, { ...data, meta: { ...data.meta, name: data.meta?.name || id }, _localEdit: true, _sync: { source: 'cloud', root: 'cases', updatedAt: null, from: 'cloud' } });
    }
    // 航跡只救回一次：待送內容會一直在舊快取裡，使用者刪掉後不要又跑出來
    const restored = new Set((await kv.get('restored')) || []);
    for (const t of pendingTracks(rows)) {
      if (restored.has(t.id) || (await db.get('tracks', t.id))) continue;
      await db.put('tracks', { ...decode(t), hidden: false });
      restored.add(t.id);
    }
    if (restored.size) await kv.set('restored', [...restored]);
    const list = pendingUploads(rows);
    for (const x of list) await putCarry(x);
    if (list.length) log.info('同步', `有 ${list.length} 筆照片、握手範圍或航跡修改還沒上傳，登入新雲端後補傳`);
    await kv.del('keepOldCache');
    return true;
  } catch (e) {
    await kv.set('keepOldCache', true).catch(() => {}); // 讀不出來就不刪舊快取
    log.warn('同步', '讀不到還沒上傳的內容，保留舊雲端的離線快取', e.message);
    return false;
  }
}

// 使用者按「切換」：先確認連得上，並再存一次還沒上傳的內容。
// 回傳 'offline'、'unread'（有內容讀不出來，要再問使用者）或 'ready'
export async function prepareSwitch() {
  if (!(await cloudReachable())) return 'offline';
  return (await savePending(FIREBASE.projectId)) ? 'ready' : 'unread';
}
export async function startSwitch() {
  await kv.set('switchNow', Date.now());
  history.replaceState(null, '', `${location.pathname}#/cases`);
  location.reload();
}

// 按了切換、但沒有成功：由 app.js 告訴使用者
export let switchFailed = false;
// 只認剛剛按的：沒跳轉成功就關掉的話，不要下次在山上離線打開時才自動換過去
const justAsked = (at) => !!at && Date.now() - at < 60000;

export async function chooseProject() {
  const project = FIREBASE.projectId;
  const [saved, lastVersion, last] = await Promise.all([kv.get('cloudProject'), kv.get('lastVersion'), kv.get('cloudLast')]);
  const prev = changedFrom({ saved, usedBefore: !!lastVersion, project });
  if (!prev) {
    if (saved !== project) await kv.set('cloudProject', project);
    return;
  }
  try {
    await moveFrom(prev, project, last);
  } catch (e) {
    // 處理到一半失敗（例如手機空間不足）：沿用舊專案，下次再試。直接連新專案的話，登入後手機資料會被蓋掉
    log.warn('同步', '換雲端的處理失敗，先沿用原本的雲端', e.message);
    switchFailed = true;
    await kv.del('switchNow').catch(() => {});
    useProject(prev, true);
  }
}

async function moveFrom(prev, project, last) {
  // 沿用時也要先存：之後一連上網，SDK 會把待送的內容送去舊專案，被拒絕就直接丟掉
  await savePending(prev);
  // 存完才判斷：練習模式又遺失登入狀態的手機，可能只剩剛救回的內容
  const hadCloud =
    !!last || (await db.all('cases')).some((c) => c._sync?.source === 'cloud') || (await db.keys('kv')).some((k) => /^(stash|carry):/.test(k));
  if (hadCloud && !justAsked(await kv.get('switchNow'))) {
    useProject(prev, true);
    log.info('同步', '雲端已更換，還沒切換，先沿用原本的資料');
    return;
  }
  await kv.set('staleCloudCache', prev);
  if (hadCloud) {
    await kv.set('needRelogin', true);
    await kv.set('checkMirror', true);
    await kv.set('practice', false); // 先核對正式案件
  }
  await kv.del('cloudLast'); // 換專案一定要重新登入，不是「登入狀態遺失」
  await kv.set('cloudProject', project); // 最後才寫：中途被關掉的話，下次重做
  await kv.del('switchNow').catch(() => {});
  log.info('同步', '雲端已更換，需要重新登入');
}

// 新專案同步完成後，在背景刪掉舊快取。別的分頁還開著舊版會刪不掉，下次同步再試
export async function dropOldCache() {
  const project = await kv.get('staleCloudCache');
  if (!project || project === FIREBASE.projectId || (await kv.get('keepOldCache'))) return;
  const ok = await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(cacheName(project));
    req.onsuccess = () => resolve(true);
    req.onerror = req.onblocked = () => resolve(false);
  });
  if (!ok) return;
  await kv.del('staleCloudCache');
  log.info('同步', '已清除舊雲端的離線快取');
}
