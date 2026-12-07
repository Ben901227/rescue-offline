import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCase } from '../js/lib/caseSchema.js';
import { buildArchive, buildAssistReport, splitEntry, fileBase } from '../js/lib/report.js';

import { fullCase, opts } from './fixtures/archiveCase.mjs';

const section = (m, title) => m.sections.find((s) => s.title === title);
const photoBlock = (m) => section(m, '照片').blocks[0];

test('full case covers every field', () => {
  const m = buildArchive(fullCase(), [], opts);
  const titles = m.sections.map((s) => s.title);
  const want = ['案件基本資料', '通報事由', '失聯者', '最後已知點（IPP）', '原定行程', '案件所在地', '每日搜救紀錄', '任務分組', '無線電與搜救路線', '檢查清單', '發現失聯者', '照片'];
  let last = -1;
  for (const t of want) {
    const i = titles.indexOf(t);
    assert.ok(i > last, `章節順序：${t}`);
    last = i;
  }
  const s = JSON.stringify(m);
  for (const v of ['0912-345-678', '0987-654-321', '高血壓', '習慣走捷徑', '原路撤退', '明日擴大範圍', '意識清楚', '144.80', '頭燈＋備用電池', '06:00 集合']) assert.ok(s.includes(v), v);
  assert.ok(s.includes('km'), '路線長度');
});

test('empty case', () => {
  const m = buildArchive(normalizeCase({ id: 'x', meta: { name: '空' } }), [], opts);
  for (const s of m.sections) assert.ok(s.blocks.length > 0, s.title);
  assert.deepEqual(photoBlock(m), { type: 'note', text: '沒有照片' });
});

test('photos unavailable', () => {
  const m = buildArchive(fullCase(), null, opts);
  assert.deepEqual(photoBlock(m), { type: 'note', text: '照片未讀取（未登入、離線，或案件只在這支手機）' });
});

test('sensitive photo marked', () => {
  const p = { id: 'p1', kind: 'scene', sensitive: true, caption: '遺留物', created: '2026-10-01T08:00:00Z' };
  const m = buildArchive(fullCase(), [p], opts);
  const b = photoBlock(m);
  assert.equal(b.type, 'photos');
  const item = b.groups.find((g) => g.label === '現場').items[0];
  assert.equal(item.sensitive, true);
  assert.equal(item.caption, '遺留物');
  assert.equal(item.photo, p);
});

test('multiline text kept', () => {
  const c = fullCase();
  c.report = '第一行\n第二行';
  const m = buildArchive(c, [], opts);
  assert.ok(section(m, '通報事由').blocks.some((b) => b.type === 'text' && b.text === '第一行\n第二行'));
});

test('marker without coords', () => {
  const m = buildArchive(fullCase(), [], opts);
  const t = section(m, '案件所在地').blocks.find((b) => b.type === 'table' && b.head.includes('座標'));
  const row = t.rows.find((r) => r[0] === '水源');
  assert.equal(row[t.head.indexOf('座標')], '待補');
});

test('unknown fields go to appendix', () => {
  const c = fullCase();
  c.extra = { a: 1 };
  c.subject.blood = 'O';
  const m = buildArchive(c, [], opts);
  const last = m.sections.at(-1);
  assert.equal(last.title, '附錄');
  const rows = last.blocks.flatMap((b) => b.rows || []);
  assert.ok(rows.some((r) => r[0] === 'extra' && r[1] === '{"a":1}'));
  assert.ok(rows.some((r) => r[0] === 'subject.blood' && r[1] === '"O"'));
});

test('no appendix when nothing unknown', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.ok(!m.sections.some((s) => s.title === '附錄'));
});

test('fileBase sanitizes', () => {
  assert.equal(fileBase('牡丹岩 a/b:c', new Date('2026-12-07T10:00:00+08:00')), '牡丹岩_a_b_c_存檔_20261207');
});

test('cover has notice', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.equal(m.notice, '含個資，僅限隊內存檔');
  assert.ok(m.cover.some(([k, v]) => k === '匯出人' && v === 'admin@example.com'));
  assert.ok(m.cover.some(([k, v]) => k === 'App 版本' && v === 'v0.0.28'));
  assert.equal(m.fileBase, '牡丹岩_存檔_20261207');
});

test('debrief gets its own section', () => {
  const c = fullCase();
  c.debrief = { cause: '腦中風', lessons: ['出發前提供行程', '不要獨行'], source: '本人自述', url: 'https://example.com/post', news: 'https://example.com/news', extra: 'x' };
  const m = buildArchive(c, [], opts);
  const d = section(m, '行後檢討');
  assert.ok(d, '有行後檢討章節');
  const s = JSON.stringify(d);
  for (const v of ['腦中風', '出發前提供行程', '不要獨行', '本人自述', 'https://example.com/post', 'https://example.com/news']) assert.ok(s.includes(v), v);
  const rows = (m.sections.at(-1).blocks.flatMap((b) => b.rows || []));
  assert.ok(rows.some((r) => r[0] === 'debrief.extra'), '未知子欄位進附錄');
  assert.ok(!rows.some((r) => r[0] === 'debrief'), 'debrief 不再整包進附錄');
});

test('last edit shown on cover, not appendix', () => {
  const c = fullCase();
  c.updatedAt = '2026-11-19T12:24:48.393Z';
  c.updatedBy = 'someone@example.com';
  const m = buildArchive(c, [], opts);
  assert.ok(m.cover.some(([k, v]) => k === '最後編輯' && v.includes('someone@example.com')));
  assert.ok(!m.sections.some((s) => s.title === '附錄'));
});

test('every block is a typed object (no nested arrays)', () => {
  const c = fullCase();
  c.debrief = { cause: '腦中風', lessons: ['不要獨行'] };
  const m = buildArchive(c, [], opts);
  for (const s of m.sections) for (const b of s.blocks) assert.ok(b && !Array.isArray(b) && typeof b.type === 'string', `${s.title}: ${JSON.stringify(b)}`);
  const d = section(m, '行後檢討');
  assert.ok(d.blocks.some((b) => b.type === 'list' && b.items.includes('不要獨行')));
});

test('photos partial (offline cache) noted', () => {
  const m = buildArchive(fullCase(), [{ id: 'p1', kind: 'scene', caption: 'a' }], { ...opts, photosPartial: true });
  const blocks = section(m, '照片').blocks;
  assert.ok(blocks.some((b) => b.type === 'note' && b.text.includes('可能不完整')));
  assert.ok(blocks.some((b) => b.type === 'photos'));
});

test('assist: offline with no usable photos still warns photos may be missing', () => {
  const m = buildAssistReport(fullCase(), [], { ...opts, photosPartial: true });
  const pics = section(m, '圖片');
  assert.ok(pics, '圖片 section kept');
  assert.ok(pics.blocks.some((b) => b.type === 'note' && b.text.includes('可能不完整')));
  assert.ok(!pics.blocks.some((b) => b.type === 'figures'));
});

test('archive: found written as plain text is kept', () => {
  const c = fullCase();
  c.found = '10/13 由消防尋獲';
  const s = section(buildArchive(c, [], opts), '發現失聯者');
  assert.ok(s && s.blocks.some((b) => b.type === 'text' && b.text === '10/13 由消防尋獲'));
});

test('assist: headcount is the largest day, full-width digits count', () => {
  const c = fullCase();
  c.log = [
    { date: '10/12', personnel: '１２人', entries: [] },
    { date: '10/13', personnel: '3 人', entries: [] },
  ];
  const m = buildAssistReport(c, [], opts);
  assert.ok(m.subtitle.includes('12 人協勤'), m.subtitle);
});

test('weird shapes do not crash', () => {
  const c = fullCase();
  c.meta.assembly = '06:00 集合';
  c.subject.styles = '傳統路';
  c.debrief = { lessons: '不要獨行' };
  c.log = [null, { date: '10/12', entries: '單行紀錄' }];
  c.teams = [null];
  c.area.bbox = ['x'];
  c.checklist = [{ group: 'A', items: '頭燈' }];
  let m;
  assert.doesNotThrow(() => (m = buildArchive(c, [], opts)));
  const s = JSON.stringify(m);
  for (const v of ['06:00 集合', '傳統路', '不要獨行', '單行紀錄', '頭燈']) assert.ok(s.includes(v), v);
});

test('unknown keys inside array rows go to appendix', () => {
  const c = fullCase();
  c.teams[0].leader = '甲';
  c.area.markers[0].elev = 3000;
  c.log[0].weather = '雨';
  const m = buildArchive(c, [], opts);
  const rows = m.sections.at(-1).blocks.flatMap((b) => b.rows || []);
  assert.ok(rows.some((r) => r[0] === 'teams[0].leader' && r[1] === '"甲"'));
  assert.ok(rows.some((r) => r[0] === 'area.markers[0].elev' && r[1] === '3000'));
  assert.ok(rows.some((r) => r[0] === 'log[0].weather'));
});

// ---- 協勤紀錄 ----
const blocksOf = (m, title) => section(m, title)?.blocks || [];

test('assist no personal data', () => {
  const m = buildAssistReport(fullCase(), [{ id: 'p', kind: 'scene', caption: 'x' }], opts);
  const s = JSON.stringify(m);
  for (const v of ['0912-345-678', '0987-654-321', '高血壓', '王太太', '習慣走捷徑']) assert.ok(!s.includes(v), v);
  assert.deepEqual(m.sections.map((x) => x.title), ['任務經過', '圖片', '協勤分工']);
  assert.equal(m.kind, 'assist');
  assert.deepEqual(m.cover, []);
});

test('assist header and subtitle', () => {
  const c = fullCase();
  c.log[0].personnel = '12 人';
  const m = buildAssistReport(c, [], opts);
  assert.equal(m.header, '東臺灣搜救協會　牡丹岩');
  assert.equal(m.footer, '協勤紀錄');
  assert.equal(m.title, '牡丹岩協勤紀錄');
  for (const v of ['2026 年 10 月 13 日', '花蓮', '12 人協勤']) assert.ok(m.subtitle.includes(v), v);
  assert.equal(m.fileBase, '牡丹岩_協勤紀錄_20261207');
});

test('assist splitEntry', () => {
  assert.deepEqual(splitEntry('08:30 集結'), { head: '08:30', body: '集結' });
  assert.deepEqual(splitEntry('上午，三組分別搜索'), { head: '上午', body: '三組分別搜索' });
  assert.deepEqual(splitEntry('派員搜尋'), { head: '', body: '派員搜尋' });
});

test('assist splitEntry full-width time and ranges', () => {
  assert.deepEqual(splitEntry('08：30 集結'), { head: '08:30', body: '集結' });
  assert.deepEqual(splitEntry('０８:３０ 集結'), { head: '08:30', body: '集結' });
  assert.deepEqual(splitEntry('10:30-11:00 抵達'), { head: '10:30-11:00', body: '抵達' });
  assert.deepEqual(splitEntry('下午茶敘'), { head: '', body: '下午茶敘' });
});

test('assist entries become head/text', () => {
  const c = fullCase();
  c.log[0].entries = ['08:30 集結與勤前會議', '無時間的紀錄'];
  const b = blocksOf(buildAssistReport(c, [], opts), '任務經過');
  const seq = b.map((x) => `${x.type}:${x.text}`);
  const want = ['heading:10/12', 'heading:08:30', 'text:集結與勤前會議', 'text:無時間的紀錄'];
  let at = -1;
  for (const w of want) {
    const i = seq.indexOf(w, at + 1);
    assert.ok(i > at, w);
    at = i;
  }
  const fi = seq.indexOf('heading:2026-10-13 11:36 尋獲');
  assert.ok(fi > at, '尋獲在最後');
  assert.ok(b.slice(fi).some((x) => x.type === 'text' && x.text.includes('溪谷發現')));
});

test('assist figures exclude subject and sensitive', () => {
  const photos = [
    { id: 's', kind: 'subject', caption: '本人' },
    { id: 'a', kind: 'scene', caption: '', lat: 23.9, lng: 121.5 },
    { id: 'r', kind: 'route', caption: '下午路線' },
    { id: 'x', kind: 'scene', caption: '遺體', sensitive: true },
  ];
  const f = blocksOf(buildAssistReport(fullCase(), photos, opts), '圖片').find((b) => b.type === 'figures');
  assert.deepEqual(f.items.map((i) => i.label), ['圖 1', '圖 2']);
  assert.ok(f.items[0].caption.includes('（23.9, 121.5）'));
  assert.ok(!f.items[0].caption.includes('undefined'));
  assert.equal(f.items[1].caption, '下午路線');
});

test('assist no figures section when only subject photos', () => {
  const m = buildAssistReport(fullCase(), [{ id: 's', kind: 'subject' }], opts);
  assert.ok(!m.sections.some((s) => s.title === '圖片'));
});

test('assist photos unavailable', () => {
  const b = blocksOf(buildAssistReport(fullCase(), null, opts), '圖片');
  assert.deepEqual(b, [{ type: 'note', text: '照片未讀取（未登入、離線，或案件只在這支手機）' }]);
});

test('assist only found', () => {
  const c = fullCase();
  c.log = [];
  const b = blocksOf(buildAssistReport(c, [], opts), '任務經過');
  assert.equal(b[0].text, '2026-10-13 11:36 尋獲');
});

test('assist teams', () => {
  const b = blocksOf(buildAssistReport(fullCase(), [], opts), '協勤分工');
  const seq = b.map((x) => `${x.type}:${x.text}`);
  for (const w of ['heading:A 隊', 'text:甲、乙', 'text:負責：稜線']) assert.ok(seq.includes(w), w);
});

test('fileBase label', () => {
  assert.equal(fileBase('牡丹岩', new Date('2026-12-07T10:00:00+08:00'), '協勤紀錄'), '牡丹岩_協勤紀錄_20261207');
});

test('archive model kind and footer', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.equal(m.kind, 'archive');
  assert.equal(m.footer, '含個資，僅限隊內存檔');
});
