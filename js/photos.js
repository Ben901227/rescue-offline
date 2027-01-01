// 照片：手機上先壓縮（長邊 1280px、約 300KB 內＋縮圖），存在 Firestore 的 cases/{id}/photos；
// 新格式的原圖另外放在 photoFull（兩種格式見 js/lib/photoStore.js）。
// 看過或同步過的照片留在手機的離線快取，沒網路也能看。
import { fs, email, state, casesRoot, myName, flushCarry, onChange, trackWrite } from './cloud.js';
import { personLabel } from './lib/people.js';
export { personLabel };
import { esc, pickFiles, toast, sheet, closeSheet } from './ui.js';
import { icon } from './icons.js';
import * as log from './log.js';
import { db, kv } from './db.js';
import { remember, withCarried, getCarry } from './carry.js';
import { HELD, SPLIT_PHOTOS } from './config.js';
import { createPhotoStore, createPhotoFeed, createCoverCache, toParts, isSplit } from './lib/photoStore.js';
import { collection, doc, getDoc, getDocFromCache, getDocs, getDocsFromServer, setDoc, updateDoc, deleteField, deleteDoc, writeBatch, onSnapshot, query, where, orderBy, Bytes } from '../vendor/firebase/firebase.js';

import { KIND_LABEL, uploadForm, coordField, bindCoord, readCoord, onDismiss } from './views/photoForm.js';
import { itemWrite, checkContext, writeContext } from './itemWrite.js';
export { KIND_LABEL };
const LATER = HELD ? '切換雲端並登入後上傳' : '連線後上傳';
const MAX_EDGE = 1280;
const MAX_BYTES = 300 * 1024;
const THUMB_EDGE = 320;

async function loadImage(file) {
  // createImageBitmap 會依 EXIF 轉正手機直拍的照片
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* 舊瀏覽器改用 <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function toBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

async function resize(src, maxEdge, maxBytes) {
  const w0 = src.width;
  const h0 = src.height;
  const scale = Math.min(1, maxEdge / Math.max(w0, h0));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w0 * scale);
  canvas.height = Math.round(h0 * scale);
  canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
  let q = 0.8;
  let blob = await toBlob(canvas, q);
  while (blob.size > maxBytes && q > 0.35) {
    q -= 0.1;
    blob = await toBlob(canvas, q);
  }
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: canvas.width, h: canvas.height };
}

export async function compress(file) {
  const img = await loadImage(file);
  const big = await resize(img, MAX_EDGE, MAX_BYTES);
  const thumb = await resize(img, THUMB_EDGE, 40 * 1024);
  img.close?.();
  return { big, thumb };
}

export async function addPhoto(caseId, file, { kind = 'scene', caption = '', lat = null, lng = null, markId = null, sensitive = false } = {}, context = writeContext()) {
  if (!state.user) throw new Error('請先登入才能上傳照片');
  checkContext(context);
  const { big, thumb } = await compress(file);
  checkContext(context);
  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const data = {
    kind,
    caption,
    lat,
    lng,
    ...(markId ? { markId } : {}),
    sensitive: !!sensitive,
    w: big.w,
    h: big.h,
    image: Bytes.fromUint8Array(big.bytes),
    thumb: Bytes.fromUint8Array(thumb.bytes),
    by: email(),
    ...(myName() ? { byName: myName() } : {}),
    created: new Date().toISOString(),
  };
  const { root } = context;
  const parts = toParts(data, SPLIT_PHOTOS);
  for (const [sub, body] of Object.entries(parts)) await remember([root, caseId, sub, id], body);
  checkContext(context);
  // 離線時 Firestore 會排隊，連線後送出
  const p = photoStore.put(root, caseId, id, parts);
  changed(caseId);
  const status = await itemWrite(p, doc(fs, root, caseId, 'photos', id), caseId, '照片 ' + id.slice(-4)).finally(() => changed(caseId));
  log.info('照片', `新增${KIND_LABEL[kind] || ''}照片 ${Math.round(big.bytes.length / 1024)} KB${sensitive ? '（敏感）' : ''}`, caption);
  return { id, state: status };
}

export const photoStore = createPhotoStore({
  fb: { doc, getDoc, getDocFromCache, setDoc, deleteDoc, writeBatch },
  fs: () => fs,
  remember,
  getCarry,
  toBytes: (v) => Bytes.fromUint8Array(v),
  onError: (e) => log.warn('照片', '讀取原圖失敗', e.message),
});

// 每張照片屬於哪個案件：看圖器載入原圖時要用
const origin = new WeakMap();
const col = (root, caseId) => collection(fs, root, caseId, 'photos');
// 不把 Firestore 的暫時狀態寫進備份或文件。
const pendingPhotos = new WeakSet();
export const photoPending = (p) => pendingPhotos.has(p);
const docsOf = (snap) => snap.docs.map((d) => {
  const p = { ...d.data(), id: d.id };
  if (d.metadata?.hasPendingWrites) pendingPhotos.add(p);
  return p;
});

// 換雲端前後還沒送出的照片、敏感標記、刪除，從手機上留的那份疊上去
async function addCarried(root, caseId, list) {
  const all = await withCarried(root, caseId, 'photos', list, (v) => Bytes.fromUint8Array(v));
  all.forEach((p) => origin.set(p, { root, caseId }));
  return all.sort((a, b) => String(a.created).localeCompare(String(b.created)));
}

// 離線一定要看得到的原圖：失聯者照片與路線圖（敏感照片除外）在背景先存好。舊格式的原圖已經跟著清單進來，不用另外存
const saved = new Set();
async function saveForOffline(root, caseId, list, owner = email()) {
  let complete = true;
  for (const p of list) {
    const key = `${root}/${caseId}/${p.id}`;
    if (!isSplit(p) || p.sensitive || !['subject', 'route'].includes(p.kind) || saved.has(key)) continue;
    if (!navigator.onLine || owner !== email() || root !== casesRoot()) return false;
    // 同時開啟照片時由 photoStore.full 共用下載，只有成功的才算存好。
    if (await photoStore.full(root, caseId, p)) saved.add(key);
    else complete = false;
  }
  return complete;
}

// 離線快取清掉之後（cloud.js 的 cleanCache），把自己案件的照片重新抓回來，不用一個一個打開。沒抓完的留著，下次同步再抓
let fetching = false;
window.addEventListener('cloud-synced', async () => {
  if (fetching || casesRoot() !== 'cases') return;
  fetching = true;
  const me = email();
  const active = () => me && me === email() && casesRoot() === 'cases' && navigator.onLine;
  try {
    const ids = await kv.get('photosAgain');
    if (!ids?.length) return;
    saved.clear();
    for (const id of ids) {
      if (!active()) return;
      const c = await db.get('cases', id);
      if (c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === 'cases') {
        const snap = await getDocsFromServer(col('cases', id));
        if (!active()) return;
        if (!(await saveForOffline('cases', id, docsOf(snap), me))) continue;
      }
      if (!active()) return;
      await db.update('kv', 'photosAgain', (pending) => {
        const left = pending?.filter((x) => x !== id);
        return left?.length ? left : null;
      });
    }
  } catch (e) {
    log.warn('照片', '照片還沒重新下載完，下次同步再試', e.message);
  } finally {
    fetching = false;
  }
});

const feed = createPhotoFeed({
  // 和以前一次讀完用同一個查詢：手機快取裡已經有的照片不會重新下載
  open: (root, caseId, onDocs, onError) =>
    // 手機上可能只有封面那一張（案件目錄查過），要等雲端核對過（fromCache 變 false）才算完整
    onSnapshot(query(col(root, caseId), orderBy('created')), { includeMetadataChanges: true }, (snap) => onDocs(docsOf(snap), snap.metadata.fromCache), (e) => {
      log.warn('照片', '讀取照片失敗', e.message);
      onError(e);
    }),
  overlay: addCarried,
  onError: (e) => log.warn('照片', '讀取照片失敗', e.message),
  onList: (root, caseId, list) => {
    covers.drop(caseId);
    saveForOffline(root, caseId, list);
  },
});

// 案件目錄的封面：只查失聯者照片
const covers = createCoverCache({
  load: async (root, caseId) => {
    const snap = await getDocs(query(col(root, caseId), where('kind', '==', 'subject')));
    const p = (await addCarried(root, caseId, docsOf(snap))).find((x) => x.kind === 'subject');
    if (!p) return { photo: null, fromCache: snap.metadata.fromCache };
    const { image, ...photo } = p; // 封面用不到原圖，不要留在記憶體
    return { photo, fromCache: snap.metadata.fromCache };
  },
});
export const coverPhoto = (caseId) => (state.user ? covers.get(casesRoot(), caseId) : Promise.resolve(null));

// 這個案件的照片剛被這支手機改過
export function changed(caseId) {
  covers.drop(caseId);
  feed.touch(caseId);
}

// 登出、換帳號、切換練習模式：不沿用另一份的照片
window.addEventListener('cloud-signout', () => {
  feed.close();
  covers.clear();
});
let who = '';
onChange(() => {
  const now = `${email()}|${casesRoot()}`;
  if (now !== who) covers.clear();
  who = now;
});

// 頁面開著時即時收到這個案件的照片；離開頁面時呼叫回傳的函式停止。登入或切換練習模式後會自己換過去
export function watchPhotos(caseId, fn) {
  let root = null;
  let stop = null;
  const start = () => {
    const now = state.user ? casesRoot() : null;
    if (now === root) return;
    root = now;
    stop?.();
    stop = root ? feed.watch(root, caseId, fn) : null;
  };
  const off = onChange(start);
  start();
  return () => {
    off();
    stop?.();
  };
}

// 匯出存檔用：讀不到就丟出錯誤，並告訴呼叫端是不是離線快取（可能不完整）。
// 每張都帶原圖；讀不到原圖的標 imageMissing，只有縮圖
export async function listPhotosForExport(caseId) {
  const root = casesRoot();
  const snap = await getDocs(query(col(root, caseId), orderBy('created')));
  const list = await addCarried(root, caseId, docsOf(snap));
  return { list: await photoStore.withFull(root, caseId, list), fromCache: snap.metadata.fromCache };
}

// 標成敏感照片（遺體、傷勢等）：縮圖與大圖都先遮住，要看的人再點一下。只改這個欄位，圖片本身不動。
export async function setSensitive(caseId, id, on) {
  if (await remember([casesRoot(), caseId, 'photos', id], { sensitive: !!on }, { merge: true })) {
    changed(caseId);
    return flushCarry();
  }
  const p = setDoc(doc(fs, casesRoot(), caseId, 'photos', id), { sensitive: !!on }, { merge: true });
  const sent = trackWrite(p, { id: caseId, what: ['照片的敏感標記'], check: { path: `${casesRoot()}/${caseId}/photos/${id}`, fields: { sensitive: !!on } } });
  changed(caseId);
  if (navigator.onLine && !HELD) {
    await Promise.race([p, new Promise((r) => setTimeout(r, 20000))]).finally(() => changed(caseId));
    sent.waiting = false;
  } else p.catch((e) => log.warn('照片', '敏感標記更新失敗', e.message));
  log.info('照片', on ? '標為敏感照片' : '取消敏感標記', id);
}

export async function deletePhoto(caseId, photo) {
  const { carried, done } = await photoStore.remove(casesRoot(), caseId, photo);
  changed(caseId);
  if (carried) flushCarry();
  if (!done) return;
  trackWrite(done, { id: caseId, what: ['刪除照片'], check: { path: `${casesRoot()}/${caseId}/photos/${photo.id}`, gone: true } });
  if (HELD) done.catch((e) => log.warn('照片', '舊雲端沒有刪除，登入新雲端後補刪', e.message));
  else await done.finally(() => changed(caseId));
  log.info('照片', '刪除照片', photo.id);
}

// Bytes → 可顯示的網址（同一張重複使用，換頁時釋放）
const urls = new Map();
let holding = false;
// 同一頁原地重畫時照片還在畫面上，fn（頁面的 destroy）裡的 releaseUrls 先不釋放
export function holdUrls(fn) {
  holding = true;
  try {
    fn();
  } finally {
    holding = false;
  }
}
export function photoUrl(p, which = 'thumb') {
  const key = `${p.id}:${which}`;
  if (!urls.has(key)) urls.set(key, URL.createObjectURL(new Blob([p[which].toUint8Array()], { type: 'image/jpeg' })));
  return urls.get(key);
}
// 原圖的網址。新格式要另外載入；讀不到回傳 null
const readyUrl = (p) => (p.image ? photoUrl(p, 'image') : urls.get(`${p.id}:image`) || null);
async function fullUrl(p) {
  const at = origin.get(p);
  if (readyUrl(p) || !at) return readyUrl(p);
  const image = await photoStore.full(at.root, at.caseId, p);
  return image ? readyUrl(p) || photoUrl({ id: p.id, image }, 'image') : null;
}
export function releaseUrls() {
  if (holding) return;
  urls.forEach((u) => URL.revokeObjectURL(u));
  urls.clear();
}
// 清單還沒和雲端核對過，又沒有照片可顯示時的說明
export const PARTIAL_TEXT = '照片還沒讀完整，有網路時會自動補上。';
const NO_FULL = '原圖還沒存到手機，有網路時再打開';

// 畫面上先放縮圖的 <img>，原圖到了再換；讀不到就留著縮圖並說明
export async function upgradeImg(img, p) {
  if (!img || p.sensitive || p.image) return;
  const url = await fullUrl(p);
  if (!img.isConnected) return;
  if (url) img.src = url;
  else img.closest('.portrait-row')?.insertAdjacentHTML('afterend', `<p class="muted small" data-no-full>目前是縮圖。${NO_FULL}。</p>`);
}

// 換掉一個區塊的內容，但不打斷正在看的人：內容一樣就不動；在畫面上方的區塊變高變矮時，捲動位置跟著補；
// 焦點留在同一個按鈕上。回傳有沒有換
const shown = new WeakMap();
export function swapHtml(box, html) {
  if (shown.get(box) === html) return false;
  const first = !shown.has(box);
  shown.set(box, html);
  const focus = box.contains(document.activeElement) ? document.activeElement : null;
  const attr = focus && [...focus.attributes].find((a) => a.name === 'id' || a.name.startsWith('data-photo'));
  const rect = box.getBoundingClientRect();
  box.innerHTML = html;
  if (attr) box.querySelector(`[${attr.name}="${CSS.escape(attr.value)}"]`)?.focus({ preventScroll: true });
  const grew = box.getBoundingClientRect().height - rect.height;
  // 多數瀏覽器會自己補（overflow-anchor），再補一次會跳兩倍；iPhone 的 Safari 不會
  if (!first && rect.height && rect.bottom <= 0 && grew && !CSS.supports('overflow-anchor', 'auto')) window.scrollBy({ top: grew, behavior: 'instant' });
  return true;
}

// 縮圖或大圖的 <img>；敏感照片不放圖，改放遮蓋（點開看圖器後再按一次才顯示）。
export function photoImg(p, { which = 'thumb', alt = '' } = {}) {
  if (p.sensitive) return `<span class="sens-cover">${icon('eyeOff', { size: 22 })}<span>敏感照片</span></span>`;
  // 新格式沒有附原圖：先放縮圖，由 upgradeImg 換上
  return `<img src="${photoUrl(p, p[which] ? which : 'thumb')}" alt="${esc(alt)}" loading="lazy">`;
}
export const sensLabel = (p) => (p.sensitive ? '（敏感照片，已遮住）' : '');

export function thumbsHtml(list, { empty = '' } = {}) {
  if (!list.length) return empty ? `<p class="muted small">${empty}</p>` : '';
  return `<div class="thumbs">${list
    .map((p) => `<button type="button" class="thumb" data-photo="${esc(p.id)}" aria-label="放大照片${p.caption ? `：${esc(p.caption)}` : ''}${sensLabel(p)}">${photoImg(p)}${photoPending(p) ? '<span class="pending-photo">待同步</span>' : ''}</button>`)
    .join('')}</div>`;
}

// 全螢幕看照片。list 是同一組的照片（例如全部現場照片），可以左右滑動或按方向鍵看上一張／下一張。
export function openLightbox(p, list) {
  if (!p) return;
  const items = list?.length && list.some((x) => x.id === p.id) ? list : [p];
  let i = items.findIndex((x) => x.id === p.id);
  const multi = items.length > 1;
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-label', '照片');
  box.innerHTML = `
    ${multi ? '<p class="lightbox-count small" aria-live="polite"></p>' : ''}
    <div class="lightbox-stage">
      <img alt="">
      <div class="lightbox-cover" hidden>${icon('eyeOff', { size: 40 })}<p><b>敏感照片</b></p><p class="small">可能有遺體、傷勢等畫面。</p><button type="button" class="btn" data-reveal>顯示這張照片</button></div>
      ${multi ? `<button type="button" class="lightbox-nav prev" aria-label="上一張">‹</button>
      <button type="button" class="lightbox-nav next" aria-label="下一張">›</button>` : ''}
    </div>
    <p class="lightbox-note small" aria-live="polite" hidden></p>
    <div class="lightbox-info"></div>
    <button type="button" class="btn lightbox-close" aria-label="關閉">關閉</button>`;
  const img = box.querySelector('img');
  const cover = box.querySelector('.lightbox-cover');
  // 敏感照片每次打開看圖器都先遮住；這次按過「顯示」的才記在這裡
  const revealed = new Set();
  const note = box.querySelector('.lightbox-note');
  // 新格式：先顯示縮圖，原圖載好、而且還停在這一張時才換上
  const loadFull = async (p) => {
    const url = await fullUrl(p);
    if (!box.isConnected || items[i] !== p || img.hidden) return;
    if (url) {
      img.src = url;
      img.classList.remove('is-thumb');
    } else note.textContent = `目前是縮圖。${NO_FULL}`;
    note.hidden = !!url;
  };
  const show = (n) => {
    i = n;
    const cur = items[i];
    const hide = !!cur.sensitive && !revealed.has(cur.id);
    cover.hidden = !hide;
    img.hidden = hide;
    if (hide) img.removeAttribute('src');
    else {
      const ready = readyUrl(cur);
      img.src = ready || photoUrl(cur);
      if (!ready) loadFull(cur);
    }
    img.classList.toggle('is-thumb', !hide && !readyUrl(cur));
    note.hidden = hide || !!readyUrl(cur);
    note.textContent = '原圖載入中…';
    img.alt = cur.caption || '照片';
    box.querySelector('.lightbox-info').innerHTML = `
      ${cur.caption ? `<p><b>${esc(cur.caption)}</b></p>` : ''}
      <p class="small">${esc(KIND_LABEL[cur.kind] || '')}照片・${esc((cur.created || '').replace('T', ' ').slice(0, 16))}・${esc(personLabel(cur))}</p>`;
    if (!multi) return;
    box.querySelector('.lightbox-count').textContent = `${i + 1} / ${items.length}`;
    box.querySelector('.prev').disabled = i === 0;
    box.querySelector('.next').disabled = i === items.length - 1;
    // 先準備前後一張，滑過去不用等
    [items[i - 1], items[i + 1]].forEach((x) => x && !x.sensitive && fullUrl(x).then((u) => u && (new Image().src = u)));
  };
  const go = (d) => {
    const n = i + d;
    if (n < 0 || n >= items.length) return false;
    show(n);
    return true;
  };
  const scrollY0 = window.scrollY;
  // 電腦用滑鼠滾輪時，後面的頁面也不要跟著捲
  box.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
    // 關掉後回到原本看的位置（保險：萬一瀏覽器在看照片時捲動了頁面）
    if (Math.abs(window.scrollY - scrollY0) > 1) window.scrollTo(window.scrollX, scrollY0);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
  };
  box.addEventListener('click', (e) => {
    if (e.target.closest('[data-reveal]')) {
      revealed.add(items[i].id);
      show(i);
      return box.querySelector('.lightbox-close').focus();
    }
    if (e.target.closest('.prev')) return go(-1);
    if (e.target.closest('.next')) return go(1);
    if (e.target === box || e.target.closest('.lightbox-close')) close();
  });

  // 單指拖動不讓後面的頁面跟著捲（iOS 會穿過全螢幕的遮罩捲動底下的文字）。
  // 手指只是輕點時會有幾 px 的抖動，那時不能擋，否則瀏覽器不會送出點擊，「關閉」會按不動。
  // 兩指縮放、或已經放大要移動畫面時照常交給瀏覽器。
  const zoomed = () => (window.visualViewport?.scale || 1) > 1.01;
  let tx = 0;
  let ty = 0;
  box.addEventListener('touchstart', (e) => {
    tx = e.touches[0].clientX;
    ty = e.touches[0].clientY;
  }, { passive: true });
  box.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1 || zoomed() || !e.cancelable) return;
    const moved = Math.abs(e.touches[0].clientX - tx) + Math.abs(e.touches[0].clientY - ty);
    if (moved > 10) e.preventDefault();
  }, { passive: false });

  // 手機左右滑動：圖片跟著手指移動，放開時滑得夠遠就換張；到第一張／最後一張只會拉一點點再彈回。
  // 兩指縮放或畫面已放大時不切換，避免跟縮放打架。
  if (multi) {
    let sx = 0;
    let sy = 0;
    let dx = 0;
    let tracking = false;
    let horizontal = null;
    const reset = () => {
      img.style.transition = 'transform .2s ease, opacity .2s ease';
      img.style.transform = '';
      img.style.opacity = '';
    };
    box.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1 || zoomed()) {
        if (tracking) reset();
        tracking = false;
        return;
      }
      tracking = true;
      horizontal = null;
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      dx = 0;
      img.style.transition = 'none';
    }, { passive: true });
    box.addEventListener('touchmove', (e) => {
      if (!tracking) return;
      if (e.touches.length !== 1) {
        tracking = false;
        return reset();
      }
      dx = e.touches[0].clientX - sx;
      const dy = e.touches[0].clientY - sy;
      if (horizontal === null && Math.abs(dx) + Math.abs(dy) > 8) horizontal = Math.abs(dx) > Math.abs(dy);
      if (!horizontal) return;
      const atEdge = (dx > 0 && i === 0) || (dx < 0 && i === items.length - 1);
      const shift = atEdge ? dx / 4 : dx;
      img.style.transform = `translateX(${shift}px)`;
      img.style.opacity = String(1 - Math.min(Math.abs(shift) / window.innerWidth, 0.5));
    }, { passive: true });
    const end = () => {
      if (!tracking) return;
      tracking = false;
      const far = horizontal && Math.abs(dx) > Math.min(60, window.innerWidth * 0.15);
      if (far && go(dx < 0 ? 1 : -1)) {
        // 新照片從滑動的方向進來
        img.style.transition = 'none';
        img.style.transform = `translateX(${dx < 0 ? 40 : -40}px)`;
        img.style.opacity = '0.4';
        requestAnimationFrame(() => requestAnimationFrame(reset));
      } else reset();
    };
    box.addEventListener('touchend', end);
    box.addEventListener('touchcancel', end);
  }

  document.body.append(box);
  show(i);
  document.addEventListener('keydown', onKey);
  box.querySelector('.lightbox-close').focus();
}

// 讓一個容器裡的縮圖可以點開。照片更新時再呼叫一次換清單，點擊只掛一次（不然會同時打開兩個看圖器）
const thumbLists = new WeakMap();
export function bindThumbs(container, photos) {
  const bound = thumbLists.has(container);
  thumbLists.set(container, photos);
  if (bound) return;
  container.addEventListener('click', (e) => {
    const b = e.target.closest('[data-photo]');
    if (!b) return;
    const list = thumbLists.get(container);
    const p = list.find((x) => x.id === b.dataset.photo);
    if (p) openLightbox(p, list);
  });
}

// 依序上傳多張，顯示進度；回傳成功張數
export async function uploadBatch(caseId, kind, items, context = writeContext()) {
  let pending = 0;
  let ok = 0;
  const failed = [];
  for (const [i, it] of items.entries()) {
    toast(`壓縮並上傳中… ${i + 1}／${items.length}`, 20000);
    try {
      const result = await addPhoto(caseId, it.file, { kind, ...it }, context);
      if (result.state === 'pending') pending++;
      ok++;
    } catch (err) {
      failed.push(`第 ${i + 1} 張：${err.message}`);
    }
  }
  if (failed.length) toast(`${ok - pending} 張已同步，${pending} 張待同步，${failed.length} 張失敗（${failed.join('；')}）`, 6000);
  else toast(!pending ? `${ok} 張照片已上傳` : `${pending} 張照片待同步，${LATER}`);
  return ok;
}

// 選照片（可一次選多張）或拍照 → 填說明 → 壓縮 → 上傳；回傳是否有上傳
export async function pickAndUpload(caseId, kind, { caption, lat = null, lng = null, camera = false, markId = null, placeholder = '例如：發現腳印' } = {}) {
  if (!state.user) {
    toast('請先登入才能上傳照片');
    return false;
  }
  const context = writeContext();
  let files;
  if (camera) {
    files = await new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.setAttribute('capture', 'environment');
      input.onchange = () => resolve([...input.files]);
      input.oncancel = () => resolve([]);
      input.click();
    });
  } else files = await pickFiles('image/*');
  if (!files.length) return false;
  const place = lat != null && lng != null ? { lat, lng } : null;
  const items = await uploadForm(files, { kind, caption: caption ?? (kind === 'subject' ? '失聯者照片' : ''), placeholder, place, markId });
  return !!items && (await uploadBatch(caseId, kind, items, context)) > 0;
}

export async function updatePhoto(caseId, id, patch) {
  const fields = {};
  if ('caption' in patch) fields.caption = patch.caption;
  if ('lat' in patch || 'lng' in patch) {
    const { lat, lng } = patch;
    if (!(lat === null && lng === null) && !(Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180)) throw new Error('請確認座標');
    Object.assign(fields, { lat, lng });
  }
  if (!Object.keys(fields).length) return 'synced';
  const path = [casesRoot(), caseId, 'photos', id];
  if (patch.detach && (HELD || await getCarry(path.join('/')))) throw new Error('請先連線補傳照片，再解除關聯');
  if (await remember(path, fields, { merge: true })) {
    changed(caseId);
    flushCarry();
    return 'pending';
  }
  const ref = doc(fs, ...path);
  const write = updateDoc(ref, patch.detach ? { ...fields, markId: deleteField() } : fields);
  changed(caseId);
  return itemWrite(write, ref, caseId, '編輯照片', { fields }, '這張照片已被刪除').finally(() => changed(caseId));
}

export function editPhotoSheet(caseId, photo) {
  const context = writeContext();
  const canPlace = photo.kind !== 'route';
  const s = sheet(`<h2>編輯照片</h2><div class="thumb">${photoImg(photo)}</div>
    <label class="fld">說明<input type="text" id="editCaption" value="${esc(photo.caption || '')}"></label>
    ${canPlace ? `<div class="fld">${coordField({ id: 'editPlace', value: photo })}</div>` : ''}
    <div class="btn-row"><button class="btn primary" id="photoSave">儲存</button><button class="btn" id="photoCancel">取消</button></div>`);
  const input = canPlace && bindCoord(s, 'editPlace');
  const save = s.querySelector('#photoSave');
  return new Promise((resolve) => {
    onDismiss(s, () => resolve(false));
    s.querySelector('#photoCancel').onclick = closeSheet;
    save.onclick = async () => {
      const caption = s.querySelector('#editCaption').value.trim();
      const patch = caption === (photo.caption || '') ? {} : { caption };
      if (input && input.value !== input.defaultValue) {
        const point = readCoord(input);
        if (point === undefined) return toast('請確認座標');
        if (!point && photo.markId) {
          if (!window.confirm('清空座標會解除標記關聯，照片只留在相簿。確定嗎？')) return;
          patch.detach = true;
        }
        Object.assign(patch, point || { lat: null, lng: null });
      }
      save.disabled = true;
      try {
        checkContext(context);
        const status = await updatePhoto(caseId, photo.id, patch);
        if (!s.isConnected) return;
        resolve(true);
        closeSheet();
        toast(status === 'synced' ? '已儲存' : '照片待同步');
      } catch (err) {
        save.disabled = false;
        toast(err.message, 5000);
      }
    };
  });
}
