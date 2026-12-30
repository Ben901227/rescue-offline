import test from 'node:test';
import assert from 'node:assert/strict';
import { isLiveCase, isLoaded, nextLoaded, mirrorRoutes, copyRoutes, phoneCopySync, freshenRoutes, notLoadedText, ALL_LOADED } from '../js/lib/liveCase.js';

const now = Date.parse('2026-12-24T00:00:00Z');
const ago = (d) => new Date(now - d * 86400000).toISOString();
const live = (c, currentId) => isLiveCase({ id: 'a', meta: {}, ...c }, { now, currentId });

test('近期而且沒結案的案件才即時同步', () => {
  assert.equal(live({ updatedAt: ago(1) }), true);
  assert.equal(live({ updatedAt: ago(30) }), true);
  assert.equal(live({ updatedAt: ago(30.01) }), false);
  assert.equal(live({ updatedAt: ago(1), meta: { status: '結案' } }), false);
  assert.equal(live({ updatedAt: ago(1), meta: { status: '已尋獲' } }), true);
  assert.equal(live({ updatedAt: ago(1), meta: { status: '暫停' } }), true);
});

test('目前選定的案件不論狀態與時間都同步', () => {
  assert.equal(live({ updatedAt: ago(400), meta: { status: '結案' } }, 'a'), true);
  assert.equal(live({ updatedAt: ago(400) }, 'b'), false);
});

test('更新時間：沒有 updatedAt 看 meta.updated；都沒有或手機時間不準就同步', () => {
  assert.equal(live({ meta: { updated: '2026-12-20' } }), true);
  assert.equal(live({ meta: { updated: '2026-01-20' } }), false);
  assert.equal(live({}), true);
  assert.equal(live({ updatedAt: ago(-5) }), true);
  assert.equal(isLiveCase(undefined), false);
});

const cloud = (loaded, routes = []) => ({ routes, _sync: { source: 'cloud', ...(loaded ? { loaded } : {}) } });

test('還沒下載和真的沒有路線分得開', () => {
  assert.equal(isLoaded(cloud({ routes: true }), 'routes'), true);
  assert.equal(isLoaded(cloud({ routes: false }), 'routes'), false);
  assert.equal(isLoaded({ routes: [] }, 'routes'), true, '只在這支手機的案件');
  assert.equal(isLoaded(cloud(null), 'routes'), false, '舊版留下、沒有路線：不確定');
  assert.equal(isLoaded(cloud(null, [{ id: 'r' }]), 'routes'), false, '舊版留下、有路線：也可能不是全部');
});

test('記號只會由「沒讀過」變成「讀過」，案件內容更新時沿用', () => {
  const none = { routes: false, tracks: false, handshakes: false, marks: false };
  assert.deepEqual(nextLoaded(undefined, {}), none);
  assert.deepEqual(nextLoaded({ routes: [] }, {}), none, '本機案件剛變成雲端案件');
  assert.deepEqual(nextLoaded(cloud(ALL_LOADED), {}), ALL_LOADED);
  assert.deepEqual(nextLoaded(cloud(none), { routes: new Map(), tracksOk: true, handshakesOk: true, marksOk: true }), ALL_LOADED);
  assert.deepEqual(nextLoaded(cloud(ALL_LOADED), {}, { trust: false }), none, '換雲端專案後還沒核對');
});

const r = (id, created = '') => ({ id, created });
test('沒監聽的案件保留本機路線', () => {
  const cur = cloud(ALL_LOADED, [r('a'), r('b')]);
  assert.deepEqual(mirrorRoutes(cur, { routes: null }), cur.routes);
  assert.deepEqual(mirrorRoutes(undefined, { routes: null }), []);
});

test('只讀到快取：疊上去，不刪本機其他路線；伺服器確認後才取代', () => {
  const cur = cloud(null, [r('a', '1'), r('b', '2')]);
  assert.deepEqual(mirrorRoutes(cur, { seen: new Map([['c', r('c', '3')]]) }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(mirrorRoutes(cur, { seen: new Map([['a', null], ['b', r('b', '9')]]) }), [r('b', '9')]);
  assert.deepEqual(mirrorRoutes(cur, { seen: new Map([['c', r('c')]]), routes: new Map([['b', r('b', '2')]]) }), [r('b', '2')]);
  assert.deepEqual(mirrorRoutes(cur, { routes: new Map() }), [], '伺服器確認真的沒有');
});

test('另存手機上的版本：沒下載完整的補上雲端路線，手機自己畫的優先', () => {
  const server = new Map([['a', r('a', '1')], ['b', r('b', '2')]]);
  assert.deepEqual(copyRoutes(cloud({ routes: false }, [r('b', '9')]), server), [r('a', '1'), r('b', '9')]);
  assert.deepEqual(copyRoutes(cloud(ALL_LOADED, [r('b')]), server), [r('b')], '讀過完整的：手機上刪掉的不要補回來');
  assert.deepEqual(copyRoutes(cloud({ routes: false }, [r('b')]), undefined), [r('b')]);
});

test('開頁之後路線才下載完，存檔不會把它們當成被刪掉', () => {
  const prev = { _sync: { stamp: 2 }, routes: [r('a'), r('b')] };
  assert.deepEqual(freshenRoutes({ _sync: { stamp: 1 }, routes: [] }, prev).routes, prev.routes);
  assert.deepEqual(freshenRoutes({ _sync: { stamp: 1 }, routes: [r('new')] }, prev).routes.map((x) => x.id), ['a', 'b', 'new']);
  const del = { _sync: { stamp: 2 }, routes: [r('a')] };
  assert.equal(freshenRoutes(del, prev), del, '中間沒有更新過：使用者真的刪了');
  const file = { routes: [] };
  assert.equal(freshenRoutes(file, prev), file, '匯入的檔案');
});

test('改成只在這支手機的案件：沒下載完整的記號留著', () => {
  assert.deepEqual(phoneCopySync(cloud(ALL_LOADED)), {});
  assert.deepEqual(phoneCopySync(cloud(null)), {});
  const c = { routes: [], ...phoneCopySync(cloud({ routes: false, tracks: true, handshakes: false })) };
  assert.equal(isLoaded(c, 'routes'), false);
  assert.equal(isLoaded(c, 'tracks'), true);
  assert.match(notLoadedText(c, 'routes'), /可能不完整/);
});

test('畫面文字', () => {
  const c = cloud({ routes: false });
  assert.equal(notLoadedText(c, 'routes'), '路線還沒下載，連上網路後會自動出現。');
  assert.match(notLoadedText(c, 'routes', { online: false }), /現在離線.*不代表沒有路線/);
  assert.match(notLoadedText(c, 'routes', { online: false, count: 2 }), /可能還沒下載完.*不代表只有這些/);
  assert.match(notLoadedText(c, 'routes', { signedIn: false }), /登入/);
  assert.equal(notLoadedText(cloud(ALL_LOADED), 'routes'), '');
});
