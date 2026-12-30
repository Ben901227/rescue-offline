import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCase, debriefForEdit, debriefForSave } from '../js/lib/caseSchema.js';
import { buildArchive, buildAssistReport, memberNames, fileBase } from '../js/lib/report.js';

import { fullCase, opts } from './fixtures/archiveCase.mjs';

const section = (m, title) => m.sections.find((s) => s.title === title);
const photoBlock = (m) => section(m, '照片').blocks[0];

test('full case covers every field', () => {
  const m = buildArchive(fullCase(), [], opts);
  const titles = m.sections.map((s) => s.title);
  const want = ['案件基本資料', '通報事由', '失聯者', 'IPP、PLS、LKP 與最後目擊', '原定行程', '案件所在地', '每日搜救紀錄', '任務分組', '無線電與搜救路線', '檢查清單', '發現失聯者', '照片'];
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
  assert.equal(fileBase('示範山 a/b:c', new Date('2026-12-07T10:00:00+08:00')), '示範山_a_b_c_存檔_20261207');
});

test('cover has notice', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.equal(m.notice, '含個資，僅限隊內存檔');
  assert.ok(m.cover.some(([k, v]) => k === '匯出人' && v === 'admin@example.com'));
  assert.ok(m.cover.some(([k, v]) => k === 'App 版本' && v === 'v0.0.28'));
  assert.equal(m.fileBase, '示範山_存檔_20261207');
});

test('debrief gets its own section', () => {
  const c = fullCase();
  c.debrief = { cause: '踩空滑落', lessons: ['留下登山計畫', '結伴同行'], source: '行後會議', url: 'https://example.com/post', news: 'https://example.com/news', extra: 'x' };
  const m = buildArchive(c, [], opts);
  const d = section(m, '行後檢討');
  assert.ok(d, '有行後檢討章節');
  const s = JSON.stringify(d);
  for (const v of ['踩空滑落', '留下登山計畫', '結伴同行', '行後會議', 'https://example.com/post', 'https://example.com/news']) assert.ok(s.includes(v), v);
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
  c.debrief = { cause: '踩空滑落', lessons: ['結伴同行'] };
  const m = buildArchive(c, [], opts);
  for (const s of m.sections) for (const b of s.blocks) assert.ok(b && !Array.isArray(b) && typeof b.type === 'string', `${s.title}: ${JSON.stringify(b)}`);
  const d = section(m, '行後檢討');
  assert.ok(d.blocks.some((b) => b.type === 'list' && b.items.includes('結伴同行')));
});

test('photos partial (offline cache) noted', () => {
  const m = buildArchive(fullCase(), [{ id: 'p1', kind: 'scene', caption: 'a' }], { ...opts, photosPartial: true });
  const blocks = section(m, '照片').blocks;
  assert.ok(blocks.some((b) => b.type === 'note' && b.text.includes('可能不完整')));
  assert.ok(blocks.some((b) => b.type === 'photos'));
});

test('assist: offline with no usable photos still warns photos may be missing', () => {
  const m = buildAssistReport(fullCase(), [], { ...opts, photosPartial: true });
  const pics = section(m, '現場照片');
  assert.ok(pics, '現場照片 section kept');
  assert.ok(pics.blocks.some((b) => b.type === 'note' && b.text.includes('可能不完整')));
  assert.ok(!pics.blocks.some((b) => b.type === 'figures'));
});

test('archive: found written as plain text is kept', () => {
  const c = fullCase();
  c.found = '10/13 由消防尋獲';
  const s = section(buildArchive(c, [], opts), '發現失聯者');
  assert.ok(s && s.blocks.some((b) => b.type === 'text' && b.text === '10/13 由消防尋獲'));
});

test('assist: without a name list, headcount is the largest day, full-width digits count', () => {
  const c = fullCase();
  c.teams = [];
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
  c.debrief = { lessons: '結伴同行' };
  c.log = [null, { date: '10/12', entries: '單行紀錄' }];
  c.teams = [null];
  c.area.bbox = ['x'];
  c.checklist = [{ group: 'A', items: '頭燈' }];
  let m;
  assert.doesNotThrow(() => (m = buildArchive(c, [], opts)));
  const s = JSON.stringify(m);
  for (const v of ['06:00 集合', '傳統路', '結伴同行', '單行紀錄', '頭燈']) assert.ok(s.includes(v), v);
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
  assert.deepEqual(m.sections.map((x) => x.title), ['任務經過', '尋獲位置與現場', '現場照片', '']);
  assert.equal(m.kind, 'assist');
  assert.deepEqual(m.cover, []);
});

test('assist header, two-line title, subtitle counts the name list', () => {
  const c = fullCase();
  c.log[0].personnel = '12 人';
  const m = buildAssistReport(c, [], opts);
  assert.equal(m.header, '東臺灣搜救協會　示範山');
  assert.equal(m.footer, '協勤紀錄');
  assert.equal(m.org, '東臺灣搜救協會');
  assert.equal(m.title, '示範山協勤紀錄');
  // 分組成員「甲、乙」→ 2 人；名單比「出勤人員」的數字準
  for (const v of ['2026 年 10 月 13 日', '花蓮', '2 人協勤']) assert.ok(m.subtitle.includes(v), v);
  assert.equal(m.fileBase, '示範山_協勤紀錄_20261207');
});

test('memberNames: from team members, roles in brackets dropped, counts skipped', () => {
  const c = fullCase();
  c.teams = [
    { name: 'A', members: '林美華（領隊）、陳大文(甲分隊)，Amy' },
    { name: 'B', members: '花消 3 + 護管員 1（阿德）' },
    { name: 'C', members: '東搜 5 人（阿明等）' },
    { name: 'D', members: '林美華\n張小華；王小明' },
  ];
  assert.deepEqual(memberNames(c), ['林美華', '陳大文', 'Amy', '張小華', '王小明']);
});

test('memberNames: the 協勤人員名單 field wins over team members', () => {
  const c = fullCase();
  c.log = [
    { date: '12/6', names: ['李小芬', '周大同', ''] },
    { date: '12/7', names: ['周大同', '吳小安（領隊）'] },
  ];
  assert.deepEqual(memberNames(c), ['李小芬', '周大同', '吳小安']);
});

test('assist ends with the 協勤人員 line', () => {
  const m = buildAssistReport(fullCase(), [], opts);
  assert.deepEqual(m.sections.at(-1), { title: '', blocks: [{ type: 'text', text: '協勤人員：甲、乙' }] });
});

test('assist story is plain paragraphs; date headings only over several days', () => {
  const c = fullCase();
  c.log[0].entries = ['08:30 集結與勤前會議', '無時間的紀錄'];
  let b = blocksOf(buildAssistReport(c, [], opts), '任務經過');
  assert.ok(!b.some((x) => x.type === 'heading' && x.text === '10/12'), 'one day: no date heading');
  assert.ok(b.some((x) => x.type === 'text' && x.text === '08:30 集結與勤前會議'));
  assert.ok(b.some((x) => x.type === 'text' && x.text === '無時間的紀錄'));
  c.log.push({ date: '10/13', entries: ['第二天'] });
  b = blocksOf(buildAssistReport(c, [], opts), '任務經過');
  const seq = b.map((x) => `${x.type}:${x.text}`);
  assert.ok(seq.indexOf('heading:10/12') < seq.indexOf('heading:10/13'));
});

test('assist found section: time, story and coordinates', () => {
  const b = blocksOf(buildAssistReport(fullCase(), [], opts), '尋獲位置與現場');
  const t = b.map((x) => x.text);
  assert.ok(t.includes('尋獲時間：2026-10-13 11:36'));
  assert.ok(t.includes('溪谷發現'));
  assert.ok(t.includes('尋獲位置：北緯 23.92、東經 121.52。'));
});

const figRows = (m, title) => blocksOf(m, title).find((b) => b.type === 'figures')?.rows || [];

test('assist figures: route maps alone after the story, scene photos in pairs, one caption per row', () => {
  const photos = [
    { id: 's', kind: 'subject', caption: '本人' },
    { id: 'r', kind: 'route', caption: '預計搜救路線' },
    { id: 'a', kind: 'scene', caption: '尋獲現場照片', lat: 23.9, lng: 121.5 },
    { id: 'b', kind: 'scene', caption: '尋獲現場照片' },
    { id: 'x', kind: 'scene', caption: '遺體', sensitive: true },
    { id: 'c', kind: 'scene', caption: '擔架搬運' },
    { id: 'd', kind: 'scene', caption: '通過林下路段。' },
    { id: 'e', kind: 'scene', caption: '' },
  ];
  const m = buildAssistReport(fullCase(), photos, opts);
  const route = figRows(m, '任務經過');
  assert.deepEqual(route.map((r) => [r.items.map((i) => i.photo.id), r.caption]), [[['r'], '圖 1　預計搜救路線。']]);
  const scene = figRows(m, '現場照片');
  assert.deepEqual(
    scene.map((r) => [r.items.map((i) => i.photo.id), r.caption]),
    [
      [['a', 'b'], '圖 2、3　尋獲現場照片。'],
      [['c', 'd'], '圖 4　擔架搬運。圖 5　通過林下路段。'],
      [['e'], '圖 6'],
    ]
  );
  assert.ok(!JSON.stringify(m).includes('121.5）'), 'no coordinates in captions');
});

test('assist figures: one photo without a caption shares its neighbour\'s', () => {
  const photos = [
    { id: 'a', kind: 'scene', caption: '' },
    { id: 'b', kind: 'scene', caption: '竹叢、旁邊有小溪' },
  ];
  const rows = figRows(buildAssistReport(fullCase(), photos, opts), '現場照片');
  assert.equal(rows[0].caption, '圖 1、2　竹叢、旁邊有小溪。');
});

test('assist no photo section when only subject photos', () => {
  const m = buildAssistReport(fullCase(), [{ id: 's', kind: 'subject' }], opts);
  assert.ok(!m.sections.some((s) => s.title === '現場照片'));
  assert.equal(figRows(m, '任務經過').length, 0);
});

test('assist photos unavailable', () => {
  const b = blocksOf(buildAssistReport(fullCase(), null, opts), '現場照片');
  assert.deepEqual(b, [{ type: 'note', text: '照片未讀取（未登入、離線，或案件只在這支手機）' }]);
});

test('assist without found or log', () => {
  const c = fullCase();
  c.log = [];
  c.found = null;
  const m = buildAssistReport(c, [], opts);
  assert.ok(!m.sections.some((s) => s.title === '任務經過' || s.title === '尋獲位置與現場'));
});

test('fileBase label', () => {
  assert.equal(fileBase('示範山', new Date('2026-12-07T10:00:00+08:00'), '協勤紀錄'), '示範山_協勤紀錄_20261207');
});

test('archive model kind and footer', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.equal(m.kind, 'archive');
  assert.equal(m.footer, '含個資，僅限隊內存檔');
});

test('IPP 區塊列出 PLS、LKP 的座標與依據，不放進附錄', () => {
  const c = fullCase();
  c.ipp.pls = { lat: 25.03, lng: 121.53, note: '岔路口與隊友分開' };
  c.ipp.lkp = { lat: 25.04, lng: 121.54, note: '撿到水壺' };
  const m = buildArchive(c, [], opts);
  const s = JSON.stringify(section(m, 'IPP、PLS、LKP 與最後目擊'));
  for (const v of ['PLS 最後目擊位置', 'LKP 最後已知位置', '岔路口與隊友分開', '撿到水壺', 'TWD97']) assert.ok(s.includes(v), v);
  assert.ok(!JSON.stringify(section(m, '附錄') || {}).includes('ipp.pls'), '不該出現在附錄');
});

test('signal points listed under area, coordinates optional', () => {
  const c = fullCase();
  c.area.signalPoints = [
    { name: '稜線鞍部', via: '中華電信 2 格', lat: 23.91, lng: 121.51, note: '站起來才有', extra: 'x' },
    { name: '溪底營地', via: '145.00 可通指揮所', lat: null, lng: null, note: '' },
    '手改的字串',
    { name: '', via: '', lat: null, lng: null, note: '' },
    { name: '字串座標', via: '', lat: 'x', lng: 'y', note: '' },
  ];
  const m = buildArchive(c, [], opts);
  const blocks = section(m, '案件所在地').blocks;
  const i = blocks.findIndex((b) => b.type === 'heading' && b.text === '可通訊／訊號點');
  assert.ok(i >= 0, '有小標題');
  const t = blocks[i + 1];
  assert.deepEqual(t.head, ['地點', '電信或頻道', '座標', '備註']);
  assert.equal(t.rows.length, 3, '全空的列不印');
  assert.deepEqual(t.rows[2], ['字串座標', '', '', ''], '不是數字的座標不印');
  assert.ok(t.rows[0][2].startsWith('23.91, 121.51（TWD97 '), t.rows[0][2]);
  assert.deepEqual(t.rows[1], ['溪底營地', '145.00 可通指揮所', '', '']);
  const rows = m.sections.at(-1).blocks.flatMap((b) => b.rows || []);
  assert.ok(rows.some((r) => r[0] === 'area.signalPoints[0].extra'), '未知欄位進附錄');
  assert.ok(rows.some((r) => r[0] === 'area.signalPoints[2]'), '不是物件的列進附錄');
  assert.ok(!rows.some((r) => r[0] === 'area.signalPoints'), '不整包進附錄');
});

test('no signal points, no heading', () => {
  const m = buildArchive(fullCase(), [], opts);
  assert.ok(!JSON.stringify(m).includes('可通訊／訊號點'));
});

test('debrief filled in the editor exports the same content', () => {
  const c = fullCase();
  const d = debriefForEdit(null);
  Object.assign(d, { cause: '獨攀迷途', lessons: ['留下登山計畫', '', '帶備用電源'], source: '行後會議', url: 'https://example.com/post', news: 'https://example.com/news' });
  c.debrief = debriefForSave({ ...d, lessons: d.lessons.filter(Boolean) });
  const sec = section(buildArchive(c, [], opts), '行後檢討');
  // 順序與摘要頁一樣：原因 → 經驗與建議 → 來源、連結、新聞
  assert.deepEqual(sec.blocks.map((b) => b.type), ['fields', 'heading', 'list', 'fields']);
  assert.deepEqual(sec.blocks[0].rows, [['原因', '獨攀迷途']]);
  assert.deepEqual(sec.blocks[2].items, ['留下登山計畫', '帶備用電源']);
  assert.deepEqual(sec.blocks[3].rows, [['資料來源', '行後會議'], ['連結', 'https://example.com/post'], ['新聞', 'https://example.com/news']]);
});

test('legacy debrief: plain text and null', () => {
  const c = fullCase();
  c.debrief = '舊的純文字檢討';
  assert.deepEqual(section(buildArchive(c, [], opts), '行後檢討').blocks, [{ type: 'text', text: '舊的純文字檢討' }]);
  // 在編輯頁打開再存：文字搬到「經驗與建議」，匯出內容還在
  c.debrief = debriefForSave(debriefForEdit('第一點\n第二點'));
  assert.deepEqual(section(buildArchive(c, [], opts), '行後檢討').blocks.at(-1).items, ['第一點', '第二點']);
  // 什麼都沒填：存成 null，匯出沒有這一節
  c.debrief = debriefForSave(debriefForEdit(null));
  assert.equal(c.debrief, null);
  assert.equal(section(buildArchive(c, [], opts), '行後檢討'), undefined);
});

test('debrief written as a bare list is kept as lessons', () => {
  const c = fullCase();
  c.debrief = ['結伴同行', '帶頭燈'];
  const sec = section(buildArchive(c, [], opts), '行後檢討');
  assert.deepEqual(sec.blocks.at(-1).items, ['結伴同行', '帶頭燈']);
  assert.deepEqual(debriefForSave(debriefForEdit(c.debrief)).lessons, ['結伴同行', '帶頭燈']);
});

test('存檔版：路線沒讀到最新的要註明，沒有路線時也看得到', () => {
  const c = normalizeCase({ id: 'x', meta: { name: '示範' } });
  const notes = (m) => m.sections.flatMap((s) => s.blocks).filter((b) => b.type === 'note').map((b) => b.text).join();
  assert.match(notes(buildArchive(c, [], { ...opts, routesPartial: true })), /最新的路線/);
  assert.doesNotMatch(notes(buildArchive(c, [], opts)), /最新的路線/);
});

test('讀不到原圖、只有縮圖的照片：存檔版與協勤紀錄都註明不完整', () => {
  const list = [{ id: 'a', kind: 'scene', caption: 'x', imageMissing: true }, { id: 'b', kind: 'scene', caption: 'y' }, { id: 's', kind: 'subject', imageMissing: true }];
  const note = (m, title) => section(m, title).blocks.find((b) => b.type === 'note' && b.text.includes('讀不到原圖'))?.text;
  assert.match(note(buildArchive(fullCase(), list, opts), '照片'), /^有 2 張/);
  assert.match(note(buildAssistReport(fullCase(), list, opts), '現場照片'), /^有 1 張/);
  assert.equal(note(buildArchive(fullCase(), [list[1]], opts), '照片'), undefined);
});

test('參與者名單與結案時間不會當成「其他欄位」印進存檔', () => {
  const c = { ...fullCase(), aclPeople: ['p-hidden'], aclLeaders: ['p-hidden'], aclRecorders: ['p-hidden'], aclNames: { 'p-hidden': '林大山' }, closedAtMs: 1766600000000 };
  const text = JSON.stringify(buildArchive(c, [], opts));
  assert.doesNotMatch(text, /p-hidden|aclPeople|closedAtMs/);
});

test('存檔列出全隊標記及未完整同步提醒', () => {
  const marks = [{ name: '演練入口', type: 'mark', lat: 25, lng: 121 }];
  const text = JSON.stringify(buildArchive(fullCase(), [], { ...opts, marks, marksPartial: true }));
  assert.match(text, /演練入口/);
  assert.match(text, /全隊標記可能不完整/);
});
