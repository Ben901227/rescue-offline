import test from 'node:test';
import assert from 'node:assert/strict';
import { readGps, photoGps } from '../js/lib/exif.js';

function jpeg(le, ns = 'N', ew = 'E', values = [25, 1, 48, 121, 32, 6], denominator = 1) {
  const b = new Uint8Array(144);
  b.set([255,216,255,225,0,140,69,120,105,102,0,0,le?73:77,le?73:77]);
  const v = new DataView(b.buffer, 12);
  const u = (i,x) => v.setUint16(i,x,le);
  const l = (i,x) => v.setUint32(i,x,le);
  u(2,42); l(4,8); u(8,1); u(10,0x8825); u(12,4); l(14,1); l(18,26);
  u(26,4);
  for(let i=0;i<4;i++){
    const a=28+i*12;
    u(a,i+1); u(a+2,i%2?5:2); l(a+4,i%2?3:2);
    if(i%2) l(a+8,i===1?80:104);
    else v.setUint8(a+8,(i?ew:ns).charCodeAt(0));
  }
  values.forEach((n,i)=>{l(80+8*i,n);l(84+8*i,denominator);});
  return b.buffer;
}
test('兩種位元組順序及四個方向',async()=>{
  for (const le of [true,false]) {
    const p=readGps(jpeg(le));
    assert.ok(Math.abs(p.lat-25.03)<1e-6 && Math.abs(p.lng-121.535)<1e-6);
    assert.deepEqual(await photoGps(new Blob([jpeg(le,'S','W')])),{lat:-p.lat,lng:-p.lng});
  }
});
test('不採用不完整、方向錯誤、越界或損壞的 GPS',()=>{
  for(const b of [jpeg(true,'X'),jpeg(false,'N',''),jpeg(true,'N','E',Array(6).fill(0)),jpeg(true,'N','E',undefined,0),jpeg(true,'N','E',[91,0,0,10,0,0]),new ArrayBuffer(0),new Uint8Array([137,80,78,71]).buffer]) assert.equal(readGps(b),null);
  const a=jpeg(true);
  for(let i=0;i<142;i++) assert.equal(readGps(a.slice(0,i)),null);
});

test('現場照片自動填入，失聯者需明確選用，地圖和手填座標不被覆蓋', async () => {
  const { bindCoord } = await import('../js/views/photoForm.js');
  const bind = async (kind, place, manual) => {
    const fields = { '#p': { value: place || '' }, '#pSource': {}, '#pHere': {}, '#pGps': { hidden: true } };
    const input = bindCoord({ isConnected: true, querySelector: (k) => fields[k] }, 'p', { file: new Blob([jpeg(true)]), kind, place });
    if (manual) { input.value = manual; input.oninput(); }
    await new Promise((done) => setImmediate(done));
    return fields;
  };
  const scene = await bind('scene');
  assert.equal(scene['#pSource'].textContent, '來自照片');
  const subject = await bind('subject');
  assert.equal(subject['#p'].value, '');
  assert.equal(subject['#pGps'].hidden, false);
  subject['#pGps'].onclick();
  assert.equal(subject['#p'].value, scene['#p'].value);
  assert.equal((await bind('scene', '23, 120'))['#p'].value, '23, 120');
  assert.equal((await bind('scene', null, '24, 121'))['#p'].value, '24, 121');
});
