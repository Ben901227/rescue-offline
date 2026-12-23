import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackFile, toGpx, slimTracks, pointCount, mergeTracks } from '../js/lib/gpx.js';

const gpx = `<?xml version="1.0"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="25.03" lon="121.53"><ele>2900</ele><name>示範山 &amp; IPP</name></wpt>
  <trk><name>D2 搜索</name><trkseg>
    <trkpt lat="25.0301" lon="121.5301"><ele>2800.5</ele></trkpt>
    <trkpt lat="25.0302" lon="121.5302"/>
    <trkpt lat="25.0303" lon="121.5303"><ele>2802</ele></trkpt>
  </trkseg></trk>
  <rte><name>計畫路線</name><rtept lat="25.04" lon="121.54"/><rtept lat="25.05" lon="121.55"/></rte>
</gpx>`;

test('GPX：航跡、路線、航點', () => {
  const r = parseTrackFile(gpx);
  assert.equal(r.tracks.length, 2);
  assert.equal(r.tracks[0].name, 'D2 搜索');
  assert.deepEqual(r.tracks[0].points, [
    [25.0301, 121.5301, 2800.5],
    [25.0302, 121.5302, null],
    [25.0303, 121.5303, 2802],
  ]);
  assert.equal(r.tracks[1].name, '計畫路線');
  assert.deepEqual(r.waypoints, [{ name: '示範山 & IPP', lat: 25.03, lng: 121.53, ele: 2900 }]);
});

test('KML：LineString 與 Point', () => {
  const kml = `<kml><Document>
    <Placemark><name>路線</name><LineString><coordinates>121.53,25.03,2900 121.54,25.04,2950</coordinates></LineString></Placemark>
    <Placemark><name><![CDATA[發現點]]></name><Point><coordinates>121.535465,25.030825,0</coordinates></Point></Placemark>
  </Document></kml>`;
  const r = parseTrackFile(kml);
  assert.deepEqual(r.tracks[0], { name: '路線', points: [[25.03, 121.53, 2900], [25.04, 121.54, 2950]] });
  assert.deepEqual(r.waypoints[0], { name: '發現點', lat: 25.030825, lng: 121.535465, ele: 0 });
});

test('toGpx 匯出後可再解析', () => {
  const out = toGpx({ name: 'x', waypoints: [{ name: 'A<B', lat: 1, lng: 2, ele: 3 }], tracks: [{ name: 't', points: [[1, 2, null], [3, 4, 5]] }] });
  const r = parseTrackFile(out);
  assert.equal(r.waypoints[0].name, 'A<B');
  assert.deepEqual(r.tracks[0].points, [[1, 2, null], [3, 4, 5]]);
});

test('非 GPX/KML 會丟錯', () => {
  assert.throws(() => parseTrackFile('{"a":1}'));
});

test('slimTracks：四捨五入，超過上限時抽點並保留頭尾', () => {
  const pts = Array.from({ length: 25 }, (_, i) => [23.1234567 + i / 1000, 121.7654321, 2800.4]);
  const r = slimTracks({ tracks: [{ name: 'A', points: pts }], waypoints: [{ name: 'W', lat: 23.12345678, lng: 121.1, ele: null }] }, 10);
  const out = r.tracks[0].points;
  assert.ok(out.length <= 10, `點數 ${out.length}`);
  assert.deepEqual(out[0], [23.123457, 121.765432, 2800]);
  assert.equal(out[out.length - 1][0], 23.147457);
  assert.deepEqual(r.waypoints[0], { name: 'W', lat: 23.123457, lng: 121.1, ele: null });
  assert.equal(pointCount(r), out.length);
});

test('slimTracks：沒超過上限時不抽點', () => {
  const r = slimTracks({ tracks: [{ points: [[1, 2, null], [3, 4, 5]] }], waypoints: [] });
  assert.deepEqual(r.tracks[0], { name: '', points: [[1, 2, null], [3, 4, 5]] });
});

test('slimTracks：抽點後絕不超過上限（規則只收 1 萬點內）', () => {
  for (const n of [10001, 20004, 20011, 33333, 59999]) {
    const one = { tracks: [{ points: Array.from({ length: n }, (_, i) => [i / 1e5, 0, 0]) }], waypoints: [] };
    assert.ok(pointCount(slimTracks(one)) <= 10000, `單段 ${n}`);
    const many = { tracks: Array.from({ length: 7 }, (_, k) => ({ points: Array.from({ length: n + k }, (_, i) => [i / 1e5, k, 0]) })), waypoints: [] };
    assert.ok(pointCount(slimTracks(many)) <= 10000, `七段 ${n}`);
  }
});

test('mergeTracks：航跡段、航點照順序接起來，沒名字的段用檔名', () => {
  const r = mergeTracks([
    { name: '甲', data: { tracks: [{ name: '', points: [[1, 2, 3]] }], waypoints: [{ name: 'W1', lat: 1, lng: 2, ele: null }] } },
    { name: '乙', data: { tracks: [{ name: '第二段', points: [[4, 5, null]] }], waypoints: [] } },
  ]);
  assert.deepEqual(r.tracks.map((t) => t.name), ['甲', '第二段']);
  assert.equal(r.waypoints.length, 1);
  assert.equal(pointCount(r), 2);
});
