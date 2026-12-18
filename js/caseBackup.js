// 案件備份：把案件連同雲端的航跡、握手範圍、照片讀出來組成備份檔，以及把備份檔還原回雲端。
// 檔案格式與組裝在 js/lib/caseBackup.js（純函式，有測試）；這裡只負責讀寫 Firestore 與本機資料。
// 入口：js/views/backup.js（只有管理員）。
import { db as local } from './db.js';
import { fs, state, email, saveAndUpload } from './cloud.js';
import * as log from './log.js';
import { decode } from './lib/fsCodec.js';
import {
  buildCaseBackup, parseBackup, contentsLines, missingParts, trackToJson, handshakeToJson, photoToJson, backupFileName, allBackupFileName, zipEntryName, readmeText, trackDoc, handshakeDoc, photoDoc,
} from './lib/caseBackup.js';
import { zipStore, unzip, crc32 } from './lib/zip.js';
import { APP_VERSION } from './version.js';
import { collection, doc, getDocs, setDoc, Bytes } from '../vendor/firebase/firebase.js';

const byTime = (key) => (a, b) => String(a[key] || '').localeCompare(String(b[key] || ''));

// 讀一個子集合；回傳 { status, list }。離線時拿到的是手機快取，標成 partial（可能不完整）
async function readSub(caseId, name, toJson, sortKey) {
  try {
    const snap = await getDocs(collection(fs, 'cases', caseId, name));
    const list = snap.docs.map((d) => toJson({ ...d.data(), id: d.id })).sort(byTime(sortKey));
    return { status: snap.metadata.fromCache ? 'partial' : 'included', list };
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
    parts.tracks = { status: cloud.list ? cloud.status : 'partial', list: [...shared, ...mine.filter((t) => !t.cloudId).map(trackToJson)] };
    // 路線也直接向雲端讀：剛登入時手機上的那份可能還沒同步到，不能當成完整
    const routes = await readSub(id, 'routes', (r) => decode(r), 'created');
    parts.routes = routes.list ? routes : { status: 'partial' };
    parts.handshakes = await readSub(id, 'handshakes', handshakeToJson, 'created');
    parts.photos = withPhotos ? await readSub(id, 'photos', photoToJson, 'created') : { status: 'omitted' };
  } else {
    parts.tracks = { status: 'included', list: mine.map(trackToJson) };
    parts.handshakes = { status: 'local' };
    parts.photos = { status: 'local' };
  }
  return buildCaseBackup(raw, parts, { exportedAt: new Date(), exportedBy: email() || '', appVersion: APP_VERSION });
}

// 單一案件 → { name, blob, backup }
export async function exportCase(id, opts) {
  const backup = await gatherCase(id, opts);
  const blob = new Blob([JSON.stringify(backup)], { type: 'application/json' });
  log.info('匯出', '案件備份 JSON', `${backup.meta?.name || id}・${Math.round(blob.size / 1024)} KB`);
  return { name: backupFileName(backup), blob, backup };
}

// 這支手機上的全部案件 → 一個 zip（每個案件一個 JSON，加一份說明檔）
export async function exportAll(opts, onProgress) {
  const cases = (await local.all('cases')).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const enc = new TextEncoder();
  const used = new Set();
  const entries = [];
  const items = [];
  const failed = [];
  for (const [i, c] of cases.entries()) {
    const name = c.meta?.name || c.id;
    onProgress?.(i + 1, cases.length, name);
    try {
      const backup = await gatherCase(c.id, opts);
      const file = zipEntryName(c.id, used);
      // 算好 crc 就換成 Blob，不把每個案件的照片都留在記憶體
      const bytes = enc.encode(JSON.stringify(backup));
      entries.push({ name: file, data: new Blob([bytes]), size: bytes.length, crc: crc32(bytes) });
      items.push({ file, name, lines: contentsLines(backup), missing: missingParts(backup) });
    } catch (e) {
      log.warn('匯出', `「${name}」備份失敗`, e.message);
      failed.push({ name, reason: e.message });
    }
  }
  const now = new Date();
  entries.unshift({ name: '說明.txt', data: enc.encode(readmeText({ exportedAt: now, exportedBy: email() || '', appVersion: APP_VERSION, items, failed })) });
  const blob = new Blob(zipStore(entries, now), { type: 'application/zip' });
  log.info('匯出', '全部案件備份 zip', `${items.length} 個案件・${Math.round(blob.size / 1024)} KB${failed.length ? `・${failed.length} 個失敗` : ''}`);
  return { name: allBackupFileName(now), blob, items, failed };
}

// 讀使用者選的檔：單一 JSON，或「全部案件備份」的 zip。回傳 [{ file, data } | { file, error }]
export async function readBackupFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parse = (name, buf) => {
    try {
      return { file: name, data: JSON.parse(new TextDecoder().decode(buf)) };
    } catch {
      return { file: name, error: '不是有效的 JSON' };
    }
  };
  const isZip = bytes.length > 3 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (!isZip) return [parse(file.name, bytes)];
  const list = (await unzip(bytes)).filter((f) => /\.json$/i.test(f.name) && !f.name.startsWith('__MACOSX/') && !f.name.split('/').pop().startsWith('.'));
  if (!list.length) throw new Error('這個 zip 裡沒有案件 JSON');
  return list.map((f) => parse(f.name, f.data));
}

const withTimeout = (p, ms = 30000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('連線逾時')), ms))]);

// 把一種附帶資料寫回雲端。已經在雲端的（同一個 id）不動：規則不允許覆蓋照片與握手範圍，也避免重複。
async function restoreSub(caseId, name, list, toDoc) {
  const out = { added: 0, skipped: 0, failed: 0, errors: [], ok: new Set() };
  if (!list.length) return out;
  let existing;
  try {
    existing = new Set((await getDocs(collection(fs, 'cases', caseId, name))).docs.map((d) => d.id));
  } catch (e) {
    return { ...out, failed: list.length, errors: [e.message] };
  }
  for (const item of list) {
    if (existing.has(item.id)) {
      out.skipped++;
      out.ok.add(item.id);
      continue;
    }
    try {
      await withTimeout(setDoc(doc(fs, 'cases', caseId, name, item.id), toDoc(item)));
      out.added++;
      out.ok.add(item.id);
    } catch (e) {
      out.failed++;
      if (out.errors.length < 3) out.errors.push(e.code === 'permission-denied' ? '沒有權限或資料超過大小限制' : e.message);
    }
  }
  return out;
}

// 還原一份備份（或舊格式的案件 JSON）到雲端。data 要先通過 validateBackup。
// 回傳 { name, uploaded, reason, parts: { tracks|handshakes|photos: { added, skipped, failed, errors } } }
export async function importBackup(data, onProgress) {
  const { caseData, tracks, handshakes, photos, routesComplete } = parseBackup(data);
  const name = caseData.meta?.name || caseData.id;
  const hasExtras = tracks.length + handshakes.length + photos.length > 0;
  if (hasExtras && (!state.user || !navigator.onLine)) return { name, uploaded: false, reason: '需要登入並連上網路，才能還原航跡、握手範圍與照片', parts: null };
  onProgress?.(`匯入「${name}」…`);
  let routes = (caseData.routes || []).map((x) => ({ ...x, id: x.id || `r${Math.random().toString(36).slice(2, 8)}` }));
  if (!routesComplete) {
    // 備份時路線沒讀完整：只補上、更新檔案裡有的，現有的其他路線留著不刪
    const ids = new Set(routes.map((r) => r.id));
    routes = [...routes, ...(((await local.get('cases', caseData.id)) || {}).routes || []).filter((r) => !ids.has(r.id))];
  }
  const r = await saveAndUpload({ ...caseData, routes });
  if (!r.uploaded && hasExtras) return { name, uploaded: false, reason: `${r.reason || '案件還沒上傳'}。航跡、握手範圍、照片還沒還原：等案件上傳後，請再匯入同一個檔補上`, parts: null };
  if (!hasExtras) return { name, uploaded: r.uploaded, reason: r.reason, parts: null };
  const me = email();
  const id = caseData.id;
  const parts = {};
  onProgress?.(`「${name}」：還原航跡 ${tracks.length} 筆…`);
  const toBytes = (b64) => Bytes.fromBase64String(b64);
  parts.tracks = await restoreSub(id, 'tracks', tracks, (t) => trackDoc(t, me));
  onProgress?.(`「${name}」：還原握手範圍 ${handshakes.length} 筆…`);
  parts.handshakes = await restoreSub(id, 'handshakes', handshakes, (h) => handshakeDoc(h, me, toBytes));
  let n = 0;
  parts.photos = await restoreSub(id, 'photos', photos, (p) => {
    onProgress?.(`「${name}」：還原照片 ${++n}／${photos.length}…`);
    return photoDoc(p, me, toBytes);
  });
  // 這支手機上原本沒分享的航跡，還原後雲端已有一份（同一個內容算出的 id），本機那份拿掉以免地圖上重複
  for (const t of await local.byCase('tracks', id)) {
    if (!t.cloudId && typeof t.id !== 'string' && parts.tracks.ok.has(trackToJson(t).id)) await local.delete('tracks', t.id);
  }
  const sum = (k) => Object.values(parts).reduce((t, p) => t + p[k], 0);
  log.info('匯入', `還原「${name}」`, `新增 ${sum('added')}・已存在略過 ${sum('skipped')}・失敗 ${sum('failed')}`);
  return { name, uploaded: true, parts };
}
