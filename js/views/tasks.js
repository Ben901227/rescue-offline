import { esc, has, confirmBox, toast, linkify } from '../ui.js';
import { db, kv } from '../db.js';
import { icon } from '../icons.js';
import { routeLength } from '../lib/route.js';
import { fmtDist } from '../markers.js';
import { state as cloud, caps } from '../cloud.js';
import { readOnlyBanner } from './caseaccess.js';
import { editPhotoSheet, watchPhotos, PARTIAL_TEXT, personLabel, deletePhoto, photoImg, swapHtml, openLightbox, releaseUrls, pickAndUpload } from '../photos.js';
import { trackInTeam, trackColors, teamDateToIso, shortDate, cleanDate } from '../lib/trackTags.js';
import { notLoadedText } from '../lib/liveCase.js';
import { trackColorMode, pickTrackFiles, importTrackFiles, importMessage } from '../tracks.js';

// 分組的航跡：地圖頁匯入的航跡標了這個隊伍（日期也對得上）就列在分組底下，點了到地圖並移到那一條。
// 資料只有一份（本機 tracks／雲端 cases/{id}/tracks），這裡只是照隊伍挑出來顯示。
let onTracks = null;
async function loadTeamTracks(el, c) {
  const boxes = [...el.querySelectorAll('[data-team-tracks]')];
  if (!boxes.length) return;
  const tracks = await db.byCase('tracks', c.id);
  const colors = trackColors(tracks, trackColorMode());
  for (const box of boxes) {
    const team = c.teams[+box.dataset.teamTracks];
    box.innerHTML = tracks
      .filter((t) => trackInTeam(t, team, c.teams))
      .map(
        (t) => `<a class="route-link team-track" href="#/map?track=${encodeURIComponent(t.id)}" aria-label="在地圖上看航跡「${esc(t.name)}」">
          <span class="route-dot" style="background:${esc(colors.get(t.id))}"></span>
          <span style="flex:1;min-width:0"><b>${esc(t.name)}</b>
          <br><span class="muted small">航跡${cleanDate(t.date) ? `・${shortDate(t.date)}` : ''}・${t.cloudId ? '已分享' : '只在這支手機'}</span></span>
          ${icon('map')}</a>`
      )
      .join('');
  }
}

// 路線圖：別的 App 截的航跡／規劃圖，存成 kind=route 的照片。每張列出說明，上傳者或幹部以上可刪。
// 頁面開著時，別人上傳或刪除也會即時更新
let routePhotos = [];
let stopPhotos = null;
function drawRoutePhotos(el, list, partial, edit) {
  const box = el.querySelector('#routePhotos');
  if (!box) return;
  routePhotos = list.filter((p) => p.kind === 'route');
  swapHtml(box, routePhotos.length
    ? `<ul class="photo-admin">${routePhotos
        .map(
          (p) => `<li><button type="button" class="thumb" data-photo-view="${esc(p.id)}" aria-label="放大路線圖${p.caption ? `：${esc(p.caption)}` : ''}">${photoImg(p)}</button>
            <span style="flex:1;min-width:0">${esc(p.caption || '（沒有說明）')}
            <br><span class="muted small">${esc((p.created || '').slice(0, 10))}・${esc(personLabel(p))}</span></span>
            ${edit ? `<button type="button" class="btn small" data-photo-edit="${esc(p.id)}">編輯</button><button type="button" class="btn small danger" data-photo-del="${esc(p.id)}" aria-label="刪除路線圖">${icon('x')}</button>` : ''}</li>`
        )
        .join('')}</ul>`
    : `<p class="muted small">${partial ? PARTIAL_TEXT : `還沒有路線圖。${edit ? '可上傳其他 App 的航跡或規劃截圖。' : ''}`}</p>`);
}

// 讀資料期間又重畫或換到別頁了，這一次就不畫，不要蓋掉新的頁面
let renderToken = 0;
export function destroy() {
  renderToken++;
  stopPhotos?.();
  stopPhotos = null;
  releaseUrls();
  if (onTracks) window.removeEventListener('tracks-data', onTracks);
  onTracks = null;
}

const key = (c) => `checklist:${c.id}`;
// 正在存的勾選。重畫讀資料時舊畫面還能按，那時讀到的是按之前的內容，要改用這一份，剛按的勾選才不會不見
let saving = null; // { key, checked }
async function saveChecked(c, checked) {
  const mine = (saving = { key: key(c), checked });
  try {
    await kv.set(mine.key, checked);
  } finally {
    if (saving === mine) saving = null;
  }
}

export async function render(el, app) {
  const c = app.current;
  if (!c) return;
  const token = ++renderToken;
  const { edit } = caps(c);
  // 別人分享、改標的航跡同步進來時重列（在第一個 await 之前掛上，destroy 才一定卸得掉）
  if (onTracks) window.removeEventListener('tracks-data', onTracks);
  onTracks = (e) => e.detail === c.id && loadTeamTracks(el, c);
  window.addEventListener('tracks-data', onTracks);
  const trackCount = (await db.byCase('tracks', c.id)).length;
  // 勾選要最後讀，讀完到畫出來之間不能再等別的，否則等待期間按的勾選會不見
  let checked = (await kv.get(key(c))) || {};
  if (token !== renderToken) return;
  if (saving?.key === key(c)) checked = saving.checked;

  const byDate = c.teams.reduce((acc, t) => {
    (acc[t.date || '未指定日期'] ||= []).push(t);
    return acc;
  }, {});
  const dates = Object.keys(byDate);
  // 路線還沒從雲端下載：不要寫成「沒有路線」
  const tracksNote = c.teams.length ? notLoadedText(c, 'tracks', { online: navigator.onLine, signedIn: !!cloud.user, count: trackCount }) : '';
  const routesNote = notLoadedText(c, 'routes', { online: navigator.onLine, signedIn: !!cloud.user, count: c.routes.length });

  el.innerHTML = `
    <div class="stack">
      ${readOnlyBanner(c)}
      <section class="card" data-tour="radio">
        <h2>無線電</h2>
        <dl class="kv">
          <dt>公頻</dt><dd class="mono">${esc(c.radio.public) || '<span class="muted">未設定</span>'}</dd>
          <dt>小隊頻</dt><dd class="mono">${esc(c.radio.team) || '<span class="muted">未設定</span>'}</dd>
        </dl>
      </section>
      <section class="card" data-tour="teams">
        <h2>任務分組</h2>
        ${tracksNote ? `<p class="small" role="note">${esc(tracksNote)}</p>` : ''}
        ${
          dates.length
            ? dates
                .map(
                  (d, i) => `<details ${i === dates.length - 1 ? 'open' : ''} style="margin-top:${i ? 8 : 0}px">
                    <summary>${esc(d)}（${byDate[d].length} 組）</summary>
                    ${byDate[d]
                      .map(
                        (t) => `<div class="team"><b>${esc(t.name)}</b>${t.channel ? ` <span class="chip muted">${esc(t.channel)}</span>` : ''}
                          ${t.members ? `<div class="who">${esc(t.members)}</div>` : ''}
                          ${t.area ? `<div>負責：${esc(t.area)}</div>` : ''}
                          ${t.note ? `<div class="muted small">${linkify(t.note)}</div>` : ''}
                          ${t.name ? `<div data-team-tracks="${c.teams.indexOf(t)}"></div>
                          ${edit ? `<div class="btn-row" style="margin-top:6px"><button type="button" class="btn small" data-attach-track="${c.teams.indexOf(t)}" aria-label="替「${esc(t.name)}」附上軌跡檔">${icon('route', { size: 18 })}附軌跡檔</button></div>` : ''}` : ''}</div>`
                      )
                      .join('')}
                  </details>`
                )
                .join('')
            : '<p class="muted">尚無分組資料</p>'
        }
      </section>
      <section class="card" data-tour="routes">
        <h2>搜救路線</h2>
        ${routesNote ? `<p class="small" role="note">${esc(routesNote)}</p>` : ''}
        ${
          c.routes.length
            ? c.routes
                .map(
                  (r) => `<a class="team route-link" href="#/map?route=${encodeURIComponent(r.id)}">
                    <span class="route-dot" style="background:${esc(r.color || '#e11d48')}"></span>
                    <span style="flex:1"><b>${esc(r.name)}</b>${r.team ? `<span class="who">　${esc(r.team)}</span>` : ''}
                    <br><span class="muted small">${fmtDist(routeLength(r.points))}・${r.points.length} 點${r.note ? `・${esc(r.note)}` : ''}</span></span>
                    ${icon('map')}</a>`
                )
                .join('')
            : routesNote ? '' : `<p class="muted">尚未規劃路線。${edit ? '到「地圖」按路線按鈕，點地圖即可畫出搜救路線（離線也可以）。' : ''}</p>`
        }
        ${cloud.user ? `<h3 style="margin-top:12px">路線圖</h3><div id="routePhotos"><p class="muted small">讀取中…</p></div>
          ${edit ? `<div class="btn-row" style="margin-top:8px"><button type="button" class="btn small" id="addRoutePhoto">${icon('camera', { size: 18 })}上傳路線圖</button></div>` : ''}` : ''}
      </section>
      <div id="checklists" class="stack"></div>
      <div class="btn-row">${edit ? '<a class="btn" href="#/case">編輯裝備清單</a>' : ''}${has(c.checklist) ? '<button class="btn danger" id="resetBtn">重置所有勾選</button>' : ''}</div>
      <p class="muted small" style="text-align:center">勾選狀態只存在這支手機。</p>
    </div>`;

  loadTeamTracks(el, c);
  // 附軌跡檔：跟地圖頁匯入航跡是同一套，只是順便標上這個分組的隊伍與日期
  el.querySelectorAll('[data-attach-track]').forEach((b) => {
    b.onclick = async () => {
      const team = c.teams[+b.dataset.attachTrack];
      const files = await pickTrackFiles();
      if (!files.length) return;
      b.disabled = true;
      const res = await importTrackFiles(c, files, { team: team.name, date: teamDateToIso(team.date) });
      b.disabled = false;
      const msg = importMessage(res);
      toast(msg.text, msg.ms);
      // 匯入期間畫面可能已經因為雲端同步重畫過：發事件讓「現在這一版」的畫面自己重列，不用這裡的舊案件資料
      window.dispatchEvent(new CustomEvent('tracks-data', { detail: c.id }));
    };
  });

  stopPhotos?.();
  stopPhotos = watchPhotos(c.id, (list, partial) => drawRoutePhotos(el, list, partial, edit));
  el.querySelector('#addRoutePhoto')?.addEventListener('click', () => pickAndUpload(c.id, 'route', { caption: '', placeholder: '例如：第一組 上午' }));
  el.querySelector('#routePhotos')?.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-photo-view],[data-photo-edit],[data-photo-del]');
    if (!b) return;
    if (b.dataset.photoView) return openLightbox(routePhotos.find((p) => p.id === b.dataset.photoView), routePhotos);
    if (b.dataset.photoEdit) {
      const p = routePhotos.find((item) => item.id === b.dataset.photoEdit);
      return p && editPhotoSheet(c.id, p);
    }
    const photo = routePhotos.find((p) => p.id === b.dataset.photoDel);
    if (!photo || !(await confirmBox('刪除這張路線圖？全隊都會移除。'))) return;
    try {
      await deletePhoto(c.id, photo);
    } catch (err) {
      return toast(err.code === 'permission-denied' ? '只能刪除自己上傳的路線圖（幹部和管理員可刪全部）' : `刪除失敗：${err.message}`, 5000);
    }
  });

  const lists = el.querySelector('#checklists');
  const draw = () => {
    lists.innerHTML = c.checklist
      .map((g, gi) => {
        const done = g.items.filter((it) => checked[it.id]).length;
        return `<section class="card">
          <h2>${esc(g.group)} <span class="muted small" style="margin-left:auto">${done}/${g.items.length}</span></h2>
          <div class="progress"><div style="width:${g.items.length ? (done / g.items.length) * 100 : 0}%"></div></div>
          ${g.items.map((it) => `<label class="check ${checked[it.id] ? 'done' : ''}"><input type="checkbox" data-id="${esc(it.id)}" ${checked[it.id] ? 'checked' : ''}><span>${esc(it.text)}</span></label>`).join('')}
        </section>`;
      })
      .join('');
  };
  draw();

  lists.addEventListener('change', async (e) => {
    const id = e.target.dataset.id;
    if (!id) return;
    checked = { ...checked, [id]: e.target.checked };
    await saveChecked(c, checked);
    draw();
  });
  el.querySelector('#resetBtn')?.addEventListener('click', async () => {
    if (!(await confirmBox('清除所有勾選？'))) return;
    checked = {};
    await saveChecked(c, checked);
    draw();
  });
}
