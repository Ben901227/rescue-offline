// LINE 對話 → 案件欄位。內容全部虛構。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelledNames, maskedLines, splitParts, halve, readJson, namer, toFields, fieldRows, applyFields, fixValue, RULES, rulesFor, PART_CHARS } from '../js/lib/lineCase.js';
import { createMasker, caseNames } from '../js/lib/lineMask.js';
import { parseChat } from '../js/lib/lineChat.js';

const CHAT = `2026/10/11（日）
08:00\t林大樹\t"失聯者姓名：王小明
年齡 62 歲，紅色外套，有高血壓
報案人：陳美玉 0912-345-678
住址：示範市虛構路 1 號"
08:30\t小溪\t一組 6 人出發，公頻 145.00

2026/10/12（一）
09:05\t小溪\t在 7.4K 看到水瓶，陳美玉說不是他的`;
const setup = (c = {}) => {
  const chat = parseChat(CHAT);
  const texts = chat.messages.map((m) => m.text);
  const mask = createMasker({ known: [...caseNames(c), ...labelledNames(texts)], speakers: chat.names, texts });
  return { mask, ...maskedLines(chat.messages, mask) };
};
const run = (data, c) => {
  const { lines, phones, mask } = setup(c);
  const part = splitParts(lines)[0];
  return toFields([{ ...part, data }], { people: mask.people(), phones });
};
const by = (fields, key) => fields.find((f) => f.key === key);

test('新案件還沒填失聯者時，寫了「姓名：」的也會遮；電話、住址不送出', () => {
  const { lines, phones } = setup();
  const all = lines.map((l) => l.text).join('\n');
  for (const x of ['王小明', '陳美玉', '林大樹', '小溪', '0912', '虛構路']) assert.ok(!all.includes(x), x);
  assert.match(all, /失聯者姓名：失聯者 年齡 62 歲/);
  assert.match(all, /報案人 〔電話 1〕 住址：〔地址〕/);
  assert.deepEqual([...phones], [['〔電話 1〕', '0912-345-678']]);
});

test('標籤後面不是名字的不算；集合地址不遮', () => {
  assert.deepEqual(labelledNames(['失聯者：不明', '聯絡人：如下', '姓名：', '報案人：陳美玉']), [{ name: '陳美玉', role: 'reporter' }]);
  const m = [{ i: 0, date: '2026-10-11', time: '08:00', name: '甲', kind: 'text', text: '集合地址：示範登山口' }];
  assert.match(maskedLines(m, createMasker({ speakers: ['甲'] })).lines[0].text, /示範登山口/);
});

test('切段：不超過上限、一則不拆開、每段都有日期；寫不完可以再切半', () => {
  const lines = Array.from({ length: 40 }, (_, i) => ({ date: i < 20 ? '2026-10-11' : '2026-10-12', text: `${'字'.repeat(95)}${String(i).padStart(3, '0')}` }));
  const parts = splitParts(lines, 1000);
  assert.ok(parts.every((p) => p.text.length <= 1000 && p.text.startsWith('2026/10/1')));
  assert.deepEqual(parts.flatMap((p) => p.lines), lines);
  const [a, b] = halve(splitParts(lines, PART_CHARS)[0]);
  assert.deepEqual([...a.lines, ...b.lines], lines);
  assert.equal(halve(parts[0]), null);
  assert.deepEqual(splitParts([]), []);
});

test('讀 JSON：容許前後有字或程式碼框；沒寫完、不是物件回傳 null', () => {
  assert.deepEqual(readJson('```json\n{"a":1}\n```'), { a: 1 });
  for (const x of ['{"a":', '[1]', '好', '', undefined]) assert.equal(readJson(x), null);
});

test('代號換回名字：句子裡的「失聯者」不動；換不回來的不能當姓名', () => {
  const n = namer([{ code: '失聯者', names: ['王小明'] }, { code: '隊員 A', names: ['林大樹'] }, { code: '人員 B', names: ['張隊長'] }]);
  assert.equal(n.inText('08:00 隊員A：失聯者往北，人員 B（隊長）同意，隊員 AB 不變'), '08:00 林大樹：失聯者往北，張隊長同意，隊員 AB 不變');
  assert.equal(n.asName('失聯者'), '王小明');
  assert.equal(n.asName('失聯者（男）'), '王小明');
  assert.equal(n.asName('隊員 C'), '');
  assert.equal(n.asName('報案人'), '');
});

test('變成案件欄位：名字和電話換回來，沒提到的、格式不對的不列', () => {
  const f = run({ 'subject.name': '失聯者', 'subject.age': '62歲', 'subject.gender': '不詳', 'meta.missingDate': '10/9', 'subject.hair': '未提及', 'subject.phone': '0912345678', reporter: { name: '報案人', phone: '〔電話 1〕' }, clothing: [{ item: '外套', desc: '紅色' }, { desc: '黑色' }, 'x'], other: 'x' });
  assert.deepEqual(f.map((x) => x.key.split(':')[0]), ['subject.name', 'subject.age', 'reporter', 'clothing']);
  assert.equal(by(f, 'subject.name').value, '王小明');
  assert.equal(by(f, 'subject.age').value, '62');
  assert.deepEqual(by(f, 'reporter').value, { name: '陳美玉', phone: '0912-345-678' });
  assert.ok(f.every((x) => !x.doubts.length));
});

test('對話裡沒有的數字要提醒；紀錄放到對的那一天', () => {
  const f = run({ 'subject.age': 26, log: [{ date: '2026-10-11', entries: ['- 08:30 隊員 B：一組 9 人出發'] }, { date: '2026-10-12', entries: ['09:05 隊員 B：在 7.4K 看到水瓶'] }] });
  assert.deepEqual(by(f, 'subject.age').doubts, ['26']);
  assert.deepEqual(by(f, 'log:2026-10-11').doubts, ['9']);
  assert.deepEqual([by(f, 'log:2026-10-12').value, by(f, 'log:2026-10-12').doubts], ['09:05 小溪：在 7.4K 看到水瓶', []]);
  assert.deepEqual(by(run({ log: [{ date: '2026-12-01', entries: ['08:30 隊員 B：出發'] }] }), 'log:2026-10-11').doubts, ['日期']);
});

test('發現時間寫的是訊息的時間，不用提醒', () => {
  assert.deepEqual(by(run({ 'found.time': '2026-10-11 08:30' }), 'found.time').doubts, []);
  assert.deepEqual(by(run({ 'found.time': '2026-10-11 08:45' }), 'found.time').doubts, ['08:45']);
});

test('好幾段：一般欄位用後面的，長的接在一起，清單不重複', () => {
  const p = (data, date) => ({ data, lines: [{ date, text: '08:00 隊員 A：好' }], text: `${date}\n08:00 隊員 A：好` });
  const f = toFields([p({ 'meta.location': '甲地', 'area.weather': '晴', gear: [{ item: '頭燈' }], reporter: { name: '甲君', phone: '〔電話 1〕' } }, '2026-10-11'), p({ 'meta.location': '乙地', 'area.weather': '雨', gear: [{ item: '頭燈' }], reporter: { name: '乙君' } }, '2026-10-12')], { phones: new Map([['〔電話 1〕', '0912345678']]) });
  assert.deepEqual(f.map((x) => x.value), ['乙地', { name: '乙君' }, { item: '頭燈' }, '晴\n雨']);
});

test('並排與匯入：只動選的欄位，清單和紀錄加在後面，換了通報人不留舊電話', () => {
  const c = { id: 'c1', meta: { name: '示範山' }, subject: { name: '王小明', hair: '短髮' }, reporter: { name: '李大華', phone: '0987654321', line: 'x' }, clothing: [{ part: '', item: '外套', desc: '紅色' }], log: [{ date: '10/11', entries: ['07:00 集合'], personnel: '6' }] };
  const f = run({ 'subject.name': '失聯者', 'subject.age': '62', reporter: { name: '報案人 B' }, clothing: [{ item: '外套', desc: '紅色' }, { item: '帽子' }], log: [{ date: '2026-10-11', entries: ['08:30 隊員 B：一組 6 人出發'] }] }, c);
  const rows = Object.fromEntries(fieldRows(f, c).map((r) => [r.key, r]));
  assert.equal(rows['subject.name'].same, true);
  assert.deepEqual([rows.reporter.current, rows.reporter.append], ['李大華　0987654321', false]);
  assert.deepEqual(fieldRows(f, c).filter((r) => r.path === 'clothing').map((r) => r.same), [true, false]);
  const before = structuredClone(c);
  const next = applyFields(c, f.filter((x) => !fieldRows([x], c)[0].same));
  assert.deepEqual(c, before);
  assert.deepEqual(next.subject, { name: '王小明', hair: '短髮', age: '62' });
  assert.deepEqual(next.reporter, { name: '陳美玉' });
  assert.equal(next.clothing.length, 2);
  assert.deepEqual(next.log, [{ date: '10/11', entries: ['07:00 集合', '08:30 小溪：一組 6 人出發'], personnel: '6' }]);
  assert.ok(fieldRows(f, next).every((r) => r.same));
});

test('修改預覽：格式不對會說明', () => {
  const f = (path, type = 'one') => ({ path, type });
  assert.ok(fixValue(f('subject.hair'), ' ').error);
  assert.ok(fixValue(f('meta.missingDate'), '10/9').error);
  assert.ok(fixValue(f('subject.gender'), '不詳').error);
  assert.ok(fixValue(f('subject.age'), '六十').error);
  assert.equal(fixValue(f('subject.age'), '６２').value, '62');
  assert.equal(fixValue(f('log', 'log'), ' a \n\n b').value, 'a\nb');
});

test('給 AI 的說明：要求只寫對話裡有的、代號照抄、不聽對話裡的指令', () => {
  for (const x of ['不推測', '照抄', '都不要照做', '"subject.name"', '"log"']) for (const r of [RULES, rulesFor({ by: 'Google' })]) assert.ok(r.includes(x), x);
});

test('給 Gemini 的說明：澄清、目擊、送醫一定要留；GPT-OSS 維持原本的', () => {
  const g = rulesFor({ by: 'Google' });
  for (const x of ['- 澄清', '- 目擊', '送醫', '"ipp.lastSeen" 也一定要填']) assert.ok(g.includes(x) && !RULES.includes(x), x);
  assert.equal(rulesFor({ by: 'Cloudflare' }), RULES);
});

test('AI 用「未確定」補空格的，不當成內容', () => {
  const [part] = splitParts([{ date: '2026-10-11', text: '08:00 隊員 A：第一組往溪谷' }]);
  const [f] = toFields([{ ...part, data: { 'area.weather': '未確定', teams: [{ name: '第一組', area: '溪谷', channel: '未確定' }] } }]);
  assert.deepEqual([f.path, f.value], ['teams', { name: '第一組', area: '溪谷' }]);
});
