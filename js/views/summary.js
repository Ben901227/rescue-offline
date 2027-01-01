import { esc, has, nl2br, linkify } from '../ui.js';
import { icon } from '../icons.js';
import { caseStatus, foundDistance, foundDays, searchDay, hasDebrief, debriefForEdit, signalPoints } from '../lib/caseSchema.js';
import { wgs84ToTwd97 } from '../lib/twd97.js';
import { KEY_POINTS } from '../lib/mapLabels.js';
import { watchPhotos, PARTIAL_TEXT, thumbsHtml, bindThumbs, releaseUrls, photoImg, upgradeImg, swapHtml, sensLabel, pickAndUpload } from '../photos.js';
import { state as cloud, caps } from '../cloud.js';
import { hasHistory, historyHref } from './history.js';
import { showAccess, accessHref, readOnlyBanner } from './caseaccess.js';
import { showCallout, calloutHref } from './callout.js';
import { showAttendance, attendanceHref } from './attendance.js';
import { isLoaded } from '../lib/liveCase.js';
import { todayTW } from '../lib/roster.js';
import { drawUnsent } from '../saveStatus.js';
import { createFoldState } from '../lib/foldState.js';

const telLink = (phone) => `<a class="btn small primary" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">撥打</a>`;

function row(label, value) {
  return has(value) ? `<dt>${esc(label)}</dt><dd>${nl2br(value)}</dd>` : '';
}

// 可摺疊的區塊；開合狀態記在這支手機（localStorage），下次打開維持
const foldState = createFoldState();
let folds = {};

// 每個區塊對應到編輯頁要打開的分區
const EDIT_SEC = {
  status: 'basic',
  found: 'found',
  report: 'report',
  subject: 'subject,clothing',
  ipp: 'ipp',
  contacts: 'ipp,reporter,area',
  itinerary: 'itinerary',
  searchlog: 'log',
  timeline: 'itinerary,log',
  area: 'area',
  debrief: 'debrief',
  photos: 'photos',
};
let currentId = '';
let can = {}; // 自己對這個案件能做什麼（js/lib/caseAccess.js）

function fold(key, title, body, { cls = '', style = '', extra = '' } = {}) {
  const open = folds[key] !== false;
  const edit = EDIT_SEC[key] && (can.edit || (key === 'debrief' && can.debrief)) ? `<a class="btn small fold-edit" href="#/edit?id=${encodeURIComponent(currentId)}&sec=${EDIT_SEC[key]}&from=${key}" aria-label="編輯「${title}」">編輯</a>` : '';
  return `
    <details class="card fold ${cls}" data-fold="${key}" ${style ? `style="${style}"` : ''} ${open ? 'open' : ''}>
      <summary><h2>${title}${extra}</h2>${edit}</summary>
      <div class="fold-body">${body}</div>
    </details>`;
}

function statusCard(c) {
  const s = caseStatus(c);
  const found = s === '已尋獲';
  const day = searchDay(c.meta.reportDate, todayTW());
  const took = foundDays(c);
  return fold(
    'status',
    '案件狀態',
    `
      <div class="big-status">
        <span class="state ${found ? 'found' : 'active'}">${esc(s)}</span>
        ${took ? `<span class="chip">${took}</span>` : !found && day ? `<span class="chip">搜索第 ${day} 天</span>` : ''}
      </div>
      <dl class="kv" style="margin-top:8px">
        ${row('案件', c.meta.title || c.meta.name)}
        ${row('失蹤日期', c.meta.missingDate)}
        ${row('通報日期', c.meta.reportDate)}
        ${row('地點', c.meta.location)}
        ${row('前進指揮所', c.meta.commandPost)}
        ${row('每日會議', c.meta.dailyMeeting)}
        ${row('資料更新', c.meta.updated)}
      </dl>
      ${has(c.meta.assembly) ? `<h3 style="margin-top:10px">集合與出發</h3><ul style="margin:4px 0 0;padding-left:18px">${c.meta.assembly.map((a) => `<li>${linkify(a)}</li>`).join('')}</ul>` : ''}`,
    { cls: found ? '' : 'accent' }
  );
}

function foundCard(c) {
  const f = c.found;
  if (!f) return '';
  const t = f.lat != null ? wgs84ToTwd97(f.lat, f.lng) : null;
  const dist = foundDistance(c);
  return fold(
    'found',
    '發現失聯者',
    `
      <dl class="kv">
        ${f.lat != null ? `<dt>座標</dt><dd class="mono">${f.lat}, ${f.lng}<br>TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}</dd>` : ''}
        ${dist ? `<dt>距 IPP</dt><dd>${nl2br(dist.text)}${dist.auto ? ' <span class="muted small">（依座標自動計算）</span>' : ''}</dd>` : ''}
        ${row('狀況', f.condition)}
        ${row('經過', f.narrative)}
        ${row('紀錄', f.by)}
      </dl>
      ${f.lat != null ? `<div class="btn-row" style="margin-top:10px"><a class="btn small" href="#/map?focus=發現點">在地圖上看</a></div>` : ''}`,
    { style: 'border-color:var(--ok)', extra: f.time ? ` <span class="chip ok">${esc(f.time)}</span>` : '' }
  );
}

function subjectCard(c) {
  const s = c.subject;
  const head = [s.name, s.nickname && `（${s.nickname}）`].filter(Boolean).join('');
  const basics = [s.gender, s.age && `${s.age} 歲`, s.height && `${s.height} cm`, s.weight && `${s.weight} kg`].filter(Boolean).join('・');
  return fold(
    'subject',
    '失聯者',
    `
      <div id="subjectPhotos"></div>
      <p style="font-size:1.25rem;font-weight:700">${esc(head || '（未填）')}</p>
      ${basics ? `<p class="muted">${esc(basics)}</p>` : ''}
      ${has(c.clothing) ? `<h3 style="margin-top:10px">當天穿著</h3><div class="looks" style="margin-top:6px">${c.clothing.map((x) => `<span><b>${esc(x.item)}</b>${esc(x.desc)}</span>`).join('')}</div>` : ''}
      ${has(c.gear) ? `<h3 style="margin-top:10px">裝備</h3><div class="looks" style="margin-top:6px">${c.gear.map((x) => `<span><b>${esc(x.item)}</b>${esc(x.desc)}</span>`).join('')}</div>` : ''}
      <dl class="kv" style="margin-top:10px">
        ${row('髮型', s.hair)}
        ${row('疾病史', s.medical)}
        ${row('讀圖能力', s.mapReading)}
        ${row('行路風格', (s.styles || []).join('、'))}
        ${row('登山經歷', s.experience)}
        ${row('手機系統', s.phoneOS)}
        ${s.phone ? `<dt>手機</dt><dd class="mono">${esc(s.phone)}</dd>` : ''}
        ${(s.social || []).map((x) => `<dt>${esc(x.type)}</dt><dd>${/^https?:/.test(x.value) ? `<a href="${esc(x.value)}" target="_blank" rel="noopener">${esc(x.value.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : esc(x.value)}</dd>`).join('')}
      </dl>
      ${has(s.notes) ? `<h3 style="margin:12px 0 6px">質性分析</h3>${s.notes.map((n) => `<div class="quote">${nl2br(n.text)}<cite>— ${esc(n.source)}</cite></div>`).join('')}` : ''}`
  );
}

function ippCard(c) {
  const i = c.ipp;
  // IPP 座標可能填在 ipp 欄位，也可能是地圖標記裡類型為 IPP 的那一個
  const marker = c.area.markers.find((m) => m.type === 'ipp');
  const lat = i.lat ?? marker?.lat;
  const lng = i.lng ?? marker?.lng;
  const hasCoord = lat != null && lng != null;
  // PLS、LKP：座標、依據、定義，各自可以在地圖上看
  const pt = (k) => {
    const p = i[k];
    const ok = p?.lat != null && p?.lng != null;
    if (!ok && !has(p?.note)) return '';
    const tt = ok ? wgs84ToTwd97(p.lat, p.lng) : null;
    const d = KEY_POINTS[k];
    return `<dt>${d.short} ${d.name}</dt><dd>${ok ? `<span class="mono">${p.lat}, ${p.lng}<br>TWD97 ${Math.round(tt.x)}, ${Math.round(tt.y)}</span>` : ''}${has(p?.note) ? `${ok ? '<br>' : ''}${nl2br(p.note)}` : ''}
      <br><span class="muted small">${esc(d.desc)}</span>${ok ? `<br><a class="btn small" style="margin-top:4px" href="#/map?focus=${k.toUpperCase()}">${icon('map', { size: 18 })}在地圖上看</a>` : ''}</dd>`;
  };
  const extra = pt('pls') + pt('lkp');
  if (!has(i.lastSeen) && !has(i.likelyArea) && !hasCoord && !extra) return '';
  const t = hasCoord ? wgs84ToTwd97(lat, lng) : null;
  // 有對應的地圖標記就直接聚焦它，否則用座標標一個點
  const mapHref = marker ? `#/map?focus=${encodeURIComponent(marker.name)}` : `#/map?lat=${lat}&lng=${lng}`;
  return fold(
    'ipp',
    'IPP、PLS、LKP 與最後目擊',
    `
      <dl class="kv">
        ${row('最後目擊', i.lastSeen)}
        ${row('最可能地點', i.likelyArea)}
        ${row('最後交談', i.lastContact)}
        ${hasCoord ? `<dt>IPP 初始搜索計畫點</dt><dd><span class="mono">${lat}, ${lng}<br>TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}</span><br><span class="muted small">${esc(KEY_POINTS.ipp.desc)}</span></dd>` : ''}
        ${extra}
      </dl>
      ${hasCoord ? `<div class="btn-row" style="margin-top:10px"><a class="btn small" href="${mapHref}">${icon('map', { size: 18 })}在地圖上看</a></div>` : `<p class="muted small" style="margin-top:8px">還沒有 IPP 座標${can.edit ? '，按右上角「編輯」可以在地圖上選' : ''}。</p>`}`
  );
}

function contactsCard(c) {
  const people = [
    ...(c.ipp.contacts || []),
    c.reporter?.phone ? { name: `${c.reporter.name || '通報人'}（${c.reporter.relation || ''}）`, phone: c.reporter.phone } : null,
    ...(c.area.localContacts || []),
  ].filter((p) => p && p.phone);
  if (!people.length) return '';
  return fold(
    'contacts',
    '聯絡窗口',
    people.map((p) => `<div class="tel"><div><b>${esc(p.name)}</b>${p.note ? `<br><span class="muted small">${linkify(p.note)}</span>` : ''}<br><span class="mono">${esc(p.phone)}</span></div>${telLink(p.phone)}</div>`).join('')
  );
}

function timelineCard(c) {
  const items = [
    ...c.itinerary.map((d) => ({ cls: 'plan', when: `${d.day} ${d.date}`, tag: '原定行程', body: `<p>${nl2br(d.plan)}</p>` })),
    ...c.log.map((l) => ({
      cls: 'search',
      when: l.date,
      tag: '搜救紀錄',
      body: `${l.personnel ? `<p class="muted small">出勤：${esc(l.personnel)}</p>` : ''}<ul>${(l.entries || []).map((e) => `<li>${linkify(e)}</li>`).join('')}</ul>${l.meeting ? `<p class="small" style="margin-top:4px"><b>晚會：</b>${nl2br(l.meeting)}</p>` : ''}`,
    })),
  ];
  if (c.found?.time) items.push({ cls: 'found', when: c.found.time, tag: '尋獲', body: `<p>${nl2br(c.found.narrative || '')}</p>` });
  if (!items.length) return '';
  return fold(
    'timeline',
    '時間軸',
    `
      <ul class="timeline">
        ${items.map((it) => `<li class="${it.cls}"><div class="when">${esc(it.when)} <span class="chip ${it.cls === 'plan' ? 'muted' : it.cls === 'found' ? 'ok' : ''}">${it.tag}</span></div>${it.body}</li>`).join('')}
      </ul>
      ${c.retreatPlan ? `<details style="margin-top:10px"><summary>撤退計畫及隊伍其他資訊</summary><p>${nl2br(c.retreatPlan)}</p></details>` : ''}`
  );
}

// 失蹤者原定行程（單獨一區）
function itineraryCard(c) {
  if (!has(c.itinerary) && !c.retreatPlan) return '';
  return fold(
    'itinerary',
    '失蹤者行程',
    `
      <ol class="day-list">
        ${c.itinerary.map((d) => `<li><div class="when">${esc(d.day)} <span class="muted">${esc(d.date)}</span></div><p>${nl2br(d.plan)}</p></li>`).join('')}
      </ol>
      ${c.retreatPlan ? `<h3 style="margin-top:10px">撤退計畫及隊伍其他資訊</h3><p>${nl2br(c.retreatPlan)}</p>` : ''}`,
    { extra: has(c.itinerary) ? ` <span class="chip muted">${c.itinerary.length} 天</span>` : '' }
  );
}

// 每日搜救紀錄（單獨一區）
function searchLogCard(c) {
  if (!has(c.log)) return '';
  return fold(
    'searchlog',
    '搜救紀錄',
    `
      <ol class="day-list">
        ${c.log
          .map(
            (l) => `<li><div class="when">${esc(l.date)}</div>
              ${l.personnel ? `<p class="muted small">出勤：${esc(l.personnel)}</p>` : ''}
              ${has(l.entries) ? `<ul>${l.entries.map((e) => `<li>${linkify(e)}</li>`).join('')}</ul>` : ''}
              ${l.meeting ? `<p class="small" style="margin-top:4px"><b>晚會：</b>${nl2br(l.meeting)}</p>` : ''}</li>`
          )
          .join('')}
      </ol>`,
    { extra: ` <span class="chip">${c.log.length} 天</span>` }
  );
}

function areaCard(c) {
  const a = c.area;
  const pts = signalPoints(c);
  if (!has(a.signal) && !has(a.weather) && !pts.length) return '';
  return fold(
    'area',
    '案件所在地',
    `
      <dl class="kv">
        ${row('通訊', a.signal)}
        ${row('天氣', a.weather)}
      </dl>
      ${pts.length
        ? `<h3 style="margin-top:10px">可通訊／訊號點</h3><ul class="sig-list">${pts
            .map((p) => {
              const ok = p.hasCoord;
              const t = ok ? wgs84ToTwd97(p.lat, p.lng) : null;
              return `<li><b>${esc(p.name || '（未填地點）')}</b>${has(p.via) ? `<br><span class="muted">${esc(p.via)}</span>` : ''}
                ${has(p.note) ? `<br><span class="small">${nl2br(p.note)}</span>` : ''}
                ${ok ? `<br><span class="mono small">${p.lat}, ${p.lng}・TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}</span>　<a href="#/map?sig=${p.key}">在地圖上看</a>` : ''}</li>`;
            })
            .join('')}</ul>`
        : ''}`
  );
}

// 行後檢討：有填才顯示。舊資料可能是一段純文字，照原樣顯示
function debriefCard(c) {
  if (!hasDebrief(c.debrief)) return '';
  if (typeof c.debrief === 'string') return fold('debrief', '行後檢討', `<p>${nl2br(c.debrief)}</p>`);
  const d = debriefForEdit(c.debrief);
  const lessons = d.lessons.filter((x) => has(x) && String(x).trim());
  return fold(
    'debrief',
    '行後檢討',
    `
      <dl class="kv">
        ${row('原因', d.cause)}
      </dl>
      ${lessons.length ? `<h3 style="margin-top:10px">經驗與建議</h3><ul style="margin:4px 0 0;padding-left:18px">${lessons.map((x) => `<li>${linkify(x)}</li>`).join('')}</ul>` : ''}
      <dl class="kv" style="margin-top:10px">
        ${row('資料來源', d.source)}
        ${row('連結', d.url)}
        ${row('新聞', d.news)}
      </dl>`
  );
}

// 當前任務：最後一個日期的分組（任務頁預設展開的那天），點進任務頁看全部
function taskCard(c) {
  const noRoutesYet = !c.routes.length && !isLoaded(c, 'routes');
  if (!c.teams.length && !c.routes.length && !noRoutesYet) return '';
  const last = c.teams.at(-1)?.date || '';
  const teams = c.teams.filter((t) => (t.date || '') === last);
  return `<a class="card task-summary" href="#/tasks">
      <h2>當前任務${last ? `　<span class="muted small">${esc(last)}</span>` : ''}<span style="margin-left:auto">${icon('tasks')}</span></h2>
      ${teams.map((t) => `<div class="team"><b>${esc(t.name)}</b>${t.channel ? ` <span class="chip muted">${esc(t.channel)}</span>` : ''}${t.members ? `<div class="who">${esc(t.members)}</div>` : ''}${t.area ? `<div class="small">負責：${esc(t.area)}</div>` : ''}</div>`).join('')}
      <p class="muted small" style="margin-top:6px">${c.routes.length ? `搜救路線 ${c.routes.length} 條・` : noRoutesYet ? '搜救路線還沒下載・' : ''}點此看任務頁</p>
    </a>`;
}

export function render(el, app) {
  const c = app.current;
  if (!c) return;
  currentId = c.id;
  can = caps(c);
  folds = foldState.load(); // 每次畫都重讀，拿到另一個分頁改過的狀態
  el.innerHTML = `
    <div class="stack">
      ${c.meta.notice ? `<div class="banner" role="note">${icon('alert')}<span>${esc(c.meta.notice)}</span></div>` : ''}
      ${readOnlyBanner(c)}
      <div class="banner plain unsent" id="unsent" role="note" hidden></div>
      ${statusCard(c)}
      ${taskCard(c)}
      ${foundCard(c)}
      ${c.report ? fold('report', '通報事由', `<p>${nl2br(c.report)}</p>`) : ''}
      ${subjectCard(c)}
      ${ippCard(c)}
      ${contactsCard(c)}
      ${itineraryCard(c)}
      ${searchLogCard(c)}
      ${timelineCard(c)}
      ${areaCard(c)}
      ${debriefCard(c)}
      ${cloud.user ? fold('photos', '現場照片', '<div id="scenePhotos"><p class="muted small">讀取中…</p></div>') : ''}
      <div class="btn-row">${can.edit ? `<a class="btn" href="#/edit?id=${encodeURIComponent(c.id)}">編輯案件資料</a><a class="btn" href="#/case">案件設定</a>` : can.debrief ? `<a class="btn" href="#/edit?id=${encodeURIComponent(c.id)}&sec=debrief">補寫行後檢討</a>` : ''}${!can.edit && can.read && hasHistory(c) ? `<a class="btn" href="${historyHref(c)}">修改歷史</a>` : ''}${showCallout(c) ? `<a class="btn" href="${calloutHref(c.id)}">召集</a>` : ''}${showAccess(c) ? `<a class="btn" href="${accessHref(c)}">參與的人</a>` : ''}${!can.edit && showAttendance(c) ? `<a class="btn" href="${attendanceHref(c.id)}">出勤</a>` : ''}</div>
      <p class="muted small" style="text-align:center">資料來源：${esc(c.meta.source || '')}　更新：${esc(c.meta.updated || '')}</p>
    </div>`;

  const wrap = el.firstElementChild;
  drawUnsent(wrap.querySelector('#unsent'), c, app);
  // 從某一區的「編輯」存檔回來時，捲回那一區（照片載入後版面會變，再對一次）
  const at = new URLSearchParams(location.hash.split('?')[1] || '').get('at');
  const backTo = () => {
    const d = at && wrap.querySelector(`details[data-fold="${CSS.escape(at)}"]`);
    if (!d) return;
    d.open = true;
    d.scrollIntoView({ block: 'start' });
  };
  if (at) {
    history.replaceState(null, '', '#/summary');
    requestAnimationFrame(backTo);
  }
  let moved = false;
  if (at) addEventListener('touchstart', () => (moved = true), { once: true, passive: true });
  let first = true;
  stopPhotos?.();
  stopPhotos = watchPhotos(c.id, (list, partial) => {
    drawPhotos(wrap, c, list, partial);
    if (first && at && !moved) backTo();
    first = false;
  });
  // 全部展開／收合
  wrap.insertAdjacentHTML(
    'afterbegin',
    `<div class="fold-tools"><button type="button" class="btn small" data-fold-all="open">全部展開</button><button type="button" class="btn small" data-fold-all="close">全部收合</button></div>`
  );
  wrap.addEventListener(
    'toggle',
    (e) => {
      const key = e.target.dataset?.fold;
      // 畫面剛畫好時，展開的區塊也會觸發 toggle；狀態沒變就不存，免得蓋掉另一個分頁的設定
      if (!key || (folds[key] !== false) === e.target.open) return;
      folds[key] = e.target.open;
      foldState.set(key, e.target.open);
    },
    true
  );
  wrap.querySelectorAll('[data-fold-all]').forEach((b) => {
    b.onclick = () => {
      const open = b.dataset.foldAll === 'open';
      wrap.querySelectorAll('details.fold').forEach((d) => (d.open = open));
    };
  });
}

// 照片：失聯者照片放在「失聯者」區塊最上面；現場照片另成一區（離線時用手機上的快取）
// 頁面開著時，別人新增、刪除或改標記也會呼叫這裡，只換有變的那一塊
let stopPhotos = null;
function drawPhotos(wrap, c, list, partial) {
  const subject = list.filter((p) => p.kind === 'subject');
  const scene = list.filter((p) => p.kind !== 'subject' && p.kind !== 'route');
  const sp = wrap.querySelector('#subjectPhotos');
  if (sp) {
    const [main, ...more] = subject;
    const html = main
      ? `<div class="portrait-row">
          <button type="button" class="portrait" data-photo="${esc(main.id)}" aria-label="放大失蹤者照片${sensLabel(main)}">${photoImg(main, { which: 'image', alt: main.caption || '失蹤者照片' })}</button>
          ${more.length ? `<div class="portrait-more">${thumbsHtml(more)}</div>` : ''}
        </div>
        ${can.edit ? `<button type="button" class="btn small" id="addSubjectPhoto">${icon('camera', { size: 18 })}再加一張</button>` : ''}`
      : `<div class="portrait-empty">${icon('camera', { size: 28 })}<span>${partial ? PARTIAL_TEXT : '還沒有失蹤者照片'}</span>
          ${can.edit ? '<button type="button" class="btn small primary" id="addSubjectPhoto">上傳失蹤者照片</button>' : ''}</div>`;
    bindThumbs(sp, subject);
    if (swapHtml(sp, html)) {
      if (main) upgradeImg(sp.querySelector('.portrait img'), main);
      sp.querySelector('#addSubjectPhoto')?.addEventListener('click', () => pickAndUpload(c.id, 'subject'));
    }
  }
  const sc = wrap.querySelector('#scenePhotos');
  if (sc) {
    swapHtml(sc, scene.length
      ? thumbsHtml(scene) +
        `<ul class="photo-notes">${scene
          .filter((p) => p.caption || p.lat != null || p.sensitive)
          .map((p) => `<li>${p.sensitive ? '<span class="chip warn">敏感</span> ' : ''}${esc(p.caption || '（無說明）')}${p.lat != null ? `　<a href="#/map?lat=${p.lat}&lng=${p.lng}">在地圖上看</a>` : ''}</li>`)
          .join('')}</ul>`
      : `<p class="muted small">${partial ? PARTIAL_TEXT : `還沒有現場照片。${can.edit ? '在地圖上按住某個位置，可以拍照並標在那裡。' : ''}`}</p>`);
    bindThumbs(sc, scene);
  }
}

export function destroy() {
  stopPhotos?.();
  stopPhotos = null;
  releaseUrls();
}
