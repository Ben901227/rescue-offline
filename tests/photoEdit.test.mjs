import test from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import { calls, offline, remote } from './fixtures/fakeFirebase.mjs';
const { updatePhoto } = await import('../js/photos.js');
const path = 'cases/demo/photos/a';
test('只改說明、離線清除附圖座標，不改原作者', async () => {
  remote.set(path, { caption:'舊', markId:'k', lat:25, lng:121, by:'demo@example.test' });
  await updatePhoto('demo','a',{});
  assert.equal(calls.length,0);
  await updatePhoto('demo','a',{caption:'新'});
  assert.deepEqual(calls.at(-1).fields,['caption']);
  navigator.onLine=false;
  offline.start();
  assert.equal(await updatePhoto('demo','a',{lat:null,lng:null,detach:true}),'pending');
  navigator.onLine=true;
  await offline.flush();
  assert.deepEqual(remote.get(path),{ caption:'新',lat:null,lng:null,by:'demo@example.test' });
  await assert.rejects(updatePhoto('demo','absent',{caption:'x'}),/已被刪除/);
});

test('壓縮途中切到練習模式，不將正式照片寫入練習資料', async () => {
  const { state } = await import('../js/cloud.js');
  const { addPhoto } = await import('../js/photos.js');
  state.user = { email: 'demo@example.test' };
  state.role = 'member';
  globalThis.createImageBitmap = async () => {
    state.practice = true;
    return { width: 4, height: 4, close() {} };
  };
  globalThis.document.createElement = () => ({
    getContext: () => ({ drawImage() {} }),
    toBlob: (done) => done(new Blob(['demo'])),
  });
  try {
    await assert.rejects(addPhoto('demo', new Blob(['demo'])), /帳號或模式/);
    assert.deepEqual(remote.ids('trainingCases/demo/photos'), []);
  } finally { state.practice = false; }
});
