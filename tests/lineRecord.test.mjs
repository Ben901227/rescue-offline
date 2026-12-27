// LINE 對話 → 每日搜救紀錄草稿，以及併進案件的 log。內容全部虛構。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatText, draftFor, addToLog, dayEntries, findDay } from '../js/lib/lineRecord.js';

const msgs = [
  { i: 0, date: '2026-11-07', time: '09:15', name: '林大樹', text: '第一組出發\n\n帶無線電', kind: 'text' },
  { i: 1, date: '2026-11-07', time: '09:20', name: '陳小溪', text: '[照片]', kind: 'media' },
  { i: 2, date: '2026-11-07', time: '09:21', name: '', text: '王阿丘加入聊天', kind: 'system' },
  { i: 3, date: '2026-11-08', time: '08:00', name: '陳小溪', text: '到了', kind: 'text' },
];
const mask = { speaker: (n) => ({ 林大樹: '隊員 A', 陳小溪: '隊員 B' })[n], text: (m) => m.text.replace('王阿丘', '隊員 C') };

test('複製的文字依日期分段，名字用代號', () => {
  assert.equal(chatText(msgs, mask), '2026/11/07（六）\n09:15 隊員 A：第一組出發\n\n帶無線電\n09:20 隊員 B：[照片]\n09:21 隊員 C加入聊天\n\n2026/11/08（日）\n08:00 隊員 B：到了');
});

test('草稿一則一行，不含照片、貼圖和系統訊息', () => {
  assert.equal(draftFor(msgs, '2026-11-07', mask), '09:15 隊員 A：第一組出發 帶無線電');
  assert.equal(draftFor(msgs, '2026-11-09', mask), '');
});

test('草稿拆成一行一則，空行不算', () => {
  assert.deepEqual(dayEntries('  甲 \n\n乙\r\n'), ['甲', '乙']);
});

test('沒有這一天：依日期順序插入', () => {
  const log = [{ date: '11/6', entries: ['a'] }, { date: '11/9', entries: ['b'] }];
  assert.deepEqual(addToLog(log, '2026-11-07', ['新']).map((l) => l.date), ['11/6', '11/07', '11/9']);
  assert.deepEqual(addToLog(null, '2026-11-07', ['新']), [{ date: '11/07', entries: ['新'] }]);
  assert.deepEqual(addToLog([{ date: '第一天' }], '2026-11-07', ['新']).map((l) => l.date), ['第一天', '11/07']);
});

test('已經有這一天：加在後面，其他欄位和原本的內容不動', () => {
  for (const date of ['11/7', '11/07', '2026/11/07', '2026-11-07', '11月7日', '11/07（六）', '2026 年 11 月 7 日']) {
    const log = [{ date, personnel: '3 人', entries: ['原本'], meeting: '晚會' }];
    assert.deepEqual(addToLog(log, '2026-11-07', ['新']), [{ date, personnel: '3 人', entries: ['原本', '新'], meeting: '晚會' }], date);
    assert.deepEqual(log[0].entries, ['原本']);
  }
});

test('一樣的句子不重複加；別的日期、別的年份不會認錯', () => {
  assert.deepEqual(addToLog([{ date: '11/7', entries: ['甲'] }], '2026-11-07', ['甲', '乙'])[0].entries, ['甲', '乙']);
  assert.equal(findDay([{ date: '11/17' }, { date: '1/17' }, { date: '2025/11/07' }, { date: '' }, null], '2026-11-07'), -1);
});

test('跨年：1/1 排在 12/31 後面', () => {
  assert.deepEqual(addToLog([{ date: '12/31' }], '2027-01-01', ['新']).map((l) => l.date), ['12/31', '01/01']);
  assert.deepEqual(addToLog([{ date: '1/1' }], '2026-12-31', ['新']).map((l) => l.date), ['12/31', '1/1']);
});

test('舊資料的 entries 是一段文字也不會不見', () => {
  assert.deepEqual(addToLog([{ date: '11/7', entries: '原本' }], '2026-11-07', ['新'])[0].entries, ['原本', '新']);
});
