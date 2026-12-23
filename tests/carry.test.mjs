import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingUploads, pendingEdits, combine, hasPhoneEdits } from '../js/lib/carry.js';

const base = 'projects/x/databases/(default)/documents/';

test('待送寫入：只取照片與握手範圍，依順序，bytes 還原', () => {
  const rows = [
    { batchId: 3, mutations: [{ delete: `${base}cases/a/photos/p2` }] },
    { batchId: 1, mutations: [
      { update: { name: `${base}cases/a/photos/p1`, fields: { image: { bytesValue: 'AQID' }, lat: { doubleValue: 24.5 }, w: { integerValue: '7' }, lng: { nullValue: null }, grid: { mapValue: { fields: { n: { arrayValue: { values: [{ booleanValue: true }] } } } } } } } },
      { update: { name: `${base}cases/a`, fields: {} } },
      { update: { name: `${base}cases/a/routes/r1`, fields: {} } },
    ] },
    { batchId: 2, mutations: [{ update: { name: `${base}cases/a/photos/p1`, fields: { sensitive: { booleanValue: true } } }, updateMask: { fieldPaths: ['sensitive'] } }] },
  ];
  assert.deepEqual(pendingUploads(rows), [
    { path: 'cases/a/photos/p1', data: { image: new Uint8Array([1, 2, 3]), lat: 24.5, w: 7, lng: null, grid: { n: [true] } }, merge: false },
    { path: 'cases/a/photos/p1', data: { sensitive: true }, merge: true },
    { path: 'cases/a/photos/p2', remove: true },
  ]);
  assert.throws(() => pendingUploads([{ batchId: 1, mutations: [{ update: { name: `${base}cases/a/photos/p`, fields: { x: { geoPointValue: {} } } } }] }]));
});

test('待送的正式案件與路線會標記；練習資料、照片、航跡不會', () => {
  const m = (path) => ({ update: { name: base + path, fields: {} } });
  const r = pendingEdits([{ batchId: 1, mutations: [m('cases/a'), m('cases/b/routes/r'), { delete: `${base}cases/c/routes/r` }, m('cases/t/tracks/t1'), m('trainingCases/z'), m('cases/d/photos/p'), m('members/x')] }]);
  assert.deepEqual([...r], ['a', 'b', 'c']);
});

test('同一份文件的寫入合併', () => {
  assert.deepEqual(combine({ data: { a: 1, b: 1 }, merge: false }, { data: { b: 2 }, merge: true }), { data: { a: 1, b: 2 }, merge: false });
  assert.deepEqual(combine(undefined, { data: { b: 2 }, merge: true }), { data: { b: 2 }, merge: true });
  assert.deepEqual(combine({ data: { a: 1 }, merge: true }, { data: { c: 3 }, merge: false }), { data: { c: 3 }, merge: false });
});

test('手機上的修改：只是比較舊不算，未上傳的修改與路線才算', () => {
  const s = { id: 'a', meta: { name: '甲', location: '山' }, updatedAt: '2026-01-02', routes: [{ id: 'r', points: [1], created: '2026-01-01', by: 'x' }] };
  const p = (x) => ({ id: 'a', meta: { location: '山', name: '甲' }, updatedAt: '2026-01-02', _sync: { source: 'cloud' }, routes: s.routes, ...x });
  assert.equal(hasPhoneEdits(p({}), s), false);
  assert.equal(hasPhoneEdits(p({ meta: { name: '舊' }, updatedAt: '2026-01-01' }), s), false);
  assert.equal(hasPhoneEdits(p({ meta: { name: '新' }, updatedAt: '2026-01-03' }), s), true);
  assert.equal(hasPhoneEdits(p({ meta: { name: '新' }, updatedAt: '2026-01-01', _localEdit: true }), s), true);
  assert.equal(hasPhoneEdits(p({ meta: { name: '新' }, updatedAt: '2026-01-01', _sync: undefined }), s), true);
  assert.equal(hasPhoneEdits(p({ _localEdit: true }), s), false);
  assert.equal(hasPhoneEdits(p({ _localEdit: true, routes: [] }), s), true);
  assert.equal(hasPhoneEdits(p({ routes: [...s.routes, { id: 'r2', points: [2] }] }), s), true);
  assert.equal(hasPhoneEdits(p({ routes: [{ id: 'r', points: [9], updated: '2026-01-05' }] }), s), true);
});
