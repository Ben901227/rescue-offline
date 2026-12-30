import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTrackFile, trackStartTime } from '../js/lib/gpx.js';
import { dateOfTime, parseTeamDate, teamDateToIso, shortDate, cleanDate, cleanTeam, trackInTeam, filterTracks, tagOptions, commonTags, searchTracks, trackColors, NO_DATE_COLOR, TRACK_PALETTE, trackColorAt, TRACK_COLORS, NONE, keepHidden } from '../js/lib/trackTags.js';

const gpxWithTime = `<gpx version="1.1"><metadata><time>2026-11-01T00:00:00Z</time></metadata>
  <trk><name>A</name><trkseg>
    <trkpt lat="25.03" lon="121.53"><ele>2800</ele><time>2026-10-11T22:30:00Z</time></trkpt>
    <trkpt lat="25.04" lon="121.54"><time>2026-10-12T03:00:00Z</time></trkpt>
  </trkseg></trk></gpx>`;

test('trackStartTime：取航跡第一個點的時間，不看 metadata', () => {
  assert.equal(trackStartTime(gpxWithTime), '2026-10-11T22:30:00Z');
  assert.equal(trackStartTime('<gpx><metadata><time>2026-11-01T00:00:00Z</time></metadata><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>'), '');
  assert.equal(trackStartTime('<gpx><rte><rtept lat="1" lon="2"><time>2026-10-12T01:00:00Z</time></rtept></rte></gpx>'), '2026-10-12T01:00:00Z');
  assert.equal(trackStartTime('<kml><Placemark><gx:Track><when>2026-10-12T01:00:00Z</when><gx:coord>121.3 23.9 0</gx:coord></gx:Track></Placemark></kml>'), '2026-10-12T01:00:00Z');
  assert.equal(trackStartTime('<kml><Document><TimeStamp><when>2026-11-01T00:00:00Z</when></TimeStamp><Placemark><gx:Track><when>2026-10-12T01:00:00Z</when><gx:coord>121.3 23.9 0</gx:coord></gx:Track></Placemark></Document></kml>'), '2026-10-12T01:00:00Z');
  assert.equal(trackStartTime('<kml><Placemark><TimeStamp><when>2026-11-01T00:00:00Z</when></TimeStamp><Point><coordinates>121.53,25.03</coordinates></Point></Placemark></kml>'), '');
  assert.equal(trackStartTime('<gpx><trk><trkseg><trkpt lat="1" lon="2"/><trkpt lat="1" lon="2"><time>2026-10-12T01:00:00Z</time></trkpt></trkseg></trk></gpx>'), '2026-10-12T01:00:00Z');
  assert.equal(trackStartTime('<kml><Placemark><LineString><coordinates>121.53,25.03</coordinates></LineString></Placemark></kml>'), '');
});

test('解析結果不受時間影響（舊資料格式不變）', () => {
  assert.deepEqual(Object.keys(parseTrackFile(gpxWithTime)), ['tracks', 'waypoints']);
});

test('dateOfTime：UTC 時間換成台灣當天日期', () => {
  assert.equal(dateOfTime('2026-10-11T22:30:00Z'), '2026-10-12');
  assert.equal(dateOfTime('2026-10-12T15:59:59Z'), '2026-10-12');
  assert.equal(dateOfTime('2026-10-12T16:00:00Z'), '2026-10-13');
  assert.equal(dateOfTime(''), '');
  assert.equal(dateOfTime('不是時間'), '');
  assert.equal(dateOfTime(undefined), '');
});

test('cleanDate／cleanTeam：格式不對就當沒標', () => {
  assert.equal(cleanDate('2026-10-12'), '2026-10-12');
  assert.equal(cleanDate('2026-02-30'), '');
  assert.equal(cleanDate('10/12'), '');
  assert.equal(cleanDate(undefined), '');
  assert.equal(cleanTeam('  第一組 '), '第一組');
  assert.equal(cleanTeam(null), '');
  assert.equal(cleanTeam('x'.repeat(80)).length, 60);
});

test('parseTeamDate：手打的分組日期', () => {
  assert.deepEqual(parseTeamDate('10/12'), { y: null, m: 10, d: 12 });
  assert.deepEqual(parseTeamDate('10月12日'), { y: null, m: 10, d: 12 });
  assert.deepEqual(parseTeamDate('2026-10-12'), { y: 2026, m: 10, d: 12 });
  assert.deepEqual(parseTeamDate('2026/1/5'), { y: 2026, m: 1, d: 5 });
  assert.equal(parseTeamDate('D2'), null);
  assert.equal(parseTeamDate('13/40'), null);
  assert.equal(parseTeamDate(''), null);
  assert.equal(parseTeamDate(undefined), null);
});

test('teamDateToIso：沒寫年取離今天最近的那一年', () => {
  assert.equal(teamDateToIso('2026-10-12'), '2026-10-12');
  assert.equal(teamDateToIso('10/12', new Date(2026, 9, 14)), '2026-10-12');
  assert.equal(teamDateToIso('12/30', new Date(2027, 0, 3)), '2026-12-30');
  assert.equal(teamDateToIso('1/2', new Date(2026, 11, 30)), '2027-01-02');
  assert.equal(teamDateToIso('未指定日期'), '');
});

test('shortDate', () => {
  assert.equal(shortDate('2026-10-02'), '10/2');
  assert.equal(shortDate(''), '');
  assert.equal(shortDate(undefined), '');
});

test('trackInTeam：隊名一樣，兩邊都有日期時日期也要對', () => {
  const t = { team: '第一組', date: '2026-10-12' };
  assert.ok(trackInTeam(t, { name: '第一組', date: '10/12' }));
  assert.ok(trackInTeam(t, { name: '第一組', date: '2026-10-12' }));
  // 日期不同的同名分組：有別組對得上時就不列在這一組
  const fits = { name: '第一組', date: '10/12' };
  for (const other of [{ name: '第一組', date: '10/13' }, { name: '第一組', date: '2025/10/12' }]) {
    assert.ok(!trackInTeam(t, other, [fits, other]));
    assert.ok(trackInTeam(t, other, [other]));
  }
  assert.ok(!trackInTeam(t, { name: '第二組', date: '10/12' }));
  // 其中一邊沒有日期（或看不懂）：只看隊名
  assert.ok(trackInTeam(t, { name: '第一組' }));
  assert.ok(trackInTeam(t, { name: '第一組', date: 'D2' }));
  assert.ok(trackInTeam({ team: '第一組' }, { name: '第一組', date: '10/12' }));
  // 沒標隊伍的舊航跡不屬於任何分組；沒有隊名的分組也不收航跡
  assert.ok(!trackInTeam({ name: '舊航跡' }, { name: '第一組' }));
  assert.ok(!trackInTeam({ team: '' }, { name: '' }));
});

test('trackInTeam：同名隊伍每天各一組時，列在日期對得上的那一組；都對不上就每組都列', () => {
  const teams = [{ name: '第一組', date: '10/12' }, { name: '第二組', date: '10/12' }, { name: '第一組', date: '10/13' }];
  const on12 = { team: '第一組', date: '2026-10-12' };
  assert.deepEqual(teams.map((t) => trackInTeam(on12, t, teams)), [true, false, false]);
  // 前一晚就開始錄：日期跟哪一組都對不上，同名的兩組都列出來
  const eve = { team: '第一組', date: '2026-10-11' };
  assert.deepEqual(teams.map((t) => trackInTeam(eve, t, teams)), [true, false, true]);
  // 沒有日期：同名的都列
  assert.deepEqual(teams.map((t) => trackInTeam({ team: '第一組' }, t, teams)), [true, false, true]);
});

const tracks = [
  { id: 1, name: '舊航跡' },
  { id: 2, team: '第一組', date: '2026-10-12' },
  { id: 3, team: '第二組', date: '2026-10-12' },
  { id: 4, team: '第一組', date: '2026-10-13' },
  { id: 5, team: '外援', date: '' },
];
const ids = (list) => list.map((t) => t.id);

test('filterTracks：依日期、隊伍篩選，可以挑沒標的', () => {
  assert.deepEqual(ids(filterTracks(tracks)), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids(filterTracks(tracks, { date: '2026-10-12' })), [2, 3]);
  assert.deepEqual(ids(filterTracks(tracks, { team: '第一組' })), [2, 4]);
  assert.deepEqual(ids(filterTracks(tracks, { date: '2026-10-13', team: '第一組' })), [4]);
  assert.deepEqual(ids(filterTracks(tracks, { date: NONE })), [1, 5]);
  assert.deepEqual(ids(filterTracks(tracks, { team: NONE })), [1]);
  assert.deepEqual(ids(filterTracks(tracks, { date: '2026-10-14' })), []);
});

test('tagOptions：選項只列航跡上有的，隊伍照任務分組順序', () => {
  const o = tagOptions(tracks, [{ name: '第二組' }, { name: '第一組' }, { name: '第一組' }, { name: '第三組' }]);
  assert.deepEqual(o.dates, ['2026-10-13', '2026-10-12']);
  assert.deepEqual(o.teams, ['第二組', '第一組', '外援']);
  assert.equal(o.untaggedDate, true);
  assert.equal(o.untaggedTeam, true);
  assert.deepEqual(tagOptions([{ id: 1 }], []), { dates: [], teams: [], untaggedDate: true, untaggedTeam: true });
});

test('commonTags：都一樣才沿用', () => {
  assert.deepEqual(commonTags([tracks[1], tracks[3]]), { team: '第一組', date: '' });
  assert.deepEqual(commonTags([tracks[1], tracks[2]]), { team: '', date: '2026-10-12' });
  assert.deepEqual(commonTags([tracks[0], tracks[1]]), { team: '', date: '' });
});

test('trackColorAt：自己挑的顏色優先，否則照順序輪', () => {
  assert.equal(trackColorAt({ color: '#ffffff' }, 3), '#ffffff');
  assert.equal(trackColorAt({}, 7), TRACK_COLORS[1]);
});

test('keepHidden：切換練習模式前記下隱藏的雲端航跡，之後的切換以當時的設定為準', () => {
  const first = keepHidden(undefined, [{ cloudId: 'a', hidden: true }, { cloudId: 'b', hidden: false }, { id: 5, hidden: true }]);
  assert.deepEqual(first, ['a']);
  // 還沒下載回來就又切換：這次沒有的沿用之前記的
  assert.deepEqual(keepHidden(first, []), ['a']);
  // 改成顯示就不再記
  assert.deepEqual(keepHidden(['a', 'c'], [{ cloudId: 'a', hidden: false }, { cloudId: 'b', hidden: true }]), ['c', 'b']);
});

const T = (id, date, color) => ({ id, date, ...(color ? { color } : {}) });

test('trackColors：同一天同色，照日期先後取色，沒日期用灰色', () => {
  const m = trackColors([T('a', '2026-10-13'), T('b', '2026-10-12'), T('c', '2026-10-13'), T('d', '')], 'day');
  assert.equal(m.get('b'), TRACK_PALETTE[0]);
  assert.equal(m.get('a'), TRACK_PALETTE[1]);
  assert.equal(m.get('c'), TRACK_PALETTE[1]);
  assert.equal(m.get('d'), NO_DATE_COLOR);
});
test('trackColors：手動指定的顏色在兩種模式都優先，且不影響別份的顏色', () => {
  const list = [T('a', '2026-10-12', '#123456'), T('b', '2026-10-13')];
  for (const mode of ['day', 'file']) {
    assert.equal(trackColors(list, mode).get('a'), '#123456');
    assert.equal(trackColors(list, mode).get('b'), TRACK_PALETTE[1]);
  }
});
test('trackColors：第 11 天從第一色重新開始', () => {
  const days = Array.from({ length: 11 }, (_, i) => T(`t${i}`, `2026-10-${String(i + 1).padStart(2, '0')}`));
  assert.equal(trackColors(days, 'day').get('t10'), TRACK_PALETTE[0]);
});

test('searchTracks：找檔名、隊伍、上傳者，不分大小寫，多個詞都要符合', () => {
  const list = [
    { id: 1, name: 'North Ridge', team: '第一組', by: 'demo.a@example.com' },
    { id: 2, name: '溪谷', team: '第二組', by: 'demo.b@example.com' },
  ];
  const ids = (q) => searchTracks(list, q).map((t) => t.id);
  assert.deepEqual(ids('north'), [1]);
  assert.deepEqual(ids('第二組'), [2]);
  assert.deepEqual(ids('demo.b'), [2]);
  assert.deepEqual(ids('第一組 溪谷'), []);
  assert.deepEqual(ids('example.com'), []); // 只比對 @ 前面，畫面上也只顯示這段
  assert.deepEqual(ids('  '), [1, 2]);
});
