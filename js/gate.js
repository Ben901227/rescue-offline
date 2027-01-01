// 測試站（舊網址）的擋頁：不是測試人員就不能進 App，請對方改用新網址。只擋畫面，不清手機資料。
import * as cloud from './cloud.js';
import { TESTERS_ONLY } from './config.js';
import { gateView, prodLink, PROD_URL } from './lib/site.js';
import { esc } from './ui.js';

const view = () => gateView({ testersOnly: TESTERS_ONLY, authKnown: cloud.state.authKnown, user: cloud.state.user, tester: cloud.state.tester });
export const gated = () => view() !== 'open';

// 載入時就記下來：開機後網址可能被換成別的頁面
const prodHref = prodLink(location.search, location.hash);
let shown = null;
// onOpen：確認是測試人員、可以進 App 時呼叫；onClose：進了 App 之後又被擋（登出、換帳號）時呼叫
export function renderGate({ onOpen, onClose }) {
  if (!TESTERS_ONLY) return;
  const v = view();
  const key = `${v}|${cloud.state.user?.email}|${cloud.loginMsg}|${cloud.gateMsg}|${cloud.state.status === 'error'}|${navigator.onLine}`;
  if (key === shown) return;
  const wasOpen = shown?.startsWith('open|');
  shown = key;
  const el = document.getElementById('siteGate');
  document.body.classList.toggle('gated', v !== 'open');
  el.hidden = v === 'open';
  if (v === 'open') {
    el.innerHTML = '';
    if (!wasOpen) onOpen();
    return;
  }
  if (wasOpen) onClose();
  const mail = esc(cloud.state.user?.email || '');
  const tester = {
    checking: cloud.state.status === 'error' ? `<p class="small" style="color:var(--danger)">${esc(cloud.state.error)}</p>
      <div class="btn-row" style="margin-top:10px"><button class="btn" type="button" id="gateRetry">重新確認</button></div>` : `<p class="muted small">${navigator.onLine ? '正在確認是不是測試人員…' : '目前離線，要連上網路才能確認是不是測試人員'}</p>`,
    blocked: `<p class="small">目前登入 <b>${mail}</b>，這個帳號不是測試人員。</p>
      <div class="btn-row" style="margin-top:10px"><button class="btn" type="button" id="cloudLogin">換測試人員帳號登入</button></div>`,
    'signed-out': '<div class="btn-row"><button class="btn" type="button" id="cloudLogin">測試人員登入</button></div>',
  }[v];
  el.innerHTML = `<div class="stack">
    <h1>此網址只供測試，請改用新網址</h1>
    ${cloud.gateMsg ? `<div class="banner">${esc(cloud.gateMsg)}</div>` : ''}
    <section class="card">
      <p>搜救資訊離線版的正式網址已經換成：</p>
      <p class="gate-url">${esc(PROD_URL)}</p>
      <a class="btn primary" style="width:100%;margin-top:12px" href="${esc(prodHref)}">前往新網址</a>
      <p class="muted small" style="margin-top:10px">打開後請重新登入，再「加入主畫面」並下載離線地圖。<b>舊的圖示先不要刪</b>：只存在這支手機的案件、標記點、航跡會跟著消失，有需要請先聯絡管理員。</p>
    </section>
    <section class="card">${tester}
      <p class="small" id="cloudMsg" style="margin-top:8px;color:var(--danger)">${esc(cloud.loginMsg)}</p>
    </section>
  </div>`;
  el.querySelector('#gateRetry')?.addEventListener('click', () => location.reload());
  cloud.bindCloudCard(el);
}
