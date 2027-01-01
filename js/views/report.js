// 案件匯出：#/report?id=…&type=assist|archive
//   assist（預設）：協勤紀錄草稿，給總會申請民力協勤補助；不含個資、不放失聯者與敏感照片
//   archive：存檔版，案件全部資料，只在隊內存檔
// 頁面本身就是 PDF 的列印版面；「列印／儲存為 PDF」叫出瀏覽器列印，「下載 Word」用 vendor/docx 產生 .docx。
// 幹部以上能進來；入口在案件目錄的「⋯」選單。
import * as log from '../log.js';
import { esc, nl2br, toast, downloadFile } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { normalizeCase } from '../lib/caseSchema.js';
import { buildArchive, buildAssistReport } from '../lib/report.js';
import { toDocx, THUMB_ONLY } from '../export/docx.js';
import { renderPdf } from '../export/pdfRender.js';
import { HELD, TESTERS_ONLY } from '../config.js';
import { isLoaded } from '../lib/liveCase.js';
import { isStaff, freshRoutes, state as cloud } from '../cloud.js';
import { listMarks } from '../marks.js';
import { listPhotosForExport, photoUrl, releaseUrls } from '../photos.js';
import { APP_VERSION } from '../version.js';

const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const TYPES = {
  assist: {
    label: '協勤紀錄',
    build: buildAssistReport,
    hint: '草稿：給總會申請協勤補助用，不含失聯者個資與失聯者照片。送出前請在 Word 檢查文字與照片：遺體等敏感照片、失聯者全名、尋獲時的傷勢描述要刪改；不是本隊出勤的日子也請刪掉。',
  },
  archive: {
    label: '存檔版',
    build: buildArchive,
    hint: '內容含失聯者與通報人個資、敏感照片，只在隊內存檔，不要外傳。',
  },
};
// iPhone 主畫面 App 不能列印（window.print() 沒反應），改在 App 裡畫成 PDF。網址加 &pdf=image 可在電腦上試這條路。
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || !!navigator.standalone;
let restoreTitle = null;
// 每次 render 拿一個號碼；await 回來時號碼不同（換頁、切換種類）就放棄，不蓋掉後來的畫面
let renderToken = 0;

const fieldsHtml = (rows) => `<table class="kv-table"><tbody>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${nl2br(v)}</td></tr>`).join('')}</tbody></table>`;

function imgHtml(photo, alt) {
  try {
    const which = photo?.image ? 'image' : photo?.imageMissing && photo.thumb ? 'thumb' : null;
    return which ? `<img src="${photoUrl(photo, which)}" alt="${esc(alt || '照片')}">${which === 'thumb' ? `<p class="muted small">${THUMB_ONLY}</p>` : ''}` : '';
  } catch {
    return '';
  }
}

// 敏感照片在螢幕上先遮住（跟 App 其他地方一樣），點一下才顯示；列印／PDF 時照常印出
function sensitiveHtml(img) {
  if (!img) return '';
  return `<div class="report-sens"><button type="button" class="sens-cover" data-reveal aria-label="顯示敏感照片">${icon('eyeOff', { size: 22 })}<span>敏感照片，點一下顯示</span></button>${img}</div>`;
}

function photoHtml(it) {
  const img = imgHtml(it.photo, it.caption);
  return `<figure>${(it.sensitive ? sensitiveHtml(img) : img) || '<p class="muted">（照片讀取失敗）</p>'}
    <figcaption>${it.sensitive ? '<span class="chip warn">敏感</span> ' : ''}<b>${esc(it.caption || '（無說明）')}</b>${it.info ? `<br><span class="muted small">${esc(it.info)}</span>` : ''}</figcaption></figure>`;
}

// 協勤紀錄的一列圖（一張置中或兩張並排），圖說在整列下面一行、靠左
function figureRowHtml(row) {
  const figs = row.items.map((it) => `<figure>${imgHtml(it.photo, it.photo.caption) || '<p class="muted">（照片讀取失敗）</p>'}</figure>`).join('');
  return `<div class="report-figrow"><div class="report-figs${row.items.length === 1 ? ' single' : ''}">${figs}</div><p class="report-figcap">${esc(row.caption)}</p></div>`;
}

function blockHtml(b) {
  switch (b.type) {
    case 'fields':
      return fieldsHtml(b.rows);
    case 'text':
      return `<p>${nl2br(b.text)}</p>`;
    case 'heading':
      return `<h3>${esc(b.text)}</h3>`;
    case 'list':
      return `<ul>${b.items.map((t) => `<li>${nl2br(t)}</li>`).join('')}</ul>`;
    case 'table':
      return `<table><thead><tr>${b.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((v) => `<td>${nl2br(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    case 'note':
      return `<p class="muted"><i>${esc(b.text)}</i></p>`;
    case 'photos':
      return b.groups.map((g) => `<h3>${esc(g.label)}</h3><div class="report-photos">${g.items.map(photoHtml).join('')}</div>`).join('');
    case 'figures':
      return b.rows.map(figureRowHtml).join('');
    default:
      return '';
  }
}

function reportHtml(m) {
  const opening =
    m.kind === 'assist'
      ? `<h1 class="report-title">${m.org ? `${esc(m.org)}<br>` : ''}${esc(m.title)}</h1>
         ${m.subtitle ? `<p class="report-subtitle">${esc(m.subtitle)}</p>` : ''}`
      : `<h1>${esc(m.title)}</h1><p class="report-notice">${esc(m.notice)}</p>${fieldsHtml(m.cover)}`;
  const body = `${opening}
    ${m.sections.map((s) => `<section>${s.title ? `<h2>${esc(s.title)}</h2>` : ''}${s.blocks.map(blockHtml).join('')}</section>`).join('')}`;
  // 頁首要每頁都印：放進外框表格的 thead，瀏覽器列印時會在每一頁重複（跟 Word 的頁首一樣）
  if (!m.header) return `<article class="report report-${m.kind}">${body}</article>`;
  return `<article class="report report-${m.kind}"><table class="report-frame">
    <thead><tr><td><p class="report-header">${esc(m.header)}</p></td></tr></thead>
    <tbody><tr><td>${body}</td></tr></tbody>
  </table></article>`;
}

export async function render(el) {
  const token = ++renderToken;
  const stale = () => token !== renderToken;
  if (!isStaff()) {
    // 剛開啟 App 時角色還在讀取，讀到後 app.js 會重畫這頁
    const checking = cloud.user && !cloud.role && cloud.status !== 'signed-out';
    el.innerHTML = `<div class="card empty"><p>${checking ? '確認權限中…' : '只有幹部和管理員可以匯出案件'}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const id = params.get('id');
  const type = TYPES[params.get('type')] ? params.get('type') : 'assist';
  const T = TYPES[type];
  const imagePdf = params.get('pdf') === 'image' || (isIOS() && isStandalone());
  // 先清掉畫面：切換種類時舊的「下載 Word」不能還按得到（以免把存檔版當協勤紀錄送出）
  el.innerHTML = `<p class="muted" style="text-align:center">整理${esc(T.label)}中…</p>`;
  // 存檔版會列出路線：沒有即時同步的案件先向雲端讀最新的，讀不到就在檔案裡註明
  const before = id && (await db.get('cases', id));
  const routesPartial = type === 'archive' && !!before && (before._sync?.source === 'cloud' ? (HELD && before._localEdit) || !(await freshRoutes(id)) : !isLoaded(before, 'routes'));
  if (stale()) return;
  const raw = id && (await db.get('cases', id));
  if (stale()) return;
  if (!raw) {
    el.innerHTML = `<div class="card empty"><p>找不到這個案件</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const c = normalizeCase(raw);
  // 照片讀取失敗時傳 null，檔案裡會註明「照片未讀取」，不會誤寫成「沒有照片」
  let shared = { marksPartial: type === 'archive' && c._sync?.source === 'cloud' };
  if (shared.marksPartial && cloud.user) {
    try { shared = await listMarks(c.id); }
    catch (err) { log.warn('匯出', '讀取標記失敗', err.message); }
  }
  let photos = null;
  let photosPartial = false;
  if (cloud.user && c._sync?.source === 'cloud') {
    try {
      const r = await listPhotosForExport(c.id);
      photos = r.list;
      photosPartial = r.fromCache;
    } catch (e) {
      log.warn('匯出', '讀取照片失敗', e.message);
    }
  }
  if (stale()) return;
  let model;
  try {
    model = T.build(c, photos, { exportedAt: new Date(), exportedBy: cloud.user?.email || '', version: APP_VERSION, photosPartial, routesPartial, ...shared });
  } catch (e) {
    log.error('匯出', '整理案件內容失敗', e.message);
    el.innerHTML = `<div class="card empty"><p>整理案件內容失敗：${esc(e.message)}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }

  el.innerHTML = `
    <div class="report-tools stack">
      <h1 style="font-size:1.3rem">匯出：${esc(c.meta.name)}</h1>
      <div class="seg" role="group" aria-label="匯出種類">${Object.entries(TYPES)
        .map(([k, t]) => `<button type="button" class="btn small" data-type="${k}" aria-pressed="${k === type}">${t.label}</button>`)
        .join('')}</div>
      <p class="small ${type === 'assist' ? '' : 'muted'}">${esc(T.hint)}</p>
      ${routesPartial ? '<p class="small" style="color:var(--danger)">路線沒能從雲端讀到最新的，這份檔案裡的路線可能不完整。請連上網路後重新打開這一頁。</p>' : ''}
      <div class="btn-row">
        <button type="button" class="btn primary" id="printPdf">${icon('download', { size: 18 })}${imagePdf ? '產生 PDF' : '列印／儲存為 PDF'}</button>
        <button type="button" class="btn primary" id="sharePdf" hidden>${icon('download', { size: 18 })}分享／儲存 PDF</button>
        <button type="button" class="btn" id="saveDocx">${icon('download', { size: 18 })}下載 Word</button>
      </div>
      <p class="small muted">${
        imagePdf
          ? 'PDF：按「產生 PDF」，好了再按「分享／儲存 PDF」，選「儲存到檔案」。每頁是圖片，文字不能選取。'
          : 'PDF：在列印畫面的「目的地」選「儲存為 PDF」。iPhone 在列印畫面點分享 →「儲存到檔案」。'
      }</p>
    </div>
    ${reportHtml(model)}`;

  el.querySelectorAll('[data-reveal]').forEach((b) => {
    b.onclick = () => b.parentElement.classList.add('revealed');
  });

  el.querySelectorAll('[data-type]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.type === type) return;
      params.set('type', b.dataset.type);
      history.replaceState(null, '', `#/report?${params}`);
      releaseUrls();
      render(el);
    };
  });

  const pdfBtn = el.querySelector('#printPdf');
  if (imagePdf) pdfBtn.onclick = () => makeImagePdf(el, model, T, c, pdfBtn, stale);
  else pdfBtn.onclick = () => {
    const old = document.title;
    document.title = (TESTERS_ONLY ? '【測試】' : '') + model.fileBase;
    restoreTitle = () => {
      document.title = old;
      restoreTitle = null;
    };
    window.addEventListener('afterprint', () => restoreTitle?.(), { once: true });
    log.info('匯出', `${T.label} PDF（列印）`, c.meta.name);
    window.print();
  };

  const docxBtn = el.querySelector('#saveDocx');
  docxBtn.onclick = async () => {
    docxBtn.disabled = true;
    toast('Word 產生中…');
    try {
      const lib = await import('../../vendor/docx/docx.mjs');
      const blob = await toDocx(model, lib, (p) => (p.image || (p.imageMissing && p.thumb))?.toUint8Array?.() ?? null);
      downloadFile(`${model.fileBase}.docx`, blob, DOCX_TYPE);
      log.info('匯出', `${T.label} Word`, `${c.meta.name}・${Math.round(blob.size / 1024)} KB`);
      toast('已下載 Word');
    } catch (e) {
      log.warn('匯出', 'Word 產生失敗', e.message);
      toast(`Word 產生失敗：${e.message}`, 5000);
    } finally {
      docxBtn.disabled = false;
    }
  };
}

// 不能列印時：在 App 裡畫成 PDF。產生要幾秒，iOS 的分享選單一定要使用者再按一下才叫得出來，所以好了之後換成「分享／儲存 PDF」按鈕。
async function makeImagePdf(el, model, T, c, pdfBtn, stale) {
  pdfBtn.disabled = true;
  const label = pdfBtn.innerHTML;
  try {
    const { default: html2canvas } = await import('../../vendor/html2canvas/html2canvas.esm.js');
    const article = el.querySelector('article.report');
    const blob = await renderPdf(article, model, html2canvas, {
      onProgress: (n, total) => {
        pdfBtn.textContent = `PDF 產生中… ${n}/${total} 頁`;
      },
    });
    if (stale()) return;
    const name = `${model.fileBase}.pdf`;
    const file = new File([blob], name, { type: 'application/pdf' });
    log.info('匯出', `${T.label} PDF（App 內產生）`, `${c.meta.name}・${Math.round(blob.size / 1024)} KB`);
    const shareBtn = el.querySelector('#sharePdf');
    pdfBtn.hidden = true;
    shareBtn.hidden = false;
    toast('PDF 好了，按「分享／儲存 PDF」');
    shareBtn.onclick = async () => {
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: model.title });
        } catch (e) {
          if (e.name !== 'AbortError') {
            log.warn('匯出', 'PDF 分享失敗', e.message);
            toast(`分享失敗：${e.message}`, 5000);
          }
        }
      } else downloadFile(name, blob, 'application/pdf');
    };
  } catch (e) {
    log.warn('匯出', 'PDF 產生失敗', e.message);
    if (!stale()) toast(`PDF 產生失敗：${e.message}`, 5000);
  } finally {
    pdfBtn.disabled = false;
    pdfBtn.innerHTML = label;
  }
}

export function destroy() {
  renderToken++;
  restoreTitle?.();
  releaseUrls();
}
