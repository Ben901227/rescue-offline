// LINE 匯出檔的解析。人名、電話、地點全部虛構。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChat, inRange } from '../js/lib/lineChat.js';

const IOS = `\uFEFF[LINE] 雲霧山演練群的聊天記錄\r
儲存日期：2026/11/09 10:20\r
\r
2026/11/07（六）\r
上午12:05\t林大樹\t集合地點改到登山口\r
上午09:15\t林大樹\t"第一組出發\r
帶無線電\r
\r
記得吃早餐"\r
下午12:30\t陳小溪\t[照片]\r
下午03:20\t陳小溪\t收到\r
\r
2026/11/08（日）\r
上午08:00\t\t林大樹邀請王阿丘加入\r
上午08:01\t王阿丘\t[貼圖]\r
`;
const ANDROID = `[LINE] 雲霧山演練群的聊天記錄
儲存日期：2026/11/09 10:20

2026/11/07（週六）
09:15\t林大樹\t第一組出發
帶無線電
15:20\t陳小溪\t收到

2026/11/08（週日）
08:00\t林大樹已收回訊息
23:59\t陳小溪\t晚安
`;
const brief = (c) => c.messages.map((m) => [m.date, m.time, m.name, m.kind]);

test('iOS：上午下午、跨日、引號包起來的多行訊息、系統文字', () => {
  const c = parseChat(IOS);
  assert.deepEqual(brief(c), [
    ['2026-11-07', '00:05', '林大樹', 'text'],
    ['2026-11-07', '09:15', '林大樹', 'text'],
    ['2026-11-07', '12:30', '陳小溪', 'media'],
    ['2026-11-07', '15:20', '陳小溪', 'text'],
    ['2026-11-08', '08:00', '', 'system'],
    ['2026-11-08', '08:01', '王阿丘', 'media'],
  ]);
  assert.equal(c.messages[1].text, '第一組出發\n帶無線電\n\n記得吃早餐');
  assert.deepEqual(c.days, [{ date: '2026-11-07', count: 4 }, { date: '2026-11-08', count: 2 }]);
});

test('Android：24 小時制、沒有引號的多行訊息、只有兩欄的系統訊息', () => {
  const c = parseChat(ANDROID);
  assert.deepEqual(brief(c), [
    ['2026-11-07', '09:15', '林大樹', 'text'],
    ['2026-11-07', '15:20', '陳小溪', 'text'],
    ['2026-11-08', '08:00', '', 'system'],
    ['2026-11-08', '23:59', '陳小溪', 'text'],
  ]);
  assert.equal(c.messages[0].text, '第一組出發\n帶無線電');
});

test('發言者和系統訊息裡的人都列進名單，群組名稱和標頭不算', () => {
  assert.deepEqual(parseChat(IOS).names, ['林大樹', '陳小溪', '王阿丘']);
  assert.deepEqual(parseChat('2026/11/07（六）\n09:00\t林大樹將趙小石退出群組\n09:01\t周小葉加入聊天\n09:02\t吳小岩已退出群組\n09:03\t\t鄭小雲離開聊天').names, ['林大樹', '趙小石', '周小葉', '吳小岩', '鄭小雲']);
});

test('上午、下午與其他時段的換算', () => {
  const at = (t) => parseChat(`2026/11/07（六）\n${t}\t林大樹\t好`).messages[0]?.time;
  assert.equal(at('上午12:00'), '00:00');
  assert.equal(at('下午12:00'), '12:00');
  assert.equal(at('下午11:59'), '23:59');
  assert.equal(at('上午 9:05'), '09:05');
  assert.equal(at('9:05 PM'), '21:05');
  assert.equal(at('凌晨3:10'), '03:10');
  assert.equal(at('中午12:10'), '12:10');
  assert.equal(at('晚上8:10'), '20:10');
  assert.equal(at('0:07'), '00:07');
  assert.equal(at('25:07'), undefined);
});

test('訊息裡的日期、時間不會被當成新的一天或新訊息', () => {
  const c = parseChat(`2026/11/07（六）
09:15\t林大樹\t行程：
2026/11/08（日）
09:30 登山口集合
10:00 出發
09:16\t陳小溪\t"明天
2026/11/08（日）
上午08:00 見"

2026/11/08（日）
08:00\t陳小溪\t到了`);
  assert.equal(c.messages.length, 3);
  assert.equal(c.messages[0].text, '行程：\n2026/11/08（日）\n09:30 登山口集合\n10:00 出發');
  assert.equal(c.messages[1].text, '明天\n2026/11/08（日）\n上午08:00 見');
  assert.equal(c.messages[2].date, '2026-11-08');
});

test('只有一天的對話，訊息最後一行是日期也不會換日', () => {
  const c = parseChat('[LINE] 群\n儲存日期：2026/11/20 10:20\n\n2026/11/07（六）\n09:15\t林大樹\t第一梯\n2026/11/14（六）\n09:16\t陳小溪\t第二梯\n2026/11/15（日）\n09:17\t林大樹\t好');
  assert.deepEqual(c.days, [{ date: '2026-11-07', count: 3 }]);
  assert.equal(c.messages[1].text, '第二梯\n2026/11/15（日）');
});

test('日期之間沒有空行的檔案也能換日', () => {
  const c = parseChat('[LINE] 群\n\n2026/11/07（六）\n09:15\t林大樹\t好\n2026/11/08（日）\n08:00\t林大樹\t早\n2026/11/09（一）\n09:00\t林大樹\t早');
  assert.equal(c.days.length, 3);
});

test('訊息只有開頭有引號時，不會把後面的訊息都吃掉', () => {
  const c = parseChat('2026/11/07（六）\n09:15\t林大樹\t"有人看到嗎\n09:16\t陳小溪\t沒有\n09:17\t林大樹\t"好"');
  assert.deepEqual(c.messages.map((m) => m.text), ['"有人看到嗎', '沒有', '"好"']);
});

test('電腦版：日期用點、欄位用空白隔開', () => {
  const c = parseChat('2026.11.07 星期六\n09:15 林大樹 第一組 出發\n09:16 陳小溪 收到\n續行文字');
  assert.deepEqual(c.messages.map((m) => [m.name, m.text]), [['林大樹', '第一組 出發'], ['陳小溪', '收到\n續行文字']]);
});

test('訊息內容裡的 Tab 保留', () => {
  assert.equal(parseChat('2026/11/07（六）\n09:15\t林大樹\t甲\t乙').messages[0].text, '甲\t乙');
});

test('不是 LINE 匯出檔、空檔：沒有訊息', () => {
  for (const s of ['', '你好\n這不是聊天記錄', '2026/13/45（六）\n09:00\t林大樹\t好']) assert.equal(parseChat(s).messages.length, 0);
});

test('貼圖、照片等只有固定文字才算媒體，一般句子不算', () => {
  const kind = (t) => parseChat(`2026/11/07（六）\n09:00\t林大樹\t${t}`).messages[0].kind;
  for (const t of ['[照片]', '[貼圖]', '[影片]', '[語音訊息]', '[檔案]', '照片', '貼圖', '☎ 通話時間 0:32', '☎ 未接來電']) assert.equal(kind(t), 'media', t);
  for (const t of ['照片在這裡', '[位置資訊] 登山口', '貼圖好可愛']) assert.equal(kind(t), 'text', t);
  assert.equal(kind('已收回訊息'), 'system');
});

test('日期範圍含頭尾；沒選就是全部', () => {
  const { messages } = parseChat(IOS);
  assert.equal(inRange(messages, '2026-11-08', '2026-11-08').length, 2);
  assert.equal(inRange(messages, '', '2026-11-07').length, 4);
  assert.equal(inRange(messages).length, 6);
});

test('兩萬行很快解析完', () => {
  const lines = ['2026/11/07（六）'];
  for (let i = 0; i < 20000; i++) lines.push(`09:${String(i % 60).padStart(2, '0')}\t隊友${i % 40}號\t第 ${i} 則 回報位置`);
  const t = performance.now();
  assert.equal(parseChat(lines.join('\n')).messages.length, 20000);
  assert.ok(performance.now() - t < 2000);
});
