// LINE 對話的遮蔽。人名、電話、身分證字號、地址全部虛構。
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(out('0912345678/0923456789'), '〔電話〕/〔電話〕');
  assert.equal(out('0912-345678 2人'), '〔電話〕 2人');
  for (const p of ['0912/345/678', '0912_345_678', '0912~345~678', '0912·345·678', '0912-3-45678', '886 2 2345 6789', '8860912345678', '008613800138000', '0912﹣345﹣678']) assert.equal(out(p), '〔電話〕', p);
  assert.equal(out('1.0912345678'), '1.〔電話〕');
  assert.equal(out('電話：2345-6789'), '電話：〔電話〕');
  assert.equal(out('市話2345678'), '市話〔電話〕');
});

test('座標、時間、海拔、日期、頻率不會被當成電話', () => {
  same([
    '24.123456, 121.654321', '24.1234567,121.0912345', 'N24.12345 E121.09123456', '24°08\'23.4" 121°05\'09.8"', '278912 2654321', 'X:278912 Y:2654321', '278912,2654321', '278912/2654321', '0900 278912 2654321', '278912.5 2654321.25', '(278912, 2654321)',
    '0900-1030', '0900-1030 12人', '0930 1200', '09:00-10:30', '0900~1700', '0600 出發 1730 回報', '0900 1030 1200',
    '海拔 2850m', '海拔3021公尺', '高度 1234-1567', '2026/11/07 09:15', '20261107 0915', '2026-11-07', '0930 2850 12人', '0930 5 1200 2', '0000-0600 1200', '09/12 2026 10:30', 'T1 0900-1030', 'C1 2850 3021', '145.000', '144.0125 MHz', '430.10', '手機座標 278912 2654321', '共 12345678 步', '119', '1.6K 鞍部',
  ]);
});

test('身分證字號與居留證號：大小寫、全形都遮；接在別的英數字裡不算', () => {
  for (const id of ['A123456789', 'a223456789', 'Ａ１２３４５６７８９', 'A 123456789', 'A-123456789', 'F812345678', 'AC01234567', 'A1234 56789', 'A1234-56789', 'A12345 6789', 'A123 456 789']) assert.equal(out(`證號${id}。`), '證號〔身分證字號〕。', id);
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
