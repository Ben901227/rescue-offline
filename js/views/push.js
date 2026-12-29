// 通知的畫面：設定頁與召集頁的「手機通知」卡片、帶隊官看的發送結果、管理頁的「誰還沒開啟」。
import { esc, toast, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { fs, isAdmin, isInsurer, listMembers } from '../cloud.js';
import { VAPID_KEY } from '../config.js';
import { backendNote } from '../lib/bindView.js';
import { notEnabled, jobView } from '../lib/pushView.js';
import { pushOffered, pushReady, pushState, enablePush, disablePush } from '../push.js';
import { purgeSignatures } from '../signatureCleanup.js';
import { listSensitive } from '../sensitive.js';
import { doc, getDocFromServer, onSnapshot } from '../../vendor/firebase/firebase.js';

const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const android = () => /Android/.test(navigator.userAgent);
const steps = (list) => `<ol class="push-steps">${list.map((s) => `<li>${s}</li>`).join('')}</ol>`;
const GUIDE = '<p class="small"><a class="push-guide" href="guide.html#s24">看圖文說明</a></p>';
const WHAT = '有任務召集、報名結果、集合時間或地點變更時，手機會跳出通知。';

const BODY = {
  on: () => `<p class="push-state">${icon('checkCircle', { size: 18 })}<b>這支手機已開啟通知</b></p><p class="muted small" style="margin-top:4px">${WHAT}登出後會自動關閉。</p>
    <div class="btn-row" style="margin-top:10px"><button type="button" class="btn" data-push="off">關閉通知</button></div>`,
  off: () => `<p>${WHAT}</p><p class="muted small" style="margin-top:4px">按下去後，手機會問要不要允許，請選「允許」。每支手機都要各自開啟。</p>
    <div class="btn-row" style="margin-top:10px"><button type="button" class="btn primary" data-push="on">開啟通知</button></div>`,
  blocked: () => `<p><b>目前不允許這個 App 傳通知。</b>要先到設定打開：</p>${
    apple()
      ? steps(['打開 iPhone 的「設定」。', '按「通知」，找到「搜救資訊」。', '打開「允許通知」，再回到這裡。'])
      : !android()
        ? steps(['按瀏覽器網址列左邊的圖示。', '找到「通知」，改成「允許」。', '重新整理這一頁。'])
        : steps(['長按桌面上的「搜救資訊」圖示，按「應用程式資訊」（或 ⓘ）。', '按「通知」，打開允許。', '回到這裡，把 App 關掉再重新打開。'])}${GUIDE}`,
  'needs-install': () => `<p><b>iPhone 要先把 App 加到主畫面，才能收通知。</b></p>${steps(['用 Safari 打開這個網頁，按「分享」。', '按「加入主畫面」。', '從主畫面的圖示打開 App 並登入，再回到這裡開啟通知。'])}${GUIDE}`,
  unsupported: () => `<p><b>這個瀏覽器不能收通知。</b></p><p class="muted small" style="margin-top:4px">${apple() ? 'iPhone 要更新到 iOS 16.4 以上。' : '請用 Chrome 打開，並加到手機桌面。'}</p>${GUIDE}`,
};

// 放在頁面裡的位置。這個帳號用不到通知、或還沒設定公開金鑰時是空字串
export const pushCardHtml = () => (pushOffered() ? '<section class="card" data-push-card hidden></section>' : '');

// 畫好頁面後呼叫。el：整頁的元素。onlyOff：已經開啟時不顯示（召集頁用，不佔位置）。
// 召集頁的卡片會先畫好、晚一點才放進頁面，所以由召集頁在離開時呼叫回傳的停止函式
export function bindPushCard(el, { onlyOff = false } = {}) {
  const box = el.querySelector('[data-push-card]');
  if (!box) return () => {};
  const draw = (error = '') => {
    const now = pushState();
    box.hidden = onlyOff && now === 'on' && !error;
    box.innerHTML = `<h2>手機通知</h2><div role="status">${BODY[now]()}</div>${error ? `<p class="banner err" role="alert">${esc(error)}</p>` : ''}`;
  };
  const NAMES = ['push-changed', 'focus']; // focus：從手機設定改完權限回來
  let off = false;
  const stop = () => {
    off = true;
    NAMES.forEach((n) => window.removeEventListener(n, follow));
  };
  // 設定頁換頁後這張卡片已經不在，就不用再跟著改
  function follow() {
    if (!onlyOff && !box.isConnected) stop();
    else if (!box.dataset.busy) draw();
  }
  box.onclick = async (e) => {
    const b = e.target.closest('[data-push]');
    if (!b || box.dataset.busy) return;
    const on = b.dataset.push === 'on';
    const work = on ? enablePush() : disablePush(); // 先呼叫再改畫面：中間不能等，iPhone 才會跳出視窗
    box.dataset.busy = '1';
    b.setAttribute('aria-disabled', 'true');
    b.textContent = on ? '開啟中…' : '關閉中…';
    let error = '';
    try {
      await work;
      toast(on ? '已開啟通知' : '已關閉通知');
    } catch (err) {
      error = err.message;
    }
    delete box.dataset.busy;
    if (!box.isConnected) return;
    draw(pushState() === 'blocked' ? '' : error); // 封鎖時畫面本身就在說怎麼打開
    box.querySelector('button, a')?.focus({ preventScroll: true });
  };
  pushReady.then(() => {
    if (off) return;
    NAMES.forEach((n) => window.addEventListener(n, follow));
    draw();
  });
  return stop;
}

// 帶隊官看一筆通知的發送結果。id 是待發通知的編號（call~案件、cancel~案件、change~案件~版本…）。
// 沒有這一筆、或沒有權限時清空。回傳停止的函式，離開頁面時一定要呼叫
export function watchPushJob(box, id) {
  let job = null;
  const draw = () => {
    const v = jobView(job);
    box.innerHTML = v ? `<p class="${v.tone === 'warn' ? 'banner note' : 'small muted'}">${v.tone === 'ok' ? `${icon('check', { size: 16 })} ` : ''}${esc(v.text)}</p>` : '';
  };
  box.setAttribute('role', 'status');
  const timer = setInterval(() => ['pending', 'sending'].includes(job?.status) && draw(), 30000); // 滿 10 分鐘要自己換成提醒
  const stop = onSnapshot(doc(fs, 'pushJobs', id), (snap) => {
    job = snap.exists() ? snap.data() : null;
    draw();
  }, () => {
    job = null;
    draw();
  });
  return () => {
    clearInterval(timer);
    stop();
  };
}

// 管理頁：有效搜救員中誰還沒開啟通知；後端停擺時多一個手動刪除簽名圖檔的按鈕
export async function pushAdmin(box) {
  if (!isAdmin()) return void (box.hidden = true);
  let stale = false;
  const load = async () => {
    try {
      const [backend, members, devices] = await Promise.all([
        getDocFromServer(doc(fs, 'settings', 'backend')),
        VAPID_KEY ? listMembers({ fresh: true }) : [],
        VAPID_KEY ? listSensitive('devices', ['email']) : null, // 不經過 SDK，全隊的手機編號才不會存進手機
      ]);
      if (!box.isConnected) return;
      const at = backend.data()?.lastRunAt;
      stale = backendNote(at ? { lastRunAt: at.toDate ? at.toDate().toISOString() : at } : null)?.level === 'warn';
      const r = devices && notEnabled(members, devices.map((d) => d.data));
      box.hidden = !r && !stale;
      box.innerHTML = `<h2>手機通知</h2>
        ${r ? `<p role="status">有效搜救員 ${r.total} 人，<b>${r.on} 人已開啟</b>，${r.missing.length} 人還沒開啟。</p>
          <p class="muted small" style="margin-top:4px">還沒綁定 Gmail 的人不在這裡，他們也收不到通知。</p>
          ${r.missing.length ? `<details class="fold" style="margin-top:10px"><summary style="min-height:44px"><span><b>還沒開啟的人</b> <span class="chip muted">${r.missing.length}</span></span></summary><div class="fold-body"><ul class="member-list">${r.missing.map((m) => `<li><div style="flex:1;min-width:0"><b>${esc(m.name || m.email.split('@')[0])}</b><br><span class="muted small mono">${esc(m.email)}</span></div></li>`).join('')}</ul></div></details>` : ''}` : ''}
        ${stale ? `<p class="banner note" role="status" style="margin-top:10px">後端沒有在執行，通知不會發出，請用 LINE 通知。已結案案件的簽名圖檔也不會自動刪除，${isInsurer() ? '可以在這裡刪' : '要由兼任保險承辦人的管理員來刪'}。</p>
          ${isInsurer() ? '<div class="btn-row" style="margin-top:10px"><button type="button" class="btn danger" data-act="purge">刪除已結案的簽名圖檔</button></div>' : ''}` : ''}
        <div class="btn-row" style="margin-top:10px"><button type="button" class="btn small" data-act="reload">重新整理</button></div>`;
    } catch {
      box.hidden = false;
      if (box.isConnected) box.innerHTML = '<h2>手機通知</h2><p class="muted">讀不到通知的開啟狀況，請確認網路。</p><div class="btn-row" style="margin-top:10px"><button type="button" class="btn small" data-act="reload">再試一次</button></div>';
    }
  };
  box.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    if (b.dataset.act === 'purge' && !(await confirmBox('刪除後找不回來，重新開案也沒有。請先確認這些案件的保險都辦好了。同意的紀錄會留著。', { ok: '刪除圖檔' }))) return;
    b.disabled = true;
    if (b.dataset.act === 'purge') {
      b.textContent = '刪除中…';
      await purgeSignatures().then((n) => toast(n ? `已刪除 ${n} 個簽名圖檔` : '沒有要刪除的圖檔'), (err) => toast(`沒有全部刪完：${err.message}`, 5000));
    }
    await load();
  };
  await load();
}
