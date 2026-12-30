import test from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import { db } from './fixtures/memoryDb.mjs';
import { remote, rules } from './fixtures/fakeFirebase.mjs';
const { state }=await import('../js/cloud.js');
const { addMark, updateMark, deleteMark, shareLocalPoint }=await import('../js/marks.js');
state.user={email:'demo@example.test'};
state.role='member';
const point={id:2,type:'gps',lat:25,lng:121,name:'甲',ele:120,acc:5,time:'2026-12-01T00:00:00.000Z',caseId:'demo'};
test('同時新增各自保留，刪除後編輯不重建',async()=>{
  const [a,b]=await Promise.all([addMark('demo',point),addMark('demo',point)]);
  assert.notEqual(a.id,b.id);
  await updateMark('demo',b.id,{...point,name:'乙'});
  await deleteMark('demo',a.id);
  await assert.rejects(updateMark('demo',a.id,point),/已被刪除/);
  assert.deepEqual(remote.ids('cases/demo/marks'),[b.id]);
});
test('手機點待確認後才移除，拒絕時保留',async()=>{
  await db.put('points',point);
  navigator.onLine=false;
  await assert.rejects(shareLocalPoint('demo',point),/連上網路/);
  navigator.onLine=true;
  rules.write=()=>false;
  await assert.rejects(shareLocalPoint('demo',point));
  rules.write=null;
  assert.equal((await db.get('points',2)).name, point.name);
  const id=await shareLocalPoint('demo',point);
  assert.equal(remote.get('cases/demo/marks/'+id).type,'mark');
  assert.deepEqual(await db.get('points',2), { ...point, exportOnly: true });
  const { caseMarkers } = await import('../js/markers.js');
  assert.deepEqual(await caseMarkers({ id: 'demo', area: { markers: [] }, ipp: {} }), []);
  const m = remote.get('cases/demo/marks/' + id);
  assert.equal(m.ele, undefined);
  await updateMark('demo', id, { ...m, lat: 24 }, m);
  await updateMark('demo', id, { ...m, note: '東側' }, m);
  assert.equal(remote.get('cases/demo/marks/' + id).lat, 24);
});

test('正式和練習案件代號相同也不會跨模式分享或顯示', async () => {
  const { localPoints, deleteLocalPoints } = await import('../js/markers.js');
  await db.put('points', { ...point, id: 4, root: 'cases' });
  await db.put('points', { ...point, id: 5, root: 'trainingCases' });
  state.practice = true;
  try {
    assert.deepEqual((await localPoints({ id: 'demo', _sync: { root: 'trainingCases' } })).map(p => p.id), [5]);
    await assert.rejects(shareLocalPoint('demo', { ...point, id: 4 }));
    assert.deepEqual(remote.ids('trainingCases/demo/marks'), []);
    await deleteLocalPoints({ id: 'demo' });
    assert.equal(await db.get('points', 4), undefined);
    assert.equal((await db.get('points', 5)).root, 'trainingCases');
  } finally { state.practice = false; }
});

test('標記被拒絕讀取時，保留本機案件、路線與航跡', async () => {
  const { listenMarks } = await import('../js/marks.js');
  const c = { id: 'limited', routes: [{ id: 'r' }] };
  await db.put('cases', c);
  await db.put('tracks', { id: 42, caseId: c.id });
  rules.read = (ref) => !ref.path.endsWith('/marks');
  try {
    const result = await new Promise((resolve) => {
      const stop = listenMarks(c.id, (list, partial) => {
        stop();
        resolve({ list, partial });
      });
    });
    assert.deepEqual(result, { list: [], partial: true });
    assert.deepEqual(await db.get('cases', c.id), c);
    assert.equal((await db.byCase('tracks', c.id)).length, 1);
  } finally { rules.read = null; }
});

test('刪除練習案件一併清理全隊標記', async () => {
  const { deleteCase } = await import('../js/cloud.js');
  const path = 'trainingCases/demo';
  remote.set(path, { id: 'demo' });
  remote.set(path + '/marks/m1', { name: '練習點' });
  await deleteCase('demo', 'trainingCases');
  assert.deepEqual(remote.ids(path + '/marks'), []);
});
