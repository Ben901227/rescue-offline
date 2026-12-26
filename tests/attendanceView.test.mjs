// 出勤頁的畫面：誰看得到金額、狀態怎麼寫、姓名有沒有跳脫。人物與金額是假的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import './fixtures/peopleFirebase.mjs';
const { cardHtml, historyHtml, summaryHtml, dayColumns, ready, overlay, clashText } = await import('../js/views/attendance.js');

const D1 = '2026-11-01';
const row = (x = {}) => ({ id: 'p1', name: '虛構一', plan: { [D1]: 'field' }, status: 'approved', guest: false, recorded: true, actual: { [D1]: 'field' }, was: { [D1]: 'field' }, days: 1, points: 2, state: 'open', pending: false, ...x });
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

test('還沒儲存的修改只記自己改的那幾天：別人後來記的其他天要留著', () => {
  const now = row({ actual: { [D1]: 'field', '2026-11-03': 'drone' }, was: { [D1]: 'field', '2026-11-03': 'drone' } });
  const r = overlay(now, { [D1]: 'support' });
  assert.deepEqual([r.actual, r.dirty, r.days], [{ [D1]: 'support', '2026-11-03': 'drone' }, true, 2]);
  assert.equal(overlay(now, { [D1]: 'field' }).dirty, undefined);
  assert.deepEqual(overlay(now, { [D1]: '' }).actual, { '2026-11-03': 'drone' });
});

test('核准的日子沒記到場：卡片要寫出是哪幾天', () => {
  assert.match(text(cardHtml(row({ missing: ['2026-11-02'] }), lead)), /11\/2（一）.*沒有記到場/);
});

test('合計不含還沒儲存的人；要重算的不說成還沒核定', () => {
  const paid = (x) => row({ pay: { days: 1, amount: 700, final: true }, state: 'final', ...x });
  const t = text(summaryHtml([paid(), paid({ dirty: true }), paid({ state: 'pay', pay: { days: 1, amount: 300, final: false } })], lead));
  assert.match(t, /1,000 元/);
  assert.match(t, /1 人是預估/);
  assert.match(t, /1 人.*沒有算進去/);
  assert.doesNotMatch(t, /還沒核定/);
});

test('補貼讀不到時說讀不到，不說沒連上網路', () => {
  assert.match(text(cardHtml(row(), { ...lead, money: false, moneyError: true })), /補貼暫時讀不到/);
});

test('別人也記過：只能選要留哪一份，不能改、不能儲存、不能核定；兩份內容都寫出來', () => {
  const r = row({ clash: true, pending: true });
  const html = cardHtml(r, lead);
  assert.match(text(html), /別人也記過.*還沒存進去.*選擇要留哪一份/);
  assert.match(html, /<select[^>]*disabled/);
  assert.doesNotMatch(html, /data-save|data-final/);
  assert.equal(ready({ ...r, pending: false }, lead), false);
  assert.doesNotMatch(summaryHtml([row({ clash: true, recorded: false })], lead), /attSaveAll/);
  assert.match(text(clashText({ dates: [D1, '2026-11-02'], mine: { [D1]: 'field' }, theirs: { '2026-11-02': 'support' } })), /你記的 11\/1（日）現場 、 11\/2（一）沒到 別人記的 11\/1（日）沒到 、 11\/2（一）後勤/);
});

test('離線記的沒有存進去：寫出原因，可以按知道了', () => {
  assert.match(text(cardHtml(row({ failed: "x", error: "x", lost: { [D1]: "field", "2026-11-02": null } }), lead)), /^(?!.*x.*x).*你記的是：11\/1（日）現場、11\/2（一）沒到/);
  assert.match(cardHtml(row({ failed: '沒有權限<b>' }), lead), /沒有權限&lt;b&gt;.*data-drop/);
});
