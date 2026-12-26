import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wgs84ToTwd97, twd97ToWgs84, parseCoordinate, toDMS, distance, nearTaiwan } from '../js/lib/twd97.js';

// 參考值由 proj4（+proj=tmerc +lon_0=121 +k=0.9999 +x_0=250000 +ellps=GRS80）計算
const refs = [
  [25.030825, 121.535465, 304036.850, 2769298.642],
  [25.033964, 121.564472, 306962.724, 2769658.224],
  [22.0, 120.5, 198373.614, 2433641.484],
  [24.5, 121.8, 331077.459, 2710633.249],
];

test('WGS84 → TWD97 誤差小於 1 公分', () => {
  for (const [lat, lng, x, y] of refs) {
    const r = wgs84ToTwd97(lat, lng);
    assert.ok(Math.abs(r.x - x) < 0.01, `x ${r.x} vs ${x}`);
    assert.ok(Math.abs(r.y - y) < 0.01, `y ${r.y} vs ${y}`);
  }
});

test('TWD97 → WGS84 與參考值一致', () => {
  const r = twd97ToWgs84(303657, 2769789);
  assert.ok(Math.abs(r.lat - 25.035265) < 1e-6);
  assert.ok(Math.abs(r.lng - 121.531720) < 1e-6);
  for (const [lat, lng, x, y] of refs) {
    const back = twd97ToWgs84(x, y);
    assert.ok(Math.abs(back.lat - lat) < 1e-7 && Math.abs(back.lng - lng) < 1e-7);
  }
});

test('parseCoordinate 辨識兩種格式', () => {
  assert.deepEqual(parseCoordinate('25.030825, 121.535465'), { lat: 25.030825, lng: 121.535465, source: 'wgs84' });
  const t = parseCoordinate('TWD X:303657.Y:2769789');
  assert.equal(t.source, 'twd97');
  assert.ok(Math.abs(t.lat - 25.035265) < 1e-6);
  assert.equal(parseCoordinate('hello'), null);
});

test('toDMS 與距離', () => {
  assert.equal(toDMS(25.030825, true), `25°01'51.0"N`);
  assert.equal(toDMS(121.535465, false), `121°32'07.7"E`);
  const d = distance(25.030825, 121.535465, 25.035265, 121.531720);
  assert.ok(d > 600 && d < 640, String(d));
});

test('parseCoordinate 辨識度分秒', () => {
  const near = (r, lat, lng) => assert.ok(r && Math.abs(r.lat - lat) < 1e-6 && Math.abs(r.lng - lng) < 1e-6, JSON.stringify(r));
  const lat = 25 + 1 / 60 + 46.56 / 3600, lng = 121 + 32 / 60 + 7.44 / 3600;
  near(parseCoordinate(`25°01'46.56"N 121°32'07.44"E`), lat, lng);
  near(parseCoordinate(`25°01'46.56"N, 121°32'07.44"E`), lat, lng);
  near(parseCoordinate(`N25°01'46.56" E121°32'07.44"`), lat, lng);
  near(parseCoordinate(`121°32'07.44"E 25°01'46.56"N`), lat, lng); // 經度寫前面
  near(parseCoordinate(`25°01′46.56″N 121°32′07.44″E`), lat, lng); // 全形撇號
  near(parseCoordinate(`25° 1' 46.56" N  121° 32' 7.44" E`), lat, lng); // 有空格
  near(parseCoordinate(`25度01分46.56秒 121度32分07.44秒`), lat, lng);
  near(parseCoordinate(`25°01.776'N 121°32.124'E`), 25 + 1.776 / 60, 121 + 32.124 / 60); // 度分
  near(parseCoordinate(`25.0296°N 121.5354°E`), 25.0296, 121.5354);
  near(parseCoordinate(`33°51'31"S 151°12'51"E`), -(33 + 51 / 60 + 31 / 3600), 151 + 12 / 60 + 51 / 3600); // 南半球
  assert.equal(parseCoordinate(`25°01'46.56"N 121°32'07.44"E`).source, 'dms');
});

test('App 自己輸出的度分秒可以再讀回來', () => {
  const r = parseCoordinate(`${toDMS(25.030825, true)} ${toDMS(121.535465, false)}`);
  assert.ok(Math.abs(r.lat - 25.030825) < 2e-5 && Math.abs(r.lng - 121.535465) < 2e-5);
});

test('度分秒格式錯誤時不亂猜', () => {
  assert.equal(parseCoordinate(`25°01'46.56"N`), null); // 只有一個
  assert.equal(parseCoordinate(`25°75'10"N 121°32'07"E`), null); // 分超過 60
  assert.equal(parseCoordinate(`25°01'46"N 24°32'07"N`), null); // 兩個都是緯度
});

test('parseCoordinate 接受中文鍵盤打出的全形標點與數字', () => {
  const want = { lat: 25.03, lng: 121.53, source: 'wgs84' };
  assert.deepEqual(parseCoordinate('25.03，121.53'), want);
  assert.deepEqual(parseCoordinate('25。03，121。53'), want); // 沒處理的話會變成 25, 3
  assert.deepEqual(parseCoordinate('２５．０３，１２１．５３'), want);
});

test('parseCoordinate 接受 iOS 自動換成的彎引號', () => {
  const want = parseCoordinate(`25°01'46.56"N 121°32'07.44"E`);
  for (const s of ['25°01’46.56’’N 121°32’07.44’’E', '25°01‘46.56“N 121°32‘07.44“E', '25°01’46.56” 121°32’07.44”']) assert.deepEqual(parseCoordinate(s), want, s);
});

test('parseCoordinate 全形橫線夾在兩個數字中間是分隔，不是負號', () => {
  assert.deepEqual(parseCoordinate('25.03－121.53'), { lat: 25.03, lng: 121.53, source: 'wgs84' });
  assert.equal(parseCoordinate('304031－2769163').source, 'twd97');
});

test('parseCoordinate 看不懂就回傳 null，不可以默默存成錯的位置', () => {
  for (const s of ['25 01 46.56 121 32 07.44', '25:01:46 121:32:07', '25,03, 121,53', '25. 03, 121. 53', `25°01'46.56 121°32'07.44`, `25°01'46.56" 121°32'07.44`, '25°01 46 121°32 07']) assert.equal(parseCoordinate(s), null, s);
  // 貼上時後面帶高度仍然可以
  assert.deepEqual(parseCoordinate('25.03, 121.53, 350'), { lat: 25.03, lng: 121.53, source: 'wgs84' });
  assert.equal(parseCoordinate('303657 2769789 350').source, 'twd97');
  assert.equal(parseCoordinate(`25°01'46.56"N 121°32'07.44"E 350`).source, 'dms');
  assert.equal(parseCoordinate(`25°01.776' 121°32.124'`).source, 'dms');
  assert.equal(parseCoordinate('25.0296° 121.5354°').source, 'dms');
});

test('parseCoordinate 漏打逗號或小數點太多，不猜是哪兩個數字', () => {
  for (const s of ['25.03121.53', '25.0308121.5355', '25。03121。53', '25.01.46.56 121.32.07.44', '25.03, 121.53.5']) assert.equal(parseCoordinate(s), null, s);
  assert.equal(parseCoordinate('TWD X:303657.Y:2769789').source, 'twd97'); // 句點當分隔的舊寫法照樣可以
});

test('nearTaiwan 包含本島與離島，打錯的座標不算', () => {
  for (const [lat, lng] of [[25.03, 121.53], [21.9, 120.85], [22.05, 121.55], [24.44, 118.32], [26.37, 120.49], [23.57, 119.58]]) assert.equal(nearTaiwan(lat, lng), true, `${lat}, ${lng}`);
  for (const [lat, lng] of [[25.03121, 53], [25.03, 12.53], [35.68, 139.76], [2.503, 121.53]]) assert.equal(nearTaiwan(lat, lng), false, `${lat}, ${lng}`);
});
