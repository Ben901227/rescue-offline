// 把匯出內容模型（js/lib/report.js）轉成 Word（.docx）。
// docx 套件由呼叫端傳入（瀏覽器端用 import() 從 vendor/docx 載入），這裡不直接 import，node 測試也能用同一份程式。

import { splitLinks } from '../lib/linkify.js';

const IMG_WIDTH = 450; // 版面寬約 6.3 吋，照片寬 450px
const BORDER = { style: 'single', size: 4, color: 'BBBBBB' };
const BORDERS = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER, insideHorizontal: BORDER, insideVertical: BORDER };
const NONE = { style: 'none', size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const FIG_WIDTH = 290; // 協勤紀錄一列兩張，每張寬 290px
const FIG_MAX_H = 380; // 約 10 cm，一頁至少放得下一列圖加圖說
const IMG_MAX_H = 600; // 存檔版單張照片的高度上限

// 從 JPEG 的 SOF 標記讀寬高；讀不到回傳 null
export function jpegSize(bytes) {
  if (!bytes || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const h = (bytes[i + 5] << 8) | bytes[i + 6];
      const w = (bytes[i + 7] << 8) | bytes[i + 8];
      return w && h ? { w, h } : null;
    }
    i += 2 + len;
  }
  return null;
}

// 依比例縮到寬不超過 maxW、高不超過 maxH（手機長截圖不會撐滿一整頁）
export function fitSize({ w, h }, maxW, maxH) {
  const k = Math.min(maxW / w, maxH / h);
  return { width: Math.round(w * k), height: Math.round(h * k) };
}

export async function toDocx(model, lib, readImage) {
  const { Document, Packer, Paragraph, TextRun, ExternalHyperlink, HeadingLevel, Table, TableRow, TableCell, WidthType, ImageRun, Header, Footer, PageNumber, AlignmentType } = lib;

  // 文字依換行拆成多個 run，Word 才會保留換行
  const runs = (text, opt = {}) =>
    String(text ?? '')
      .split('\n')
      .flatMap((line, i) => {
        const parts = splitLinks(line);
        if (!parts.length) parts.push({ text: '' });
        return parts.map((p, j) => {
          const run = new TextRun({ text: p.text, break: i && !j ? 1 : 0, ...opt, ...(p.url ? { color: '0563C1', underline: {} } : {}) });
          return p.url ? new ExternalHyperlink({ link: p.url, children: [run] }) : run;
        });
      });
  const para = (text, opt = {}) => new Paragraph({ children: runs(text, opt) });
  const cell = (text, { bold = false, width } = {}) =>
    new TableCell({ children: [new Paragraph({ children: runs(text, { bold }) })], ...(width ? { width: { size: width, type: WidthType.PERCENTAGE } } : {}) });
  const table = (head, rows, widths) =>
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: BORDERS,
      rows: [
        ...(head ? [new TableRow({ tableHeader: true, children: head.map((h, i) => cell(h, { bold: true, width: widths?.[i] })) })] : []),
        ...rows.map((r) => new TableRow({ children: r.map((v, i) => cell(v, { bold: !head && i === 0, width: widths?.[i] })) })),
      ],
    });
  const spacer = () => new Paragraph({ text: '' });

  // 照片段落；讀不到就寫一行說明，不讓整份匯出失敗
  function image(photo, width, alignment, maxH = IMG_MAX_H) {
    let data = null;
    try {
      data = readImage(photo);
    } catch {
      data = null;
    }
    if (!data || !data.length) return new Paragraph({ alignment, children: runs('（照片讀取失敗）', { italics: true, color: '888888' }) });
    const size = jpegSize(data) || { w: 4, h: 3 };
    return new Paragraph({ alignment, children: [new ImageRun({ type: 'jpg', data, transformation: fitSize(size, width, maxH) })] });
  }

  // 協勤紀錄的圖：兩欄無框表格，一列兩張，圖說「圖 n　說明」置中
  function figures(items) {
    const cellOf = (it) =>
      new TableCell({
        width: { size: 50, type: WidthType.PERCENTAGE },
        borders: NO_BORDERS,
        children: it
          ? [image(it.photo, FIG_WIDTH, AlignmentType.CENTER, FIG_MAX_H), new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: [it.label, it.caption].filter(Boolean).join('　'), bold: true, size: 18 })] })]
          : [new Paragraph({ text: '' })],
      });
    const rows = [];
    for (let k = 0; k < items.length; k += 2) rows.push(new TableRow({ cantSplit: true, children: [cellOf(items[k]), cellOf(items[k + 1])] }));
    return [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, borders: NO_BORDERS, rows }), spacer()];
  }

  function photo(item) {
    const out = [image(item.photo, IMG_WIDTH)];
    const caption = `${item.sensitive ? '【敏感】' : ''}${item.caption || '（無說明）'}`;
    out.push(new Paragraph({ children: [new TextRun({ text: caption, bold: true }), ...(item.info ? [new TextRun({ text: item.info, break: 1, color: '666666', size: 18 })] : [])] }));
    out.push(spacer());
    return out;
  }

  function block(b) {
    switch (b.type) {
      case 'fields':
        return [table(null, b.rows, [25, 75]), spacer()];
      case 'text':
        return [para(b.text)];
      case 'heading':
        return [new Paragraph({ text: b.text, heading: HeadingLevel.HEADING_2 })];
      case 'list':
        return b.items.map((t) => new Paragraph({ children: runs(t), bullet: { level: 0 } }));
      case 'table':
        return [table(b.head, b.rows), spacer()];
      case 'note':
        return [para(b.text, { italics: true, color: '666666' })];
      case 'photos':
        return b.groups.flatMap((g) => [new Paragraph({ text: g.label, heading: HeadingLevel.HEADING_2 }), ...g.items.flatMap(photo)]);
      case 'figures':
        return figures(b.items);
      default:
        return [];
    }
  }

  // 協勤紀錄：單位、大標題、副標（日期・地點・人數）；存檔版：標題、個資提醒、封面表格
  const opening =
    model.kind === 'assist'
      ? [
          ...(model.org ? [new Paragraph({ children: [new TextRun({ text: model.org, italics: true, bold: true })] })] : []),
          new Paragraph({ text: model.title, heading: HeadingLevel.TITLE }),
          ...(model.subtitle ? [para(model.subtitle)] : []),
        ]
      : [new Paragraph({ text: model.title, heading: HeadingLevel.TITLE }), new Paragraph({ children: [new TextRun({ text: model.notice, bold: true, color: 'C00000' })] }), table(null, model.cover, [25, 75])];

  const children = [...opening, ...model.sections.flatMap((s) => [new Paragraph({ text: s.title, heading: HeadingLevel.HEADING_1 }), ...s.blocks.flatMap(block)])];

  const small = { size: 16, color: '888888' };
  const footer = new Footer({
    children: [
      new Paragraph({
        alignment: model.kind === 'assist' ? AlignmentType.RIGHT : AlignmentType.CENTER,
        children:
          model.kind === 'assist'
            ? [new TextRun({ text: `${model.footer} / `, ...small }), new TextRun({ children: [PageNumber.CURRENT], ...small })]
            : [new TextRun({ text: `${model.footer}・第 `, ...small }), new TextRun({ children: [PageNumber.CURRENT], ...small }), new TextRun({ text: ' 頁', ...small })],
      }),
    ],
  });
  const headers = model.header ? { default: new Header({ children: [new Paragraph({ children: [new TextRun({ text: model.header, ...small })] })] }) } : undefined;

  const doc = new Document({
    creator: '搜救資訊離線版',
    title: model.title,
    styles: { default: { document: { run: { font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'Microsoft JhengHei' }, size: 22 } } } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, footers: { default: footer }, ...(headers ? { headers } : {}), children }],
  });
  return Packer.toBlob(doc);
}
