import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingUploads, pendingEdits, pendingCase, pendingTracks, applyCarried, combine, hasPhoneEdits } from '../js/lib/carry.js';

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

test('航跡只帶改顏色、隊伍、日期與刪除', () => {
  const name = `${base}cases/a/tracks/t`;
  assert.deepEqual(
    pendingUploads([{ batchId: 1, mutations: [{ update: { name, fields: { name: { stringValue: 'x' } } } }, { update: { name, fields: { color: { stringValue: '#f00' } } }, updateMask: { fieldPaths: ['color'] } }, { delete: `${name}2` }] }]),
    [{ path: 'cases/a/tracks/t', data: { color: '#f00' }, merge: true }, { path: 'cases/a/tracks/t2', remove: true }]
  );
});

test('練習模式時，正式案件從待送寫入取回', () => {
  const s = (v) => ({ stringValue: v });
  const rows = [
    { batchId: 2, mutations: [{ update: { name: `${base}cases/a/routes/r1`, fields: { name: s('新') } } }] },
    { batchId: 1, mutations: [{ update: { name: `${base}cases/a`, fields: { report: s('改') } } }, { update: { name: `${base}cases/a/routes/r1`, fields: { name: s('舊') } } }, { update: { name: `${base}trainingCases/a`, fields: { report: s('練習') } } }] },
  ];
  assert.deepEqual(pendingCase(rows, 'a'), { report: '改', id: 'a', routes: [{ name: '新', id: 'r1' }] });
  assert.equal(pendingCase(rows, 'b'), null);
});

test('練習模式時，待送的新航跡取回；送出前刪掉的、練習的不算', () => {
  const s = (v) => ({ stringValue: v });
  const t = (p, f) => ({ update: { name: base + p, fields: f } });
  const rows = [{ batchId: 1, mutations: [t('cases/a/tracks/t1', { name: s('一') }), t('cases/a/tracks/t2', { name: s('二') }), t('trainingCases/a/tracks/t3', { name: s('三') }), { ...t('cases/a/tracks/t1', { color: s('#f00') }), updateMask: {} }, { ...t('cases/a/tracks/t4', { color: s('#f00') }), updateMask: {} }, { delete: `${base}cases/a/tracks/t2` }] }];
  assert.deepEqual(pendingTracks(rows), [{ name: '一', color: '#f00', id: 't1', caseId: 'a' }]);
});

test('還沒送出的內容疊到清單上', () => {
  const list = [{ id: 'a', x: 1 }, { id: 'b', x: 1 }, { id: 'c', x: 1 }];
  assert.deepEqual(
    applyCarried(list, [['a', { data: { x: 2 }, merge: true }], ['b', { remove: true }], ['c', { data: { x: 9 }, merge: false }], ['d', { data: { x: 4 }, merge: false }], ['e', { data: { x: 5 }, merge: true }]]),
    [{ id: 'a', x: 2 }, { id: 'c', x: 1 }, { id: 'd', x: 4 }]
  );
  assert.deepEqual(
    applyCarried([{ id: 'a', x: 1, y: 1 }], [['a', { data: { x: 0, y: 2 }, merge: false, patch: { y: 2 } }]]),
    [{ id: 'a', x: 1, y: 2 }]
  );
});

test('同一份文件的寫入合併', () => {
  assert.deepEqual(combine({ remove: true }, { data: { b: 1 }, merge: true }), { remove: true });
  assert.deepEqual(combine({ data: { a: 1, b: 1 }, merge: false }, { data: { b: 2 }, merge: true }), { data: { a: 1, b: 2 }, merge: false, patch: { b: 2 } });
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
  const extra = { routes: [...s.routes, { id: 'r2', points: [2] }] };
  assert.equal(hasPhoneEdits(p(extra), s), false, '隊友刪掉的路線不算');
  assert.equal(hasPhoneEdits(p(extra), s, { unsure: true }), true, '待送內容讀不出來時寧可留著');
  assert.equal(hasPhoneEdits(p({ ...extra, _localEdit: true }), s), true);
  assert.equal(hasPhoneEdits(p({ routes: [{ id: 'r', points: [9], updated: '2026-01-05' }] }), s), true);
});

test('手機上的路線從沒下載完整過：條數不同不算修改，自己畫的那條還是算', () => {
  const server = { id: 'a', meta: { name: 'x' }, routes: [{ id: 'r1', points: [] }] };
  const phone = { id: 'a', meta: { name: 'x' }, routes: [], _localEdit: true, _sync: { source: 'cloud', loaded: { routes: false } } };
  assert.equal(hasPhoneEdits(phone, server), false);
  assert.equal(hasPhoneEdits({ ...phone, _sync: { source: 'cloud', loaded: { routes: true } } }, server), true);
  assert.equal(hasPhoneEdits({ ...phone, routes: [{ id: 'mine', points: [] }] }, server), true);
});

test('新格式照片的縮圖與原圖都會帶到新雲端', () => {
  const m = (sub) => ({ update: { name: `${base}cases/a/${sub}/p1`, fields: { by: { stringValue: 'x' } } } });
  assert.deepEqual(pendingUploads([{ batchId: 1, mutations: [m('photos'), m('photoFull'), { delete: `${base}cases/a/photoFull/p2` }] }]), [
    { path: 'cases/a/photos/p1', data: { by: 'x' }, merge: false },
    { path: 'cases/a/photoFull/p1', data: { by: 'x' }, merge: false },
    { path: 'cases/a/photoFull/p2', remove: true },
  ]);
});
