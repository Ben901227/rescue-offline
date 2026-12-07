// 案件匯出：#/report?id=…&type=assist|archive
//   assist（預設）：協勤紀錄草稿，給總會申請民力協勤補助；不含個資、不放失聯者與敏感照片
//   archive：存檔版，案件全部資料，只在隊內存檔
// 頁面本身就是 PDF 的列印版面；「列印／儲存為 PDF」叫出瀏覽器列印，「下載 Word」用 vendor/docx 產生 .docx。
// 只有管理員能進來；入口在案件目錄的「⋯」選單。
import * as log from '../log.js';
import { esc, nl2br, toast, downloadFile } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { normalizeCase } from '../lib/caseSchema.js';
import { buildArchive, buildAssistReport } from '../lib/report.js';
import { toDocx } from '../export/docx.js';
import { isAdmin, state as cloud } from '../cloud.js';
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
let restoreTitle = null;
// 每次 render 拿一個號碼；await 回來時號碼不同（換頁、切換種類）就放棄，不蓋掉後來的畫面
let renderToken = 0;

const fieldsHtml = (rows) => `<table class="kv-table"><tbody>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${nl2br(v)}</td></tr>`).join('')}</tbody></table>`;

function imgHtml(photo, alt) {
  try {
    return photo?.image ? `<img src="${photoUrl(photo, 'image')}" alt="${esc(alt || '照片')}">` : '';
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

function figureHtml(it) {
  return `<figure>${imgHtml(it.photo, it.caption) || '<p class="muted">（照片讀取失敗）</p>'}
    <figcaption><b>${esc([it.label, it.caption].filter(Boolean).join('　'))}</b></figcaption></figure>`;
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
      return `<div class="report-figs">${b.items.map(figureHtml).join('')}</div>`;
    default:
      return '';
  }
}

function reportHtml(m) {
  const opening =
    m.kind === 'assist'
      ? `${m.org ? `<p class="report-org">${esc(m.org)}</p>` : ''}
         <h1>${esc(m.title)}</h1>
         ${m.subtitle ? `<p class="report-subtitle">${esc(m.subtitle)}</p>` : ''}`
      : `<h1>${esc(m.title)}</h1><p class="report-notice">${esc(m.notice)}</p>${fieldsHtml(m.cover)}`;
  const body = `${opening}
    ${m.sections.map((s) => `<section><h2>${esc(s.title)}</h2>${s.blocks.map(blockHtml).join('')}</section>`).join('')}`;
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
  if (!isAdmin()) {
    // 剛開啟 App 時角色還在讀取，讀到後 app.js 會重畫這頁
    const checking = cloud.user && !cloud.role && cloud.status !== 'signed-out';
    el.innerHTML = `<div class="card empty"><p>${checking ? '確認管理員權限中…' : '只有管理員可以匯出案件'}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const id = params.get('id');
  const type = TYPES[params.get('type')] ? params.get('type') : 'assist';
  const T = TYPES[type];
  // 先清掉畫面：切換種類時舊的「下載 Word」不能還按得到（以免把存檔版當協勤紀錄送出）
  el.innerHTML = `<p class="muted" style="text-align:center">整理${esc(T.label)}中…</p>`;
  const raw = id && (await db.get('cases', id));
  if (stale()) return;
  if (!raw) {
    el.innerHTML = `<div class="card empty"><p>找不到這個案件</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const c = normalizeCase(raw);
  // 照片讀取失敗時傳 null，檔案裡會註明「照片未讀取」，不會誤寫成「沒有照片」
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
    model = T.build(c, photos, { exportedAt: new Date(), exportedBy: cloud.user?.email || '', version: APP_VERSION, photosPartial });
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
      <div class="btn-row">
        <button type="button" class="btn primary" id="printPdf">${icon('download', { size: 18 })}列印／儲存為 PDF</button>
        <button type="button" class="btn" id="saveDocx">${icon('download', { size: 18 })}下載 Word</button>
      </div>
      <p class="small muted">PDF：在列印畫面的「目的地」選「儲存為 PDF」。iPhone 在列印畫面點分享 →「儲存到檔案」。</p>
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

  el.querySelector('#printPdf').onclick = () => {
    const old = document.title;
    document.title = model.fileBase;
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
      const blob = await toDocx(model, lib, (p) => p.image?.toUint8Array?.() ?? null);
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

export function destroy() {
  renderToken++;
  restoreTitle?.();
  releaseUrls();
}
