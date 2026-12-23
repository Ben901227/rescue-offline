import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { validateCase, normalizeCase, caseStatus, debriefForEdit, debriefForSave, hasDebrief, signalPoints, tidySignalPoints } from '../js/lib/caseSchema.js';

const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

test('空白範本通過驗證', () => {
  assert.deepEqual(validateCase(load('../cases/template.json')), []);
});

// 自己電腦上的 private/ 有案件檔時才跑；檔名不寫進程式，避免洩漏案名
const privateDir = new URL('../private/', import.meta.url);
const privateCases = existsSync(privateDir) ? readdirSync(privateDir).filter((f) => f.endsWith('.json')) : [];
test('私人案例資料通過驗證', { skip: !privateCases.length }, () => {
  privateCases.forEach((f, i) => assert.deepEqual(validateCase(load(`../private/${f}`)), [], `第 ${i + 1} 份`));
});

test('缺少必要欄位會回報', () => {
  const errs = validateCase({ meta: {}, area: { markers: [{ name: 'x', lat: 'a', lng: 1 }] } });
  assert.equal(errs.length, 3);
});

test('normalizeCase 把字串清單項目轉成物件', () => {
  const c = normalizeCase({ id: 'a', meta: { name: 'a' }, checklist: [{ group: '個人', items: ['頭燈'] }] });
  assert.deepEqual(c.checklist[0].items[0], { id: '0-0', text: '頭燈' });
  assert.equal(caseStatus(c), '搜索中');
});

test('routes 驗證', () => {
  const base = { id: 'a', meta: { name: 'a' } };
  assert.deepEqual(validateCase({ ...base, routes: [{ id: 'r1', name: 'A', points: [[23.9, 121.3], [23.91, 121.31]] }] }), []);
  assert.equal(validateCase({ ...base, routes: [{ id: 'r1', points: [[23.9, 121.3]] }] }).length, 1);
  assert.equal(validateCase({ ...base, routes: {} }).length, 1);
  assert.deepEqual(normalizeCase(base).routes, []);
});

test('signal points: default, validation, filtering', () => {
  const base = { id: 'x', meta: { name: 'n' } };
  assert.deepEqual(normalizeCase(base).area.signalPoints, []);
  assert.deepEqual(validateCase({ ...base, area: { signalPoints: [{ name: 'a', lat: null, lng: null }, { name: 'b', lat: 23.9, lng: 121.5 }, {}] } }), []);
  assert.ok(validateCase({ ...base, area: { signalPoints: 'x' } }).some((e) => e.includes('area.signalPoints')));
  assert.ok(validateCase({ ...base, area: { signalPoints: [{ name: 'a', lat: '23.9', lng: 121.5 }] } }).some((e) => e.includes('area.signalPoints[0]')));
  const empty = { name: '', via: '', lat: null, lng: null, note: '' };
  // key 依原本的順序編號，中間被略過的也算，才對得上地圖標記
  assert.deepEqual(signalPoints({ area: { signalPoints: [null, 'x', empty, { name: '鞍部' }, { name: '營地', lat: 23.9, lng: 121.5 }, { name: '壞座標', lat: '23.9', lng: 121.5 }] } }), [
    { name: '鞍部', key: 'SIG4', hasCoord: false },
    { name: '營地', lat: 23.9, lng: 121.5, key: 'SIG5', hasCoord: true },
    { name: '壞座標', lat: '23.9', lng: 121.5, key: 'SIG6', hasCoord: false },
  ]);
  assert.deepEqual(tidySignalPoints([empty, { ...empty, via: '145.00' }, { ...empty, name: '  ' }]), [{ ...empty, via: '145.00' }]);
  assert.equal(tidySignalPoints(undefined), undefined);
  assert.deepEqual(signalPoints({ area: {} }), []);
  assert.deepEqual(signalPoints({ area: { signalPoints: 'x' } }), []);
});

test('debrief: edit and save shapes', () => {
  const blank = { cause: '', lessons: [], source: '', url: '', news: '' };
  assert.deepEqual(debriefForEdit(null), blank);
  assert.deepEqual(debriefForEdit(undefined), blank);
  assert.deepEqual(debriefForEdit('甲\n\n 乙 '), { ...blank, lessons: ['甲', '乙'] });
  assert.deepEqual(debriefForEdit({ cause: 'c', lessons: '單行', extra: 1 }), { ...blank, cause: 'c', lessons: ['單行'], extra: 1 });
  assert.equal(debriefForSave(blank), null);
  assert.equal(debriefForSave({ ...blank, cause: '  ', lessons: [''] }), null);
  assert.equal(debriefForSave('  '), null);
  assert.equal(debriefForSave('文字'), '文字');
  assert.deepEqual(debriefForSave({ ...blank, url: 'https://example.com' }), { ...blank, url: 'https://example.com' });
  assert.deepEqual(debriefForEdit(['a', null, 2]), { ...blank, lessons: ['a', '2'] });
  assert.equal(debriefForEdit({ news: ['https://example.com/a', 'https://example.com/b'] }).news, 'https://example.com/a\nhttps://example.com/b');
  assert.equal(hasDebrief(['a']), true);
  assert.equal(hasDebrief([]), false);
  assert.equal(hasDebrief(null), false);
  assert.equal(hasDebrief(blank), false);
  assert.equal(hasDebrief('文字'), true);
  assert.equal(hasDebrief({ lessons: ['a'] }), true);
});
