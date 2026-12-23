// 把匯出頁（article.report）畫成 A4 圖片、組成 PDF。給不能列印的 iPhone 主畫面 App 用。
// 做法：複製一份到畫面外、排成 A4 內文寬度，量出段落／表格列／照片的位置決定分頁點，
// 每頁用 html2canvas 截一段，再畫上頁首與頁碼。每頁分開截圖，iPhone 的 canvas 大小上限才不會爆。
import { pageBreaks, pageLinks, makePdf } from './pdf.js';

const PX_PER_MM = 4; // 排版用：1 mm = 4 CSS px，內文寬 180 mm = 720 px
const MARGIN = 15; // mm，跟列印的 @page margin 一樣
const ATOMS = 'h1, h2, h3, p, li, tr, figure, .report-figrow';
const FONT = "-apple-system, 'PingFang TC', 'Noto Sans TC', 'Microsoft JhengHei', sans-serif";

// 頁碼文字，跟 Word 版一致
export function footerText(model, n) {
  return model.kind === 'assist' ? `${model.footer}　／　${n}` : `${model.footer}・第 ${n} 頁`;
}

export async function renderPdf(article, model, html2canvas, { scale = 2, onProgress } = {}) {
  const contentW = (210 - 2 * MARGIN) * PX_PER_MM;
  const contentH = (297 - 2 * MARGIN) * PX_PER_MM;
  const host = document.createElement('div');
  host.className = 'pdf-render';
  host.style.cssText = `position:absolute; left:-20000px; top:0; width:${contentW}px;`;
  const clone = article.cloneNode(true);
  // 存檔版的敏感照片在畫面上是遮住的；PDF 跟列印一樣照常放
  clone.querySelectorAll('.report-sens').forEach((s) => s.classList.add('revealed'));
  host.append(clone);
  document.body.append(host);
  // 報告的版面不跟著「字的大小」放大（App 用 rem），產生 PDF 時先換回標準字級，結束再還原
  const font = document.documentElement.dataset.font;
  delete document.documentElement.dataset.font;
  try {
    await Promise.all([...clone.querySelectorAll('img')].map((img) => img.decode().catch(() => {})));
    const base = clone.getBoundingClientRect().top;
    const atoms = [...clone.querySelectorAll(ATOMS)]
      // 頁首外框表格的列包住整份內容，不能當成「不可切開」
      .filter((el) => !(el.tagName === 'TR' && el.closest('table')?.classList.contains('report-frame')))
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top - base, bottom: r.bottom - base, keepWithNext: /^H[1-3]$/.test(el.tagName) };
      })
      .filter((a) => a.bottom > a.top)
      .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
    const total = Math.ceil(clone.getBoundingClientRect().height);
    const ranges = pageBreaks(atoms, total, contentH);
    // 連結的位置（折行的連結每一段各一塊），PDF 上才點得到
    const baseLeft = clone.getBoundingClientRect().left;
    const anchors = [...clone.querySelectorAll('a[href]')].flatMap((a) =>
      [...a.getClientRects()].map((r) => ({ url: a.href, left: r.left - baseLeft, right: r.right - baseLeft, top: r.top - base, bottom: r.bottom - base }))
    );

    const pages = [];
    for (let i = 0; i < ranges.length; i++) {
      onProgress?.(i + 1, ranges.length);
      const [start, end] = ranges[i];
      const shot = await html2canvas(clone, {
        scale,
        backgroundColor: '#ffffff',
        logging: false,
        // 分頁點常落在小數像素上，下一列照片的上緣會淡淡染到前一排像素；
        // 分頁點都在區塊間的空白，所以每頁（最後一頁除外）往前少截 1 px，才不會在頁尾多一條細線
        y: Math.floor(start),
        width: contentW,
        height: Math.max(1, Math.floor(end) - Math.floor(start) - (i < ranges.length - 1 ? 1 : 0)),
        // 只畫這份複本，App 其他畫面略過（快很多）
        ignoreElements: (node) => node.parentElement === document.body && node !== host,
      });
      pages.push({ ...(await pageJpeg(shot, model, i + 1, scale)), links: pageLinks(anchors, ranges[i], { pxPerMm: PX_PER_MM, margin: MARGIN }) });
      shot.width = shot.height = 0;
    }
    return new Blob([makePdf(pages)], { type: 'application/pdf' });
  } finally {
    if (font) document.documentElement.dataset.font = font;
    host.remove();
  }
}

// 一整頁 A4：白底、內文貼在邊界內，上面頁首、下面頁碼
async function pageJpeg(shot, model, n, scale) {
  const k = PX_PER_MM * scale;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(210 * k);
  canvas.height = Math.round(297 * k);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(shot, Math.round(MARGIN * k), Math.round(MARGIN * k));
  ctx.fillStyle = model.kind === 'assist' ? '#000' : '#666';
  ctx.font = `${Math.round(2.8 * k)}px ${FONT}`;
  ctx.textBaseline = 'middle';
  if (model.header) {
    // 協勤紀錄的頁首照範本用粗體
    if (model.kind === 'assist') ctx.font = `700 ${Math.round(2.8 * k)}px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillText(model.header, MARGIN * k, (MARGIN / 2) * k);
    ctx.font = `${Math.round(3 * k)}px ${FONT}`;
  }
  ctx.textAlign = model.kind === 'assist' ? 'right' : 'center';
  ctx.fillText(footerText(model, n), model.kind === 'assist' ? (210 - MARGIN) * k : 105 * k, (297 - MARGIN / 2) * k);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  const width = canvas.width;
  const height = canvas.height;
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('畫面轉成圖片失敗');
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width, height };
}
