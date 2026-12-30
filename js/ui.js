// 共用的小工具：HTML 跳脫、提示訊息、底部面板、剪貼簿、下載。
import { splitLinks, shortUrl } from './lib/linkify.js';

export const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// 有內容才輸出，空欄位自動隱藏
export const has = (v) => v != null && v !== '' && !(Array.isArray(v) && v.length === 0);

// 跳脫後把網址轉成可點的連結（另開分頁）；太長的網址只顯示一行，完整網址放在 title
export const linkify = (v) =>
  splitLinks(v)
    .map((p) => {
      if (!p.url) return esc(p.text);
      const shown = shortUrl(p.text);
      const title = shown === p.text ? '' : ` title="${esc(p.text)}"`;
      return `<a class="url" href="${esc(p.url)}"${title} target="_blank" rel="noopener noreferrer">${esc(shown)}</a>`;
    })
    .join('');

export const nl2br = (v) => linkify(v).replace(/\n/g, '<br>');

let toastTimer;
// top：放在右上角的 ? 下面，不擋底部的按鈕；換頁就收起來
export function toast(msg, ms = 2400, { top = false } = {}) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = top ? 'toast top' : 'toast';
  el.hidden = false;
  if (top) window.addEventListener('hashchange', () => el.className === 'toast top' && (el.hidden = true), { once: true });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

export function sheet(html) {
  closeSheet();
  const bd = document.createElement('div');
  bd.className = 'sheet-backdrop';
  const el = document.createElement('div');
  el.className = 'sheet';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.innerHTML = `<div class="grab"></div>${html}`;
  const title = el.querySelector('h2');
  if (title) {
    title.id ||= 'sheetTitle';
    el.setAttribute('aria-labelledby', title.id);
  }
  bd.addEventListener('click', closeSheet);
  document.body.append(bd, el);
  swipeToClose(el, bd);
  lastFocus = document.activeElement;
  el.setAttribute('tabindex', '-1');
  el.focus();
  document.addEventListener('keydown', onSheetKey);
  return el;
}

// 面板捲到最上面時往下拉：面板跟著手指走，放開時拉夠遠（或甩得夠快）就關掉。
// 關閉走「點背景」，讓各面板自己的取消邏輯（例如 ask 回傳 null）照樣執行。
function swipeToClose(el, bd) {
  let startY = 0;
  let startX = 0;
  let startT = 0;
  let dy = 0;
  let mode = null; // null 還沒判斷、'drag' 拖面板、'scroll' 交給瀏覽器捲動
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { mode = 'scroll'; return; }
    startY = e.touches[0].clientY;
    startX = e.touches[0].clientX;
    startT = e.timeStamp;
    dy = 0;
    mode = null;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (mode === 'scroll') return;
    const y = e.touches[0].clientY - startY;
    const x = e.touches[0].clientX - startX;
    if (mode === null) {
      if (Math.abs(y) < 6 && Math.abs(x) < 6) return;
      // 只有在最上面、往下、而且主要是垂直方向時才拖面板；文字框裡照常
      const inField = e.target.closest('textarea, input[type="range"]');
      mode = el.scrollTop <= 0 && y > 0 && Math.abs(y) > Math.abs(x) && !inField ? 'drag' : 'scroll';
      if (mode === 'scroll') return;
      el.style.transition = 'none';
    }
    dy = Math.max(0, y);
    e.preventDefault(); // 擋掉 iOS 的回彈，避免面板內容跟著抖
    el.style.transform = `translateY(${dy}px)`;
    bd.style.opacity = String(Math.max(0.2, 1 - dy / (el.offsetHeight || 1)));
  }, { passive: false });
  const end = (e) => {
    if (mode !== 'drag') return;
    mode = null;
    const v = dy / Math.max(1, e.timeStamp - startT); // px/ms
    const close = dy > Math.min(120, el.offsetHeight * 0.3) || (v > 0.5 && dy > 30);
    el.style.transition = 'transform .18s ease-out';
    bd.style.transition = 'opacity .18s ease-out';
    if (close) {
      el.style.transform = 'translateY(100%)';
      bd.style.opacity = '0';
      setTimeout(() => bd.isConnected && bd.click(), 180);
    } else {
      el.style.transform = '';
      bd.style.opacity = '';
    }
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
}

let lastFocus = null;
function onSheetKey(e) {
  if (e.key === 'Escape') {
    // 讓面板自己的取消邏輯（例如地圖選點）優先處理
    const backdrop = document.querySelector('.sheet-backdrop');
    backdrop ? backdrop.click() : closeSheet();
  }
}

export function closeSheet() {
  document.querySelectorAll('.sheet, .sheet-backdrop').forEach((n) => n.remove());
  document.removeEventListener('keydown', onSheetKey);
  if (lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
  lastFocus = null;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 舊版 iOS 或非安全環境的備案
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('已複製');
}

export async function shareText(text) {
  if (navigator.share) {
    try {
      await navigator.share({ text });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  copyText(text);
}

export function downloadFile(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickFile(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files[0] || null);
    input.click();
  });
}

// 一次選多個檔案；沒選回傳空陣列
export function pickFiles(accept) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.onchange = () => resolve([...input.files]);
    input.click();
  });
}

export const fmtTime = (d = new Date()) =>
  `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// 取代 window.prompt（部分瀏覽器／App 內嵌網頁不支援）：在底部面板輸入一行文字
// 回傳輸入內容；按取消或點背景回傳 null
// 有給 check（勾選框的文字）時，回傳 { value, checked }。
export function ask(title, { value = '', placeholder = '', ok = '確定', hint = '', check = '', checkHint = '' } = {}) {
  return new Promise((resolve) => {
    const s = sheet(`
      <h2>${esc(title)}</h2>
      <form id="askForm">
        <input type="text" id="askInput" value="${esc(value)}" placeholder="${esc(placeholder)}" autocomplete="off">
        ${hint ? `<p class="muted small" style="margin-top:6px">${esc(hint)}</p>` : ''}
        ${check ? `<label class="check" style="border:0;margin-top:6px"><input type="checkbox" id="askCheck"><span>${esc(check)}${checkHint ? `<br><span class="muted small">${esc(checkHint)}</span>` : ''}</span></label>` : ''}
        <div class="btn-row" style="margin-top:12px">
          <button type="submit" class="btn primary">${esc(ok)}</button>
          <button type="button" class="btn" id="askCancel">取消</button>
        </div>
      </form>`);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      closeSheet();
      resolve(v);
    };
    const input = s.querySelector('#askInput');
    setTimeout(() => {
      input.focus();
      input.select();
    }, 50);
    s.querySelector('#askForm').onsubmit = (e) => {
      e.preventDefault();
      finish(check ? { value: input.value, checked: s.querySelector('#askCheck').checked } : input.value);
    };
    s.querySelector('#askCancel').onclick = () => finish(null);
    document.querySelector('.sheet-backdrop')?.addEventListener('click', () => finish(null));
  });
}

// 取代 window.confirm（部分 App 內嵌瀏覽器不顯示系統對話框，會直接當成「取消」）
// 回傳 true／false；刪除、移除、清除這類動作的確定鈕用紅色
export function confirmBox(message, { ok, cancel = '取消' } = {}) {
  const danger = /刪除|移除|清除|放棄|登出|取消「/.test(message);
  return new Promise((resolve) => {
    const s = sheet(`
      <h2>${esc(message)}</h2>
      <div class="btn-row" style="margin-top:14px">
        <button type="button" class="btn ${danger ? 'danger-fill' : 'primary'}" id="cfOk">${esc(ok || (danger ? '確定' : '確定'))}</button>
        <button type="button" class="btn" id="cfCancel">${esc(cancel)}</button>
      </div>`);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      closeSheet();
      resolve(v);
    };
    s.querySelector('#cfOk').onclick = () => finish(true);
    s.querySelector('#cfCancel').onclick = () => finish(false);
    document.querySelector('.sheet-backdrop')?.addEventListener('click', () => finish(false));
    setTimeout(() => s.querySelector('#cfCancel').focus(), 50);
  });
}

// 儲存時發現別人也改了同樣的欄位。回傳 'mine'、'theirs' 或 null（先不存）
export const conflictBox = (labels) =>
  keepBox({
    title: '有人也改了同樣的內容',
    body: `你編輯的這段期間，別人也改了：<b>${esc(labels.join('、'))}</b>。要留下哪一份？`,
    cancel: '先不存，回去看',
    theirs: '保留對方的，我改的其他欄位照存',
    mine: '用我的，蓋掉對方的',
  });
// 還原草稿時，手機上的案件也改過同樣的欄位。回傳 'mine'（用草稿的）、'theirs'（留手機上的）或 null（先不還原）
export const draftConflictBox = (labels) =>
  keepBox({
    title: '草稿和手機上的內容不同',
    body: `寫完草稿之後，手機上的案件也改過：<b>${esc(labels.join('、'))}</b>。要留下哪一份？`,
    cancel: '先不還原',
    theirs: '留手機上的，草稿的其他欄位照樣還原',
    mine: '用草稿的，蓋掉手機上的',
  });
// 還原舊內容時，那幾項後來又改過（可能是別人，也可能是自己）
export const restoreBox = (labels) =>
  keepBox({
    title: '後來又有人改過',
    body: `這筆紀錄之後，又有人改過：<b>${esc(labels.join('、'))}</b>。要留下哪一份？`,
    cancel: '先不還原',
    theirs: '保留目前的內容，其他項目照樣還原',
    mine: '改回舊的內容，蓋掉目前的',
  });
// 出勤：別人也記過同一個人。what 是兩份內容的 HTML；rest：除了衝突的日子，還改了別的
export const servedConflictBox = (name, what, rest) =>
  keepBox({
    title: '別人也記過，要留哪一份？',
    body: `<b>${esc(name)}</b>的出勤，你記的和別人記的不一樣。`,
    more: what,
    cancel: '先不選，回去看',
    theirs: rest ? '留別人記的，我改的其他日子照存' : '留別人記的',
    mine: '用我記的，蓋掉別人的',
  });
function keepBox({ title, body, more = '', cancel, theirs, mine }) {
  return new Promise((resolve) => {
    const s = sheet(`
      <h2>${title}</h2>
      <p>${body}</p>${more}
      <div class="stack" style="margin-top:14px">
        <button type="button" class="btn" style="width:100%" data-keep="">${cancel}</button>
        <button type="button" class="btn" style="width:100%" data-keep="theirs">${theirs}</button>
        <button type="button" class="btn danger" style="width:100%" data-keep="mine">${mine}</button>
      </div>`);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      closeSheet();
      resolve(v || null);
    };
    s.querySelectorAll('[data-keep]').forEach((b) => (b.onclick = () => finish(b.dataset.keep)));
    document.querySelector('.sheet-backdrop')?.addEventListener('click', () => finish(null));
    setTimeout(() => s.querySelector('[data-keep=""]').focus(), 50);
  });
}
