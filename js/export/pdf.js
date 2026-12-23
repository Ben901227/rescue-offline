// iPhone 主畫面 App 不能列印（window.print() 沒反應），改成在 App 裡把匯出頁畫成圖片、組成 PDF。
// 這裡只放純函式（分頁點、組 PDF 檔），不碰 DOM，node 測試也能跑；畫圖在 js/export/pdfRender.js。

export const A4 = { width: 595.28, height: 841.89 }; // PDF 單位（pt），210 × 297 mm

// 依「不可切開的區塊」（段落、表格列、照片…）決定每頁從哪裡切。
// atoms：[{ top, bottom, keepWithNext }]，keepWithNext（標題）會跟下一個區塊黏在一起，不會單獨落在頁尾。
// 回傳 [[開始, 結束], …]；區塊比一頁還高時只好在頁高處硬切。
export function pageBreaks(atoms, total, pageH) {
  const spans = atoms.map((a, i) => (a.keepWithNext && atoms[i + 1] ? { top: a.top, bottom: Math.max(a.bottom, atoms[i + 1].bottom) } : a));
  const safe = (b) => !spans.some((s) => s.top < b && s.bottom > b);
  const cuts = [...new Set(atoms.flatMap((a) => [a.top, a.bottom]))].sort((x, y) => x - y);
  const pages = [];
  let start = 0;
  for (;;) {
    if (total - start <= pageH) {
      pages.push([start, Math.max(start, total)]);
      return pages;
    }
    const limit = start + pageH;
    let end = limit;
    for (let k = cuts.length - 1; k >= 0; k--) {
      const c = cuts[k];
      if (c > limit) continue;
      if (c <= start) break;
      if (safe(c)) {
        end = c;
        break;
      }
    }
    pages.push([start, end]);
    start = end;
  }
}

const PT_PER_MM = 72 / 25.4;

// 把排版畫面上連結的位置換成這一頁 PDF 上的可點區域。
// anchors：[{ url, left, top, right, bottom }]（CSS px，相對於內文左上角）；range：這頁的 [開始, 結束]。
// 連結垂直中心落在這頁的才算；回傳 [{ url, rect: [x1, y1, x2, y2] }]（pt，PDF 原點在左下）。
export function pageLinks(anchors, [start, end], { pxPerMm, margin }) {
  const x = (px) => +((margin + px / pxPerMm) * PT_PER_MM).toFixed(2);
  const y = (px) => +(A4.height - (margin + (px - start) / pxPerMm) * PT_PER_MM).toFixed(2);
  return anchors
    .filter((a) => /^https?:/i.test(a.url) && a.right > a.left && a.bottom > a.top)
    .filter((a) => {
      const mid = (a.top + a.bottom) / 2;
      return mid >= start && mid < end;
    })
    .map((a) => ({ url: a.url, rect: [x(a.left), y(a.bottom), x(a.right), y(a.top)] }));
}

// PDF 字串：跳脫反斜線與括號，非 ASCII 先轉成 %XX
const pdfString = (s) => `(${s.replace(/[^\x20-\x7e]/g, (c) => encodeURIComponent(c)).replace(/[\\()]/g, (c) => `\\${c}`)})`;

// 每頁一張 JPEG，鋪滿 A4。pages：[{ jpeg: Uint8Array, width, height, links? }]（像素；links 來自 pageLinks）
export function makePdf(pages) {
  const enc = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);
  const chunks = [];
  let size = 0;
  const put = (x) => {
    const u = typeof x === 'string' ? enc(x) : x;
    chunks.push(u);
    size += u.length;
  };
  const offsets = [];
  const obj = (n, body) => {
    offsets[n] = size;
    put(`${n} 0 obj\n`);
    body();
    put('\nendobj\n');
  };

  const W = A4.width.toFixed(2);
  const H = A4.height.toFixed(2);
  // 物件編號：1 目錄、2 頁面樹，之後每頁 3 個（頁、內容、圖）
  const pageNo = (i) => 3 + i * 3;
  put('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Kids [${pages.map((_, i) => `${pageNo(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`));
  pages.forEach((p, i) => {
    const n = pageNo(i);
    const annots = (p.links || []).map((l) => `<< /Type /Annot /Subtype /Link /Rect [${l.rect.join(' ')}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(l.url)} >> >>`);
    const annotsKey = annots.length ? ` /Annots [${annots.join(' ')}]` : '';
    obj(n, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R${annotsKey} >>`));
    const content = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(n + 1, () => put(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(n + 2, () => {
      put(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
      put(p.jpeg);
      put('\nendstream');
    });
  });
  const count = pageNo(pages.length);
  const xrefAt = size;
  put(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let n = 1; n < count; n++) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
