import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sortHandshakes, normalizeAt, fmtAt, handshakeColor, HANDSHAKE_COLORS, hexToRgb } from '../js/lib/handshakeOrder.js';

test('握手排序：依連線時間，沒填的排最後並依建立時間', () => {
  const list = [
    { id: 'a', created: '2026-10-20T01:00:00.000Z' },
    { id: 'b', at: '2026-10-19T08:30', created: '2026-10-22T01:00:00.000Z' },
    { id: 'c', created: '2026-10-19T01:00:00.000Z' },
    { id: 'd', at: '2026-10-18T22:05', created: '2026-10-23T01:00:00.000Z' },
  ];
  assert.deepEqual(sortHandshakes(list).map((h) => h.id), ['d', 'b', 'c', 'a']);
  assert.equal(list[0].id, 'a', '不改動原陣列');
});

test('握手排序：舊資料（沒有 at）、at 是 null 或亂碼都當沒填', () => {
  const list = [
    { id: 'x', at: 'abc', created: '3' },
    { id: 'y', at: null, created: '1' },
    { id: 'z', created: '2' },
    { id: 'w', at: '2026-01-01T00:00', created: '9' },
  ];
  assert.deepEqual(sortHandshakes(list).map((h) => h.id), ['w', 'y', 'z', 'x']);
});

test('握手排序：時間相同時依建立時間', () => {
  const list = [
    { id: 'b', at: '2026-10-19T08:30', created: '2' },
    { id: 'a', at: '2026-10-19T08:30', created: '1' },
  ];
  assert.deepEqual(sortHandshakes(list).map((h) => h.id), ['a', 'b']);
});

test('normalizeAt：空白 null、格式不對 undefined', () => {
  assert.equal(normalizeAt(''), null);
  assert.equal(normalizeAt(null), null);
  assert.equal(normalizeAt('2026-10-19T08:30'), '2026-10-19T08:30');
  assert.equal(normalizeAt('2026-10-19T08:30:15'), '2026-10-19T08:30');
  assert.equal(normalizeAt('2026-10-19 08:30'), '2026-10-19T08:30');
  assert.equal(normalizeAt('10/19 08:30'), undefined);
  assert.equal(normalizeAt('2026-13-40T99:99'), undefined);
  assert.equal(normalizeAt('2026-02-30T10:00'), undefined, '不存在的日期');
  assert.equal(normalizeAt('2026-10-21T24:00'), undefined, '24:00 不收');
  assert.equal(normalizeAt('2028-02-29T23:59'), '2028-02-29T23:59', '閏年');
});

test('fmtAt 與顏色', () => {
  assert.equal(fmtAt('2026-10-19T08:30'), '10/19 08:30');
  assert.equal(fmtAt(undefined), '');
  assert.equal(fmtAt('abc'), '');
  assert.equal(handshakeColor(0), HANDSHAKE_COLORS[0]);
  assert.equal(handshakeColor(HANDSHAKE_COLORS.length), HANDSHAKE_COLORS[0]);
  assert.deepEqual(hexToRgb('#D55E00'), [213, 94, 0]);
});

test('sw.js 預快取 handshakeOrder.js', () => {
  assert.ok(readFileSync(new URL('../sw.js', import.meta.url), 'utf8').includes("'js/lib/handshakeOrder.js'"));
});
