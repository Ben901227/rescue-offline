// LINE 對話的遮蔽。人名、電話、身分證字號、地址全部虛構。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMasker, caseNames } from '../js/lib/lineMask.js';

const CASE = {
  subject: { name: '王曉明', nickname: '阿明、明哥' },
  reporter: { name: '李春花', line: 'spring.flower99' },
  ipp: { contacts: [{ name: '張文山', phone: '0900-000-001' }] },
  area: { localContacts: [{ name: '雲霧派出所' }, { name: '許小橋' }] },
  aclNames: { p1: '林大樹', p2: '陳小溪' },
  teams: [{ members: '林大樹(領隊)、周小葉 吳小岩' }],
  log: [{ names: ['鄭小雲'] }],
};
const make = (names = ['林大樹', '陳小溪', '阿土'], extra = []) => createMasker({ known: caseNames(CASE, extra), speakers: names });
const out = (text, m = make()) => m.text({ i: 0, text });
const same = (list, m) => list.forEach((t) => assert.equal(out(t, m), t, t));

test('手機、市話、國碼的各種寫法都遮', () => {
  for (const p of [
    '0912345678', '0912-345-678', '0912 345 678', '0912-345678', '0912.345.678', '09-12345678', '0912-34-56-78', '0912 - 345 - 678', '０９１２３４５６７８', '0912－345－678', '0912–345–678', '(0912)345678',
    '+886912345678', '+886-912-345-678', '+886 912 345 678', '886912345678', '00886912345678', '+886(0)912345678', '+886 2 2345 6789',
    '02-23456789', '(02)2345-6789', '（02）2345-6789', '02 2345 6789', '0223456789', '03-1234567', '037-123456', '049-2345678', '089-123456', '0836-12345', '02-2345-6789#123', '02-2345-6789 分機 12', '+81 90-1234-5678',
  ]) {
    assert.equal(out(`找${p}`), '找〔電話〕', p);
    assert.equal(out(`${p}，謝謝`), '〔電話〕，謝謝', p);
  }
  assert.equal(out('0912345678/0987654321'), '〔電話〕/〔電話〕');
  assert.equal(out('0912-345678 2人'), '〔電話〕 2人');
  for (const p of ['0912/345/678', '0912_345_678', '0912~345~678', '0912·345·678', '0912-3-45678', '886 2 2345 6789', '8860912345678', '008613800138000', '0912﹣345﹣678']) assert.equal(out(p), '〔電話〕', p);
  assert.equal(out('1.0912345678'), '1.〔電話〕');
  assert.equal(out('電話：2345-6789'), '電話：〔電話〕');
  assert.equal(out('市話2345678'), '市話〔電話〕');
});

test('座標、時間、海拔、日期、頻率不會被當成電話', () => {
  same([
    '24.123456, 121.654321', '24.1234567,121.0912345', 'N24.12345 E121.09123456', '24°08\'23.4" 121°05\'09.8"', '278912 2654321', 'X:278912 Y:2654321', '278912,2654321', '278912/2654321', '0900 27' + '8912 2654321', '278912.5 2654321.25', '(278912, 2654321)',
    '0900-1030', '0900-10' + '30 12人', '0930 1200', '09:00-10:30', '0900~1700', '0600 出發 1730 回報', '0900 10' + '30 1200',
    '海拔 2850m', '海拔3021公尺', '高度 1234-1567', '2026/11/07 09:15', '20261107 0915', '2026-11-07', '0930 28' + '50 12人', '0930 5 1200 2', '0000-0600 1200', '09/12 2026 10:30', 'T1 0900-1030', 'C1 2850 3021', '145.000', '144.0125 MHz', '430.10', '手機座標 278912 2654321', '共 12345678 步', '119', '1.6K 鞍部',
  ]);
});

test('身分證字號與居留證號：大小寫、全形都遮；接在別的英數字裡不算', () => {
  for (const id of ['A1' + '23456789', 'a2' + '23456789', 'Ａ１' + '２３４５６７８９', 'A 123456789', 'A-123456789', 'F8' + '12345678', 'AC' + '01234567', 'A1234 56789', 'A1234-56789', 'A12345 6789', 'A123 456 789']) assert.equal(out(`證號${id}。`), '證號〔身分證字號〕。', id);
  assert.equal(out('IDA123456789'), 'ID〔身分證字號〕');
  assert.equal(out('A123456789B223456789'), '〔身分證字號〕〔身分證字號〕');
  same(['XA1234567890', 'A12345678', 'BA123456789Z', 'A323456789']);
});

test('email 遮掉，前後的字留著', () => {
  assert.equal(out('寄到 someone.test+a@example.com 謝謝'), '寄到 〔email〕 謝謝');
  assert.equal(out('信箱abc_1@mail.example.com.tw，收'), '信箱〔email〕，收');
  assert.equal(out('ＡＢＣ＠example．com'), '〔email〕');
});

test('同一個人固定同一個代號，發言者和內文一致', () => {
  const m = make();
  assert.equal(m.speaker('林大樹'), '隊員 A');
  assert.equal(m.speaker('陳小溪'), '隊員 B');
  assert.equal(m.speaker('阿土'), '隊員 C');
  assert.equal(out('林大樹和陳小溪到了，阿土在後面', m), '隊員 A和隊員 B到了，隊員 C在後面');
  assert.equal(out('大樹請回報', m), '隊員 A請回報');
});

test('失聯者、報案人、聯絡人用身分當代號，小名也是同一個人', () => {
  assert.equal(out('王曉明（阿明）最後在溪谷，明哥穿紅外套，曉明有帶水'), '失聯者（失聯者）最後在溪谷，失聯者穿紅外套，失聯者有帶水');
  assert.equal(out('李春花說張文山見過他，LINE 是 spring.flower99'), '報案人說聯絡人 A見過他，LINE 是 〔LINE ID〕');
  assert.equal(out('許小橋開車'), '聯絡人 B開車');
  same(['雲霧派出所']);
});

test('分組成員、協勤名單、沒有帳號的參與者都算已知姓名', () => {
  const m = make(['林大樹'], ['馬小嶺']);
  for (const n of ['周小葉', '吳小岩', '鄭小雲', '馬小嶺']) assert.match(out(`${n}到了`, m), /^隊員 [A-Z]到了$/, n);
  same(['領隊到了'], m);
});

test('已知姓名後面有備註、稱謂或英文名，單獨寫名字也要遮', () => {
  const m = createMasker({ known: caseNames({ subject: { name: '王曉明（45歲）' }, reporter: { name: '李春花 太太' }, ipp: { contacts: [{ name: '許小橋、許小河' }] }, aclNames: { a: '林大樹 Tree', b: '陳小溪(溪哥)', c: 'Tony Lin' }, teams: [{ members: '林大樹' }] }), speakers: ['林大樹'] });
  assert.equal(out('王曉明不見了，45歲，李春花說', m), '失聯者不見了，45歲，報案人說');
  assert.equal(out('許小橋、許小河', m), '聯絡人 A、聯絡人 B');
  assert.equal(out('林大樹和Tree、陳小溪和溪哥', m), '隊員 A和隊員 A、隊員 B和隊員 B');
  assert.equal(out('Tony 到了，Tony Lin 收到，太太在家', m), '隊員 C 到了，隊員 C 收到，太太在家');
});

test('發言者換成別的代號，暱稱裡的短名也跟著換；案件裡的全名不動', () => {
  const m = make(['林大樹', '土哥 Tony', '小溪']);
  const a = m.people().find((p) => p.code === '隊員 A').id;
  m.add({ text: '土哥 Tony', person: a });
  assert.equal(out('Tony 和土哥', m), '隊員 A 和隊員 A');
  m.add({ text: '小溪', person: a });
  assert.equal(m.speaker('小溪'), '隊員 A');
  assert.notEqual(out('陳小溪', m), '隊員 A');
});

test('全部取消後只遮回一處，那一處真的會遮住；再取消也有效', () => {
  for (const word of ['阿土', '0912345678']) {
    const m = make();
    const msg = { i: 0, text: `${word}到了，${word}` };
    m.remove({ text: word });
    assert.equal(m.text(msg), msg.text);
    m.add({ text: word, at: { i: 0, start: 0, end: word.length }, label: '個資' });
    assert.equal(m.text(msg), `〔個資〕到了，${word}`);
    m.remove({ text: word });
    assert.equal(m.text(msg), msg.text);
  }
});

test('發言者暱稱含有已知姓名時是同一個人', () => {
  const m = make(['林大樹-東搜9期', '小溪', 'Tony Bear', '李春花（家屬）']);
  assert.equal(m.speaker('林大樹-東搜9期'), out('林大樹', m));
  assert.equal(m.speaker('小溪'), out('陳小溪', m));
  assert.equal(m.speaker('李春花（家屬）'), '報案人');
  assert.equal(out('tony bear 收到，Tony 你在哪', m), `${m.speaker('Tony Bear')} 收到，${m.speaker('Tony Bear')} 你在哪`);
});

test('名字相同的兩個人：只寫名字時不猜是誰', () => {
  const m = createMasker({ known: caseNames({ aclNames: { a: '林小松', b: '陳小松' } }), speakers: [] });
  assert.equal(out('小松到了，林小松也到了', m), '某人到了，隊員 A也到了');
});

test('單一個字、英文片段、常用詞不會整份誤遮', () => {
  const m = make(['明', 'Al', '不明', '東搜', '123']);
  same(['明天下落不明，東搜出發，Also 123 號'], m);
  assert.equal(out('Al 到了', m), `${m.speaker('Al')} 到了`);
  assert.equal(out('@明 請回報', m), `@${m.speaker('明')} 請回報`);
  assert.match(m.speaker('不明'), /^隊員 /);
});

test('標註（@）不認得的人也遮，@All 和 @時間不遮', () => {
  assert.equal(out('@路人甲 請回報'), '@某人 請回報');
  assert.equal(out('@林大樹 請回報'), '@隊員 A 請回報');
  same(['@All 集合', '@所有人 集合', '登山口 @0900 集合']);
});

test('手動加遮蔽：整份相同的字，或只遮一處；可以指定成已有的人', () => {
  const m = make();
  m.add({ text: '小黑', person: 'new' });
  assert.equal(out('小黑到了，小黑收到', m), '隊員 G到了，隊員 G收到');
  m.add({ text: '樹哥', person: m.people().find((p) => p.code === '隊員 A').id });
  assert.equal(out('樹哥', m), '隊員 A');
  m.add({ text: '雲霧路 1 號', label: '地址' });
  assert.equal(out('住雲霧路 1 號', m), '住〔地址〕');
  m.add({ at: { i: 5, start: 2, end: 3 }, label: '其他' });
  assert.equal(m.text({ i: 5, text: '他是紅的，紅衣服' }), '他是〔其他〕的，紅衣服');
  assert.equal(m.text({ i: 6, text: '他是紅的' }), '他是紅的');
  assert.equal(m.add({ text: '  ' }), false);
});

test('手動遮蔽蓋到自動遮蔽的一部分時，兩段都不會露出來', () => {
  const m = make();
  m.add({ text: '樹到', label: '其他' });
  assert.equal(out('林大樹到了', m), '〔其他〕了');
});

test('取消遮蔽：只取消一處，或相同的都取消；之後可以再遮回來', () => {
  const m = make();
  const msg = { i: 3, text: '阿土在，阿土走了' };
  const [first] = m.spans(msg);
  assert.deepEqual([first.start, first.end, first.code], [0, 2, '隊員 C']);
  m.remove({ i: 3, ...first });
  assert.equal(m.text(msg), '阿土在，隊員 C走了');
  m.remove({ text: '阿土' });
  assert.equal(m.text(msg), '阿土在，阿土走了');
  assert.equal(m.speaker('阿土'), '阿土');
  m.add({ text: '阿土', person: 'new' });
  assert.match(m.text(msg), /^隊員 .在，隊員 .走了$/);
  assert.notEqual(m.speaker('阿土'), '阿土');
});

test('取消較長的誤遮後，裡面的已知姓名仍然要遮', () => {
  const m = make(['林大樹隊']);
  m.remove({ text: '林大樹隊' });
  assert.equal(out('林大樹隊', m), `${out('林大樹', m)}隊`);
});

test('代號超過 26 個人也不重複', () => {
  const names = Array.from({ length: 60 }, (_, i) => `隊友${String.fromCharCode(0x4e00 + i * 7)}${i}`);
  const m = createMasker({ known: [], speakers: names });
  assert.equal(new Set(names.map((n) => m.speaker(n))).size, 60);
  assert.equal(m.speaker(names[26]), '隊員 AA');
});

test('案件資料缺欄位或格式不對也不會壞', () => {
  for (const c of [{}, null, { subject: null, reporter: 'x', teams: [null, { members: 3 }], log: [{ names: '林' }], aclNames: null, ipp: null, area: null }]) assert.ok(Array.isArray(caseNames(c)));
});

test('兩萬則、一百個名字不會卡住', () => {
  const names = Array.from({ length: 100 }, (_, i) => `隊友${String.fromCharCode(0x4e00 + i * 11)}`);
  const m = createMasker({ known: [], speakers: names });
  const t = performance.now();
  for (let i = 0; i < 20000; i++) m.text({ i, text: `第 ${i} 則：${names[i % 100]} 在 278912 2654321，電話 0912-345-678，海拔 2850m，請後面的人跟上` });
  assert.ok(performance.now() - t < 4000);
});

// ---------- 姓＋稱謂（不在名單上的人） ----------
const titled = (texts, names = ['林大樹', '陳小溪'], known = caseNames(CASE)) => createMasker({ known, speakers: names, texts });
const maskAll = (texts, ...a) => { const m = titled(texts, ...a); return texts.map((text, i) => m.text({ i, text })); };

test('姓＋稱謂：遮掉姓，稱謂留著；同一個稱呼固定同一個代號', () => {
  assert.deepEqual(maskAll(['消防局由張分隊長帶隊', '陳小姐來電', '張分隊長說要回撤', '張 分隊長到了']), ['消防局由人員 A（分隊長）帶隊', '人員 B（小姐）來電', '人員 A（分隊長）說要回撤', '人員 A（分隊長）到了']);
  for (const [t, title] of [['黃隊長', '隊長'], ['黃副隊長', '副隊長'], ['黃大隊長', '大隊長'], ['黃小隊長', '小隊長'], ['黃所長', '所長'], ['黃主任', '主任'], ['黃醫師', '醫師'], ['黃教練', '教練'], ['黃里長', '里長'], ['黃太太', '太太'], ['黃大哥', '大哥'], ['黃媽媽', '媽媽'], ['黃警員', '警員'], ['歐陽先生', '先生'], ['高隊長', '隊長'], ['林領隊', '領隊']]) assert.deepEqual(maskAll([`通知${t}了`]), [`通知人員 A（${title}）了`], t);
});

test('某姓民眾、姓某的人也遮', () => {
  assert.deepEqual(maskAll(['陳姓山友說有看到', '有一位姓林的先生', '王姓男子']), ['人員 A山友說有看到', '有一位人員 B的先生', '人員 C男子']);
});

test('不在名單上的全名加稱謂，整個名字都遮', () => {
  assert.deepEqual(maskAll(['周大山先生來電', '找吳大海隊長', '洪雲小姐']), ['人員 A（先生）來電', '找人員 B（隊長）', '人員 C（小姐）']);
  for (const n of ['張小明', '陳義雄', '張和平', '林有財', '陳來旺', '王向榮', '林長明', '陳國任', '林明', '李文', '陳林美玉']) for (const t of ['先生', '隊長']) assert.deepEqual(maskAll([`${n}${t}到了`]), [`人員 A（${t}）到了`], n + t);
  assert.deepEqual(maskAll(['周大山說他在稜線', '周大山先生來電', '周大山隊長']), ['人員 A說他在稜線', '人員 A（先生）來電', '人員 A（隊長）']);
  assert.deepEqual(maskAll(['陳大樹隊長到了']), ['人員 A（隊長）到了'], '名字一樣、姓不同的是另一個人');
});

test('已知的人加稱謂還是原本的代號，不會變成另一個人', () => {
  const m = titled(['林大樹隊長到了', '王曉明先生', '大樹隊長']);
  assert.equal(out('林大樹隊長到了', m), '隊員 A隊長到了');
  assert.equal(out('王曉明先生', m), '失聯者先生');
  assert.equal(out('大樹隊長', m), '隊員 A隊長');
  assert.deepEqual(m.people().filter((p) => p.code.startsWith('人員')), []);
  assert.deepEqual(maskAll(['李太太說', '李春花說'], ['李太太'], caseNames({ reporter: { name: '李太太' } }))[0], '報案人說');
});

test('一般用語不會被當成姓', () => {
  const texts = ['請向隊長回報', '向隊長報告', '和隊長確認', '謝謝隊長', '感謝隊長', '應隊長要求', '擔任隊長', '現任隊長', '曾任隊長', '下游隊員先撤', '對方隊長', '我方隊員', '也許隊長知道', '任何老師', '各位先生小姐', '許多小姐', '那位先生', '高雄分隊長', '高雄市大隊長', '林口大隊長', '林務局長', '林口分隊長', '金門縣消防局長', '地方搜救隊長', '通知隊長', '副隊長', '各組組長', '隊長', '姓名', '貴姓', '老百姓', '英文老師', '歷史老師', '完成隊長交辦', '工程隊長', '有關隊長的安排', '高的那位先生', '尤其隊長', '前段隊員', '後段隊長', '回程司機', '全程參加隊員', '失溫隊員先下撤', '落石隊員', '男方先生', '園方代表', '本周隊長', '雲林隊長', '樹林分隊長', '士林分隊長', '員林分隊長', '雲林虎尾分隊長', '兩張隊員的照片', '早安先生', '園區小姐', '高山症隊員', '古道上隊員', '林班地隊員', '林隊伍', '對方隊伍', '藍隊先走'];
  assert.deepEqual(maskAll(texts), texts);
});

test('簡稱、括號、空格的寫法也遮；張隊和張隊長是同一個人', () => {
  assert.deepEqual(maskAll(['張隊說先撤', '張隊長收到', '張  隊長', '張　隊長', '陳哥', '周大文(先生)來電']), ['人員 A（隊長）說先撤', '人員 A（隊長）收到', '人員 A（隊長）', '人員 A（隊長）', '人員 B（哥）', '人員 C（先生）來電']);
  assert.deepEqual(maskAll(['護士林小姐', '隊員林隊長']), ['護士人員 A（小姐）', '隊員人員 B（隊長）']);
});

test('對話裡真的有這個人時，一般用語仍然不遮', () => {
  assert.deepEqual(maskAll(['謝隊長到了', '謝謝隊長', '許隊長到了', '也許隊長知道', '方隊員、游隊員', '我方隊員', '下游隊員', '林隊長', '森林隊長']), ['人員 A（隊長）到了', '謝謝隊長', '人員 B（隊長）到了', '也許隊長知道', '人員 C（隊員）、人員 D（隊員）', '我方隊員', '下游隊員', '人員 E（隊長）', '森林隊長']);
});

test('姓＋稱謂可以取消，也可以改成已有的人', () => {
  const m = titled(['張隊長到了', '張隊長收到']);
  m.add({ text: '張隊長', person: m.people().find((p) => p.code === '隊員 A').id });
  for (const t of ['張隊長到了', '張 隊長到了']) assert.equal(out(t, m), '隊員 A到了');
  m.remove({ text: '張隊長' });
  for (const t of ['張隊長到了', '張 隊長到了']) assert.equal(out(t, m), t);
});

test('時間、代號後面的姓，和「張隊」後面接方向，也要遮', () => {
  assert.deepEqual(maskAll(['0900張隊長出發', '14:30張隊上山了', 'T1張隊長帶隊', '請張隊前往支援']), ['0900人員 A（隊長）出發', '14:30人員 A（隊長）上山了', 'T1人員 A（隊長）帶隊', '請人員 A（隊長）前往支援']);
  assert.deepEqual(maskAll(['林班長回報', '高中隊長到場']), ['人員 A（班長）回報', '人員 B（中隊長）到場']);
  for (const n of ['林道明', '方向榮', '周一明', '陳以安', '林業成', '陳經國']) assert.deepEqual(maskAll([`${n}先生`]), ['人員 A（先生）'], n);
});

test('動詞、地名、日子不會被當成全名而整份遮掉', () => {
  const texts = ['小林回報隊長', '小林回報已到', '老王通知隊長', '白石山隊員先撤', '白石山營地有水', '小李明天到', '辛苦隊長', '凌晨隊員', '陸續隊員', '警方隊員', '行李司機', '計程車司機', '羅東分隊長'];
  assert.deepEqual(maskAll(texts), texts);
  assert.equal(maskAll(['李明天先生', '小李明天到'])[1], '小李明天到');
});

test('取消或改代號時，同一個人的其他寫法一起改；只取消一處只要一次', () => {
  const texts = ['周大山先生', '周大山隊長', '周大山說', '張隊長', '張隊', '謝隊長', '謝謝隊長'];
  const all = (m) => texts.map((text, i) => m.text({ i, text }));
  const m = titled(texts);
  const a = m.people().find((p) => p.code === '隊員 A').id;
  m.add({ text: '周大山先生', person: a });
  m.add({ text: '張隊', person: a });
  m.add({ text: '謝隊長', person: a });
  assert.deepEqual(all(m), ['隊員 A', '隊員 A', '隊員 A說', '隊員 A', '隊員 A', '隊員 A', '謝謝隊長']);
  m.remove({ text: '周大山先生' });
  m.remove({ text: '張隊長' });
  m.remove({ text: '謝隊長' });
  assert.deepEqual(all(m), texts);
  const one = titled(texts);
  one.remove({ text: '周大山先生', i: 0, start: 0, end: 5 });
  assert.deepEqual(all(one).slice(0, 3), ['周大山先生', '人員 A（隊長）', '人員 A說']);
});

test('正規表示式沒有同名的群組（iOS 16 會讓整個 App 打不開）', () => {
  const names = [...readFileSync(new URL('../js/lib/lineMask.js', import.meta.url), 'utf8').matchAll(/\(\?<([a-z]\w*)>/gi)].map((x) => x[1]);
  assert.equal(new Set(names).size, names.length);
});
