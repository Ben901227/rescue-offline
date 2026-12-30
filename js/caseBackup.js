// 案件備份：把案件連同雲端的航跡、全隊標記、握手範圍、照片讀出來組成備份檔，以及把備份檔還原回雲端。
// 檔案格式與組裝在 js/lib/caseBackup.js（純函式，有測試）；這裡只負責讀寫 Firestore 與本機資料。
// 入口：js/views/backup.js（幹部以上）。
import { db as local } from './db.js';
import { fs, state, email, saveAndUpload, casesRoot, freshRoutes } from './cloud.js';
import { withCarried } from './carry.js';
import { photoStore, changed } from './photos.js';
import { HELD, SPLIT_PHOTOS } from './config.js';
import * as log from './log.js';
import { isLoaded } from './lib/liveCase.js';
import { decode } from './lib/fsCodec.js';
import {
  buildCaseBackup, parseBackup, contentsLines, missingParts, trackToJson, handshakeToJson, photoToJson, backupFileName, allBackupFileName, zipEntryName, readmeText, markDoc, trackDoc, handshakeDoc, photoDoc, backupJsonParts,
} from './lib/caseBackup.js';
import { zipStore, openZip, crc32 } from './lib/zip.js';
import { APP_VERSION } from './version.js';
import { collection, doc, getDoc, getDocs, getDocsFromServer, setDoc, deleteDoc, Bytes } from '../vendor/firebase/firebase.js';

const byTime = (key) => (a, b) => String(a[key] || '').localeCompare(String(b[key] || ''));

// 讀一個子集合；回傳 { status, list }。離線時拿到的是手機快取，標成 partial（可能不完整）
async function readSub(caseId, name, toJson, sortKey) {
  try {
    const snap = await getDocs(collection(fs, casesRoot(), caseId, name));
    // 換雲端前後還沒送出的也要匯出
    let docs = await withCarried(casesRoot(), caseId, name, snap.docs.map((d) => ({ ...d.data(), id: d.id })), (v) => Bytes.fromUint8Array(v));
    // 新格式的照片：原圖另外讀，合回一筆。讀不到原圖的放不進備份，buildCaseBackup 會標成不完整
    if (name === 'photos') docs = await photoStore.withFull(casesRoot(), caseId, docs);
    const list = docs.map(toJson).sort(byTime(sortKey));
    return { status: snap.metadata.fromCache || snap.metadata.hasPendingWrites ? 'partial' : 'included', list };
  } catch (e) {
    log.warn('匯出', `讀取${name}失敗`, e.message);
    return { status: 'failed' };
  }
}

// 組出一個案件的備份物件。withPhotos=false 時不讀照片（檔案小很多，但還原後沒有照片）
export async function gatherCase(id, { withPhotos = true } = {}) {
  const raw = await local.get('cases', id);
  if (!raw) throw new Error('找不到這個案件');
  const inCloud = !!state.user && raw._sync?.source === 'cloud';
  const mine = (await local.byCase('tracks', id)).sort(byTime('added'));
  const parts = {};
  if (inCloud) {
    const cloud = await readSub(id, 'tracks', (t) => trackToJson({ ...decode(t), cloudId: t.id }), 'added');
    // 雲端讀不到時退回手機上同步過的那幾份
    const shared = cloud.list || mine.filter((t) => t.cloudId).map(trackToJson);
    parts.tracks = { status: cloud.list ? cloud.status : 'partial', list: [...shared, ...mine.filter((t) => !t.cloudId || ((HELD || cloud.status === 'partial') && cloud.list && !cloud.list.some((x) => x.id === t.cloudId))).map(trackToJson)] };
    // 路線也直接向雲端讀：剛登入時手機上的那份可能還沒同步到，不能當成完整
    // （沿用舊專案時改過的案件例外：修改只在手機上）
    const routes = HELD && raw._localEdit ? { status: 'partial' } : await readSub(id, 'routes', (r) => decode(r), 'created');
    // 只拿到手機快取時可能不完整：手機上原有的路線也要放進去，不能漏掉
    const have = new Set((routes.list || []).map((r) => r.id));
    if (routes.status === 'partial' && routes.list) routes.list.push(...(raw.routes || []).filter((r) => !have.has(r.id)));
    parts.routes = routes.list ? routes : { status: 'partial' };
    parts.marks = await readSub(id, 'marks', (m) => m, 'created');
    parts.handshakes = await readSub(id, 'handshakes', handshakeToJson, 'created');
    parts.photos = withPhotos ? await readSub(id, 'photos', photoToJson, 'created') : { status: 'omitted' };
  } else {
    // 沒登入，或當初沒下載完就改成只在這支手機的，不能當成完整
    if (!isLoaded(raw, 'routes')) parts.routes = { status: 'partial' };
    parts.tracks = { status: isLoaded(raw, 'tracks') ? 'included' : 'partial', list: mine.map(trackToJson) };
    parts.marks = { status: 'local' };
    parts.handshakes = { status: 'local' };
    parts.photos = { status: 'local' };
  }
  return buildCaseBackup(raw, parts, { exportedAt: new Date(), exportedBy: email() || '', appVersion: APP_VERSION });
}

// 備份物件 → Blob。JSON 分段產生（照片一張一段）、邊轉邊算 crc，不會整份變成一個大字串。
// 回傳前把照片從 backup 拿掉，讓記憶體可以釋放；呼叫端之後只用得到 contents 與筆數。
function toBlob(backup) {
  const enc = new TextEncoder();
  const chunks = [];
  let size = 0;
  let crc = 0;
  for (const part of backupJsonParts(backup)) {
    const bytes = enc.encode(part);
    crc = crc32(bytes, crc);
    size += bytes.length;
    chunks.push(new Blob([bytes]));
  }
  return { blob: new Blob(chunks, { type: 'application/json' }), size, crc };
}

// 超過這個大小的單一案件 JSON，App（和多數瀏覽器）沒辦法再讀回來
export const MAX_CASE_BYTES = 400 * 1024 * 1024;

// 單一案件 → { name, blob, lines, missing }
export async function exportCase(id, opts) {
  const backup = await gatherCase(id, opts);
  const { blob } = toBlob(backup);
  log.info('匯出', '案件備份 JSON', `${backup.meta?.name || id}・${Math.round(blob.size / 1024)} KB`);
  return { name: backupFileName(backup), blob, lines: contentsLines(backup), missing: missingParts(backup) };
}

// 這支手機上的全部案件 → 一個 zip（每個案件一個 JSON，加一份說明檔）
export async function exportAll(opts, onProgress) {
  const cases = (await local.all('cases')).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const used = new Set();
  const entries = [];
  const items = [];
  const failed = [];
  for (const [i, c] of cases.entries()) {
    const name = c.meta?.name || c.id;
    onProgress?.(i + 1, cases.length, name);
    try {
      // 一次只處理一個案件：轉成 Blob 後，這個案件的照片就不留在記憶體
      const backup = await gatherCase(c.id, opts);
      const file = zipEntryName(c.id, used);
      const { blob, size, crc } = toBlob(backup);
      entries.push({ name: file, data: blob, size, crc });
      items.push({ file, name, lines: contentsLines(backup), missing: missingParts(backup), tooBig: size > MAX_CASE_BYTES });
    } catch (e) {
      log.warn('匯出', `「${name}」備份失敗`, e.message);
      failed.push({ name, reason: e.message });
    }
  }
  const now = new Date();
  entries.unshift({ name: '說明.txt', data: new TextEncoder().encode(readmeText({ exportedAt: now, exportedBy: email() || '', appVersion: APP_VERSION, items, failed })) });
  const blob = new Blob(zipStore(entries, now), { type: 'application/zip' });
  log.info('匯出', '全部案件備份 zip', `${items.length} 個案件・${Math.round(blob.size / 1024)} KB${failed.length ? `・${failed.length} 個失敗` : ''}`);
  return { name: allBackupFileName(now), blob, items, failed };
}

// 打開使用者選的檔：單一 JSON，或「全部案件備份」的 zip。
// 回傳 [{ file, size, load() }]：load() 才真的讀出並解析那一個案件（失敗會丟出錯誤），
// 讓呼叫端一次只把一個案件放在記憶體，用完就丟。
export async function openBackupFile(file) {
  const parse = (bytes) => {
    let text;
    try {
      text = new TextDecoder().decode(bytes);
    } catch {
      throw new Error('檔案太大，App 讀不進來');
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('不是有效的 JSON');
    }
  };
  const guard = (size) => {
    if (size > MAX_CASE_BYTES) throw new Error(`這個案件的備份有 ${Math.round(size / 1024 / 1024)} MB，太大了，App 讀不進來`);
  };
  const sig = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const isZip = sig.length === 4 && sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x03 && sig[3] === 0x04;
  if (!isZip) {
    return [{ file: file.name, size: file.size, load: async () => (guard(file.size), parse(new Uint8Array(await file.arrayBuffer()))) }];
  }
  const list = (await openZip(file)).filter((f) => /\.json$/i.test(f.name) && !f.name.startsWith('__MACOSX/') && !f.name.split('/').pop().startsWith('.'));
  if (!list.length) throw new Error('這個 zip 裡沒有案件 JSON');
  return list.map((f) => ({ file: f.name, size: f.size, load: async () => (guard(f.size), parse(await f.read())) }));
}

const TIMEOUT = Symbol('timeout');

// 把一種附帶資料寫回雲端。已經在雲端的（同一個 id）不動：規則不允許覆蓋照片與握手範圍，也避免重複。
// 檢查有沒有在雲端時一筆一筆問（getDoc），不把整個子集合（所有照片原圖）抓下來塞進手機的離線快取。
// 寫入 30 秒還沒回應的算 pending：已經排進佇列，連線穩定後會自己送出，不是失敗。
// write(item)：自己決定還缺什麼、要怎麼寫（照片用），都不缺就回傳 null
async function restoreSub(caseId, name, list, toDoc, write = null) {
  const out = { added: 0, skipped: 0, pending: 0, failed: 0, errors: [], ok: new Set() };
  const fail = (e) => {
    out.failed++;
    if (out.errors.length < 3) out.errors.push(e.code === 'permission-denied' ? '沒有權限或資料超過大小限制' : e.message);
  };
  for (const item of list) {
    const ref = doc(fs, casesRoot(), caseId, name, item.id);
    try {
      // 包在陣列裡：只要知道有沒有東西要寫，不要在這裡等它寫完
      const [sending] = write ? await write(item) : [(await getDoc(ref)).exists() ? null : setDoc(ref, toDoc(item))];
      if (!sending) {
        out.skipped++;
        out.ok.add(item.id);
        continue;
      }
      const done = await Promise.race([sending, new Promise((res) => setTimeout(() => res(TIMEOUT), 30000))]);
      if (done === TIMEOUT) {
        sending.catch((e) => log.warn('匯入', `還原${name}的一筆資料失敗`, e.message));
        out.pending++;
      } else out.added++;
      out.ok.add(item.id);
    } catch (e) {
      fail(e);
    }
  }
  return out;
}

// 還原一份備份（或舊格式的案件 JSON）到雲端。data 要先通過 validateBackup。
// 回傳 { name, uploaded, reason, parts: { tracks|handshakes|photos: { added, skipped, pending, failed, errors } } }
export async function importBackup(data, onProgress) {
  const { caseData, tracks, marks, handshakes, photos, routesComplete } = parseBackup(data);
  const name = caseData.meta?.name || caseData.id;
  const hasExtras = marks.length + tracks.length + handshakes.length + photos.length > 0;
  if (hasExtras && (!state.user || !navigator.onLine)) return { name, uploaded: false, reason: '需要登入並連上網路，才能還原航跡、全隊標記、握手範圍與照片', parts: null };
  onProgress?.(`匯入「${name}」…`);
  // 存檔只送出和手機上不同的路線。沒在同步的案件，手機上的可能是舊的：雲端被改掉、刪掉的路線會看不出來，
  // 變成顯示已匯入卻沒救回來。所以先讀到雲端現在的內容再匯入
  const here = await local.get('cases', caseData.id);
  if (!HELD && state.user && here?._sync?.source === 'cloud' && !(await freshRoutes(caseData.id))) {
    return { name, uploaded: false, reason: '要先讀到這個案件在雲端的路線才能匯入，請到訊號好的地方再試一次', parts: null };
  }
  // 手機上沒有這個案件（或只有只在手機的版本），雲端可能有：先讀到雲端現有的路線，才知道要刪哪些、改之前是什麼
  let cloudRoutes;
  if (!HELD && here?._sync?.source !== 'cloud' && state.user && navigator.onLine) {
    try {
      const read = getDocsFromServer(collection(fs, casesRoot(), caseData.id, 'routes'));
      const snap = await Promise.race([read, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 10000))]);
      cloudRoutes = snap.docs.map((d) => ({ ...decode(d.data()), id: d.id }));
    } catch (e) {
      log.warn('匯入', `讀不到「${name}」在雲端的路線`, e.message);
      return { name, uploaded: false, reason: '要先讀到這個案件在雲端的路線才能匯入，請到訊號好的地方再試一次', parts: null };
    }
  }
  let routes = (caseData.routes || []).map((x) => ({ ...x, id: x.id || `r${Math.random().toString(36).slice(2, 8)}` }));
  if (!routesComplete) {
    // 備份時路線沒讀完整：只補上、更新檔案裡有的，現有的其他路線留著不刪
    const ids = new Set(routes.map((r) => r.id));
    const kept = new Map([...(cloudRoutes || []), ...(((await local.get('cases', caseData.id)) || {}).routes || [])].map((r) => [r.id, r]));
    routes = [...routes, ...[...kept.values()].filter((r) => !ids.has(r.id))];
  }
  const r = await saveAndUpload({ ...caseData, routes }, 'all', { cloudRoutes });
  if (!r.uploaded && hasExtras) return { name, uploaded: false, reason: `${r.reason || '案件還沒上傳'}。航跡、全隊標記、握手範圍、照片還沒還原：等案件上傳後，請再匯入同一個檔補上`, parts: null };
  if (!hasExtras) return { name, uploaded: r.uploaded, reason: r.reason, parts: null };
  const me = email();
  const id = caseData.id;
  const parts = {};
  onProgress?.(`「${name}」：還原航跡 ${tracks.length} 筆…`);
  const toBytes = (b64) => Bytes.fromBase64String(b64);
  parts.marks = await restoreSub(id, 'marks', marks, (m) => markDoc(m, me));
  parts.tracks = await restoreSub(id, 'tracks', tracks, (t) => trackDoc(t, me));
  onProgress?.(`「${name}」：還原握手範圍 ${handshakes.length} 筆…`);
  parts.handshakes = await restoreSub(id, 'handshakes', handshakes, (h) => handshakeDoc(h, me, toBytes));
  let n = 0;
  parts.photos = await restoreSub(id, 'photos', photos, null, async (p) => {
    onProgress?.(`「${name}」：還原照片 ${++n}／${photos.length}…`);
    const root = casesRoot();
    const lacking = await photoStore.missingParts(root, id, p.id, photoDoc(p, me, toBytes), SPLIT_PHOTOS);
    return [Object.keys(lacking).length ? photoStore.put(root, id, p.id, lacking) : null];
  });
  changed(id);
  // 這支手機上原本沒分享的航跡，還原後雲端已有一份（同一個內容算出的 id），本機那份拿掉以免地圖上重複
  for (const t of await local.byCase('tracks', id)) {
    if (!t.cloudId && typeof t.id !== 'string' && parts.tracks.ok.has(trackToJson(t).id)) await local.delete('tracks', t.id);
  }
  const sum = (k) => Object.values(parts).reduce((t, p) => t + p[k], 0);
  log.info('匯入', `還原「${name}」`, `新增 ${sum('added')}・已存在略過 ${sum('skipped')}・上傳中 ${sum('pending')}・失敗 ${sum('failed')}`);
  return { name, uploaded: true, parts };
}
