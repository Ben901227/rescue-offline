// 出勤頁的畫面：誰看得到金額、狀態怎麼寫、姓名有沒有跳脫。人物與金額是假的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import './fixtures/peopleFirebase.mjs';
const { cardHtml, historyHtml, summaryHtml, dayColumns, ready } = await import('../js/views/attendance.js');

const D1 = '2026-11-01';
const row = (x = {}) => ({ id: 'p1', name: '虛構一', group: 'field', status: 'approved', guest: false, recorded: true, actual: { [D1]: 'field' }, was: { [D1]: 'field' }, days: 1, points: 2, state: 'open', pending: false, ...x });
const lead = { rights: { lead: true, record: true, staff: false }, money: true, rate: true, notice: { drill: false }, dates: [D1] };
const rec = { ...lead, rights: { lead: false, record: true, staff: false }, money: false, rate: false };
const text = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

test('帶隊官：核定前寫預估，核定後寫已核定；沒有單價寫尚未設定單價', () => {
  assert.match(text(cardHtml(row({ pay: { days: 1, amount: 1300, final: false } }), lead)), /1,300 元 預估/);
  assert.match(text(cardHtml(row({ state: 'final', pay: { days: 1, amount: 1300, final: true } }), lead)), /1,300 元 已核定/);
  assert.match(text(cardHtml(row({ pay: null }), { ...lead, rate: false })), /尚未設定單價/);
  assert.match(text(cardHtml(row({ pay: { error: '還沒有效期資料' } }), lead)), /還沒有效期資料/);
});

test('記錄人：沒有補貼的字樣，也沒有核定按鈕', () => {
  const html = cardHtml(row(), rec) + summaryHtml([row()], rec);
  assert.doesNotMatch(html, /補貼|元|data-final|單價/);
});

test('可以核定：記錄過、沒有未送達、還沒核定或要重算；演練與非搜救員不行', () => {
  assert.equal(ready(row(), lead), true);
  for (const x of [{ state: 'final' }, { state: 'new', recorded: false }, { pending: true }, { state: 'guest', guest: true }, { pay: { error: 'x' } }, { dirty: true }]) assert.equal(ready(row(x), lead), false, JSON.stringify(x));
  for (const s of ['changed', 'pay']) assert.equal(ready(row({ state: s }), lead), true);
  assert.equal(ready(row(), { ...lead, notice: { drill: true } }), false);
  assert.equal(ready(row(), { ...lead, unread: true }), false);
  assert.equal(ready(row(), rec), false);
});

test('姓名與案名都要跳脫；未送達要寫出來', () => {
  const html = cardHtml(row({ name: '<img onerror=x>', pending: true }), lead);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /尚未送達/);
  assert.doesNotMatch(historyHtml([{ title: '<b>山', category: 'mission', actual: { [D1]: 'drone' }, days: 1 }]), /<b>山/);
});

test('日期欄：召集期間到今天為止，加上已經記過的和自己加的', () => {
  const rows = [row({ actual: { '2026-10-30': 'field' }, was: { '2026-10-30': 'field' } })];
  assert.deepEqual(dayColumns({ startDate: D1, endDate: '2026-11-05' }, rows, ['2026-11-07'], '2026-11-02'), ['2026-10-30', D1, '2026-11-02', '2026-11-07']);
});

test('履歷：案名、日期、組別與天數，沒有金額', () => {
  const t = text(historyHtml([{ title: '示範山', category: 'mission', actual: { [D1]: 'field', '2026-11-02': 'field', '2026-11-04': 'support' }, days: 3 }]));
  for (const x of ['示範山', '2026/11/1', '現場 2 天', '後勤 1 天', '3 天']) assert.ok(t.includes(x), `${x}：${t}`);
  assert.doesNotMatch(t, /元|補貼/);
  assert.match(historyHtml([]), /還沒有/);
});
