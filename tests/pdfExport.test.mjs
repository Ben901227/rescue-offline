import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageBreaks, pageLinks, makePdf, A4 } from '../js/export/pdf.js';

const latin1 = (u8) => Buffer.from(u8).toString('latin1');

test('pageBreaks: short content is one page', () => {
  assert.deepEqual(pageBreaks([{ top: 0, bottom: 50 }], 80, 100), [[0, 80]]);
});

test('pageBreaks: breaks between atoms, never through one', () => {
  const atoms = [
    { top: 0, bottom: 40 },
    { top: 45, bottom: 90 },
    { top: 95, bottom: 140 },
    { top: 145, bottom: 190 },
  ];
  const pages = pageBreaks(atoms, 190, 100);
  assert.deepEqual(pages, [
    [0, 95],
    [95, 190],
  ]);
  for (const [, end] of pages) for (const a of atoms) assert.ok(!(a.top < end && a.bottom > end), `cut through ${JSON.stringify(a)} at ${end}`);
});

test('pageBreaks: a heading is not left alone at the bottom of a page', () => {
  const atoms = [
    { top: 0, bottom: 60 },
    { top: 65, bottom: 80, keepWithNext: true }, // heading
    { top: 85, bottom: 150 },
  ];
  assert.deepEqual(pageBreaks(atoms, 150, 100), [
    [0, 65],
    [65, 150],
  ]);
});

test('pageBreaks: side-by-side figures of different heights are not cut', () => {
  const atoms = [
    { top: 0, bottom: 70 }, // left figure
    { top: 0, bottom: 95 }, // right figure, same row
    { top: 100, bottom: 160 },
  ];
  assert.deepEqual(pageBreaks(atoms, 160, 100), [
    [0, 100],
    [100, 160],
  ]);
});

test('pageBreaks: an atom taller than a page is cut at the page height', () => {
  assert.deepEqual(pageBreaks([{ top: 0, bottom: 250 }], 250, 100), [
    [0, 100],
    [100, 200],
    [200, 250],
  ]);
});

test('pageBreaks: empty content still gives one page', () => {
  assert.deepEqual(pageBreaks([], 0, 100), [[0, 0]]);
});

test('makePdf: one A4 page per image, valid xref', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf = makePdf([
    { jpeg, width: 10, height: 14 },
    { jpeg, width: 20, height: 28 },
  ]);
  const s = latin1(pdf);
  assert.ok(s.startsWith('%PDF-1.4'));
  assert.ok(s.trimEnd().endsWith('%%EOF'));
  assert.match(s, /\/Type \/Pages \/Kids \[[^\]]+\] \/Count 2/);
  assert.equal((s.match(/\/Type \/Page /g) || []).length, 2);
  assert.match(s, /\/Width 20 \/Height 28/);
  assert.match(s, /\/MediaBox \[0 0 595\.28 841\.89\]/);
  // the JPEG bytes are embedded unchanged
  assert.ok(s.includes(latin1(jpeg)));
  // every xref entry points at "n 0 obj"
  const xrefAt = +s.match(/startxref\s+(\d+)/)[1];
  const lines = s.slice(xrefAt).split('\n');
  const count = +lines[1].split(' ')[1];
  for (let n = 1; n < count; n++) {
    const off = +lines[2 + n].slice(0, 10);
    assert.ok(s.startsWith(`${n} 0 obj`, off), `object ${n} at ${off}`);
  }
});

test('pageLinks: 換成 PDF 座標，只留中心落在這頁的連結，折行的每段各一塊', () => {
  const opt = { pxPerMm: 4, margin: 15 };
  const anchors = [
    { url: 'https://a.tw/1', left: 0, right: 40, top: 100, bottom: 120 },
    { url: 'https://a.tw/1', left: 0, right: 80, top: 120, bottom: 140 },
    { url: 'https://b.tw', left: 0, right: 10, top: 1100, bottom: 1120 },
    { url: 'javascript:alert(1)', left: 0, right: 10, top: 100, bottom: 120 },
  ];
  const links = pageLinks(anchors, [0, 1068], opt);
  assert.equal(links.length, 2);
  const pt = 72 / 25.4;
  const [x1, y1, x2, y2] = links[0].rect;
  assert.ok(Math.abs(x1 - 15 * pt) < 0.01 && Math.abs(x2 - 25 * pt) < 0.01);
  assert.ok(Math.abs(y2 - (A4.height - 40 * pt)) < 0.01 && Math.abs(y1 - (A4.height - 45 * pt)) < 0.01);
  const next = pageLinks(anchors, [1068, 2136], opt);
  assert.deepEqual(next.map((l) => l.url), ['https://b.tw']);
  assert.ok(Math.abs(next[0].rect[3] - (A4.height - (15 + 32 / 4) * pt)) < 0.01, '以這頁開頭為基準');
});

test('makePdf: 有連結時頁面帶 /Annots 與 /URI，括號會跳脫', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pdf = new TextDecoder('latin1').decode(
    makePdf([{ jpeg, width: 10, height: 10, links: [{ url: 'https://w.org/Foo_(bar)?q=1&x=%3D', rect: [1, 2, 3, 4] }] }, { jpeg, width: 10, height: 10 }])
  );
  assert.ok(pdf.includes('/Annots [<< /Type /Annot /Subtype /Link /Rect [1 2 3 4] /Border [0 0 0] /A << /S /URI /URI (https://w.org/Foo_\\(bar\\)?q=1&x=%3D) >> >>]'));
  assert.equal(pdf.match(/\/Annots/g).length, 1, '沒有連結的頁不加 /Annots');
  // xref 位移仍正確：每個 offset 指到「n 0 obj」
  const xref = pdf.slice(pdf.lastIndexOf('xref'));
  const offsets = [...xref.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => +m[1]);
  offsets.forEach((o, i) => assert.ok(pdf.startsWith(`${i + 1} 0 obj`, o)));
});
