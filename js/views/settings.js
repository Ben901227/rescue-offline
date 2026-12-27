import { esc, toast, confirmBox, shareText } from '../ui.js';
import { reportText } from '../log.js';
import { icon } from '../icons.js';
import { APP_VERSION, APP_CHANNEL, APP_DATE } from '../version.js';
import { checkUpdate, applyUpdate } from '../update.js';
import { state as cloud, signOut, isAdmin, isStaff, isTrainee, isInsurer, roleChipHtml } from '../cloud.js';
import { pendingSignups } from '../insurance.js';
import { hasUnsent } from '../attendance.js';
import { pushCardHtml, bindPushCard } from './push.js';

export async function render(el, app) {
  const c = app.current;
  el.innerHTML = `
    <div class="stack">
      <h1 style="font-size:1.3rem">一般設定</h1>

      ${c ? `<a class="card link-card" href="#/case">${icon('tasks')}<span><b>案件設定：${esc(c.meta.name)}</b><br><span class="muted small">裝備清單、無線電與分組、案件資料</span></span><span aria-hidden="true">›</span></a>` : ''}
      <section class="card" id="accountCard">
        <h2>帳號</h2>
        <p>${cloud.user ? `目前登入：<b>${esc(cloud.user.email)}</b>${roleChipHtml(cloud.role)}` : '尚未登入（到「案件」→「同步與登入」登入）'}</p>
        <p class="muted small" style="margin-top:4px">登入時只分享 email，App 不會存取你的 Google 雲端硬碟。</p>
        <div class="btn-row" style="margin-top:10px">
          ${isStaff() ? `<a class="btn" href="#/admin">${icon('settings')}${isAdmin() ? '管理成員與使用記錄' : '匯出與匯入案件'}</a>` : ''}
          <button class="btn danger" id="signOutBtn" ${cloud.user ? '' : 'disabled'}>登出</button>
        </div>
      </section>
      ${cloud.role && !isTrainee() ? `<section class="card" id="peopleCard">
        <h2>人員與積分</h2>
        <nav class="link-list" aria-label="人員與積分">
          <a href="#/person">我的資料（效期、積分、電話）<span aria-hidden="true">›</span></a>
          <a href="#/insurance">我的保險資料<span aria-hidden="true">›</span></a>
          ${isInsurer() ? '<a href="#/insured">投保名單（保險承辦人）<span aria-hidden="true">›</span></a>' : ''}
          <a href="#/people">人員名單<span aria-hidden="true">›</span></a>
          ${isStaff() ? '<a href="#/activity">登記活動<span aria-hidden="true">›</span></a>' : ''}
        </nav>
      </section>` : ''}
      ${pushCardHtml()}
      <section class="card" id="themeCard">
        <h2>外觀</h2>
        <div class="seg" role="group" aria-label="顯示模式">
          <button type="button" class="btn small" data-theme-opt="auto">自動</button>
          <button type="button" class="btn small" data-theme-opt="light">淺色</button>
          <button type="button" class="btn small" data-theme-opt="dark">深色</button>
        </div>
        <p class="muted small" style="margin-top:6px">「自動」跟著手機的深色模式設定。晚上或省電時建議用深色。</p>
        <h3 style="margin-top:14px">字的大小</h3>
        <div class="seg" role="group" aria-label="字的大小" style="margin-top:6px">
          <button type="button" class="btn small" data-font-opt="std">標準</button>
          <button type="button" class="btn small" data-font-opt="lg" style="font-size:1.1em">大</button>
          <button type="button" class="btn small" data-font-opt="xl" style="font-size:1.25em">特大</button>
        </div>
        <p class="muted small" style="margin-top:6px">看不清楚就選「大」或「特大」，整個 App 的字都會變大，只記在這支手機。</p>
      </section>
      <section class="card" id="verCard">
        <h2>App 版本</h2>
        <p>目前版本：<b class="mono">${APP_VERSION}</b> ${APP_CHANNEL ? `<span class="chip warn">${APP_CHANNEL}</span>` : ''} <span class="muted small">${APP_DATE}</span></p>
        <p id="verStatus" class="small" style="margin-top:4px">檢查中…</p>
        <div class="btn-row" style="margin-top:10px"><button class="btn" id="verCheck">重新檢查</button><button class="btn primary hidden" id="verUpdate">立即更新</button></div>
      </section>
      <section class="card" id="logCard">
        <h2>使用記錄</h2>
        <p class="small">App 出問題時（例如登不進去），按下面的按鈕，把記錄貼給管理員。記錄只有錯誤與操作結果，不含案件內容。</p>
        <div class="btn-row" style="margin-top:10px"><button class="btn" id="logShare">複製／分享使用記錄</button></div>
      </section>
      <a class="btn" style="width:100%" href="guide.html">${icon('help')}使用教學</a>
      <p class="muted small" style="text-align:center"><a href="#/list">← 回案件目錄</a></p>
    </div>`;
  bindPushCard(el);
  el.querySelector('#signOutBtn').onclick = async () => {
    const waiting = (await pendingSignups()).filter((x) => !x.error).length;
    const lose = waiting ? `還有 ${waiting} 筆報名沒有送達，登出後會刪掉，等於沒有報名。建議先連上網路，等報名送達再登出。` : '';
    const unsent = (await hasUnsent()) ? '這支手機還有修改沒有送達（例如離線記的出勤），登出後會不見。建議先連上網路，等一下再登出；「案件」頁有提醒的話，請先處理。' : '';
    if (!(await confirmBox(`${lose}${unsent}登出後，這支手機上的雲端案件與照片會一併清除（離線準備要重做）。確定登出？`))) return;
    await signOut();
    toast('已登出');
    app.go('cases');
  };
  el.querySelector('#logShare').onclick = async () => shareText(await reportText(cloud.user?.email || null));
  const verStatus = el.querySelector('#verStatus');
  const verUpdate = el.querySelector('#verUpdate');
  const runCheck = async () => {
    verStatus.textContent = '檢查中…';
    const u = await checkUpdate();
    verStatus.innerHTML =
      u.status === 'latest' ? `${icon('checkCircle', { size: 18 })} 已是最新版` : u.status === 'update' ? `有新版本 <b class="mono">${esc(u.latest)}</b> 可以更新` : '目前離線，連上網路後才能檢查';
    verStatus.style.color = u.status === 'latest' ? 'var(--ok)' : u.status === 'update' ? 'var(--accent)' : 'var(--muted)';
    verUpdate.classList.toggle('hidden', u.status !== 'update');
  };
  el.querySelector('#verCheck').onclick = runCheck;
  verUpdate.onclick = async () => {
    verUpdate.disabled = true;
    verUpdate.textContent = '更新中…';
    if (!(await applyUpdate())) {
      verUpdate.disabled = false;
      verUpdate.textContent = '再試一次';
      verStatus.textContent = '更新失敗，請稍後再試（需要穩定的網路）';
      verStatus.style.color = 'var(--danger)';
    }
  };
  runCheck();

  // 外觀：存在這支手機（localStorage），index.html 開頭會先套用
  const themeBtns = el.querySelectorAll('[data-theme-opt]');
  const currentTheme = () => document.documentElement.dataset.theme || 'auto';
  const markTheme = () => themeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themeOpt === currentTheme())));
  themeBtns.forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.themeOpt;
      if (t === 'auto') delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = t;
      try {
        t === 'auto' ? localStorage.removeItem('theme') : localStorage.setItem('theme', t);
      } catch {
        /* 私密瀏覽時存不了，只套用到這次 */
      }
      markTheme();
    };
  });
  markTheme();

  // 字的大小：同樣存在這支手機，index.html 開頭會先套用
  const fontBtns = el.querySelectorAll('[data-font-opt]');
  const currentFont = () => document.documentElement.dataset.font || 'std';
  const markFont = () => fontBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.fontOpt === currentFont())));
  fontBtns.forEach((b) => {
    b.onclick = () => {
      const f = b.dataset.fontOpt;
      if (f === 'std') delete document.documentElement.dataset.font;
      else document.documentElement.dataset.font = f;
      try {
        f === 'std' ? localStorage.removeItem('fontSize') : localStorage.setItem('fontSize', f);
      } catch {
        /* 私密瀏覽時存不了，只套用到這次 */
      }
      markFont();
    };
  });
  markFont();

}

