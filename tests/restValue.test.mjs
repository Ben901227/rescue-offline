// 一般資料和 Firestore REST 格式互轉
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { toScript, SOURCES } from '../scripts/build-gas.mjs';
import { encodeFields, decodeFields, encodeValue, decodeValue } from '../js/lib/restValue.js';

const data = {
  text: '王小明', empty: '', int: 3, zero: 0, minus: -5, float: 1.5, yes: true, no: false, none: null,
  list: ['2030-01-01', 2, null, { a: [1] }], emptyList: [], map: { '2030-01-01': 'field', deep: { x: [true] } }, emptyMap: {},
};

test('轉過去再轉回來，內容相同', () => {
  assert.deepEqual(decodeFields(encodeFields(data)), data);
  assert.deepEqual(decodeFields(JSON.parse(JSON.stringify(encodeFields(data)))), data);
});

test('時間：寫入用 Date，讀出是字串，而且保留伺服器給的精確度', () => {
  const at = new Date('2030-01-01T01:02:03.004Z');
  assert.deepEqual(encodeFields({ at }), { at: { timestampValue: '2030-01-01T01:02:03.004Z' } });
  assert.equal(decodeValue({ timestampValue: '2030-01-01T01:02:03.004005Z' }), '2030-01-01T01:02:03.004005Z');
  assert.deepEqual(encodeValue(vm.runInNewContext('new Date(0)')), { timestampValue: '1970-01-01T00:00:00.000Z' });
});

test('沒有欄位的文件是空物件；不認得的型別是 null', () => {
  assert.deepEqual(decodeFields(undefined), {});
  assert.equal(decodeValue({ geoPointValue: { latitude: 1, longitude: 2 } }), null);
  assert.deepEqual(decodeValue({ arrayValue: {} }), []);
  assert.deepEqual(decodeValue({ mapValue: {} }), {});
});

test('不是正常數字就丟錯；很大的整數不會變成錯誤的格式', () => {
  for (const n of [NaN, Infinity]) assert.throws(() => encodeValue(n));
  assert.deepEqual(encodeValue(1e21), { doubleValue: 1e21 });
  assert.deepEqual(encodeValue(-0), { integerValue: '0' });
});

test('合成後端時，頂層名稱不會和其他共用檔案重複', () => {
  const files = SOURCES;
  const names = files.flatMap((f) => [...toScript(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).matchAll(/^(?:const|let|function|async function|class) (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});
