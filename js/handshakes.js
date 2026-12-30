// 握手範圍（基地台視域）：每筆存在 cases/{id}/handshakes/{id}，遮罩壓縮成 Bytes。
// 每筆可以有連線時間 at（手機實際握手的時間），清單依時間排序；地圖上逐筆上色或聯集顯示。
// 手機離線時從 Firestore 快取讀。
// 讀 TIFF、算視域都在 handshakeWorker.js 背景執行緒做。
import { fs, email, casesRoot, flushCarry, trackWrite, deniedText } from './cloud.js';
import { assertUploadSize, encodeBits, decodeBits } from './lib/mask.js';
import { wgs84ToTwd97, twd97ToWgs84 } from './lib/twd97.js';
import { sortHandshakes } from './lib/handshakeOrder.js';
import * as log from './log.js';
import { remember, withCarried } from './carry.js';
import { HELD } from './config.js';
import { collection, doc, setDoc, deleteDoc, onSnapshot, query, orderBy, Bytes } from '../vendor/firebase/firebase.js';

const col = (caseId) => collection(fs, casesRoot(), caseId, 'handshakes');

// 還沒補傳的握手範圍被修改或刪除：雲端沒有變動通知，自己重畫
const carried = new EventTarget();
const changed = () => {
  carried.dispatchEvent(new Event('change'));
  flushCarry();
};

export function listenHandshakes(caseId, cb) {
  let seq = 0;
  let last = null;
  const show = async (snap) => {
    last = snap;
    const mine = ++seq;
    const list = await Promise.all(
      (await withCarried(casesRoot(), caseId, 'handshakes', snap.docs.map((d) => ({ ...d.data(), id: d.id })), (v) => Bytes.fromUint8Array(v))).map(async ({ mask, ...rest }) => ({
        ...rest,
        bits: await decodeBits(mask.toUint8Array()),
      }))
    );
    if (mine === seq) cb(sortHandshakes(list));
  };
  const redraw = () => last && show(last);
  carried.addEventListener('change', redraw);
  const stop = onSnapshot(query(col(caseId), orderBy('created')), show, (err) => log.warn('握手範圍', '同步失敗', err.message));
  return () => {
    stop();
    carried.removeEventListener('change', redraw);
  };
}

// 回傳 true = 已上傳；false = 離線，連線後自動上傳
export async function addHandshake(caseId, { name, at = null, source, station = null, params = null, grid, bits }) {
  const id = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const mask = await encodeBits(bits);
  assertUploadSize(mask.byteLength);
  const data = { name, at, source, station, params, grid, mask: Bytes.fromUint8Array(mask), by: email(), created: new Date().toISOString() };
  await remember([casesRoot(), caseId, 'handshakes', id], data);
  const p = setDoc(doc(col(caseId), id), data);
  const sent = trackWrite(p, { id: caseId, what: [`握手範圍「${name}」`], check: { path: `${casesRoot()}/${caseId}/handshakes/${id}` } });
  log.info('握手範圍', `新增「${name}」（${source === 'compute' ? '計算' : '匯入'}，${Math.round(mask.length / 1024)} KB）`);
  if (!navigator.onLine || HELD) {
    p.catch((e) => log.warn('握手範圍', `「${name}」上傳失敗`, e.message));
    return false;
  }
  await Promise.race([p, new Promise((r) => setTimeout(r, 20000))]).catch(async (e) => { throw new Error(await deniedText(e, caseId), { cause: e }); });
  sent.waiting = false;
  return true;
}

// 事後補、改連線時間（其他欄位不能改，規則會擋）。離線時 Firestore 會排隊，不等伺服器回應
export async function setHandshakeAt(caseId, id, at) {
  if (await remember([casesRoot(), caseId, 'handshakes', id], { at }, { merge: true })) return changed();
  log.info('握手範圍', `修改連線時間 ${id}：${at || '（清空）'}`);
  const p = setDoc(doc(col(caseId), id), { at }, { merge: true });
  const sent = trackWrite(p, { id: caseId, what: ['握手範圍的連線時間'], check: { path: `${casesRoot()}/${caseId}/handshakes/${id}`, fields: { at } } });
  if (!HELD) return p.catch(async (e) => { throw new Error(await deniedText(e, caseId), { cause: e }); }).finally(() => (sent.waiting = false));
  p.catch((e) => log.warn('握手範圍', '連線時間修改被舊雲端退回，登入新雲端後補傳', e.message));
}

export async function deleteHandshake(caseId, id) {
  if (await remember([casesRoot(), caseId, 'handshakes', id], null, { remove: true })) return changed();
  const p = deleteDoc(doc(col(caseId), id));
  trackWrite(p, { id: caseId, what: ['刪除握手範圍'], check: { path: `${casesRoot()}/${caseId}/handshakes/${id}`, gone: true } });
  if (HELD) p.catch((e) => log.warn('握手範圍', '舊雲端沒有刪除，登入新雲端後補刪', e.message));
  else await p;
  log.info('握手範圍', '刪除', id);
}

function run(msg, onProgress) {
  const worker = new Worker(new URL('./handshakeWorker.js', import.meta.url), { type: 'module' });
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') return onProgress?.(data.text);
      worker.terminate();
      if (data.type === 'done') resolve(data);
      else reject(new Error(data.message));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || '背景計算失敗'));
    };
    worker.postMessage(msg);
  });
}

export async function readTiff(file, onProgress) {
  const { grid, bits, center } = await run({ type: 'import', file }, onProgress);
  return { grid, bits, center: twd97ToWgs84(center.x, center.y) };
}

export async function computeViewshed(station, params, onProgress) {
  const { grid, bits } = await run({ type: 'compute', station: wgs84ToTwd97(station.lat, station.lng), params }, onProgress);
  return { grid, bits };
}
