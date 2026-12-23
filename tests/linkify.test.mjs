import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitLinks, shortUrl } from '../js/lib/linkify.js';
import { linkify, nl2br } from '../js/ui.js';

test('沒有網址就原樣', () => {
  assert.deepEqual(splitLinks('0730 集合、整理裝備'), [{ text: '0730 集合、整理裝備' }]);
  assert.deepEqual(splitLinks(''), []);
  assert.deepEqual(splitLinks(null), []);
});

test('Google 地圖網址整串都算，含 query 與 %3D', () => {
  const url = 'https://www.google.com/maps?q=25.030825,121.535465&g_ep=AbCdEfGhIjKlMnOpQrStUvWxYz012345678AbC%3D%3D';
  assert.deepEqual(splitLinks(`0730 集合、整理裝備\n${url}`), [{ text: '0730 集合、整理裝備\n' }, { url, text: url }]);
});

test('網址後面直接接中文或全形標點不會被吃進去', () => {
  assert.deepEqual(splitLinks('看https://a.tw/x連結。'), [{ text: '看' }, { url: 'https://a.tw/x', text: 'https://a.tw/x' }, { text: '連結。' }]);
  assert.deepEqual(splitLinks('（https://a.tw/x）'), [{ text: '（' }, { url: 'https://a.tw/x', text: 'https://a.tw/x' }, { text: '）' }]);
});

test('結尾半形標點與不成對的右括號拿掉，成對的保留', () => {
  assert.deepEqual(splitLinks('見 https://a.tw/x.'), [{ text: '見 ' }, { url: 'https://a.tw/x', text: 'https://a.tw/x' }, { text: '.' }]);
  assert.deepEqual(splitLinks('(https://a.tw/x)'), [{ text: '(' }, { url: 'https://a.tw/x', text: 'https://a.tw/x' }, { text: ')' }]);
  assert.equal(splitLinks('https://en.wikipedia.org/wiki/Foo_(bar)')[0].url, 'https://en.wikipedia.org/wiki/Foo_(bar)');
});

test('www. 開頭補上 https://', () => {
  assert.deepEqual(splitLinks('www.example.com'), [{ url: 'https://www.example.com', text: 'www.example.com' }]);
});

test('linkify 會跳脫 HTML 並產生安全的 <a>', () => {
  assert.equal(linkify('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');
  assert.equal(
    linkify('a https://x.tw/?a=1&b="2" z'),
    'a <a class="url" href="https://x.tw/?a=1&amp;b=" target="_blank" rel="noopener noreferrer">https://x.tw/?a=1&amp;b=</a>&quot;2&quot; z'
  );
  assert.equal(linkify('javascript:alert(1)'), 'javascript:alert(1)');
});

test('nl2br 也會轉連結並保留換行', () => {
  assert.equal(nl2br('a\nhttps://x.tw'), 'a<br><a class="url" href="https://x.tw" target="_blank" rel="noopener noreferrer">https://x.tw</a>');
});

test('長網址顯示截成一行，連結仍是完整網址', () => {
  const url = 'https://www.google.com/maps?q=25.030825,121.535465&g_ep=AbCdEfGhIjKlMnOpQrStUvWxYz012345678AbC%3D%3D';
  const shown = shortUrl(url);
  assert.equal(shown, 'https://www.google.com/maps?q=25.030825,121.535465…');
  assert.ok(shown.length <= 52);
  assert.equal(shortUrl('https://x.tw'), 'https://x.tw');
  const html = linkify(url);
  assert.ok(html.includes(`href="${url.replace(/&/g, '&amp;')}"`), 'href 是完整網址');
  assert.ok(html.includes(`title="${url.replace(/&/g, '&amp;')}"`), 'title 放完整網址');
  assert.ok(html.includes('>https://www.google.com/maps?q=25.030825,121.535465…</a>'));
});
