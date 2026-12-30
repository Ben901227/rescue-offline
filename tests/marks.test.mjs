import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanMark, canDeleteMark, photosByMark } from '../js/lib/marks.js';

test('標記限制與刪除權', () => {
  const m=cleanMark({name:'a'.repeat(90),type:'gps',lat:25,lng:121,note:'b'.repeat(1002)});
  assert.equal(m.type,'mark');
  assert.equal(m.name.length,80);
  assert.equal(m.note.length,1000);
  for(const p of [{lat:25},{lat:91,lng:121},{lat:null,lng:0}]) assert.throws(()=>cleanMark(p));
  for(const [me,staff,edit,ok] of [['a',false,true,true],['b',true,true,true],['b',false,true,false],['a',false,false,false]]) assert.equal(canDeleteMark({by:'a'},{me,staff,edit}),ok);
});
test('刪標記後照片依原座標獨立顯示',()=>{
  const photos=[{markId:'m',lat:25,lng:121}];
  assert.deepEqual(photosByMark(photos,[{id:'m'}]).attached.get('m'),photos);
  assert.deepEqual(photosByMark(photos,[]).loose,photos);
});
