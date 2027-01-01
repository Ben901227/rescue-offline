import { esc } from '../ui.js';
import { icon } from '../icons.js';
import { cachedTileCount } from '../tiles.js';
import { ALL_LOADED, isLoaded } from '../lib/liveCase.js';
import { cloudCardHtml, bindCloudCard, canCreate, lostCardHtml, bindLostCard, state as cloud } from '../cloud.js';
import { bindCard } from './bind.js';
import { showStuck } from './attendance.js';
import { showCallouts } from './callout.js';

// 同步頁：登入、雲端同步狀態、新增案件、離線準備。案件列表在「案件目錄」（directory.js）。

// 離線準備清單的一項：完成打勾，未完成空圈；文字說明狀態，不只靠顏色
const step = (done, text, href) =>
  `<li class="${done ? 'done' : ''}">${icon(done ? 'checkCircle' : 'circle')}<span><span class="sr-only">${done ? '已完成：' : '待辦：'}</span>${href ? `<a href="${href}">${esc(text)}</a>` : esc(text)}</span></li>`;

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;

// 讀資料期間又重畫或換到別頁了，這一次就不畫，不要蓋掉新的頁面
let renderToken = 0;
let stopBind = () => {};
export function destroy() {
  renderToken++;
  stopBind();
}

export async function render(el, app) {
  const token = ++renderToken;
  const [tiles, est] = await Promise.all([cachedTileCount().catch(() => 0), navigator.storage?.estimate?.().catch(() => null)]);
  const cur = app.current?._sync?.source === 'cloud' ? app.current : null;
  const labels = { routes: '路線', tracks: '航跡', handshakes: '握手範圍', marks: '全隊標記' };
  const missing = cur ? Object.keys(ALL_LOADED).filter((k) => !isLoaded(cur, k)).map((k) => labels[k]) : [];
  const ready = !!cur && !missing.length;
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  if (token !== renderToken) return;

  el.innerHTML = `
    <div class="stack">
      <p><a href="#/list">← 回案件目錄</a></p>
      <h1 style="font-size:1.3rem">同步與登入</h1>
      ${lostCardHtml()}
      <section data-stuck hidden aria-label="還沒存進去的出勤"></section>
      <section class="stack" data-callouts hidden aria-label="召集"></section>
      <section class="card" id="syncCard">${cloudCardHtml()}</section>
      <section class="card accent" id="bindCard" hidden></section>
      ${canCreate() ? `<a class="btn" style="width:100%" href="#/edit">${icon('plus', { size: 18 })}新增案件</a>` : ''}
      <section class="card">
        <h2>離線準備</h2>
        <p class="small" style="margin-bottom:6px">第一次使用？<a href="guide.html">${icon('help', { size: 18 })} 看圖文使用教學</a></p>
        <ul class="todo">
          ${step(standalone, standalone ? '已從主畫面開啟' : isIOS ? '在 Safari 按「分享」→「加入主畫面」，之後從主畫面圖示開啟' : '在瀏覽器選單選「安裝應用程式」或「加到主畫面」')}
          ${step(app.cases.length, app.cases.length ? '已有案件資料' : !cloud.user ? '先登入取得案件，或新增案件' : canCreate() ? '同步或新增案件資料' : '同步案件資料')}
          ${cur ? step(ready, ready ? `「${cur.meta.name}」的路線、航跡、握手範圍、全隊標記已下載` : `「${cur.meta.name}」的${missing.join('、')}還沒下載完，請登入並連上網路`) : ''}
          ${step(tiles, tiles ? `已存 ${tiles} 張離線圖磚` : app.current ? `下載「${app.current.meta.name}」的離線底圖` : '有案件之後，再下載離線底圖', !tiles && app.current ? '#/map?download=1' : '')}
          ${step(persisted, persisted ? '已啟用持久儲存' : '持久儲存未啟用（系統空間不足時可能被清除；加到主畫面通常可避免）')}
        </ul>
        ${est ? `<p class="muted small" style="margin-top:8px">本機已使用約 ${(est.usage / 1048576).toFixed(1)} MB</p>` : ''}
      </section>
      <div class="banner">案件資料含個人資料，只限搜救人員使用，請勿轉傳給非搜救人員。</div>
    </div>`;

  bindLostCard(el);
  showStuck(el, app);
  showCallouts(el, app.cases);
  bindCloudCard(el.querySelector('#syncCard'), () => render(el, app));
  stopBind();
  stopBind = bindCard(el.querySelector('#bindCard'));

}
