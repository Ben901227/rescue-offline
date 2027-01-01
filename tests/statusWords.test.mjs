import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { saveWords, unsentNote, noCaseWords, distanceWait } from '../js/lib/statusWords.js';
import { searchDay } from '../js/lib/caseSchema.js';
import { todayTW } from '../js/lib/roster.js';
import { prodLink, PROD_URL } from '../js/lib/site.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('凌晨建案：日期是台灣的當天，搜索是第 1 天', () => {
  for (const [at, day] of [['2026-12-29T16:01:00Z', '2026-12-30'], ['2026-12-29T23:59:00Z', '2026-12-30'], ['2026-12-30T00:00:00Z', '2026-12-30'], ['2026-12-30T15:59:00Z', '2026-12-30']]) {
    const today = todayTW(Date.parse(at));
    assert.equal(today, day, at);
    assert.equal(searchDay(today, today), 1);
  }
  assert.equal(searchDay('2026-12-29', '2026-12-30'), 2); // 昨天通報、今天補登
  assert.equal(searchDay('2026-12-31', '2027-01-01'), 2);
  for (const bad of ['', undefined, '不清楚', '2026-12-31']) assert.equal(searchDay(bad, '2026-12-30'), null);
});

test('編輯頁不用世界標準時間算今天', () => assert.ok(!/new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/.test(read('js/views/editor.js'))));

test('儲存按鈕：沒登入不說會上傳，登入後才說誰會收到', () => {
  const out = saveWords({ authKnown: true, signedIn: false });
  assert.equal(out.button, '儲存到這支手機');
  assert.ok(!/自動收到/.test(out.note) && /其他人看不到/.test(out.note));
  assert.equal(saveWords({ authKnown: false, signedIn: false }).button, '儲存');
  assert.match(saveWords({ authKnown: true, signedIn: true }).note, /全隊會自動收到/);
  assert.match(saveWords({ authKnown: true, signedIn: true, restricted: true }).note, /參與的人會自動收到/);
  assert.match(saveWords({ authKnown: true, signedIn: true, restricted: true, practice: true }).note, /全隊/);
});

test('登入了但不會上傳的，不說會上傳', () => {
  const me = { authKnown: true, signedIn: true };
  for (const x of [{ staysHere: true }, { hasRole: false }]) assert.ok(!/上傳|自動收到/.test(JSON.stringify(saveWords({ ...me, ...x }))), JSON.stringify(x));
});

test('手機上的版本：不給上傳按鈕，免得多一個重複案件', () => {
  const n = unsentNote({ id: 'a', _sync: { source: 'phone', from: 'cloud' } }, { authKnown: true, signedIn: true, canCreate: true });
  assert.equal(n.action, null);
  assert.match(n.text, /比對/);
});

test('摘要的「尚未上傳」', () => {
  const me = { authKnown: true, signedIn: true, canCreate: true };
  const local = { id: 'a' };
  const cloud = { id: 'a', _sync: { source: 'cloud' } };
  assert.equal(unsentNote(local, { ...me, signedIn: false }).action, 'login');
  assert.equal(unsentNote(local, me).action, 'upload');
  assert.equal(unsentNote(local, { ...me, canCreate: false }).action, null);
  assert.equal(unsentNote(cloud, me), null);
  assert.equal(unsentNote(cloud, { ...me, signedIn: false }), null);
  assert.match(unsentNote({ ...cloud, _localEdit: true }, { ...me, signedIn: false }).title, /修改尚未上傳/);
  assert.equal(unsentNote(local, { ...me, authKnown: false }), null); // 還不知道有沒有登入，先不說
});

test('沒有案件時說明下一步', () => {
  const w = noCaseWords({ tab: 'map', signedIn: false, canCreate: true });
  assert.deepEqual(w.links.map((l) => l.label), ['同步與登入', '新增案件']);
  assert.match(w.text, /先登入.*離線底圖/);
  assert.ok(!/離線底圖/.test(noCaseWords({ tab: 'summary', signedIn: false, canCreate: true }).text));
  assert.equal(noCaseWords({ tab: 'map', signedIn: true, canCreate: false }).links.length, 1);
});

test('到各標記的距離：只有真的在等定位時才寫等待', () => {
  assert.match(distanceWait({ hasPos: false, hasCase: true }), /等待定位/);
  assert.match(distanceWait({ hasPos: false, denied: true, error: 'x' }), /權限未開啟/);
  assert.match(distanceWait({ hasPos: false, error: '定位逾時' }), /還沒取得位置/);
  assert.match(distanceWait({ hasPos: true, hasCase: false }), /先選擇案件/);
  assert.equal(distanceWait({ hasPos: true, hasCase: true }), null);
});

test('測試站轉到正式站時帶著導覽，其他東西不帶', () => {
  assert.equal(prodLink('?tour=offline', '#/map'), `${PROD_URL}?tour=offline#/map`);
  for (const [s, h] of [['', '#/map'], ['?tour=offline', '#/map?id=1'], ['?tour=%22%3E', '#/map'], ['?t=18', '#/list'], ['?tour=offline', '']]) assert.equal(prodLink(s, h), PROD_URL);
});

test('教學第一節：顯示、點開、複製的都是正式網址', () => {
  const guide = read('guide.html');
  assert.ok(guide.includes(`id="appUrl" href="${PROD_URL}">${PROD_URL}</a>`));
  assert.match(guide, /getElementById\('appUrl'\)\.href/);
});
