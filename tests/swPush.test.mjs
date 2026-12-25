// sw.js 的推播段落：收到一定顯示通知、點了打開正確的頁
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const ROOT = 'https://example.test/app/';
function load(clients = [], { opens = true } = {}) {
  const on = {};
  const shown = [];
  const opened = [];
  const self = {
    location: new URL(`${ROOT}sw.js`),
    addEventListener: (n, f) => { on[n] = f; },
    clients: { matchAll: async () => clients, openWindow: async (u) => { opened.push(u); return opens ? {} : null; } },
    registration: { scope: ROOT, showNotification: async (title, o) => void shown.push({ title, ...o }) },
  };
  vm.runInNewContext(code, { self, URL, MessageChannel, setTimeout: (f) => setTimeout(f, 20), clearTimeout, console });
  const fire = async (name, e) => { let p; on[name]({ ...e, waitUntil: (x) => { p = x; } }); await p; };
  return {
    on, shown, opened,
    push: (data) => fire('push', { data }),
    click: async (data) => { let closed = false; await fire('notificationclick', { notification: { data, close: () => { closed = true; } } }); assert.ok(closed); },
  };
}
const json = (data) => ({ json: () => ({ data }) });
function win(url, { answers = true } = {}) {
  const w = { url, focused: 0, got: [], went: [], focus: async () => { w.focused++; return w; }, navigate: async (u) => { w.went.push(u); return w; }, postMessage: (m, [port]) => { w.got.push({ ...m }); if (answers) port.postMessage('ok'); else port.close(); } };
  return w;
}

test('照內容顯示標題、文字，並記下要打開的頁', async () => {
  const g = load();
  await g.push(json({ title: '任務召集：示範山', body: '虛構山區', url: '#/callout?id=c1', tag: 'call~c1' }));
  const [n] = g.shown;
  assert.deepEqual([n.title, n.body, n.data.url, n.tag, n.renotify], ['任務召集：示範山', '虛構山區', '#/callout?id=c1', 'call~c1', true]);
});

test('內容壞掉、空的、欄位不是文字，也一定顯示一則通知', async () => {
  const g = load();
  await g.push({ json: () => { throw new Error('x'); } });
  await g.push(null);
  await g.push({ json: () => null });
  await g.push(json({ title: 5, body: { a: 1 }, tag: 7 }));
  assert.equal(g.shown.length, 4);
  for (const n of g.shown) {
    assert.ok(n.title && typeof n.title === 'string' && typeof n.body === 'string');
    assert.ok(!n.renotify || n.tag); // 沒有 tag 卻要 renotify，瀏覽器會丟錯、通知就不見了
  }
});

test('點通知：App 沒開就打開那一頁，網址壞掉就開首頁，不會開到別的網站', async () => {
  const g = load();
  await g.click({ url: '#/callout?id=c1' });
  await g.click({ url: 'https://evil.example/' });
  await g.click(undefined);
  assert.deepEqual(g.opened, [`${ROOT}#/callout?id=c1`, `${ROOT}#/`, `${ROOT}#/`]);
});

test('App 已經開著：移到前面並直接切頁，不重新載入（沒存的內容才不會不見）', async () => {
  const app = win(`${ROOT}#/map`);
  const g = load([win(`${ROOT}guide.html`), app]);
  await g.click({ url: '#/callout?id=c1' });
  assert.equal(app.focused, 1);
  assert.deepEqual(app.got, [{ type: 'open', url: '#/callout?id=c1' }]);
  assert.deepEqual([app.went, g.opened], [[], []]);
});

test('App 開著但沒有回應（還在載入）：改用網址切過去', async () => {
  const app = win(`${ROOT}?x=1#/map`, { answers: false });
  const g = load([app]);
  await g.click({ url: '#/callout?id=c1' });
  assert.deepEqual(app.went, [`${ROOT}#/callout?id=c1`]);
});

test('只開著教學網頁：另外打開 App', async () => {
  const g = load([win(`${ROOT}guide.html`)]);
  await g.click({ url: '#/settings' });
  assert.deepEqual(g.opened, [`${ROOT}#/settings`]);
});

test('sw.js 不載入 Firebase', () => assert.doesNotMatch(code, /importScripts|^import /m));
