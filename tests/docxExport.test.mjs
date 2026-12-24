import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { buildArchive, buildAssistReport } from '../js/lib/report.js';
import { toDocx, fitSize } from '../js/export/docx.js';

test('fitSize caps tall screenshots', () => {
  assert.deepEqual(fitSize({ w: 1080, h: 3200 }, 290, 380), { width: 128, height: 380 });
  assert.deepEqual(fitSize({ w: 4, h: 3 }, 290, 380), { width: 290, height: 218 });
});
import { fullCase, opts } from './fixtures/archiveCase.mjs';

const lib = await import('../vendor/docx/docx.mjs');
// 1×1 白色 JPEG
const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

// 讀 zip：依 central directory 取出每個檔案（stored 或 deflate）
function unzip(buf) {
  const files = {};
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = buf.readUInt32LE(eocd + 16);
  const n = buf.readUInt16LE(eocd + 10);
  for (let k = 0; k < n; k++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    files[name] = method === 8 ? inflateRawSync(raw) : raw;
    p += 46 + nameLen + extra + comment;
  }
  return files;
}

async function build(photos, readImage) {
  const c = fullCase();
  c.report = '第一行\n第二行';
  const blob = await toDocx(buildArchive(c, photos, opts), lib, readImage);
  return Buffer.from(await blob.arrayBuffer());
}

test('docx contains text, multiline runs and images', async () => {
  const photos = [
    { id: 'p1', kind: 'subject', caption: '失聯者照片', created: '2026-10-01T08:00:00Z' },
    { id: 'p2', kind: 'scene', caption: '遺留物', sensitive: true, created: '2026-10-02T08:00:00Z' },
  ];
  const buf = await build(photos, () => new Uint8Array(JPEG));
  assert.equal(buf.toString('latin1', 0, 2), 'PK');
  const files = unzip(buf);
  const xml = files['word/document.xml'].toString('utf8');
  assert.ok(xml.includes('含個資，僅限隊內存檔'));
  assert.ok(xml.includes('0912-345-678'));
  assert.ok(xml.includes('>第一行<') && xml.includes('>第二行<'), '多行文字拆成不同的 w:t');
  assert.ok(xml.includes('【敏感】遺留物'));
  assert.ok(Object.keys(files).filter((f) => f.startsWith('word/media/')).length >= 1);
  const footer = Object.keys(files).find((f) => /^word\/footer\d*\.xml$/.test(f));
  assert.ok(footer && files[footer].toString('utf8').includes('含個資，僅限隊內存檔'));
});

test('unreadable photo noted instead of crashing', async () => {
  const buf = await build([{ id: 'p1', kind: 'scene', caption: 'x' }], () => null);
  const xml = unzip(buf)['word/document.xml'].toString('utf8');
  assert.ok(xml.includes('（照片讀取失敗）'));
});

test('photos unavailable note', async () => {
  const buf = await build(null, () => null);
  const xml = unzip(buf)['word/document.xml'].toString('utf8');
  assert.ok(xml.includes('照片未讀取'));
});

const partXml = (files, re) => Object.keys(files).filter((f) => re.test(f)).map((f) => files[f].toString('utf8')).join('\n');

test('assist docx: header, footer, numbered figures, odd count', async () => {
  const photos = [1, 2, 3].map((n) => ({ id: `p${n}`, kind: 'scene', caption: `現場 ${n}` }));
  // docx 會把內容相同的圖片合併成一個檔，每張補一個不同的尾端位元組
  const blob = await toDocx(buildAssistReport(fullCase(), photos, opts), lib, (p) => new Uint8Array(Buffer.concat([JPEG, Buffer.from([+p.id.slice(1)])])));
  const files = unzip(Buffer.from(await blob.arrayBuffer()));
  const xml = files['word/document.xml'].toString('utf8');
  assert.ok(xml.includes('示範山協勤紀錄'));
  // 兩行標題：單位在上
  assert.ok(xml.indexOf('東臺灣搜救協會') < xml.indexOf('示範山協勤紀錄'));
  // 一列一行圖說；第 3 張單獨一列
  assert.ok(xml.includes('圖 1　現場 1。圖 2　現場 2。'));
  assert.ok(xml.includes('圖 3　現場 3。'));
  assert.ok(xml.includes('協勤人員：甲、乙'));
  assert.ok(!xml.includes('含個資'));
  assert.equal(Object.keys(files).filter((f) => f.startsWith('word/media/')).length, 3);
  assert.ok(partXml(files, /^word\/header\d*\.xml$/).includes('東臺灣搜救協會'));
  assert.ok(partXml(files, /^word\/footer\d*\.xml$/).includes('協勤紀錄　／　'));
});

test('archive docx footer unchanged', async () => {
  const files = unzip(await build([], () => null));
  assert.ok(partXml(files, /^word\/footer\d*\.xml$/).includes('含個資，僅限隊內存檔'));
  assert.ok(!Object.keys(files).some((f) => /^word\/header\d*\.xml$/.test(f)) || !partXml(files, /^word\/header\d*\.xml$/).includes('東臺灣'));
});

test('網址在 Word 裡變成超連結', async () => {
  const c = fullCase();
  c.report = '集合\nhttps://www.google.com/maps?q=25.1,121.8&g_ep=x%3D 後面文字';
  const blob = await toDocx(buildArchive(c, null, opts), lib, () => null);
  const files = unzip(Buffer.from(await blob.arrayBuffer()));
  const xml = files['word/document.xml'].toString('utf8');
  const rels = files['word/_rels/document.xml.rels'].toString('utf8');
  assert.ok(xml.includes('<w:hyperlink'), '有 w:hyperlink');
  assert.ok(rels.includes('https://www.google.com/maps?q=25.1,121.8&amp;g_ep=x%3D'), 'rels 有完整網址');
  assert.ok(xml.includes('> 後面文字<'), '網址後的文字另成一段');
});

test('只有縮圖的照片在 Word 裡註明', async () => {
  const xml = (await build([{ id: 'p1', kind: 'scene', caption: 'x', imageMissing: true }], () => new Uint8Array(JPEG)).then(unzip))['word/document.xml'].toString('utf8');
  assert.ok(xml.includes('（原圖讀取失敗，這是縮圖）'));
});
