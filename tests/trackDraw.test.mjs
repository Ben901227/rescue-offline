import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trackSig, groupWaypoints, waypointMode, isNumberName } from '../js/lib/trackDraw.js';

const track = () => ({ name: '第一組', data: { tracks: [{ name: 'a', points: [[23.5, 121, 100], [23.51, 121.01, 110]] }], waypoints: [] } });

test('航跡沒變，指紋就一樣（不用重畫）', () => {
  assert.equal(trackSig(track(), '#f00', '10/12'), trackSig(structuredClone(track()), '#f00', '10/12'));
});

test('顏色、名稱、標籤、座標、分段任一個變了，指紋就不同', () => {
  const base = trackSig(track(), '#f00', '');
  assert.notEqual(trackSig(track(), '#0f0', ''), base);
  assert.notEqual(trackSig(track(), '#f00', '第一組'), base);
  assert.notEqual(trackSig({ ...track(), name: '第二組' }, '#f00', ''), base);
  const moved = track();
  moved.data.tracks[0].points[1][0] += 0.000001;
  assert.notEqual(trackSig(moved, '#f00', ''), base);
  const split = track();
  split.data.tracks = [{ name: 'a', points: [[23.5, 121]] }, { name: 'a', points: [[23.51, 121.01]] }];
  assert.notEqual(trackSig(split, '#f00', ''), base);
});


test('合併後每個航點都還在、只算一次；落單的維持原樣', () => {
  const pts = [{ id: 'a', x: 1, y: 1 }, { id: 'b', x: 5, y: 9 }, { id: 'c', x: 500, y: 9 }];
  const gs = groupWaypoints(pts, { zoom: 12, merge: true });
  assert.deepEqual(gs.flatMap((g) => g.items.map((p) => p.id)).sort(), ['a', 'b', 'c']);
  assert.deepEqual(gs.map((g) => g.items.length).sort(), [1, 2]);
  assert.ok(gs.some((g) => g.key === 'w|c'));
  assert.deepEqual(groupWaypoints(pts, { zoom: 12, merge: false }).map((g) => g.key), ['w|a', 'w|b', 'w|c']);
});


test('waypointMode：縮小不顯示，放大先點後字', () => {
  const at = (zoom, near = 10) => waypointMode({ zoom, near, maxZoom: 19 });
  assert.equal(at(12), 'none');
  assert.equal(at(13), 'dot');
  assert.equal(at(15), 'label');
});
test('waypointMode：畫面附近太多時保護手機', () => {
  const at = (zoom, near) => waypointMode({ zoom, near, maxZoom: 19 });
  assert.equal(at(12, 5000), 'none');
  assert.equal(at(15, 61), 'dot');
  assert.equal(at(15, 201), 'cluster');
  assert.equal(at(19, 201), 'dot'); // 到底了要點得到每一個
});
test('isNumberName：只有純數字才算', () => {
  for (const n of ['001', '12', ' 7 ', '００３']) assert.equal(isNumberName(n), true);
  for (const n of ['', '營地1', '001A', '3.5K']) assert.equal(isNumberName(n), false);
});
