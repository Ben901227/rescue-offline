import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { fullCase } from './fixtures/archiveCase.mjs';
import { validateCase } from '../js/lib/caseSchema.js';
import { encode, decode } from '../js/lib/fsCodec.js';
import {
  BACKUP_FORMAT, BACKUP_VERSION, buildCaseBackup, parseBackup, validateBackup, stripLocal, trackToJson, handshakeToJson, photoToJson,
  contentsLines, missingParts, backupJsonParts, trackDoc, handshakeDoc, photoDoc, backupFileName, allBackupFileName, zipEntryName, readmeText, PRIVACY_NOTICE,
} from '../js/lib/caseBackup.js';
import { zipStore, unzip, openZip, crc32 } from '../js/lib/zip.js';

// 假的 Firestore Bytes
const bytes = (arr) => ({ toBase64: () => Buffer.from(arr).toString('base64'), toUint8Array: () => Uint8Array.from(arr) });
const info = { exportedAt: new Date('2026-12-18T02:00:00Z'), exportedBy: 'admin@example.com', appVersion: 'v0.0.48' };

const localCase = () => ({ ...fullCase(), updatedAt: '2026-10-13T04:00:00.000Z', updatedBy: 'a@example.com', _sync: { source: 'cloud', updatedAt: '2026-10-13T04:00:00.000Z' }, _pendingUpload: true });
const tracks = () => [
  { id: 'cloudA', cloudId: 'cloudA', caseId: 'x', hidden: true, name: 'A 隊 10/12', data: { waypoints: [], tracks: [{ name: 'A', points: [[23.9, 121.5, 800], [23.91, 121.51, 820]] }] }, pointCount: 2, added: '2026-10-12T10:00:00.000Z', by: 'a@example.com', color: '#e11d48' },
  { id: 7, caseId: 'x', name: '只在手機', data: { waypoints: [], tracks: [{ name: 'B', points: [[23.9, 121.5], [23.9, 121.52], [23.9, 121.53]] }] }, added: '2026-10-12T11:00:00.000Z' },
];
const handshakes = () => [{ id: 'h1', name: '基地台甲', source: 'compute', station: { lat: 23.9, lng: 121.5 }, params: { height: 30 }, grid: { x0: 1, y0: 2, cell: 20, w: 4, h: 4 }, mask: bytes([1, 2, 3, 250]), by: 'a@example.com', created: '2026-10-12T09:00:00.000Z' }];
const photos = () => [
  { id: 'p1', kind: 'subject', caption: '失聯者照片', lat: null, lng: null, sensitive: false, w: 4, h: 3, image: bytes([255, 216, 255, 0, 9]), thumb: bytes([255, 216, 1]), by: 'a@example.com', created: '2026-10-11T09:00:00.000Z' },
  { id: 'p2', kind: 'scene', caption: '現場', lat: 23.92, lng: 121.52, sensitive: true, w: 4, h: 3, image: bytes([255, 216, 7]), thumb: bytes([255, 216, 8]), by: 'b@example.com', created: '2026-10-13T09:00:00.000Z' },
];
const fullParts = () => ({
  tracks: { status: 'included', list: tracks().map(trackToJson) },
  handshakes: { status: 'included', list: handshakes().map(handshakeToJson) },
  photos: { status: 'included', list: photos().map(photoToJson) },
});
const roundTrip = (v) => JSON.parse(JSON.stringify(v));

test('匯出再匯入：案件資料相等，本機欄位不帶出去', () => {
  const c = localCase();
  const file = roundTrip(buildCaseBackup(c, fullParts(), info));
  assert.deepEqual(validateBackup(file), []);
  assert.deepEqual(validateCase(file), [], '現有的匯入檢查也要通過');
  const back = parseBackup(file);
  assert.deepEqual(back.caseData, roundTrip(stripLocal(c)));
  for (const k of ['_sync', '_pendingUpload', '_localEdit', '_backup']) assert.ok(!(k in back.caseData), k);
  assert.equal(back.caseData.routes.length, 2);
  assert.deepEqual(back.caseData.routes[0].points, [[23.9, 121.5], [23.91, 121.51]]);
});

test('匯出再匯入：航跡、握手範圍、照片相等（二進位用 base64 來回）', () => {
  const back = parseBackup(roundTrip(buildCaseBackup(localCase(), fullParts(), info)));
  assert.equal(back.tracks.length, 2);
  assert.deepEqual(back.tracks[0], { id: 'cloudA', name: 'A 隊 10/12', data: tracks()[0].data, pointCount: 2, added: '2026-10-12T10:00:00.000Z', by: 'a@example.com', color: '#e11d48' });
  assert.equal(back.tracks[1].pointCount, 3, '只在手機的航跡補上點數');
  assert.match(back.tracks[1].id, /^l[0-9a-z]+$/);
  assert.equal(back.tracks[1].id, trackToJson(tracks()[1]).id, '同一份航跡每次匯出的 id 一樣');
  assert.ok(!('hidden' in back.tracks[0]) && !('caseId' in back.tracks[0]));

  const h = back.handshakes[0];
  assert.deepEqual([...Buffer.from(h.mask, 'base64')], [1, 2, 3, 250]);
  assert.deepEqual({ ...h, mask: null }, { ...handshakes()[0], mask: null });

  assert.deepEqual(back.photos.map((p) => p.id), ['p1', 'p2']);
  assert.deepEqual([...Buffer.from(back.photos[0].image, 'base64')], [255, 216, 255, 0, 9]);
  assert.deepEqual([...Buffer.from(back.photos[1].thumb, 'base64')], [255, 216, 8]);
  assert.equal(back.photos[1].sensitive, true);
  assert.equal(back.photos[1].by, 'b@example.com');
  assert.deepEqual(back.info, { exportedAt: '2026-12-18T02:00:00.000Z', exportedBy: 'admin@example.com', appVersion: 'v0.0.48', contents: { routes: { status: 'included', count: 2 }, tracks: { status: 'included', count: 2 }, handshakes: { status: 'included', count: 1 }, photos: { status: 'included', count: 2 } } });
});

test('匯出再匯入：經過 Firestore 的陣列包裝後仍相等', () => {
  const back = parseBackup(roundTrip(buildCaseBackup(localCase(), fullParts(), info)));
  assert.deepEqual(decode(roundTrip(encode(back.caseData))), back.caseData);
  assert.deepEqual(decode(roundTrip(encode(back.tracks[0]))), back.tracks[0]);
});

test('沒放進去的東西要寫明，不能看起來像完整備份', () => {
  const file = buildCaseBackup(localCase(), { tracks: { status: 'included', list: [] }, handshakes: { status: 'partial', list: handshakes().map(handshakeToJson) }, photos: { status: 'omitted' } }, info);
  assert.equal(file._backup.format, BACKUP_FORMAT);
  assert.equal(file._backup.version, BACKUP_VERSION);
  assert.ok(!('photos' in file._backup));
  assert.deepEqual(file._backup.contents.photos, { status: 'omitted' });
  assert.deepEqual(missingParts(file), ['handshakes', 'photos']);
  assert.deepEqual(file._backup.contents.routes, { status: 'included', count: 2 });
  const lines = contentsLines(file);
  assert.deepEqual(lines[0], '案件資料與路線 2 條');
  assert.ok(lines.includes('航跡 0 筆'));
  assert.ok(lines.some((l) => l.startsWith('握手範圍 1 筆，可能不完整')));
  assert.ok(lines.some((l) => l === '照片：沒有放進這份備份'));

  // 說要放卻沒給清單（讀取失敗）→ 記成 failed，不是 0 筆
  const failed = buildCaseBackup(localCase(), { photos: { status: 'included' } }, info);
  assert.deepEqual(failed._backup.contents.photos, { status: 'failed' });
  assert.ok(contentsLines(failed).includes('照片：讀取失敗，沒有放進這份備份'));
  assert.deepEqual(missingParts(buildCaseBackup(localCase(), { tracks: { status: 'included', list: [] }, handshakes: { status: 'local' }, photos: { status: 'local' } }, info)), []);
});

test('舊格式（沒有 _backup）照樣能匯入', () => {
  const old = JSON.parse(readFileSync(new URL('../cases/template.json', import.meta.url), 'utf8'));
  old.id = 'old-case';
  old.meta.name = '舊案件';
  assert.deepEqual(validateBackup(old), validateCase(old));
  assert.deepEqual(validateBackup(old), []);
  const back = parseBackup(old);
  assert.deepEqual(back.caseData, old);
  assert.deepEqual([back.tracks, back.handshakes, back.photos, back.info], [[], [], [], null]);
  assert.ok(contentsLines(old).some((l) => l.startsWith('舊格式')));
});

test('validateBackup 擋下壞掉或太新的備份', () => {
  const good = () => roundTrip(buildCaseBackup(localCase(), fullParts(), info));
  assert.ok(validateBackup({ ...good(), id: '' }).some((e) => e.includes('id')));
  const newer = good();
  newer._backup.version = BACKUP_VERSION + 1;
  assert.ok(validateBackup(newer)[0].includes('較新版'));
  const odd = good();
  odd._backup.format = 'something-else';
  assert.equal(validateBackup(odd).length, 1);
  const bad = good();
  delete bad._backup.photos[0].image;
  bad._backup.handshakes[0].mask = '';
  bad._backup.tracks[0].data = null;
  bad._backup.tracks[1].id = 'a/b';
  bad._backup.photos.push({ ...bad._backup.photos[1] });
  // 個別壞掉或重複的項目不擋整個案件：略過並回報筆數
  assert.deepEqual(validateBackup(bad), []);
  const parsed = parseBackup(bad);
  assert.deepEqual([parsed.tracks.length, parsed.handshakes.length, parsed.photos.map((p) => p.id)], [0, 0, ['p2']]);
  assert.deepEqual(parsed.skipped, { tracks: 2, handshakes: 1, photos: 2 });
  const strVer = good();
  strVer._backup.version = '1';
  assert.deepEqual(validateBackup(strVer), ['_backup.version 格式錯誤']);
  const notArr = good();
  notArr._backup.photos = {};
  assert.deepEqual(validateBackup(notArr), ['_backup.photos 必須是陣列']);
});

test('檔名', () => {
  const d = new Date(2026, 11, 18);
  assert.equal(backupFileName({ id: 'x', meta: { name: '示範山 10/11?' } }, d), '案件備份_示範山 10_11__20261218.json');
  assert.equal(allBackupFileName(d), '全部案件備份_20261218.zip');
  const used = new Set();
  assert.deepEqual([zipEntryName('a/b', used), zipEntryName('a_b', used), zipEntryName('A_B', used), zipEntryName('', used)], ['a_b.json', 'a_b-2.json', 'A_B-3.json', 'case.json']);
});

test('zip：打包後讀回內容相同（全部案件匯出再匯入）', async () => {
  const cases = [localCase(), { ...localCase(), id: '中文代號', meta: { name: '第二案' } }];
  const used = new Set();
  const enc = new TextEncoder();
  const entries = cases.map((c) => ({ name: zipEntryName(c.id, used), data: enc.encode(JSON.stringify(buildCaseBackup(c, fullParts(), info))) }));
  entries.unshift({ name: '說明.txt', data: enc.encode(readmeText({ ...info, items: [{ file: 'a.json', name: '示範山', lines: ['照片 2 筆'] }], failed: [{ name: '壞掉的', reason: '讀取失敗' }] })) });
  const zip = new Uint8Array(await new Blob(zipStore(entries, new Date(2026, 11, 18, 10, 30))).arrayBuffer());
  const files = await unzip(zip);
  assert.deepEqual(files.map((f) => f.name), ['說明.txt', '2026-10-11-abcd.json', '中文代號.json']);
  const readme = new TextDecoder().decode(files[0].data);
  assert.ok(readme.includes(PRIVACY_NOTICE) && readme.includes('壞掉的：讀取失敗') && readme.includes('成員名單與使用記錄'));
  files.slice(1).forEach((f, i) => {
    const data = JSON.parse(new TextDecoder().decode(f.data));
    assert.deepEqual(validateBackup(data), []);
    assert.deepEqual(parseBackup(data).caseData, roundTrip(stripLocal(cases[i])));
    assert.equal(parseBackup(data).photos.length, 2);
  });
});

test('zip：讀得回用電腦重新壓縮（deflate）的檔，壞檔會報錯', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const raw = new TextEncoder().encode(JSON.stringify({ id: 'a', meta: { name: '壓縮測試' }, pad: 'x'.repeat(500) }));
  const zip = new Uint8Array(await new Blob(zipStore([{ name: 'a.json', data: raw }])).arrayBuffer());
  // 手工把這一筆換成 deflate：本地檔頭 + 中央目錄都改
  const comp = new Uint8Array(deflateRawSync(raw));
  const name = new TextEncoder().encode('a.json');
  const local = zip.slice(0, 30 + name.length);
  const cenStart = 30 + name.length + raw.length;
  const cen = zip.slice(cenStart, cenStart + 46 + name.length);
  const end = zip.slice(cenStart + 46 + name.length);
  for (const [buf, mOff, sOff] of [[local, 8, 18], [cen, 10, 20]]) {
    const v = new DataView(buf.buffer);
    v.setUint16(mOff, 8, true);
    v.setUint32(sOff, comp.length, true);
  }
  new DataView(end.buffer).setUint32(16, local.length + comp.length, true);
  const deflated = new Uint8Array(await new Blob([local, comp, cen, end]).arrayBuffer());
  const files = await unzip(deflated);
  assert.deepEqual([...files[0].data], [...raw]);

  await assert.rejects(unzip(new Uint8Array([1, 2, 3])), /不是有效的 zip/);
  const broken = zip.slice();
  broken[30 + name.length + 5] ^= 0xff;
  await assert.rejects(unzip(broken), /已損壞/);
});

test('還原：轉回要寫進雲端的文件，上傳者記成匯入的人，原上傳者留在 origBy', () => {
  const back = parseBackup(roundTrip(buildCaseBackup(localCase(), fullParts(), info)));
  const toBytes = (s) => ({ b64: s });
  const t = trackDoc(back.tracks[0], 'admin@example.com');
  assert.deepEqual(decode(t), { name: 'A 隊 10/12', data: tracks()[0].data, pointCount: 2, added: '2026-10-12T10:00:00.000Z', color: '#e11d48', by: 'admin@example.com', origBy: 'a@example.com' });
  assert.deepEqual(t.data.tracks[0].points[0], { a: [23.9, 121.5, 800] }, '內層陣列要包裝，Firestore 才收');
  const mine = trackDoc(back.tracks[1], 'admin@example.com');
  assert.ok(!('origBy' in mine) && !('color' in mine) && mine.pointCount === 3);

  const h = handshakeDoc(back.handshakes[0], 'a@example.com', toBytes);
  assert.deepEqual(h, { name: '基地台甲', source: 'compute', station: { lat: 23.9, lng: 121.5 }, params: { height: 30 }, grid: { x0: 1, y0: 2, cell: 20, w: 4, h: 4 }, mask: { b64: back.handshakes[0].mask }, by: 'a@example.com', created: '2026-10-12T09:00:00.000Z' });

  const p = photoDoc(back.photos[1], 'admin@example.com', toBytes);
  assert.ok(!('id' in p));
  assert.deepEqual([p.by, p.origBy, p.sensitive, p.kind, p.created], ['admin@example.com', 'b@example.com', true, 'scene', '2026-10-13T09:00:00.000Z']);
  assert.deepEqual(p.image, { b64: back.photos[1].image });
  // 還原過一次再匯出、再還原：origBy 不會被洗掉
  assert.equal(photoDoc({ ...back.photos[1], by: 'admin@example.com', origBy: 'b@example.com' }, 'admin@example.com', toBytes).origBy, 'b@example.com');
  // 上傳者名字：換成匯入的人就拿掉，本來就是自己上傳的才留著
  assert.ok(!('byName' in photoDoc({ ...back.photos[1], byName: '乙' }, 'admin@example.com', toBytes)));
  assert.equal(photoDoc({ ...back.photos[1], by: 'admin@example.com', byName: '管' }, 'admin@example.com', toBytes).byName, '管');
});

test('匯出時剔除壞資料並標成不完整；路線沒從雲端讀到最新時也要標', () => {
  const ph = photos().map(photoToJson);
  delete ph[0].thumb;
  const c = localCase();
  c.routes.push({ id: 'bad', name: '只有一點', points: [[23.9, 121.5]] });
  const file = buildCaseBackup(c, { tracks: { status: 'included', list: [...tracks().map(trackToJson), trackToJson(tracks()[1])] }, handshakes: { status: 'included', list: [{ ...handshakeToJson(handshakes()[0]), name: '' }] }, photos: { status: 'included', list: ph } }, info);
  assert.deepEqual(file._backup.contents, {
    routes: { status: 'partial', count: 2, dropped: 1 },
    tracks: { status: 'partial', count: 2, dropped: 1 },
    handshakes: { status: 'included', count: 1 },
    photos: { status: 'partial', count: 1, dropped: 1 },
  });
  assert.deepEqual(validateBackup(roundTrip(file)), [], '剔除後的檔一定匯得回去');
  assert.deepEqual(missingParts(file), ['routes', 'tracks', 'photos']);
  assert.ok(contentsLines(file)[0].startsWith('案件資料與路線 2 條，路線可能不完整'));
  assert.equal(parseBackup(file).routesComplete, false);

  // 路線直接從雲端讀：用讀到的那份；只拿到手機上的就標 partial
  const cloud = buildCaseBackup({ ...c, routes: [] }, { routes: { status: 'included', list: localCase().routes } }, info);
  assert.equal(cloud.routes.length, 2);
  assert.equal(parseBackup(cloud).routesComplete, true);
  const stale = buildCaseBackup({ ...c, routes: [] }, { routes: { status: 'partial' } }, info);
  assert.deepEqual(stale._backup.contents.routes, { status: 'partial', count: 0 });
  assert.equal(parseBackup(stale).routesComplete, false);
  assert.equal(parseBackup({ id: 'old', meta: { name: '舊' } }).routesComplete, true, '舊格式照原本的行為');
});

test('zip：可以先算好 crc、資料換成 Blob 再打包', async () => {
  const raw = new TextEncoder().encode('{"id":"a"}');
  const zip = new Uint8Array(await new Blob(zipStore([{ name: 'a.json', data: new Blob([raw]), size: raw.length, crc: crc32(raw) }])).arrayBuffer());
  assert.deepEqual([...(await unzip(zip))[0].data], [...raw]);
});

test('backupJsonParts：分段接起來和整份 JSON 一樣', () => {
  const full = buildCaseBackup(localCase(), fullParts(), info);
  const parts = backupJsonParts(full);
  assert.equal(parts.length, 4, '開頭、兩張照片、結尾');
  assert.deepEqual(JSON.parse(parts.join('')), roundTrip(full));
  for (const b of [buildCaseBackup(localCase(), { photos: { status: 'omitted' } }, info), buildCaseBackup(localCase(), { ...fullParts(), photos: { status: 'included', list: [] } }, info), { id: 'old', meta: { name: '舊' } }]) {
    assert.deepEqual(JSON.parse(backupJsonParts(b).join('')), roundTrip(b));
  }
});

test('沒分享的航跡：同名同點數但內容不同，id 不會相同', () => {
  const a = { id: 1, name: '航跡', data: { waypoints: [], tracks: [{ name: 'x', points: [[23.9, 121.5], [23.91, 121.51]] }] } };
  const b = { id: 2, name: '航跡', data: { waypoints: [], tracks: [{ name: 'x', points: [[24.1, 121.6], [24.11, 121.61]] }] } };
  assert.notEqual(trackToJson(a).id, trackToJson(b).id);
  assert.equal(trackToJson(a).id, trackToJson({ ...a, id: 99, hidden: true }).id);
});

test('zip：openZip 一次只讀一個檔；crc 可以分段算', async () => {
  const enc = new TextEncoder();
  const files = [['a.json', '{"id":"a"}'], ['資料夾/b.json', '{"id":"b","x":"' + 'y'.repeat(3000) + '"}']];
  const zip = new Blob(zipStore(files.map(([name, text]) => ({ name, data: enc.encode(text) }))));
  const entries = await openZip(zip);
  assert.deepEqual(entries.map((e) => [e.name, e.size]), files.map(([n, t]) => [n, t.length]));
  assert.equal(new TextDecoder().decode(await entries[1].read()), files[1][1]);
  assert.equal(new TextDecoder().decode(await entries[0].read()), files[0][1]);
  const whole = enc.encode('123456789');
  assert.equal(crc32(whole.subarray(4), crc32(whole.subarray(0, 4))), 0xcbf43926);
  assert.deepEqual(await openZip(new Blob(zipStore([]))), []);
});

test('航跡的隊伍與日期、握手的連線時間：備份後還原都留著，空的或格式不對的不寫', () => {
  const ts = [
    { ...tracks()[0], team: ' A 隊 ', date: '2026-10-12' },
    { ...tracks()[1], team: '', date: '2026-02-30' },
  ];
  const hs = [{ ...handshakes()[0], at: '2026-10-12T09:30' }];
  const file = buildCaseBackup(localCase(), { tracks: { status: 'included', list: ts.map(trackToJson) }, handshakes: { status: 'included', list: hs.map(handshakeToJson) } }, info);
  const back = parseBackup(roundTrip(file));
  assert.equal(back.tracks[0].team, 'A 隊');
  assert.equal(back.tracks[0].date, '2026-10-12');
  assert.ok(!('team' in back.tracks[1]) && !('date' in back.tracks[1]));
  const t = decode(trackDoc(back.tracks[0], 'admin@example.com'));
  assert.equal(t.team, 'A 隊');
  assert.equal(t.date, '2026-10-12');
  const mine = trackDoc(back.tracks[1], 'admin@example.com');
  assert.ok(!('team' in mine) && !('date' in mine));
  assert.equal(handshakeDoc(back.handshakes[0], 'a@example.com', (s) => s).at, '2026-10-12T09:30');
});

test('新格式的照片（原圖另外存）：備份檔和舊格式一樣；讀不到原圖的不放，並標成不完整', () => {
  const [a, b] = photos();
  const thumbOnly = { ...b, split: true, imageMissing: true };
  delete thumbOnly.image;
  const whole = photoToJson({ ...a, split: true });
  assert.deepEqual(whole, photoToJson(a));
  const file = roundTrip(buildCaseBackup(localCase(), { ...fullParts(), photos: { status: 'included', list: [whole, photoToJson(thumbOnly)] } }, info));
  assert.deepEqual(file._backup.photos.map((p) => p.id), ['p1']);
  assert.ok(missingParts(file).includes('photos'));
  assert.ok(contentsLines(file).some((l) => l.startsWith('照片 1 筆') && l.includes('有 1 筆讀不到原圖')));
});

// 案件權限欄位：備份不帶，還原時才不會把舊名單或舊的結案時間蓋回去
const ACCESS = { aclPeople: ['p1'], aclLeaders: ['p1'], aclRecorders: [], aclNames: { p1: '林大山' }, closedAtMs: 1 };

test('備份檔不含參與者名單與結案時間，說明檔有寫', () => {
  const file = roundTrip(buildCaseBackup({ ...localCase(), ...ACCESS }, fullParts(), info));
  for (const k of Object.keys(ACCESS)) assert.ok(!(k in file), k);
  assert.match(readmeText({ items: [], ...info }), /參與者名單/);
});

test('匯入的檔案自己帶了參與者名單：讀進來時拿掉', () => {
  const file = { ...roundTrip(buildCaseBackup(localCase(), fullParts(), info)), ...ACCESS };
  const back = parseBackup(file);
  for (const k of Object.keys(ACCESS)) assert.ok(!(k in back.caseData), k);
});

test('全隊標記保留關聯 ID，還原者成為建立者，原作者只作記錄', async () => {
  const { markDoc } = await import('../js/lib/caseBackup.js');
  const mark = { id: 'm1', by: 'alpha@example.test', byName: '甲', name: '訓練點', type: 'mark', note: '', lat: 25, lng: 121, created: new Date().toISOString() };
  const file = buildCaseBackup(localCase(), { marks: { status: 'included', list: [mark] } }, info);
  const { marks } = parseBackup(file);
  assert.deepEqual(marks, [mark]);
  const body = markDoc(marks[0], 'beta@example.test');
  assert.equal(body.by, 'beta@example.test');
  assert.equal(body.origBy, mark.by);
  assert.equal(body.byName, undefined);
  delete file._backup.marks;
  assert.deepEqual(parseBackup(file).marks, []);
});
