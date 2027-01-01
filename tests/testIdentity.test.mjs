import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applySiteIdentity } from '../js/siteIdentity.js';
import { TEST_HOST, PROD_HOST } from '../js/lib/site.js';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url));
function page() {
  const nodes = {};
  return { title: '搜救資訊', nodes, querySelector: (key) => (nodes[key] ??= {}) };
}
test('測試站分頁、捷徑和安裝圖示都與正式站區分', () => {
  const doc = page();
  applySiteIdentity(doc, TEST_HOST);
  assert.equal(doc.title, '【測試】搜救資訊');
  assert.equal(doc.nodes['link[rel="icon"]'].href, 'icons/test-192.png');
  assert.equal(doc.nodes['link[rel="apple-touch-icon"]'].href, 'icons/test-180.png');
  assert.match(doc.nodes['meta[name="apple-mobile-web-app-title"]'].content, /測試/);
  const manifest = JSON.parse(read(doc.nodes['link[rel="manifest"]'].href));
  assert.match(manifest.name, /測試/);
  assert.match(manifest.short_name, /測試/);
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^icons\/test-/);
    const bytes = read(icon.src);
    assert.equal(icon.sizes, bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20));
  }
  for (const path of ['guide.html', 'index.html']) assert.match(read(path).toString(), /js\/siteIdentity.js/);
});
test('正式站、本機和相似網域沿用原本名稱與圖示', () => {
  for (const host of [PROD_HOST, 'localhost', TEST_HOST + '.example.org']) {
    const doc = page();
    applySiteIdentity(doc, host);
    assert.equal(doc.title, '搜救資訊');
    assert.deepEqual(doc.nodes, {});
  }
});
