import { esc, linkify, sheet, closeSheet, toast, copyText, pickFile, downloadFile, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { wgs84ToTwd97, parseCoordinate } from '../lib/twd97.js';
import { toGpx, mergeTracks } from '../lib/gpx.js';
import { routeLength, ROUTE_COLORS, applyRouteChange } from '../lib/route.js';
import { validateCase, caseStatus } from '../lib/caseSchema.js';
import { saveAndUpload, caps, shareTrack, deleteTrack, setTrackColor, resetTrackColor, updateTrackMeta, email, isStaff, state as cloud, onChange as onCloudChange } from '../cloud.js';
import { listenMarks, mayShare, deleteMark } from '../marks.js';
import { canDeleteMark, photosByMark } from '../lib/marks.js';
import { openMarkForm, confirmShare } from './markForm.js';
import { photoPending, thumbsHtml, bindThumbs, editPhotoSheet, watchPhotos, personLabel, photoImg, sensLabel, openLightbox, releaseUrls, pickAndUpload } from '../photos.js';
import { saveBtn, saveNote, audience } from '../saveStatus.js';
import * as log from '../log.js';
import { subscribe } from '../geo.js';
import { pinnedLabel, foundLinks, ringsOf, showRings, RING_PALETTE, ringColor, KEY_POINTS, focusMarker } from '../lib/mapLabels.js';
import { caseMarkers, setMarkerCoords, clearMarkerCoords, deletePoint, TYPE_LABEL, fmtDist } from '../markers.js';
import { BASEMAPS, createBaseLayer, tileUrls, downloadTiles, cachedTileCount, clearTiles } from '../tiles.js';
import { listenHandshakes, addHandshake, setHandshakeAt, deleteHandshake, readTiff, computeViewshed } from '../handshakes.js';
import { normalizeAt, fmtAt, handshakeColor, hexToRgb, UNION_COLOR } from '../lib/handshakeOrder.js';
import { HELD } from '../config.js';
import { createHandshakeLayer } from '../handshakeLayer.js';
import { VIEWSHED_DEFAULTS, isDefaultParams } from '../lib/viewshed.js';
import { MAX_DISTANCE } from '../lib/terrarium.js';
import { TRACK_PALETTE, trackColors, searchTracks, shortDate, cleanTeam, cleanDate, filterTracks, tagOptions, commonTags, NONE } from '../lib/trackTags.js';
import { notLoadedText } from '../lib/liveCase.js';
import { trackSig, groupWaypoints, waypointMode, isNumberName, WPT_DOT_ZOOM, CLUSTER_MAX_ZOOM } from '../lib/trackDraw.js';
import { trackColorMode, canShareTracks, pickTrackFiles, importTrackFiles, importMessage } from '../tracks.js';

// 可以自己挑的航跡顏色（前 6 個是預設輪流用的）
const MAX_TILES = 5000;

let map = null;
let unsub = null;
let hsUnsub = null;
let cloudUnsub = null;
let stopPhotos = null;
let stopMarks = null;
let abort = null;
let onTracks = null;
let onCloudData = null;
let tracksTimer = null;

const pref = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 私密模式 */ } },
};

const pinIcon = (type) => L.divIcon({ className: '', html: `<div class="pin ${type}"></div>`, iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -10] });
// IPP 輔助標示的三個圖層開關，預設開，記在這支手機
const AIDS = [
  ['ippLabels', '重要點座標（IPP、PLS、LKP、發現點）'],
  ['ippLink', '連線與距離（IPP、PLS、LKP → 發現點）'],
  ['ippRings', 'IPP 距離圈（搜索中、暫停才顯示）'],
];
const aidOn = (k) => pref.get(k) !== '0';
const emptyIcon = () => L.divIcon({ className: '', html: '', iconSize: [0, 0] });

const coordText = (lat, lng) => {
  const t = wgs84ToTwd97(lat, lng);
  return `TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}<br>${lat.toFixed(6)}, ${lng.toFixed(6)}`;
};

function hashParams() {
  const q = location.hash.split('?')[1] || '';
  return Object.fromEntries(new URLSearchParams(q));
}

export async function render(el, app) {
  let c = app.current;
  el.className = 'full';
  el.innerHTML = `
    <div class="map-wrap">
      <div id="map"></div>
      <div class="map-hints">
        <div class="map-hint" id="hint">長按地圖可查座標、加標記</div>
        <div class="map-hint warn hidden" id="routeNote" role="status"></div>
      </div>
      <div class="route-bar hidden" id="routeBar" role="toolbar" aria-label="規劃路線">
        <div class="route-info"><b id="routeDist">0 m</b><span class="muted small" id="routeCount">點地圖加入路線點</span></div>
        <button class="btn small" id="routeUndo" aria-label="復原上一點">${icon('undo')}</button>
        <button class="btn small" id="routeCancel">取消</button>
        <button class="btn small primary" id="routeDone">完成</button>
      </div>
      <div class="map-tools">
        <button class="btn" id="coordBtn" title="輸入座標" aria-label="輸入座標">輸入<br>座標</button>
        <button class="btn" id="routeBtn" title="規劃搜救路線" aria-label="規劃搜救路線">${icon('route', { size: 22 })}</button>
        <button class="btn" id="layersBtn" title="圖層與航跡" aria-label="航跡與標記">${icon('layers', { size: 22 })}</button>
        <button class="btn" id="dlBtn" title="離線地圖" aria-label="離線地圖">${icon('download', { size: 22 })}</button>
        <button class="btn" id="locBtn" title="我的位置" aria-label="跟隨我的位置" aria-pressed="false">${icon('locate', { size: 22 })}</button>
      </div>
    </div>`;

  const layers = Object.fromEntries(
    BASEMAPS.map((b) => [b.id, createBaseLayer(b)])
  );
  const baseId = layers[pref.get('basemap')] ? pref.get('basemap') : 'rudy';

  map = L.map(el.querySelector('#map'), { zoomControl: false, layers: [layers[baseId]], tap: false });
  const thisMap = map; // 這次 render 的地圖：等完網路回來時用它判斷畫面還在不在
  L.control.zoom({ position: 'topleft' }).addTo(map);
  L.control.scale({ imperial: false, position: 'topleft' }).addTo(map);
  L.control.layers(Object.fromEntries(BASEMAPS.map((b) => [b.name, layers[b.id]])), null, { position: 'topright' }).addTo(map);
  map.on('baselayerchange', (e) => pref.set('basemap', BASEMAPS.find((b) => layers[b.id] === e.layer).id));

  const routeLayer = L.featureGroup().addTo(map);
  const markerLayer = L.layerGroup().addTo(map);
  const photoLayer = L.layerGroup().addTo(map);
  let photos = [], allPhotos = [], shared = [];
  const markPins = new Map();
  let partialMarks = false;
  function drawShared() {
    const { attached, loose } = photosByMark(allPhotos, shared);
    drawPhotos(loose);
    for (const [id, pin] of markPins) {
      if (attached.has(id)) continue;
      pin.remove();
      markPins.delete(id);
    }
    for (const m of shared) {
      const list = attached.get(m.id);
      const edit = mayShare(c);
      const remove = canDeleteMark(m, { me: email(), staff: isStaff(), edit });
      const body = document.createElement('div');
      body.className = 'shared-mark';
      body.innerHTML = `<b>${esc(m.name)}</b> · ${esc(TYPE_LABEL[m.type])}
        <br><span class="mono">${coordText(m.lat, m.lng)}</span>
        ${m.note ? '<br>' + linkify(m.note) : ''}
        <br><span class="muted small">全隊標記 · ${esc(personLabel(m))}${m.pending ? ' · 待同步' : ''}</span>
        ${thumbsHtml(list)}
        ${edit ? '<div class="btn-row"><button class="btn small" data-edit>編輯</button><button class="btn small" data-add>加照片</button>' +
          (remove ? '<button class="btn small danger" data-remove>刪除</button>' : '') + '</div>' : ''}`;
      bindThumbs(body, list);
      body.querySelector('[data-edit]')?.addEventListener('click', () => editPoint({ mark: m }));
      body.querySelector('[data-add]')?.addEventListener('click', () => pickAndUpload(c.id, 'scene', { lat: m.lat, lng: m.lng, markId: m.id }));
      body.querySelector('[data-remove]')?.addEventListener('click', async () => {
        if (!(await confirmBox('刪除這個標記？全隊都會看不到，無法復原。照片會留在地圖上。'))) return;
        try {
          const status = await deleteMark(c.id, m.id);
          toast(status === 'pending' ? '刪除待同步' : '已刪除標記');
        } catch (err) { toast(err.message); }
      });
      const pin = markPins.get(m.id);
      if (pin) {
        pin.setLatLng([m.lat, m.lng]);
        if (pin.options.title !== m.name || pin.options.markType !== m.type) {
          pin.options.title = m.name;
          pin.options.markType = m.type;
          pin.setIcon(pinIcon(m.type));
        }
        pin.setPopupContent(body);
      } else {
        const next = L.marker([m.lat, m.lng], { icon: pinIcon(m.type), title: m.name, markType: m.type }).bindPopup(body).addTo(map);
        markPins.set(m.id, next);
      }
    }
  }
  async function editPoint(options) {
    if (!c) return toast('請先匯入案件');
    const point = await openMarkForm({ caseData: c, ...options });
    if (!point || map !== thisMap) return;
    stopFollow();
    await drawMarkers();
    if (map === thisMap) map.setView([point.lat, point.lng], Math.max(16, map.getZoom()));
  }
  el.querySelector('#coordBtn').onclick = () => editPoint({});
  // 有座標的照片標在地圖上（相機圖示），點開看縮圖，再點放大
  // 頁面開著時別人新增、刪除、改標記也會更新：只動有變的那幾個，正在看的說明框不會被關掉
  const photoPins = new Map(); // 照片 id → { pin, sig }
  function drawPhotos(list) {
    photos = list.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));
    const keep = new Set(photos.map((p) => p.id));
    for (const [id, { pin }] of photoPins) {
      if (keep.has(id)) continue;
      photoLayer.removeLayer(pin); // 地圖還沒定位好時 pin.remove() 沒有作用
      photoPins.delete(id);
    }
    for (const p of photos) {
      const sig = JSON.stringify([p.lat, p.lng, p.caption, !!p.sensitive, personLabel(p), mayShare(c), photoPending(p)]);
      const old = photoPins.get(p.id);
      if (old?.sig === sig) continue;
      const wasOpen = !!old?.pin.isPopupOpen();
      if (old) photoLayer.removeLayer(old.pin);
      const pin = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html: `<div class="pin photo">${icon('camera', { size: 14 })}</div>`, iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] }) })
        .bindPopup(`<button type="button" class="popup-photo" data-photo-open="${esc(p.id)}" aria-label="放大照片${sensLabel(p)}">${photoImg(p)}</button>${p.caption ? `<br><b>${esc(p.caption)}</b>` : ''}<br><span class="muted small">${esc((p.created || '').replace('T', ' ').slice(0, 16))}・${esc(personLabel(p))}${photoPending(p) ? '・待同步' : ''}</span>${mayShare(c) ? `<br><button class="btn small" data-photo-edit="${esc(p.id)}">編輯</button>` : ''}`)
        .addTo(photoLayer);
      photoPins.set(p.id, { pin, sig });
      if (!wasOpen) continue;
      // 內容變了（例如剛被標成敏感）：重新打開，地圖不要跟著移動
      pin.getPopup().options.autoPan = false;
      pin.openPopup();
      pin.getPopup().options.autoPan = true;
    }
  }
  const trackLayer = L.featureGroup().addTo(map);
  // 跟隨我的位置
  const locBtn = el.querySelector('#locBtn');
  let follow = false;
  let zooming = false;
  let lastPos = null;
  function stopFollow() {
    follow = false;
    locBtn.classList.remove('on');
    locBtn.setAttribute('aria-pressed', 'false');
  }
  let markers = [];
  let tracks = [];
  let colors = new Map();
  const trackLines = {}; // 航跡 id → 地圖上的第一條線（從任務頁跳過來時開它的說明框）
  // 航跡清單的篩選（日期、隊伍），在地圖頁期間記著
  const trackFilter = { date: '', team: '', q: '' };
  const matchingTracks = () => searchTracks(filterTracks(tracks, trackFilter), trackFilter.q);
  let refreshTrackList = null; // 航跡清單開著時，資料變了就重畫清單
  // 航跡標的日期與隊伍，例如「10/12・第一組」；都沒標就是空字串
  const tagLine = (t) => [shortDate(cleanDate(t.date)), cleanTeam(t.team)].filter(Boolean).join('・');

  async function drawMarkers() {
    if (!c) return;
    const next = await caseMarkers(c);
    if (map !== thisMap) return;
    markerLayer.clearLayers();
    markers = next;
    // 還沒尋獲時，以 IPP 為圓心畫距離圈，圈的正上方標半徑
    const ipp = markers.find((m) => m.type === 'ipp' && m.lat != null);
    if (ipp && aidOn('ippRings') && showRings(caseStatus(c))) {
      for (const km of ringsOf(c)) {
        const col = ringColor(pref.get('ippRingColor'));
        L.circle([ipp.lat, ipp.lng], { radius: km * 1000, color: col, weight: 3, opacity: 0.95, dashArray: '10 6', fill: false, interactive: false }).addTo(markerLayer);
        L.marker([ipp.lat + km / 111.32, ipp.lng], { icon: emptyIcon(), interactive: false, keyboard: false })
          .bindTooltip(`<span style="color:${col};border-color:${col}">${km} km</span>`, { permanent: true, direction: 'center', className: 'ring-label' })
          .addTo(markerLayer);
      }
    }
    // IPP、PLS、LKP 各自到發現點畫虛線（顏色跟圖釘一樣），中間常駐顯示直線距離
    for (const link of aidOn('ippLink') ? foundLinks(markers) : []) {
      L.polyline(link.points, { color: link.color, weight: 3, opacity: 0.8, dashArray: '8 6', interactive: false }).addTo(markerLayer);
      L.marker(link.mid, { icon: emptyIcon(), interactive: false, keyboard: false })
        .bindTooltip(`<span style="background:${link.color}">${link.label} <b>${link.text}</b></span>`, { permanent: true, direction: 'center', className: 'dist-label' })
        .addTo(markerLayer);
    }
    for (const m of markers) {
      if (m.lat == null) continue;
      const mk = L.marker([m.lat, m.lng], { icon: pinIcon(m.type), title: m.name }).addTo(markerLayer);
      mk.bindPopup(
        `<b>${esc(m.name)}</b>${TYPE_LABEL[m.type] && TYPE_LABEL[m.type] !== m.name ? ` <span class="muted">${esc(TYPE_LABEL[m.type])}</span>` : ''}<br>
         <span class="mono">${coordText(m.lat, m.lng)}</span>
         ${KEY_POINTS[m.type] ? `<br><span class="small">${esc(KEY_POINTS[m.type].desc)}</span>` : ''}
         ${m.patched ? '<br><span class="small">座標由本機補上</span>' : m.note ? `<br><span class="small">${linkify(m.note)}</span>` : ''}
         ${m.source === 'user' ? `<br>只存在這支手機<br>${mayShare(c) ? `<button class="btn small" data-share-point="${m.id}">分享給全隊</button>` : ''}<button class="btn small danger" data-del-point="${m.id}" style="margin-top:6px">刪除</button>` : ''}
         ${m.patched ? `<br><button class="btn small" data-clear="${esc(m.key)}" style="margin-top:6px">清除補上的座標</button>` : ''}`
      );
      // IPP、發現點常駐顯示座標，不用點標記
      const lb = aidOn('ippLabels') ? pinnedLabel(m) : null;
      if (lb) mk.bindTooltip(`<b>${esc(lb.title)}</b><br><span class="mono">${lb.coord}</span>`, { permanent: true, direction: 'right', offset: [12, 0], className: `coord-label ${m.type}` });
      m._leaflet = mk;
    }
  }

  // 只重畫有變的航跡：同步、換顏色、開關其中一份時，其他的留在地圖上不動
  const drawn = new Map(); // 航跡 id → { sig, group }
  async function drawTracks() {
    const list = c ? await db.byCase('tracks', c.id) : [];
    if (map !== thisMap) return; // 讀資料時已經離開地圖頁
    tracks = list;
    colors = trackColors(tracks, trackColorMode());
    const keep = new Set();
    tracks.forEach((t) => {
      if (t.hidden) return;
      keep.add(t.id);
      const color = colors.get(t.id);
      const tags = tagLine(t);
      const sig = trackSig(t, color, tags);
      const old = drawn.get(t.id);
      if (old?.sig === sig) return;
      if (old) trackLayer.removeLayer(old.group);
      delete trackLines[t.id];
      const group = L.featureGroup();
      for (const tr of t.data.tracks) {
        const line = L.polyline(tr.points.map((p) => [p[0], p[1]]), { color, weight: 4, opacity: 0.85 }).bindPopup(`<b>${esc(tr.name || t.name)}</b><br>${esc(t.name)}${tags ? `<br><span class="small">${esc(tags)}</span>` : ''}`).addTo(group);
        trackLines[t.id] ||= line;
      }
      group.addTo(trackLayer);
      drawn.set(t.id, { sig, group });
    });
    for (const [id, { group }] of drawn) {
      if (keep.has(id)) continue;
      trackLayer.removeLayer(group);
      drawn.delete(id);
      delete trackLines[id];
    }
    waypoints = tracks.filter((t) => !t.hidden).flatMap((t) => t.data.waypoints.map((w, i) => ({ id: `${t.id}:${i}:${w.lat},${w.lng}:${w.name || ''}:${w.ele ?? ''}`, w })));
    drawWaypoints();
  }

  // 航點：只放畫面附近的；縮小先隱藏，放大後附近太密時，靠在一起的併成一個數字，點了放大。
  // 每個航點都是一個網頁元素，幾百個一起放上去，縮放會頓。
  const BELOW_PINS = -10000; // 永遠在 IPP、發現點等圖釘下面，不能蓋住
  let waypoints = [];
  let wptView = null; // 上次畫的範圍（比畫面大一圈）
  const wptLayer = L.layerGroup().addTo(map);
  const wptMarkers = new Map(); // 分組 key → 標記
  function drawWaypoints() {
    if (map !== thisMap || map.getZoom() == null) return; // 還沒決定初始視角
    const zoom = map.getZoom();
    const view = (wptView = map.getBounds().pad(0.5));
    const numbers = pref.get('numberWpts') === '1';
    const pts = zoom < WPT_DOT_ZOOM ? [] : waypoints
      .filter(({ w }) => (numbers || !isNumberName(w.name)) && view.contains([w.lat, w.lng]))
      .map(({ id, w }) => ({ id, w, ...toXY(map.project([w.lat, w.lng], zoom)) }));
    const mode = waypointMode({ zoom, near: pts.length, maxZoom: map.getMaxZoom() });
    const want = new Map();
    for (const g of groupWaypoints(pts, { zoom, merge: mode === 'cluster' })) {
      const at = g.items.length === 1 ? [g.items[0].w.lat, g.items[0].w.lng] : centerOf(g.items);
      want.set(mode + g.key, { ...g, at });
    }
    const keepPopup = (key) => mode !== 'none' && waypoints.some(({ id, w }) =>
      key === `${mode}w|${id}` && (numbers || !isNumberName(w.name)));
    for (const [key, mk] of wptMarkers) {
      // 說明框開著的航點先留著，免得看到一半被關掉（航跡被隱藏或刪除的除外）
      if (want.has(key) || (mk.isPopupOpen() && keepPopup(key))) continue;
      wptLayer.removeLayer(mk);
      wptMarkers.delete(key);
    }
    for (const [key, { items, at }] of want) {
      if (wptMarkers.has(key)) continue;
      const mk = items.length === 1 ? waypointMarker(items[0].w, mode) : clusterMarker(items, at);
      wptMarkers.set(key, mk.addTo(wptLayer));
    }
  }
  const toXY = ({ x, y }) => ({ x, y });
  const centerOf = (items) => [items.reduce((n, p) => n + p.w.lat, 0) / items.length, items.reduce((n, p) => n + p.w.lng, 0) / items.length];
  const waypointMarker = (w, mode) => {
    const dot = L.divIcon({ className: 'waypoint-hit', html: '<div class="pin wpt"></div>', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -8] });
    const marker = L.marker([w.lat, w.lng], { icon: dot, zIndexOffset: BELOW_PINS, title: w.name || '航點' })
      .bindPopup(() => `<b>${esc(w.name || '航點')}</b>${w.ele != null ? ` ${Math.round(w.ele)} m` : ''}<br><span class="mono">${coordText(w.lat, w.lng)}</span>`);
    if (mode === 'label' && w.name) marker.bindTooltip(esc(w.name), { permanent: true, direction: 'right', offset: [7, 0], className: 'waypoint-label' });
    return marker;
  };
  const clusterMarker = (items, at) =>
    L.marker(at, { icon: L.divIcon({ className: '', html: `<div class="pin wpts"><b>${items.length}</b></div>`, iconSize: [30, 30], iconAnchor: [15, 15] }), title: `${items.length} 個航點，點一下放大`, zIndexOffset: BELOW_PINS })
      .on('click', () => {
        if (drawing) return; // 規劃路線時不要動到畫面
        stopFollow(); // 不然下一次定位又被拉回自己的位置
        const b = L.latLngBounds(items.map((p) => [p.w.lat, p.w.lng]));
        // 至少放大一層，不然點了像沒反應
        const zoom = map.getZoom() + 1;
        map.setView(b.getCenter(), Math.max(zoom, Math.min(CLUSTER_MAX_ZOOM, map.getBoundsZoom(b, false, L.point(40, 40)))));
      });
  // 縮放結束時 Leaflet 要重畫航跡，航點晚一點再算，不要擠在同一刻
  let wptTimer = null;
  const queueWaypoints = (ms) => {
    clearTimeout(wptTimer);
    wptTimer = setTimeout(() => {
      wptTimer = null;
      drawWaypoints();
    }, ms);
  };
  map.on('moveend', () => queueWaypoints(80));
  // 手指一直沒放開的長拖曳：快拖出已經畫好的範圍時先補畫
  map.on('move', (e) => {
    if (e.pinch || wptTimer || !waypoints.length || wptView?.contains(map.getBounds())) return;
    queueWaypoints(0);
  });

  // 把地圖移到指定的幾份航跡（含航點）；用資料算範圍，隱藏中的航跡也算得到
  function boundsOfTracks(list) {
    const b = L.latLngBounds([]);
    for (const t of list) {
      for (const tr of t.data.tracks) for (const p of tr.points) b.extend([p[0], p[1]]);
      for (const w of t.data.waypoints) b.extend([w.lat, w.lng]);
    }
    return b;
  }
  function focusTracks(list) {
    const b = boundsOfTracks(list);
    if (b.isValid()) {
      stopFollow();
      map.fitBounds(b, { padding: [30, 30], maxZoom: 16 });
    }
    return b.isValid();
  }

  // 搜救路線（存在案件 JSON 的 routes，儲存時上傳雲端與全隊共享）
  const routeById = {};
  const mayEdit = () => !c || caps(c).edit; // 結案後只能看
  const drawTools = () => el.querySelector('#routeBtn')?.classList.toggle('hidden', !mayEdit());
  let drawing = null; // 規劃中的路線 { id, points: [[lat, lng]], base }
  function drawRoutes() {
    routeLayer.clearLayers();
    for (const r of c?.routes || []) {
      if (drawing?.id === r.id) continue; // 編輯中的路線改用草稿顯示
      const color = r.color || ROUTE_COLORS[0];
      const line = L.polyline(r.points, { color, weight: 5, opacity: 0.9, dashArray: '10 8' }).addTo(routeLayer);
      L.circleMarker(r.points[0], { radius: 6, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 }).addTo(routeLayer);
      L.circleMarker(r.points[r.points.length - 1], { radius: 6, color, weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(routeLayer);
      line.bindPopup(
        `<b>${esc(r.name)}</b>${r.team ? `<br>負責：${esc(r.team)}` : ''}<br>長度 ${fmtDist(routeLength(r.points))}・${r.points.length} 點
         ${r.note ? `<br><span class="small">${linkify(r.note)}</span>` : ''}
         <div class="btn-row" style="margin-top:8px">
           ${mayEdit() ? `<button class="btn small" data-route-edit="${esc(r.id)}">編輯</button>` : ''}
           <button class="btn small" data-route-gpx="${esc(r.id)}">GPX</button>
           ${mayEdit() ? `<button class="btn small danger" data-route-del="${esc(r.id)}">刪除</button>` : ''}
         </div>`
      );
      routeById[r.id] = line;
    }
  }

  // 握手範圍（只有雲端案件有）：依連線時間排序、逐筆編號上色，可各自開關或合併成聯集；基地台另外標出
  // 放在路線、航跡（overlayPane 400）下面，不要把路線染紅。分色時透明一點，疊色後底圖等高線還看得到
  map.createPane('handshake').style.zIndex = 350;
  const hsLayer = createHandshakeLayer('handshake');
  const stationLayer = L.layerGroup();
  const cloudCase = () => c?._sync?.source === 'cloud' && !!cloud.user;
  let handshakes = []; // 已依時序排好；編號、顏色 = 在這個陣列的位置
  // 每筆的開關、聯集檢視只存在這支手機（各人想看的不一樣）
  const hsHiddenKey = () => `hsHidden:${c?.id}`;
  const hsHidden = () => {
    try {
      return new Set(JSON.parse(pref.get(hsHiddenKey()) || '[]'));
    } catch {
      return new Set();
    }
  };
  const hsUnion = () => pref.get('handshakeUnion') === '1';
  const hsWhen = (h) => (fmtAt(h.at) ? `連線 ${fmtAt(h.at)}` : '未填連線時間');
  function drawHandshakes() {
    const show = pref.get('handshake') !== '0';
    const hidden = hsHidden();
    const union = hsUnion();
    const shown = handshakes.map((h, i) => ({ h, i })).filter(({ h }) => !hidden.has(h.id));
    hsLayer.setMasks(shown.map(({ h, i }) => ({ grid: h.grid, bits: h.bits, rgb: hexToRgb(union ? UNION_COLOR : handshakeColor(i)), ...(union ? {} : { alpha: 128 }) })));
    stationLayer.clearLayers();
    for (const { h, i } of shown) {
      if (!h.station) continue;
      L.marker([h.station.lat, h.station.lng], { icon: L.divIcon({ className: '', html: `<div class="pin station" style="background:${handshakeColor(i)}"><b>${i + 1}</b></div>`, iconSize: [22, 22], iconAnchor: [11, 11], popupAnchor: [0, -10] }), title: `${i + 1}. ${h.name}` })
        .bindPopup(`<b>${i + 1}. ${esc(h.name)}</b> <span class="muted">基地台</span><br>${esc(hsWhen(h))}<br><span class="mono">${coordText(h.station.lat, h.station.lng)}</span>`)
        .addTo(stationLayer);
    }
    for (const l of [hsLayer, stationLayer]) show && shown.length ? l.addTo(map) : l.remove();
  }
  function refreshHandshakeSection() {
    const box = document.querySelector('#hsBox');
    if (!box) return;
    box.innerHTML = handshakeSection();
    bindHandshakeSection(box);
  }
  // 直接重新整理在地圖頁時，登入狀態比畫面晚到：登入後再開始讀
  function startHandshakes() {
    if (hsUnsub || !cloudCase()) return;
    hsUnsub = listenHandshakes(c.id, (list) => {
      handshakes = list;
      drawHandshakes();
      refreshHandshakeSection();
    });
    refreshHandshakeSection();
  }
  const notYet = (part, count) => notLoadedText(c, part, { online: navigator.onLine, signedIn: !!cloud.user, count });
  function startMarks() {
    if (stopMarks || !cloudCase()) return;
    stopMarks = listenMarks(c.id, (list, partial) => {
      if (map !== thisMap) return;
      shared = list;
      partialMarks = partial;
      drawShared();
      drawRouteNote();
    });
  }
  startMarks();
  startHandshakes();
  cloudUnsub = onCloudChange(() => {
    startHandshakes();
    startMarks();
    if (!cloud.user) allPhotos = [];
    drawTools();
    drawShared();
  });
  if (c && map === thisMap) stopPhotos = watchPhotos(c.id, (list) => { allPhotos = list; drawShared(); });

  // 別人分享的航跡同步進來時重畫
  // 一次匯入好幾份時會連續通知好幾次，合併成一次畫
  onTracks = (e) => {
    if (e.detail !== c?.id) return;
    clearTimeout(tracksTimer);
    tracksTimer = setTimeout(async () => {
      if (map !== thisMap) return;
      await drawTracks();
      refreshTrackList?.();
    }, 200);
  };
  window.addEventListener('tracks-data', onTracks);

  // 這個案件的路線、航跡、握手範圍還沒從雲端下載：不要寫成「沒有」

  function drawRouteNote() {
    const text = c ? [notYet('routes', c.routes.length), partialMarks ? '全隊標記可能不完整' : notYet('marks', shared.length)].filter(Boolean).join('・') : '';
    const box = el.querySelector('#routeNote');
    if (!box) return; // 等待期間換頁了
    box.textContent = text;
    box.classList.toggle('hidden', !text);
  }
  // 雲端的路線同步進來時重畫（地圖頁不會整頁重畫）
  const routeState = (x) => JSON.stringify([x.routes, x._sync?.loaded, caps(x).edit]);
  onCloudData = () => {
    drawRouteNote(); // 上線、離線時文字不同
    if (app.current?.id !== c?.id || routeState(app.current) === routeState(c)) return;
    const changed = JSON.stringify([app.current.routes, caps(app.current).edit]) !== JSON.stringify([c.routes, caps(c).edit]);
    c = app.current;
    drawTools();
    drawRouteNote();
    if (changed) { drawRoutes(); drawShared(); drawMarkers(); }
    refreshTrackList?.();
    refreshHandshakeSection();
  };
  for (const ev of ['cloud-data', 'online', 'offline']) window.addEventListener(ev, onCloudData);

  drawTools();
  await Promise.all([drawMarkers(), drawTracks()]);
  drawRouteNote();
  drawRoutes();

  // 初始視角：網址指定 > 案件範圍 > 標記與航跡 > 台灣
  const q = hashParams();
  const qTrack = q.track && tracks.find((t) => String(t.id) === q.track);
  if (q.track && !qTrack) toast('找不到這份航跡，可能已經被刪除');
  const focus = focusMarker(markers, q);
  if (q.lat && q.lng) {
    map.setView([+q.lat, +q.lng], 16);
    L.marker([+q.lat, +q.lng], { icon: pinIcon('poi') }).addTo(markerLayer).bindPopup(`<span class="mono">${coordText(+q.lat, +q.lng)}</span>`).openPopup();
  } else if (q.route && routeById[q.route]) {
    map.fitBounds(routeById[q.route].getBounds(), { padding: [40, 40] });
    routeById[q.route].openPopup();
  } else if (qTrack) {
    // 從任務頁點分組的航跡過來：隱藏中的先顯示，移過去並打開它的說明框
    if (qTrack.hidden) {
      qTrack.hidden = false;
      await db.put('tracks', qTrack);
      await drawTracks();
    }
    if (focusTracks([qTrack])) trackLines[qTrack.id]?.openPopup();
    else toast('這份航跡沒有座標');
    // 只處理這一次：把 track 從網址拿掉，之後重新整理或按上一頁回來，不會又把使用者隱藏的航跡打開
    history.replaceState(null, '', '#/map');
  } else if (focus) {
    map.setView([focus.lat, focus.lng], 16);
    focus._leaflet.openPopup();
  } else if (c?.area.bbox) {
    map.fitBounds(c.area.bbox);
  } else {
    const pts = markers.filter((m) => m.lat != null).map((m) => [m.lat, m.lng]);
    const b = L.latLngBounds(pts);
    b.extend(boundsOfTracks(tracks.filter((t) => !t.hidden)));
    if (b.isValid()) map.fitBounds(b, { padding: [30, 30], maxZoom: 15 });
    else map.setView([23.7, 121], 8);
  }

  // 目前位置
  const me = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, zIndexOffset: 1000 });
  const accCircle = L.circle([0, 0], { radius: 1, color: '#2563eb', weight: 1, fillOpacity: 0.1, interactive: false });
  unsub = subscribe(({ pos, error }) => {
    if (error && !pos) el.querySelector('#hint').textContent = error;
    // 羅盤每秒會通知幾十次，位置沒變就不用動地圖（不然跟隨時會一直重新平移、打斷雙指縮放）
    if (!pos || pos === lastPos) return;
    lastPos = pos;
    me.setLatLng([pos.lat, pos.lng]).addTo(map);
    accCircle.setLatLng([pos.lat, pos.lng]).setRadius(pos.acc).addTo(map);
    // 縮放到一半先不移，等縮放完再跟上
    if (follow && !zooming) map.panTo([pos.lat, pos.lng]);
  });
  map.on('zoomstart', () => (zooming = true));
  map.on('zoomend', () => {
    zooming = false;
    // 等這次縮放的事件都跑完再移
    setTimeout(() => {
      if (map === thisMap && follow && !zooming && lastPos) map.panTo([lastPos.lat, lastPos.lng]);
    });
  });
  locBtn.onclick = () => {
    follow = !follow;
    locBtn.classList.toggle('on', follow);
    locBtn.setAttribute('aria-pressed', String(follow));
    if (follow && lastPos) map.setView([lastPos.lat, lastPos.lng], Math.max(map.getZoom(), 15));
    else if (follow) toast('正在取得定位…');
  };
  map.on('dragstart', stopFollow);

  // 規劃路線模式：點地圖加點，完成後填名稱與負責隊伍
  const draft = L.polyline([], { color: '#f97316', weight: 5, opacity: 0.95 });
  const vertexLayer = L.layerGroup();
  const bar = el.querySelector('#routeBar');
  const tools = el.querySelector('.map-tools');

  function redrawDraft() {
    draft.setLatLngs(drawing.points).addTo(map);
    vertexLayer.clearLayers().addTo(map);
    drawing.points.forEach((p, i) => L.circleMarker(p, { radius: i === drawing.points.length - 1 ? 7 : 5, color: '#fff', weight: 2, fillColor: '#f97316', fillOpacity: 1, interactive: false }).addTo(vertexLayer));
    el.querySelector('#routeDist').textContent = fmtDist(routeLength(drawing.points));
    el.querySelector('#routeCount').textContent = drawing.points.length ? `${drawing.points.length} 點・繼續點地圖延伸` : '點地圖加入路線點';
    el.querySelector('#routeUndo').disabled = !drawing.points.length;
  }

  function startDrawing(route) {
    if (!c) return toast('請先選擇案件');
    map.closePopup();
    drawing = { id: route?.id || null, points: route ? route.points.map((p) => [...p]) : [], base: route || null };
    bar.classList.remove('hidden');
    tools.classList.add('hidden');
    el.querySelector('#hint').classList.add('hidden');
    drawRoutes();
    redrawDraft();
  }

  function stopDrawing() {
    drawing = null;
    draft.remove();
    vertexLayer.remove();
    bar.classList.add('hidden');
    tools.classList.remove('hidden');
    el.querySelector('#hint').classList.remove('hidden');
    drawRoutes();
  }

  map.on('click', (e) => {
    if (!drawing) return;
    drawing.points.push([+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)]);
    redrawDraft();
  });
  el.querySelector('#routeBtn').onclick = () => startDrawing(null);
  el.querySelector('#routeUndo').onclick = () => {
    drawing.points.pop();
    redrawDraft();
  };
  el.querySelector('#routeCancel').onclick = async () => {
    if (drawing.points.length > 1 && !drawing.base && !(await confirmBox('放棄這條路線？'))) return;
    stopDrawing();
  };
  el.querySelector('#routeDone').onclick = () => {
    if (drawing.points.length < 2) return toast('至少需要兩個點');
    const base = drawing.base;
    const teams = [...new Set((c.teams || []).map((t) => t.name).filter(Boolean))];
    const color = base?.color || ROUTE_COLORS[(c.routes || []).length % ROUTE_COLORS.length];
    const s = sheet(`
      <h2>${base ? '更新路線' : '儲存路線'}</h2>
      <p class="small">長度 <b>${fmtDist(routeLength(drawing.points))}</b>・${drawing.points.length} 點</p>
      <div class="fld"><label for="rtName">路線名稱</label><input type="text" id="rtName" value="${esc(base?.name || `路線 ${(c.routes || []).length + 1}`)}"></div>
      <div class="fld"><label for="rtTeam">負責隊伍</label>
        <input type="text" id="rtTeam" list="rtTeams" value="${esc(base?.team || '')}" placeholder="例如：第二梯">
        <datalist id="rtTeams">${teams.map((t) => `<option value="${esc(t)}">`).join('')}</datalist></div>
      <fieldset class="fld swatches"><legend>顏色</legend>${ROUTE_COLORS.map((col, i) => `<label><input type="radio" name="rtColor" value="${col}" ${col === color ? 'checked' : ''}><span style="background:${col}"></span><span class="sr-only">顏色 ${i + 1}</span></label>`).join('')}</fieldset>
      <div class="fld"><label for="rtNote">備註</label><textarea id="rtNote" rows="2" placeholder="搜索重點、注意事項">${esc(base?.note || '')}</textarea></div>
      <div class="btn-row" style="margin-top:12px">${saveBtn('rtSave', c)}</div>
      ${saveNote('margin-top:6px', c)}`);
    s.querySelector('#rtSave').onclick = async () => {
      const route = {
        id: drawing.id || `r${Date.now().toString(36)}`,
        name: s.querySelector('#rtName').value.trim() || '未命名路線',
        team: s.querySelector('#rtTeam').value.trim(),
        color: s.querySelector('input[name="rtColor"]:checked')?.value || color,
        note: s.querySelector('#rtNote').value.trim(),
        points: drawing.points,
        updated: new Date().toISOString(),
      };
      if (!(await saveRoute({ set: route }))) return; // 沒存成，畫好的路線留著
      closeSheet();
      stopDrawing();
    };
  };

  // change：{ set: 路線 } 或 { remove: id }，只上傳這一條。回傳有沒有存（只存在手機也算）
  async function saveRoute(change) {
    const raw = await db.get('cases', c.id);
    const next = { ...raw, routes: applyRouteChange(raw.routes || [], change) };
    const errors = validateCase(next);
    if (errors.length) {
      toast(errors.join('；'), 5000);
      return false;
    }
    const r = await saveAndUpload(next, change);
    await app.reload();
    c = app.current;
    toast(r.uploaded ? '路線已儲存並上傳' : r.reason, r.uploaded ? 2400 : 6000);
    return !r.blocked;
  }

  // 彈出視窗內的按鈕
  map.on('popupopen', (e) => {
    if (drawing) return map.closePopup(); // 規劃時點到既有路線只加點，不開資訊框
    const node = e.popup.getElement();
    node.querySelector('[data-share-point]')?.addEventListener('click', async (ev) => {
      const point = markers.find((m) => m.source === 'user' && m.id === Number(ev.currentTarget.dataset.sharePoint));
      if (await confirmShare(c, point)) drawMarkers();
    });
    node.querySelector('[data-photo-edit]')?.addEventListener('click', (ev) => {
      const p = photos.find((x) => x.id === ev.currentTarget.dataset.photoEdit);
      if (p && mayShare(c)) editPhotoSheet(c.id, p);
    });
    node.querySelector('[data-photo-open]')?.addEventListener('click', (ev) => {
      const p = photos.find((x) => x.id === ev.currentTarget.dataset.photoOpen);
      if (p) openLightbox(p, photos);
    });
    node.querySelector('[data-route-edit]')?.addEventListener('click', (ev) => {
      startDrawing(c.routes.find((r) => r.id === ev.currentTarget.dataset.routeEdit));
    });
    node.querySelector('[data-route-gpx]')?.addEventListener('click', (ev) => {
      const r = c.routes.find((x) => x.id === ev.currentTarget.dataset.routeGpx);
      downloadFile(`${r.name}.gpx`, toGpx({ name: r.name, tracks: [{ name: r.name, points: r.points.map(([lat, lng]) => [lat, lng, null]) }] }), 'application/gpx+xml');
    });
    node.querySelector('[data-route-del]')?.addEventListener('click', async (ev) => {
      const id = ev.currentTarget.dataset.routeDel;
      if (!(await confirmBox('刪除這條路線？全隊同步後都會移除。'))) return;
      map.closePopup();
      await saveRoute({ remove: id });
      drawRoutes();
    });
    node.querySelector('[data-del-point]')?.addEventListener('click', async (ev) => {
      if (!(await confirmBox('刪除這個標記？'))) return;
      await deletePoint(Number(ev.target.dataset.delPoint));
      map.closePopup();
      drawMarkers();
    });
    node.querySelector('[data-clear]')?.addEventListener('click', async (ev) => {
      await clearMarkerCoords(c.id, ev.target.dataset.clear);
      map.closePopup();
      drawMarkers();
    });
  });

  // 長按（手機）或右鍵（電腦）
  let pressTimer = null;
  let pressStart = null;
  let lastLongPress = 0;
  const container = map.getContainer();
  const onLongPress = (latlng) => {
    if (drawing || Date.now() - lastLongPress < 800) return;
    lastLongPress = Date.now();
    navigator.vibrate?.(30);
    openPointSheet(latlng);
  };
  container.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    pressStart = [e.clientX, e.clientY];
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => onLongPress(map.mouseEventToLatLng(e)), 600);
  });
  const cancelPress = (e) => {
    if (e.type === 'pointermove' && pressStart && Math.hypot(e.clientX - pressStart[0], e.clientY - pressStart[1]) < 10) return;
    clearTimeout(pressTimer);
  };
  ['pointerup', 'pointercancel', 'pointermove'].forEach((t) => container.addEventListener(t, cancelPress));
  map.on('zoomstart movestart', () => clearTimeout(pressTimer));
  map.on('contextmenu', (e) => onLongPress(e.latlng));

  function openPointSheet({ lat, lng }) {
    if (!c) return toast('請先匯入案件');
    const missing = markers.filter((m) => m.source === 'case' && (m.lat == null || m.patched));
    const s = sheet(`
      <h2>這個位置</h2>
      <p class="mono">${coordText(lat, lng)}</p>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn primary" id="addMark">加標記</button>
        ${mayShare(c) ? `<button class="btn" id="addPhoto">${icon('camera', { size: 18 })}拍照／加照片</button>` : ''}
        <button class="btn" id="copyPt">複製座標</button>
      </div>
      ${missing.length ? `
        <h3 style="margin-top:16px">把這裡設為案件地點</h3>
        <div class="btn-row" style="margin-top:6px">${missing.map((m) => `<button class="btn small" data-set="${esc(m.key)}">${esc(m.name)}${m.patched ? '（重設）' : ''}</button>`).join('')}</div>
        <p class="muted small" style="margin-top:6px">只存在本機，不會改動原始案件檔。</p>` : ''}
    `);
    s.querySelector('#addPhoto')?.addEventListener('click', async () => {
      // 手機會直接開相機（也可以選相簿），照片標在這個位置
      closeSheet();
      pickAndUpload(c.id, 'scene', { caption: '', lat: +lat.toFixed(6), lng: +lng.toFixed(6), camera: true });
    });
    s.querySelector('#addMark').onclick = () => editPoint({ lat, lng });
    s.querySelector('#copyPt').onclick = () => {
      const t = wgs84ToTwd97(lat, lng);
      copyText(`TWD97 ${Math.round(t.x)},${Math.round(t.y)} WGS84 ${lat.toFixed(6)},${lng.toFixed(6)}`);
    };
    s.querySelectorAll('[data-set]').forEach((b) => {
      b.onclick = async () => {
        await setMarkerCoords(c.id, b.dataset.set, lat, lng);
        closeSheet();
        drawMarkers();
        toast(`已設定 ${b.dataset.set}`);
      };
    });
  }

  // 圖層與航跡管理
  el.querySelector('#layersBtn').onclick = () => openLayers();
  function openLayers() {
    if (!c) return toast('請先匯入案件');
    const missing = markers.filter((m) => m.source === 'case' && m.lat == null);
    // 雲端案件、已登入時，匯入的航跡會分享給全隊
    const canShare = canShareTracks(c);
    const trackInfo = (t) => (t.cloudId ? `已分享・${esc((t.by || '').split('@')[0])}` : '只在這支手機');
    const trackColor = (t) => colors.get(t.id);
    const canDelete = (t) => !t.cloudId || (!HELD && mayEdit() && (t.by === email() || isStaff()));
    const s = sheet(`
      <h2>航跡與標記</h2>
      <p class="small" id="trackNote" role="note"></p>
      <label class="fld">航跡顏色（只影響這支手機）
        <select id="trackColorMode"><option value="day">依天數</option><option value="file">依檔案</option></select>
      </label>
      <label class="check"><input type="checkbox" id="numberWpts" ${pref.get('numberWpts') === '1' ? 'checked' : ''}><span>顯示純數字航點（例如 001）</span></label>
      <p class="muted small">放大後才會出現航點，再放大可看名稱。航點太密時，點數字放大。</p>
      <label class="fld">搜尋航跡<input type="search" id="trackSearch" placeholder="檔名、隊伍或上傳者" value="${esc(trackFilter.q)}"></label>
      <div id="trackFilter"></div>
      <div id="trackList"></div>
      <div class="btn-row" style="margin-top:10px"><button class="btn primary" id="importTrack">匯入 GPX / KML</button>${tracks.length >= 2 ? '<button class="btn" id="mergeTrack">合併航跡</button>' : ''}</div>
      <p class="muted small" style="margin-top:6px">可以一次選多個檔案。${canShare ? '匯入的航跡會分享給全隊（點數太多時會精簡）。' : !mayEdit() ? '這個案件已結案，匯入的航跡只存在這支手機。' : cloud.user ? '這個案件還沒上傳雲端，航跡只存在這支手機。' : '登入後匯入的航跡才會分享給全隊，目前只存在這支手機。'}</p>
      ${missing.length ? `<h3 style="margin-top:16px">座標待補</h3><ul style="margin:6px 0 0;padding-left:18px">${missing.map((m) => `<li>${esc(m.name)}${m.note ? ` <span class="muted small">${esc(m.note)}</span>` : ''}</li>`).join('')}</ul><p class="muted small" style="margin-top:6px">在地圖上長按該位置即可補上。</p>` : ''}
      <h3 style="margin-top:16px">IPP 輔助標示</h3>
      <div style="margin-top:6px">${AIDS.map(([k, label]) => `<label class="check"><input type="checkbox" data-aid="${k}" ${aidOn(k) ? 'checked' : ''}>${k === 'ippRings' ? `<button type="button" class="track-swatch" data-ringcolor style="background:${ringColor(pref.get('ippRingColor'))}" aria-label="更換距離圈的顏色" title="更換顏色"></button>` : ''}<span>${label}</span></label>`).join('')}</div>
      <p class="muted small" style="margin-top:6px">距離圈的半徑在「案件設定」裡改，全隊一起更新。</p>
      <h3 style="margin-top:16px">握手範圍</h3>
      <div id="hsBox" style="margin-top:6px">${handshakeSection()}</div>
      <h3 style="margin-top:16px">圖例</h3>
      <dl class="kp-legend" style="margin-top:6px">${Object.entries(KEY_POINTS).map(([t, p]) => `<dt><span class="pin ${t}" style="display:inline-block;width:14px;height:14px;border-width:2px;vertical-align:-2px"></span> <b>${p.short}</b> ${p.name}（${p.q}）</dt><dd class="muted small">${p.desc}</dd>`).join('')}</dl>
      <div class="looks" style="margin-top:6px">${['ipp', 'pls', 'lkp', 'found', 'camp', 'cp', 'poi', 'signal', 'mark', 'gps', 'wpt'].map((t) => `<span style="display:inline-flex;gap:6px;align-items:center"><span class="pin ${t}" style="display:inline-block;width:14px;height:14px;border-width:2px"></span>${TYPE_LABEL[t]}</span>`).join('')}
        <span style="display:inline-flex;gap:6px;align-items:center"><span class="pin station" style="display:inline-block;width:12px;height:12px;padding:0;margin:0 2px;border-width:2px"></span>基地台（顏色和編號同上面清單，聯集時也一樣）</span>
        <span style="display:inline-flex;gap:6px;align-items:center"><span class="hs-stripes"></span>握手範圍（基地台看得到的地方；每筆的顏色看上面清單，斜紋是兩筆以上重疊）</span></div>
    `);
    s.querySelector('#trackSearch').oninput = (e) => {
      trackFilter.q = e.target.value;
      drawRows();
    };
    s.querySelector('#numberWpts').onchange = (e) => {
      pref.set('numberWpts', e.target.checked ? '1' : '0');
      drawWaypoints();
    };
    const mode = s.querySelector('#trackColorMode');
    mode.value = trackColorMode();
    mode.onchange = async () => {
      pref.set('trackColorMode', mode.value);
      await drawTracks();
      drawRows();
    };
    bindHandshakeSection(s);
    // 匯入（可一次選多個）：每個檔案各存一份航跡，能分享就分享
    s.querySelector('#importTrack').onclick = async () => {
      const files = await pickTrackFiles();
      if (!files.length) return;
      closeSheet();
      const res = await importTrackFiles(c, files);
      await drawTracks();
      // 只框剛匯入的這幾份，不被案件裡其他航跡拉遠
      focusTracks(res.added);
      const msg = importMessage(res);
      toast(msg.text, msg.ms);
    };
    // 合併：勾選幾份航跡併成一份新的；可選擇刪掉原本的（只刪得掉自己能刪的）
    s.querySelector('#mergeTrack')?.addEventListener('click', () => {
      const m = sheet(`
        <h2>合併航跡</h2>
        <p class="muted small">勾選要合併的航跡（至少兩份），會照清單順序併成一份新的航跡檔。</p>
        <div id="mergeList" style="margin-top:6px">${tracks.map((t) => `<label class="check"><input type="checkbox" data-merge="${esc(t.id)}"><span style="flex:1"><b style="color:${esc(trackColor(t))}">━</b> ${esc(t.name)}<br><span class="muted small">${tagLine(t) ? `${esc(tagLine(t))}・` : ''}${trackInfo(t)}</span></span></label>`).join('')}</div>
        <label style="display:block;margin-top:10px">新航跡名稱<input type="text" id="mergeName" autocomplete="off" placeholder="例如：第一組 全天"></label>
        <label class="check" style="border:0;margin-top:6px"><input type="checkbox" id="mergeDel"><span>合併後刪除原本的航跡<br><span class="muted small">別人分享的航跡不會被刪（幹部和管理員除外）</span></span></label>
        <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="mergeOk" disabled>合併</button><button class="btn" id="mergeCancel">取消</button></div>
        ${canShare ? '<p class="muted small" style="margin-top:6px">合併後的航跡會分享給全隊（點數太多時會精簡）。</p>' : ''}`);
      const picked = () => tracks.filter((t) => m.querySelector(`[data-merge="${CSS.escape(String(t.id))}"]`).checked);
      const nameInput = m.querySelector('#mergeName');
      m.querySelectorAll('[data-merge]').forEach((cb) => {
        cb.onchange = () => {
          const sel = picked();
          m.querySelector('#mergeOk').disabled = sel.length < 2;
          if (!nameInput.dataset.touched) nameInput.value = sel.length ? `${sel[0].name}（合併）` : '';
        };
      });
      nameInput.oninput = () => (nameInput.dataset.touched = '1');
      m.querySelector('#mergeCancel').onclick = closeSheet;
      m.querySelector('#mergeOk').onclick = async () => {
        const sel = picked();
        if (sel.length < 2) return;
        const name = nameInput.value.trim() || `${sel[0].name}（合併）`;
        const delOld = m.querySelector('#mergeDel').checked;
        m.querySelector('#mergeOk').disabled = true;
        try {
          // 原本幾份標的隊伍、日期都一樣才沿用
          const t = { caseId: c.id, name, data: mergeTracks(sel), added: new Date().toISOString(), ...commonTags(sel) };
          t.id = await db.put('tracks', t);
          const r = canShare ? await shareTrack(t) : null;
          // 分享失敗時不刪原本的，免得雲端那幾份不見、新的又只在這支手機
          const kept = [];
          if (delOld && (!r || r.uploaded)) {
            for (const o of sel) {
              if (!canDelete(o)) { kept.push(o.name); continue; }
              try { await deleteTrack(o); } catch { kept.push(o.name); }
            }
          }
          closeSheet();
          await drawTracks();
          const msg = [`已合併 ${sel.length} 份成「${name}」${r?.uploaded ? '，並分享給全隊' : ''}`];
          if (r && !r.uploaded) msg.push(r.reason);
          if (kept.length) msg.push(`${HELD ? '雲端已更換，已分享的航跡沒有刪' : '這些不是你分享的，沒有刪'}：${kept.join('、')}`);
          toast(msg.join('；'), msg.length > 1 ? 5000 : 2500);
        } catch (e) {
          log.warn('航跡合併', `${name} 合併失敗`, e.message);
          toast(`合併失敗：${e.message}`, 4000);
          m.querySelector('#mergeOk').disabled = false;
        }
      };
    });
    // 距離圈顏色：只改這支手機
    s.querySelector('[data-ringcolor]').onclick = (e) => {
      e.preventDefault();
      const now = ringColor(pref.get('ippRingColor'));
      const cs = sheet(`
        <h2>距離圈顏色</h2>
        <p class="muted small">只改這支手機的地圖</p>
        <fieldset class="fld swatches"><legend class="sr-only">顏色</legend>${RING_PALETTE.map((col, i) => `<label><input type="radio" name="rgColor" value="${col}" ${col === now ? 'checked' : ''}><span style="background:${col}"></span><span class="sr-only">顏色 ${i + 1}</span></label>`).join('')}</fieldset>`);
      cs.querySelectorAll('[name="rgColor"]').forEach((r) => {
        r.onchange = () => {
          pref.set('ippRingColor', r.value);
          closeSheet();
          drawMarkers();
        };
      });
    };
    s.querySelectorAll('[data-aid]').forEach((cb) => {
      cb.onchange = () => {
        pref.set(cb.dataset.aid, cb.checked ? '1' : '0');
        drawMarkers();
      };
    });
    // 清單每一列的按鈕（篩選或整組開關後清單會重畫，所以包成函式重新綁）
    function bindRows() {
      s.querySelectorAll('[data-track]').forEach((cb) => {
        cb.onchange = async () => {
          const t = tracks.find((x) => String(x.id) === cb.dataset.track);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          t.hidden = !cb.checked;
          await db.put('tracks', t);
          drawTracks();
        };
      });
      // 下載：存成 GPX（已分享的是精簡過的那份）
      s.querySelectorAll('[data-dltrack]').forEach((b) => {
        b.onclick = (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.dltrack);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          downloadFile(`${t.name}.gpx`, toGpx({ name: t.name, tracks: t.data.tracks, waypoints: t.data.waypoints }), 'application/gpx+xml');
        };
      });
      // 顏色：已分享的航跡全隊一起換
      s.querySelectorAll('[data-trackcolor]').forEach((b) => {
        b.onclick = (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.trackcolor);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          const now = trackColor(t);
          const cs = sheet(`
            <h2>航跡顏色</h2>
            <p class="muted small">${esc(t.name)}${t.cloudId ? '・全隊的地圖會一起換' : ''}</p>
            <fieldset class="fld swatches"><legend class="sr-only">顏色</legend>${TRACK_PALETTE.map((col, i) => `<label><input type="radio" name="tkColor" value="${col}" ${col === now ? 'checked' : ''}><span style="background:${col}"></span><span class="sr-only">顏色 ${i + 1}</span></label>`).join('')}</fieldset>
            ${t.color ? '<button type="button" class="btn" id="resetTrackColor">恢復預設顏色</button>' : ''}`);
          const changeColor = async (value) => {
            closeSheet();
            const res = await (value ? setTrackColor(t, value) : resetTrackColor(t));
            if (!res.uploaded) toast(res.reason, 4000);
            drawTracks();
          };
          cs.querySelector('#resetTrackColor')?.addEventListener('click', () => changeColor(null));
          cs.querySelectorAll('[name="tkColor"]').forEach((r) => {
            r.onchange = () => changeColor(r.value);
          });
        };
      });
      s.querySelectorAll('[data-gotrack]').forEach((b) => {
        b.onclick = async (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.gotrack);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          closeSheet();
          if (t.hidden) {
            t.hidden = false;
            await db.put('tracks', t);
            await drawTracks();
          }
          if (!focusTracks([t])) toast('這份航跡沒有座標');
        };
      });
      s.querySelectorAll('[data-deltrack]').forEach((b) => {
        b.onclick = async (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.deltrack);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          if (!(await confirmBox(t.cloudId ? '刪除這份航跡？全隊都會看不到。' : '刪除這份航跡？'))) return;
          try {
            await deleteTrack(t);
          } catch (err) {
            toast(err.message, 4000);
          }
          closeSheet();
          drawTracks();
        };
      });
      s.querySelectorAll('[data-sharetrack]').forEach((b) => {
        b.onclick = async (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.sharetrack);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          b.disabled = true;
          try {
            const r = await shareTrack(t);
            toast(r.uploaded ? `已分享「${t.name}」給全隊` : r.reason, 4000);
          } catch (err) {
            log.warn('航跡分享', `${t.name} 分享失敗`, err.message);
            toast(`分享失敗：${err.message}`, 4000);
          }
          closeSheet();
          drawTracks();
        };
      });
      // 隊伍與日期：已分享的航跡全隊一起更新
      s.querySelectorAll('[data-tagtrack]').forEach((b) => {
        b.onclick = (e) => {
          e.preventDefault();
          const t = tracks.find((x) => String(x.id) === b.dataset.tagtrack);
          if (!t) return drawRows(); // 清單開著時被別人刪掉了
          const now = cleanTeam(t.team);
          const names = [...new Set((c.teams || []).map((x) => cleanTeam(x.name)).filter(Boolean))];
          if (now && !names.includes(now)) names.push(now);
          const ts = sheet(`
            <h2>編輯航跡</h2>
            <label class="fld">名稱<input type="text" id="tgName" value="${esc(t.name)}" maxlength="120" required></label>
            <p class="muted small">${esc(t.name)}${t.cloudId ? '・全隊的清單會一起更新' : ''}</p>
            <div class="fld"><label for="tgTeam">隊伍</label>
              <select id="tgTeam"><option value="">（不指定）</option>${names.map((n) => `<option value="${esc(n)}" ${n === now ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
            ${names.length ? '' : '<p class="muted small">這個案件還沒有任務分組。到「案件設定」加上分組後，這裡就能選。</p>'}
            <div class="fld"><label for="tgDate">日期</label><input type="date" id="tgDate" value="${esc(cleanDate(t.date))}"></div>
            <p class="muted small">日期預設是航跡第一個點的時間，不對可以改；清空就是不標。</p>
            <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="tgSave">儲存</button><button class="btn" id="tgCancel">取消</button></div>`);
          ts.querySelector('#tgCancel').onclick = () => openLayers();
          ts.querySelector('#tgSave').onclick = async () => {
            const name = ts.querySelector('#tgName');
            if (!name.value.trim()) {
              name.focus();
              return toast('請輸入名稱');
            }
            ts.querySelector('#tgSave').disabled = true;
            let res;
            try {
              res = await updateTrackMeta(t, { ...(name.value !== t.name ? { name: name.value } : {}), team: cleanTeam(ts.querySelector('#tgTeam').value), date: cleanDate(ts.querySelector('#tgDate').value) });
            } catch (err) {
              log.warn('航跡標示', `${t.name} 儲存失敗`, err.message);
              res = { uploaded: false, reason: `儲存失敗：${err.message}` };
            }
            if (!res.uploaded) toast(res.reason, 4000);
            await drawTracks();
            // 回到清單，方便接著標下一份
            if (map === thisMap) openLayers();
          };
        };
      });
    }

    // 清單：照篩選條件列出航跡
    function drawRows() {
      const list = matchingTracks();
      s.querySelector('#trackList').innerHTML = list.length
        ? list.map((t) => `<label class="check"><input type="checkbox" data-track="${esc(t.id)}" ${t.hidden ? '' : 'checked'}><button type="button" class="track-swatch" data-trackcolor="${esc(t.id)}" ${t.cloudId && !mayEdit() ? 'disabled' : ''} style="background:${esc(trackColor(t))}" aria-label="更換「${esc(t.name)}」的顏色" title="更換顏色"></button><span class="track-name">${esc(t.name)}<br><button type="button" class="tag-btn" data-tagtrack="${esc(t.id)}" ${t.cloudId && !mayEdit() ? 'disabled' : ''} aria-label="編輯航跡「${esc(t.name)}」">${tagLine(t) ? esc(tagLine(t)) : '編輯航跡'}</button><br><span class="muted small">${trackInfo(t)}</span></span>${canShare && !t.cloudId ? `<button class="btn small" data-sharetrack="${esc(t.id)}">分享給全隊</button>` : ''}<button type="button" class="btn small" data-gotrack="${esc(t.id)}" aria-label="移到「${esc(t.name)}」" title="移到這份航跡">${icon('locate')}</button><button type="button" class="btn small" data-dltrack="${esc(t.id)}" aria-label="下載「${esc(t.name)}」GPX" title="下載 GPX">${icon('download')}</button>${canDelete(t) ? `<button class="btn small danger" data-deltrack="${esc(t.id)}">刪除</button>` : ''}</label>`).join('')
        : `<p class="muted">${tracks.length ? '沒有符合篩選條件的航跡' : notYet('tracks', 0) ? '' : '尚未匯入航跡'}</p>`;
      s.querySelector('#trackNote').textContent = notYet('tracks', tracks.length);
      const n = s.querySelector('#trackCount');
      if (n) n.textContent = trackFilter.q.trim() || trackFilter.date || trackFilter.team ? `符合 ${list.length}／${tracks.length} 份` : `共 ${tracks.length} 份`;
      bindRows();
    }

    // 篩選列：有兩份以上航跡才出現；選項是航跡上實際標過的日期與隊伍
    // 包成函式：清單開著時別人同步了航跡，選項與篩選值也要跟著重算
    function drawFilter() {
      const opts = tagOptions(tracks, c.teams || []);
      // 篩選的值已經不在選項裡（標完了、刪掉了、只剩一份沒有篩選列）就回到全部，免得清單空白又選不回來
      const stillThere = (v, values, untagged) => tracks.length >= 2 && (v === NONE ? untagged && values.length > 0 : values.includes(v));
      if (trackFilter.date && !stillThere(trackFilter.date, opts.dates, opts.untaggedDate)) trackFilter.date = '';
      if (trackFilter.team && !stillThere(trackFilter.team, opts.teams, opts.untaggedTeam)) trackFilter.team = '';
      if (tracks.length >= 2) {
        const sel = (id, label, all, values, text, untagged, now) => `<label class="track-filter-fld"><span class="sr-only">${label}</span><select id="${id}" aria-label="${label}"><option value="">${all}</option>${values.map((v) => `<option value="${esc(v)}" ${v === now ? 'selected' : ''}>${esc(text(v))}</option>`).join('')}${untagged && values.length ? `<option value="${NONE}" ${now === NONE ? 'selected' : ''}>沒標的</option>` : ''}</select></label>`;
        const fb = s.querySelector('#trackFilter');
        fb.innerHTML = `<div class="track-filter">
            ${opts.dates.length ? sel('tfDate', '依日期篩選', '全部日期', opts.dates, shortDate, opts.untaggedDate, trackFilter.date) : ''}
            ${opts.teams.length ? sel('tfTeam', '依隊伍篩選', '全部隊伍', opts.teams, (v) => v, opts.untaggedTeam, trackFilter.team) : ''}
            <span class="muted small" id="trackCount" style="flex:1"></span>
            <button type="button" class="btn small" data-showall="1">全部顯示</button><button type="button" class="btn small" data-showall="0">全部隱藏</button>
          </div>`;
        fb.querySelectorAll('select').forEach((x) => {
          x.onchange = () => {
            trackFilter[x.id === 'tfDate' ? 'date' : 'team'] = x.value;
            drawRows();
          };
        });
        // 整組開關：只動清單上（符合篩選）的那幾份
        fb.querySelectorAll('[data-showall]').forEach((b) => {
          b.onclick = async () => {
            const hidden = b.dataset.showall === '0';
            for (const t of matchingTracks()) {
              if (!!t.hidden === hidden) continue;
              t.hidden = hidden;
              await db.put('tracks', t);
            }
            await drawTracks();
            drawRows();
          };
        });
      } else {
        s.querySelector('#trackFilter').innerHTML = '';
      }
    }
    drawFilter();
    drawRows();
    refreshTrackList = () => {
      if (!s.isConnected || !s.querySelector('#trackList')) return (refreshTrackList = null);
      drawFilter();
      drawRows();
    };
  }

  // 握手範圍：依時序的清單、每筆開關、聯集檢視；成員可匯入 TIFF、計算、補連線時間，幹部以上可刪除
  function handshakeSection() {
    if (!cloudCase()) return '<p class="muted small">上傳到雲端後才能使用握手範圍</p>';
    const canDel = isStaff();
    const edit = mayEdit();
    const hidden = hsHidden();
    const row = (h, i) => `<label class="check"><input type="checkbox" data-hsvis="${esc(h.id)}" ${hidden.has(h.id) ? '' : 'checked'} aria-label="顯示第 ${i + 1} 筆 ${esc(h.name)}"><span class="hs-chip" style="background:${handshakeColor(i)}">${i + 1}</span><span style="flex:1;min-width:0;overflow-wrap:anywhere">${esc(h.name)}<br><span class="muted small">${esc(hsWhen(h))}・${h.source === 'compute' ? '計算' : '匯入'}・${esc((h.by || '').split('@')[0])}</span></span>${edit ? `<button type="button" class="btn small" data-hsedit="${esc(h.id)}" aria-label="修改「${esc(h.name)}」的連線時間">時間</button>` : ''}${canDel ? `<button type="button" class="btn small danger" data-hsdel="${esc(h.id)}">刪除</button>` : ''}</label>`;
    return `
      <label class="check"><input type="checkbox" id="hsShow" ${pref.get('handshake') !== '0' ? 'checked' : ''}><span>顯示握手範圍</span></label>
      <label class="check"><input type="checkbox" id="hsUnion" ${hsUnion() ? 'checked' : ''}><span>全部聯集（合成一個紅色範圍）</span></label>
      ${handshakes.length
        ? `${notYet('handshakes', handshakes.length) ? `<p class="small" role="note">${notYet('handshakes', handshakes.length)}</p>` : ''}${handshakes.map(row).join('')}<p class="muted small" style="margin-top:6px">依連線時間由早到晚編號，沒填時間的排在最後。每筆可以各自勾選要不要顯示。</p>`
        : `<p class="muted">${notYet('handshakes', 0) || '尚無握手資料'}</p>`}
      ${edit ? '<div class="btn-row" style="margin-top:10px"><button class="btn" id="hsImport">匯入 TIFF</button><button class="btn" id="hsCompute">計算</button></div>' : ''}`;
  }

  function bindHandshakeSection(s) {
    s.querySelector('#hsShow')?.addEventListener('change', (e) => {
      pref.set('handshake', e.target.checked ? '1' : '0');
      drawHandshakes();
    });
    s.querySelector('#hsUnion')?.addEventListener('change', (e) => {
      pref.set('handshakeUnion', e.target.checked ? '1' : '0');
      drawHandshakes();
    });
    s.querySelectorAll('[data-hsvis]').forEach((cb) => {
      cb.onchange = () => {
        // 只留還存在的 id，刪掉的不會越積越多
        const hidden = new Set([...hsHidden()].filter((id) => handshakes.some((h) => h.id === id)));
        cb.checked ? hidden.delete(cb.dataset.hsvis) : hidden.add(cb.dataset.hsvis);
        pref.set(hsHiddenKey(), JSON.stringify([...hidden]));
        drawHandshakes();
      };
    });
    s.querySelectorAll('[data-hsedit]').forEach((b) => {
      b.onclick = (e) => {
        e.preventDefault();
        editHandshakeAt(handshakes.find((h) => h.id === b.dataset.hsedit));
      };
    });
    s.querySelectorAll('[data-hsdel]').forEach((b) => {
      b.onclick = async (e) => {
        e.preventDefault();
        if (!(await confirmBox('刪除這筆握手範圍？全隊都會移除'))) return;
        // 離線時 Firestore 會排隊，不等伺服器回應
        closeSheet();
        deleteHandshake(c.id, b.dataset.hsdel).catch((e) => toast(`刪除失敗：${e.message}`, 4000));
      };
    });
    s.querySelector('#hsImport')?.addEventListener('click', importHandshake);
    s.querySelector('#hsCompute')?.addEventListener('click', computeHandshake);
  }

  const atField = (value = '') => `<div class="fld"><label for="hsAt">連線時間（選填）</label><input type="datetime-local" id="hsAt" value="${esc(value)}"><p class="muted small" style="margin-top:4px">手機實際連到這座基地台的時間（不是上傳時間）。清單和編號會依這個時間排序，之後也可以再補。</p></div>`;
  // 沒填 → null；格式不對 → undefined（並提示）
  function readAt(s) {
    const at = normalizeAt(s.querySelector('#hsAt').value);
    if (at === undefined) toast('連線時間格式看不懂');
    return at;
  }

  // 事後補、改連線時間（名稱、範圍本身不能改）
  function editHandshakeAt(h) {
    if (!h) return;
    const s = sheet(`
      <h2>連線時間</h2>
      <p class="muted small">${esc(h.name)}</p>
      ${atField(normalizeAt(h.at) || '')}
      <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="hsSave">${icon('cloud')}儲存</button></div>`);
    s.querySelector('#hsSave').onclick = () => {
      const at = readAt(s);
      if (at === undefined) return;
      // 離線時 Firestore 會排隊，不等伺服器回應
      setHandshakeAt(c.id, h.id, at).catch((e) => {
        log.warn('握手範圍', `「${h.name}」連線時間修改失敗`, e.message);
        toast(e.code === 'permission-denied' ? '修改失敗：沒有權限，請確認帳號在成員名單內' : `修改失敗：${e.message}`, 5000);
      });
      closeSheet();
      toast(HELD ? '已存在手機，切換雲端並登入後上傳' : navigator.onLine ? `已儲存，${audience()}會自動收到` : '目前離線，已存在手機，連線後會自動上傳', navigator.onLine && !HELD ? 2400 : 5000);
    };
  }

  const latLngText = (p) => (p ? `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}` : '');
  // 空白 → null；看不懂 → undefined
  const readStation = (text) => (text.trim() ? parseCoordinate(text) || undefined : null);

  async function saveHandshake(entry) {
    let online;
    try {
      online = await addHandshake(c.id, entry);
    } catch (e) {
      log.warn('握手範圍', `「${entry.name}」上傳失敗`, e.message);
      toast(e.code === 'permission-denied' ? '上傳失敗：沒有權限，請確認帳號在成員名單內' : `上傳失敗：${e.message}`, 5000);
      return false;
    }
    closeSheet();
    toast(online ? `已上傳，${audience()}會自動收到` : HELD ? '已存在手機，切換雲端並登入後上傳' : '目前離線，已存在手機，連線後會自動上傳', online ? 2400 : 5000);
    return true;
  }

  async function importHandshake() {
    const file = await pickFile('.tif,.tiff,image/tiff');
    if (!file) return;
    const s = sheet('<h2>匯入握手範圍</h2><p class="small" id="hsMsg">讀取檔案中…</p>');
    let r;
    try {
      r = await readTiff(file);
    } catch (e) {
      log.warn('握手範圍', `${file.name} 匯入失敗`, e.message);
      closeSheet();
      return toast(`匯入失敗：${e.message}`, 5000);
    }
    if (!s.isConnected) return;
    s.querySelector('#hsMsg').outerHTML = `
      <p class="muted small">${esc(file.name)}</p>
      <div class="fld"><label for="hsName">名稱</label><input type="text" id="hsName" value="${esc(file.name.replace(/\.tiff?$/i, ''))}"></div>
      ${atField()}
      <div class="fld"><label for="hsStation">基地台座標</label><input type="text" id="hsStation" value="${latLngText(r.center)}" placeholder="緯度, 經度 或 TWD97"></div>
      <p class="muted small">預填的是 TIFF 的中心點（QGIS 視域分析以基地台為中心）。清空就不在地圖上標基地台。</p>
      <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="hsSave">${icon('cloud')}儲存並上傳</button></div>`;
    s.querySelector('#hsSave').onclick = async () => {
      const station = readStation(s.querySelector('#hsStation').value);
      if (station === undefined) return toast('座標格式看不懂');
      const at = readAt(s);
      if (at === undefined) return;
      await saveHandshake({ name: s.querySelector('#hsName').value.trim() || '握手範圍', at, source: 'import', station: station && { lat: station.lat, lng: station.lng }, grid: r.grid, bits: r.bits });
    };
  }

  function computeHandshake() {
    const d = VIEWSHED_DEFAULTS;
    const s = sheet(`
      <h2>計算握手範圍</h2>
      <p class="muted small">用線上地形資料算基地台看得到的範圍（同 QGIS 視域分析），需要網路。</p>
      <div class="fld"><label for="hsName">名稱</label><input type="text" id="hsName" placeholder="例如：中華電信 某某基地台"></div>
      ${atField()}
      <div class="fld"><label for="hsStation">基地台座標</label><input type="text" id="hsStation" placeholder="緯度, 經度 或 TWD97"></div>
      <div id="hsChanged" hidden>已改過參數 <button type="button" class="btn small" id="hsReset">恢復預設</button></div>
      <details id="hsAdvanced"><summary>進階設定</summary>
      <div class="fld"><label for="hsOh">觀測者高度（m）</label><input type="number" id="hsOh" value="${d.observerHeight}" min="0" step="any"></div>
      <div class="fld"><label for="hsTh">目標高度（m）</label><input type="number" id="hsTh" value="${d.targetHeight}" min="0" step="any"></div>
      <div class="fld"><label for="hsMd">最大距離（km）</label><input type="number" id="hsMd" value="${d.maxDistance / 1000}" min="0.1" max="${MAX_DISTANCE / 1000}" step="any"></div>
      </details>
      <p class="muted small">地形資料：Mapzen（SRTM 30 m；SRTM 由美國地質調查局 USGS 提供，海域 ETOPO1 由美國海洋暨大氣總署 NOAA 提供）。比內政部 20 m DEM 粗，山頂和稜線被磨平，山區算出來的範圍通常比 QGIS 大；要精確請用 QGIS 算好再匯入 TIFF。</p>
      <p class="small" id="hsMsg"></p>
      <div class="btn-row" style="margin-top:12px"><button class="btn primary" id="hsRun">${icon('cloud')}計算並上傳</button></div>`);
    const readParams = () => ({
      observerHeight: s.querySelector('#hsOh').valueAsNumber,
      targetHeight: s.querySelector('#hsTh').valueAsNumber,
      maxDistance: s.querySelector('#hsMd').valueAsNumber * 1000,
    });
    const advanced = s.querySelector('#hsAdvanced');
    const check = () => { s.querySelector('#hsChanged').hidden = isDefaultParams(readParams()); };
    advanced.oninput = check;
    s.querySelector('#hsReset').onclick = () => {
      advanced.querySelectorAll('input').forEach((input) => { input.value = input.defaultValue; });
      check();
    };
    s.querySelector('#hsRun').onclick = async () => {
      const name = s.querySelector('#hsName').value.trim() || '握手範圍';
      const station = readStation(s.querySelector('#hsStation').value);
      if (!station) return toast(station === null ? '請輸入基地台座標' : '座標格式看不懂');
      const at = readAt(s);
      if (at === undefined) return;
      const params = readParams();
      if (!(params.observerHeight >= 0 && params.targetHeight >= 0 && params.maxDistance > 0)) return toast('高度與距離請填正數');
      if (params.maxDistance > MAX_DISTANCE) return toast(`最大距離不能超過 ${MAX_DISTANCE / 1000} km`);
      if (!navigator.onLine) return toast('計算需要網路（要下載地形資料），請連上網路再試');
      const run = s.querySelector('#hsRun');
      const msg = s.querySelector('#hsMsg');
      run.disabled = true;
      try {
        const r = await computeViewshed(station, params, (text) => (msg.textContent = text));
        if (!s.isConnected) return;
        msg.textContent = '上傳中…';
        if (await saveHandshake({ name, at, source: 'compute', station: { lat: station.lat, lng: station.lng }, params, grid: r.grid, bits: r.bits })) return;
        msg.textContent = '';
        run.disabled = false;
      } catch (e) {
        log.warn('握手範圍', `「${name}」計算失敗`, e.message);
        msg.textContent = '';
        run.disabled = false;
        toast(`計算失敗：${e.message}`, 5000);
      }
    };
  }

  // 離線地圖下載
  el.querySelector('#dlBtn').onclick = async () => {
    const current = BASEMAPS.find((b) => map.hasLayer(layers[b.id]));
    const caseBox = c?.area.bbox;
    const vb = map.getBounds();
    const viewBox = [[vb.getSouth(), vb.getWest()], [vb.getNorth(), vb.getEast()]];
    const plan = (box, maxZ) => tileUrls(current, box, 11, maxZ);
    const pickZ = (box) => [17, 16, 15, 14].find((z) => plan(box, z).length <= MAX_TILES) ?? 13;
    const options = [
      caseBox && { id: 'case', label: '案件搜索範圍', box: caseBox },
      { id: 'view', label: '目前畫面範圍', box: viewBox },
    ].filter(Boolean).map((o) => ({ ...o, maxZ: pickZ(o.box) })).map((o) => ({ ...o, urls: plan(o.box, o.maxZ) }));
    const count = await cachedTileCount();
    const s = sheet(`
      <h2>離線地圖</h2>
      <p class="small">底圖：<b>${esc(current.name)}</b>（切換右上角圖層可下載其他底圖）</p>
      <p class="muted small">本機已存 ${count} 張圖磚。瀏覽過的區域也會自動存下來。</p>
      <div style="margin-top:12px" class="stack">
        ${options.map((o) => `<button class="btn" style="width:100%;flex-direction:column;gap:2px;padding:8px 16px" data-dl="${o.id}">下載${o.label}<br><span class="small muted">縮放 11–${o.maxZ}，${o.urls.length} 張，約 ${Math.ceil((o.urls.length * current.avgKB) / 1024)} MB</span></button>`).join('')}
      </div>
      <div id="dlProgress" class="hidden" style="margin-top:12px">
        <div class="progress"><div id="dlBar" style="width:0"></div></div>
        <p class="small" id="dlText"></p>
        <button class="btn small" id="dlStop">停止</button>
      </div>
      <p class="muted small" style="margin-top:12px">請在有網路時下載，進山前確認已完成。底圖伺服器是大家共用的，請只下載需要的範圍。</p>
      <div class="btn-row" style="margin-top:8px"><button class="btn small danger" id="dlClear">清除所有離線圖磚</button></div>
    `);
    s.querySelectorAll('[data-dl]').forEach((b) => {
      b.onclick = async () => {
        if (!navigator.onLine) return toast('目前離線，無法下載');
        const o = options.find((x) => x.id === b.dataset.dl);
        navigator.storage?.persist?.();
        s.querySelectorAll('[data-dl]').forEach((x) => (x.disabled = true));
        s.querySelector('#dlProgress').classList.remove('hidden');
        abort = new AbortController();
        s.querySelector('#dlStop').onclick = () => abort.abort();
        const r = await downloadTiles(o.urls, {
          signal: abort.signal,
          onProgress: (p) => {
            s.querySelector('#dlBar').style.width = `${(p.done / p.total) * 100}%`;
            s.querySelector('#dlText').textContent = `${p.done} / ${p.total}${p.skipped ? `（已有 ${p.skipped}）` : ''}${p.failed ? `，失敗 ${p.failed}` : ''}`;
          },
        });
        const stopped = abort.signal.aborted;
        (r.failed ? log.warn : log.info)('離線地圖', `${current.name}：${stopped ? '已停止' : '下載完成'} ${r.done - r.failed}/${r.total} 張`, r.failed ? `${r.failed} 張失敗` : '');
        abort = null;
        s.querySelector('#dlText').textContent = stopped ? `已停止（${r.done} / ${r.total}）` : `完成：${r.total - r.failed} 張可離線使用${r.failed ? `，${r.failed} 張失敗，可再按一次補下載` : ''}`;
        s.querySelector('#dlStop').classList.add('hidden');
        s.querySelectorAll('[data-dl]').forEach((x) => (x.disabled = false));
      };
    });
    s.querySelector('#dlClear').onclick = async () => {
      if (!(await confirmBox('清除後離線時將看不到地圖，確定？'))) return;
      await clearTiles();
      closeSheet();
      toast('已清除離線圖磚');
    };
  };
  // 從「離線準備」清單過來：直接打開下載視窗。只處理這一次，重新整理時不會又跳出來
  if (q.download) {
    history.replaceState(null, '', '#/map');
    el.querySelector('#dlBtn').click();
  }
}

export function destroy() {
  stopMarks?.();
  stopMarks = null;
  stopPhotos?.();
  stopPhotos = null;
  releaseUrls();
  hsUnsub?.();
  hsUnsub = null;
  cloudUnsub?.();
  cloudUnsub = null;
  abort?.abort();
  unsub?.();
  unsub = null;
  if (onTracks) window.removeEventListener('tracks-data', onTracks);
  onTracks = null;
  for (const ev of ['cloud-data', 'online', 'offline']) if (onCloudData) window.removeEventListener(ev, onCloudData);
  onCloudData = null;
  clearTimeout(tracksTimer);
  closeSheet();
  map?.remove();
  map = null;
}
