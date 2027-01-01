import { esc, copyText, shareText, toast, downloadFile, fmtTime, ask, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { wgs84ToTwd97, toDMS, parseCoordinate, distance, nearTaiwan } from '../lib/twd97.js';
import { toGpx } from '../lib/gpx.js';
import { subscribe, requestCompass, retry } from '../geo.js';
import { localPoints, caseMarkers, addPoint, deletePoint, bearing, compass, fmtDist, TYPE_LABEL } from '../markers.js';

import { db } from '../db.js';
import { state, onChange, email } from '../cloud.js';
import { mayShare, listenMarks } from '../marks.js';
import { confirmShare } from './markForm.js';
import { distanceWait } from '../lib/statusWords.js';

let unsub = null;
let stopMarks, stopCloud;

// 還沒選案件就按「打點」：先記住那一刻的位置，選好案件後回到這頁，讓使用者看過座標、時間和案件再存。
// 存在 sessionStorage：登入會整頁跳到 Google 再回來，位置要還在；關掉 App 就沒了
const WAIT_KEY = 'waitingMark';
let waiting = null;
try {
  const p = JSON.parse(sessionStorage.getItem(WAIT_KEY) || 'null');
  if ([p?.lat, p?.lng, p?.acc, p?.time].every(Number.isFinite)) waiting = p;
} catch {
  /* 讀不到就當作沒有 */
}
function setWaiting(p) {
  waiting = p;
  if (!p) {
    const box = document.getElementById('waitMark');
    if (box) {
      box.hidden = true;
      box.replaceChildren();
    }
  }
  try {
    if (p) sessionStorage.setItem(WAIT_KEY, JSON.stringify(p));
    else sessionStorage.removeItem(WAIT_KEY);
  } catch {
    /* 存不了就只留在記憶體 */
  }
}
export const waitingMark = () => waiting;
// 記住的位置跟著帳號：沒登入時記的，登入後還在；換成別的帳號或按了登出就清掉
export function claimWaiting() {
  const who = email();
  if (!waiting || !who || waiting.by === who) return;
  setWaiting(waiting.by ? null : { ...waiting, by: who });
}
window.addEventListener('cloud-signout', () => setWaiting(null));
const twdText = (p) => {
  const t = wgs84ToTwd97(p.lat, p.lng);
  return `${Math.round(t.x)}, ${Math.round(t.y)}`;
};
const waitingText = (p) => `<p class="mono">TWD97 ${twdText(p)}</p><p class="small">${fmtTime(new Date(p.time))}・精度 ±${Math.round(p.acc)} m</p>`;

// 案件目錄最上面：說明正在幫哪個位置選案件，也可以取消
export function drawWaitingMark(box) {
  box.hidden = !waiting;
  box.className = 'card accent';
  if (!waiting) return box.replaceChildren();
  box.innerHTML = `<h2>選一個案件來存這個位置</h2>${waitingText(waiting)}<div class="btn-row" style="margin-top:10px"><button type="button" class="btn small" data-drop>不存了</button></div>`;
  box.querySelector('[data-drop]').onclick = () => {
    setWaiting(null);
    drawWaitingMark(box);
  };
}

function reportText(c, pos) {
  const t = wgs84ToTwd97(pos.lat, pos.lng);
  const parts = [
    `[${c?.meta.name || '搜救'}] ${fmtTime(new Date(pos.time))}`,
    `TWD97 ${Math.round(t.x)},${Math.round(t.y)}`,
    `WGS84 ${pos.lat.toFixed(6)},${pos.lng.toFixed(6)}`,
    `±${Math.round(pos.acc)}m${pos.alt != null ? ` 高度${Math.round(pos.alt)}m` : ''}`,
  ];
  return parts.join(' ');
}

export async function render(el, app) {
  const c = app.current;
  el.innerHTML = `
    <div class="stack">
      <section class="card accent" id="posCard">
        <p class="muted" id="posWait">正在取得定位…（第一次需允許定位權限；山區請到開闊處）</p>
        <div id="posBody" class="hidden">
          <div class="coord-label">TWD97 二度分帶（X, Y）</div>
          <div class="coord-big mono" id="twd"></div>
          <div class="coord-label">WGS84 十進位</div>
          <div class="coord-big mono" id="wgs" style="font-size:1.3rem"></div>
          <div class="coord-label">度分秒</div>
          <div class="mono" id="dms"></div>
          <div class="meta-row"><span id="acc"></span><span id="alt"></span><span id="age"></span></div>
        </div>
      </section>
      <div class="btn-row">
        <button class="btn primary" id="copyBtn" disabled>複製回報</button>
        <button class="btn" id="shareBtn" disabled>分享</button>
        <button class="btn" id="markBtn" disabled>打點</button>
      </div>
      ${c ? '' : '<p class="small">按「打點」先記住位置，再<a href="#/list">選擇案件</a>存檔。</p>'}
      <section class="card accent" id="waitMark" hidden></section>
      <section class="card">
        <h2>到各標記的距離 <button class="btn small" id="compassBtn" style="margin-left:auto">開啟羅盤</button></h2>
        <ul class="dist-list" id="distList"><li class="muted" role="status">等待定位…</li></ul>
      </section>
      <section class="card">
        <h2>座標換算</h2>
        <input type="text" id="convIn" placeholder="貼上 25.0308, 121.5355 或 303657 2769789">
        <div id="convOut" class="mono small" style="margin-top:8px"></div>
      </section>
      <section class="card">
        <h2>我的打點紀錄 <span class="muted small" id="ptCount"></span></h2>
        <ul class="dist-list" id="ptList"></ul>
        <div class="btn-row" style="margin-top:8px"><button class="btn small" id="exportBtn">匯出 GPX</button></div>
      </section>
    </div>`;

  let pos = null;
  let heading = null;
  let geo = {};
  let retried = false;
  let shared = [];
  let markers = c ? await caseMarkers(c, shared) : [];
  const $ = (id) => el.querySelector(`#${id}`);

  const renderDist = () => {
    const targets = markers.filter((m) => m.lat != null && m.type !== 'gps');
    const wait = distanceWait({ hasPos: !!pos, denied: geo.denied, error: geo.error, hasCase: !!c });
    if (wait) {
      const li = $('distList').querySelector('[role=status]');
      if (li?.textContent !== wait) $('distList').innerHTML = `<li class="muted" role="status">${esc(wait)}</li>`;
      return;
    }
    if (!targets.length) {
      $('distList').innerHTML = '<li class="muted">此案件尚無有座標的標記</li>';
      return;
    }
    $('distList').innerHTML = targets
      .map((m) => ({ m, d: distance(pos.lat, pos.lng, m.lat, m.lng), b: bearing(pos.lat, pos.lng, m.lat, m.lng) }))
      .sort((a, b) => a.d - b.d)
      .map(({ m, d, b }) => {
        const rot = heading != null ? b - heading : b;
        return `<li><span>${esc(m.name)}<br><span class="muted small">${esc(TYPE_LABEL[m.type] || '')}</span></span>
          <span style="text-align:right"><b>${fmtDist(d)}</b><br><span class="muted small"><span class="arrow" style="transform:rotate(${rot}deg)">${icon('nav', { size: 14 })}</span> ${compass(b)} ${Math.round(b)}°</span></span></li>`;
      })
      .join('');
  };

  let pointsVersion = 0;
  const renderPoints = async () => {
    const version = ++pointsVersion;
    const pts = c ? await localPoints(c) : [];
    if (version !== pointsVersion || !$('ptList')) return;
    $('ptCount').textContent = pts.length ? `${pts.length} 點` : '';
    $('ptList').innerHTML = pts.length
      ? pts
          .map((p) => {
            const t = wgs84ToTwd97(p.lat, p.lng);
            return `<li><span>${esc(p.name)}${p.exportOnly ? '（GPX 原始紀錄）' : ''}<br><span class="muted small mono">${Math.round(t.x)}, ${Math.round(t.y)}</span></span>
              ${!p.exportOnly && mayShare(c) ? `<button class="btn small" data-share="${p.id}">分享給全隊</button>` : ''}
              <button class="btn small danger" data-del="${p.id}">${p.exportOnly ? '刪紀錄' : '刪除'}</button></li>`;
          })
          .join('')
      : '<li class="muted">尚無打點。按「打點」記錄目前位置，或在地圖上長按新增。</li>';
  };
  function refreshMarks() {
    renderPoints();
    if (!c || c._sync?.source !== 'cloud' || !state.user || stopMarks) return;
    stopMarks = listenMarks(c.id, async (list) => {
      shared = list;
      markers = await caseMarkers(c, shared);
      if (shared === list && $('ptList')) renderDist();
    });
  }
  refreshMarks();
  stopCloud = onChange(refreshMarks);

  const drawWait = () => {
    const box = $('waitMark');
    box.hidden = !waiting;
    if (!waiting) return box.replaceChildren();
    box.innerHTML = `<h2>剛才的位置還沒存</h2>${waitingText(waiting)}
      <div class="btn-row" style="margin-top:10px">${c ? `<button type="button" class="btn primary" data-keep>存到「${esc(c.meta.name)}」</button>` : '<a class="btn primary" href="#/list">選擇案件</a>'}<button type="button" class="btn" data-drop>不存了</button></div>`;
    box.querySelector('[data-drop]').onclick = () => {
      setWaiting(null);
      drawWait();
    };
    box.querySelector('[data-keep]')?.addEventListener('click', async () => {
      if (!waiting || (waiting.by && waiting.by !== email()) || !(await saveMark(waiting, true))) return;
      setWaiting(null);
      drawWait();
    });
  };
  drawWait();

  unsub = subscribe(({ pos: p, error, denied, heading: h }) => {
    heading = h;
    geo = { error, denied };
    if (!p) {
      pos = null;
      $('posWait').classList.remove('hidden');
      $('posBody').classList.add('hidden');
      ['copyBtn', 'shareBtn', 'markBtn'].forEach((id) => ($(id).disabled = true));
      // 羅盤轉動也會通知，內容沒變就不重寫，免得按鈕按到一半被換掉
      const now = error || '';
      if ($('posWait').dataset.shown !== now || retried) {
        $('posWait').dataset.shown = now;
        $('posWait').innerHTML = error ? `${esc(error)}<br><button type="button" class="btn small" id="geoRetry" style="margin-top:8px">重新定位</button>` : '等待定位…';
        if (error)
          $('geoRetry').onclick = () => {
            retried = true;
            retry();
          };
      }
      if (denied && retried) toast('還是沒有定位權限，請先到手機或瀏覽器的設定開啟', 5000);
      if (error) retried = false;
      renderDist();
      return;
    }
    pos = p;
    const t = wgs84ToTwd97(p.lat, p.lng);
    $('posWait').classList.add('hidden');
    $('posBody').classList.remove('hidden');
    $('twd').textContent = `${Math.round(t.x)}, ${Math.round(t.y)}`;
    $('wgs').textContent = `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;
    $('dms').textContent = `${toDMS(p.lat, true)} ${toDMS(p.lng, false)}`;
    $('acc').textContent = `精度 ±${Math.round(p.acc)} m`;
    $('alt').textContent = p.alt != null ? `高度 ${Math.round(p.alt)} m` : '高度 —';
    $('age').textContent = fmtTime(new Date(p.time));
    ['copyBtn', 'shareBtn', 'markBtn'].forEach((id) => ($(id).disabled = false));
    renderDist();
  });

  $('copyBtn').onclick = () => pos && copyText(reportText(c, pos));
  $('shareBtn').onclick = () => pos && shareText(reportText(c, pos));
  $('markBtn').onclick = async () => {
    if (!pos) return toast('尚未定位');
    if (c) return saveMark(pos);
    setWaiting({ ...pos, by: email() });
    location.hash = '#/list';
  };
  // 回傳有沒有存
  async function saveMark(p, pending = false) {
    const owner = email();
    const auto = `打點 ${fmtTime(new Date(p.time))}`;
    const name = await ask('打點名稱', { value: auto, ok: '儲存' });
    if (name == null) return false;
    // 停在這一頁時案件可能已經從手機移除：存進去也看不到，留著位置請他重選
    const current = await db.get('cases', c.id);
    if (owner !== email() || (pending && p !== waiting)) return false;
    if (!current || (current._sync?.root || 'cases') !== (c._sync?.root || 'cases')) {
      toast('這個案件已不在這支手機，請重新選擇案件', 5000);
      return false;
    }
    await addPoint({ caseId: c.id, root: c._sync?.root || 'cases', type: 'gps', name: name || auto, lat: p.lat, lng: p.lng, ele: p.alt, acc: p.acc, time: new Date(p.time).toISOString() });
    markers = await caseMarkers(c, shared);
    renderPoints();
    renderDist();
    toast(`已存到「${c.meta.name}」，只在這支手機`);
    return true;
  }
  $('ptList').onclick = async (e) => {
    if (e.target.dataset.share) {
      const point = markers.find((m) => m.source === 'user' && m.id === Number(e.target.dataset.share));
      if (await confirmShare(c, point)) {
        markers = await caseMarkers(c, shared);
        renderPoints();
        renderDist();
      }
      return;
    }
    const id = e.target.dataset.del;
    if (!id) return;
    const record = await db.get('points', Number(id));
    if (!record || !(await confirmBox(record.exportOnly ? '刪除本機 GPX 原始紀錄？不會刪除全隊標記。' : '刪除這個點？'))) return;
    await deletePoint(Number(id));
    markers = await caseMarkers(c, shared);
    renderPoints();
    renderDist();
  };
  $('exportBtn').onclick = async () => {
    const pts = c ? await localPoints(c) : [];
    if (!pts.length) return toast('沒有可匯出的點');
    downloadFile(`${c.id}-points.gpx`, toGpx({ name: `${c.meta.name} 打點`, waypoints: pts }), 'application/gpx+xml');
  };
  $('compassBtn').onclick = async () => {
    const ok = await requestCompass();
    toast(ok ? '羅盤已開啟，箭頭會依手機方向轉動' : '無法使用羅盤');
  };
  $('convIn').oninput = (e) => {
    const r = parseCoordinate(e.target.value);
    if (!r) {
      $('convOut').textContent = e.target.value ? '無法辨識，請輸入「緯度, 經度」、「TWD97 X Y」或度分秒（25°01\'46"N 121°32\'07"E）' : '';
      return;
    }
    const t = wgs84ToTwd97(r.lat, r.lng);
    $('convOut').innerHTML = `判讀為 ${r.source === 'twd97' ? 'TWD97' : r.source === 'dms' ? 'WGS84 度分秒' : 'WGS84'}<br>
      WGS84：${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}<br>
      度分秒：${toDMS(r.lat, true)} ${toDMS(r.lng, false)}<br>
      ${nearTaiwan(r.lat, r.lng) ? `TWD97：${Math.round(t.x)}, ${Math.round(t.y)}` : '<b>這個座標不在台灣附近，請確認有沒有打錯</b>'}
      ${pos ? `<br>距目前位置：${fmtDist(distance(pos.lat, pos.lng, r.lat, r.lng))}，方位 ${compass(bearing(pos.lat, pos.lng, r.lat, r.lng))}` : ''}<br>
      <a class="btn small" style="margin-top:6px" href="#/map?lat=${r.lat}&lng=${r.lng}">在地圖上看</a>`;
  };
}

export function destroy() {
  stopMarks?.();
  stopCloud?.();
  stopMarks = stopCloud = null;
  unsub?.();
  unsub = null;
}
