// 「有新版本」的提示：上方的提示列，以及版本太舊時擋住整個畫面、請對方更新。
// 什麼時候用哪一種，看 lib/minVersion.js 的 updateView。
import { APP_VERSION } from './version.js';
import { checkUpdate, applyUpdate } from './update.js';
import { updateView } from './lib/minVersion.js';
import * as log from './log.js';
import { esc } from './ui.js';

const $ = (id) => document.getElementById(id);
const TRIED = 'updateTried';
// 上次更新到哪一版、結果重新載入後還是舊的。私密瀏覽可能不給存，當作沒試過
const tried = (v) => {
  try {
    if (v) sessionStorage.setItem(TRIED, v);
    return sessionStorage.getItem(TRIED);
  } catch {
    return null;
  }
};

// 導覽進行中（driver.js 會在 body 加這個 class）也算正在操作
const touring = () => document.body.classList.contains('driver-active');

let found = { latest: null, min: null };
let touched = false;
let skipped = false;
let later = false;
let busy = false;
let failed = false;
let shown = 'none';
let hooks = {};

// 版本太舊、畫面被擋住：App 不要再畫頁面
export const mustUpdate = () => shown === 'gate';

// 使用者換到另一頁：前一頁的內容已經離開，可以擋了
export function pageChanged() {
  if (shown === 'gate') return;
  touched = false;
  render();
}

function render() {
  if (busy) return;
  const was = shown;
  shown = updateView({ current: APP_VERSION, ...found, online: navigator.onLine, touched: touched || touring(), skipped, later });
  const bar = $('updateBar');
  bar.hidden = shown !== 'bar' && shown !== 'must';
  document.body.classList.toggle('has-update', !bar.hidden);
  document.body.classList.toggle('must-update', shown === 'gate');
  $('updateLater').hidden = shown === 'must';
  if (!bar.hidden) $('updateText').textContent = failed ? '更新失敗，請稍後再試（需要穩定的網路）' : `${shown === 'must' ? '這個版本太舊，請儘快更新' : '有新版本'}（${found.latest}），目前 ${APP_VERSION}`;
  $('updateBtn').textContent = failed ? '再試一次' : '更新';
  renderGate(was);
}

function renderGate(was) {
  const el = $('versionGate');
  el.hidden = shown !== 'gate';
  if (shown !== 'gate') {
    el.innerHTML = '';
    if (was === 'gate') hooks.onOpen?.();
    return;
  }
  const stuck = failed || tried() === found.latest;
  el.innerHTML = `<div class="stack">
    <h1 id="versionGateTitle" tabindex="-1">請先更新 App</h1>
    <section class="card">
      <p>這支手機的版本太舊，和現在的資料不相容，更新後才能繼續使用。</p>
      <p class="muted small" style="margin-top:6px">目前 ${esc(APP_VERSION)}，最新 ${esc(found.latest)}。手機上的資料和還沒上傳的修改都會保留。</p>
      ${stuck ? '<p class="small" role="alert" style="color:var(--danger);margin-top:10px">更新沒有完成。請到訊號好的地方再試一次。</p>' : ''}
      <div class="btn-row" style="margin-top:14px"><button class="btn primary" type="button" id="versionGo">${stuck ? '再試一次' : '立即更新'}</button></div>
      ${stuck ? `<div class="btn-row" style="margin-top:10px"><button class="btn" type="button" id="versionSkip">先用目前版本</button></div>
      <p class="muted small" style="margin-top:6px">急著查資料時可以先用，但新的內容可能看不到。下次打開會再提醒更新。</p>` : ''}
    </section>
  </div>`;
  $('versionGo').onclick = (e) => update(e.currentTarget);
  if (stuck) {
    $('versionSkip').onclick = () => {
      log.warn('更新', '版本太舊，先用目前版本', `目前 ${APP_VERSION}，最新 ${found.latest}`);
      skipped = true;
      failed = false; // 提示列改說版本太舊，不要一直停在「更新失敗」
      render();
    };
  }
  if (was === 'gate') return $('versionGo').focus(); // 更新失敗後重畫，留在原本的按鈕上
  log.info('更新', '版本太舊，請使用者更新', `目前 ${APP_VERSION}，最低 ${found.min}`);
  hooks.onBlock?.();
  $('versionGateTitle').focus();
  window.scrollTo(0, 0);
}

async function update(btn) {
  busy = true;
  btn.disabled = true;
  btn.textContent = '更新中…';
  tried(found.latest);
  const ok = await applyUpdate().catch(() => false);
  if (ok) return; // 正在重新載入
  busy = false;
  failed = true;
  btn.disabled = false;
  render();
}

async function check() {
  const { latest, min } = await checkUpdate();
  if (latest) found = { latest, min };
  render();
}

// onBlock：要擋住畫面時（收掉目前這一頁）；onOpen：不擋了，重新畫
export function startUpdateUi({ onBlock, onOpen }) {
  hooks = { onBlock, onOpen };
  // 動過這一頁，就可能正在填資料：先不擋，等換頁再說
  const touch = () => {
    if (shown !== 'gate') touched = true;
  };
  for (const type of ['pointerdown', 'keydown', 'input']) document.addEventListener(type, touch, { capture: true, passive: true });
  $('updateBtn').addEventListener('click', (e) => update(e.currentTarget));
  $('updateLater').addEventListener('click', () => {
    later = true;
    render();
  });
  window.addEventListener('online', check);
  window.addEventListener('offline', render);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  check();
}
