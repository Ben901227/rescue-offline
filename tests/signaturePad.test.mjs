// 手寫簽名板：用假的畫布模擬手指，確認什麼算簽名、轉向後筆跡還在、圖檔大小
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let drawn; // 目前畫布上畫的線（像素座標）
let bytesPerPixel;
let resized;
const makeCanvas = () => {
  const on = {};
  const ctx = { fillRect() {}, clearRect: () => { drawn.length = 0; }, setTransform() {}, beginPath() {}, moveTo: (x, y) => drawn.push([x, y]), lineTo: (x, y) => drawn.push([x, y]), quadraticCurveTo: (a, b, x, y) => drawn.push([x, y]), stroke() {} };
  return {
    width: 0, height: 0, box: 400, style: {}, setAttribute() {}, setPointerCapture() {}, getContext: () => ctx,
    addEventListener: (k, fn) => { on[k] = fn; },
    getBoundingClientRect() { return { left: 0, top: 0, width: this.box, height: this.box / 2 }; },
    toDataURL(type) { return `data:${type};base64,${'A'.repeat(Math.floor(this.width * this.height * bytesPerPixel))}`; },
    fire: (k, x, y, id = 1) => on[k]({ clientX: x, clientY: y, pointerId: id, button: 0, preventDefault() {}, stopPropagation() {} }),
  };
};
globalThis.document = { createElement: makeCanvas };
globalThis.ResizeObserver = class { constructor(fn) { resized = fn; } observe() {} };
globalThis.devicePixelRatio = 2;
const { openSignaturePad } = await import('../js/signaturePad.js');

const open = (o) => {
  const el = { children: [], append(c) { this.canvas = c; } };
  const pad = openSignaturePad(el, o);
  return { pad, c: el.canvas };
};
const line = (c, points, id) => {
  c.fire('pointerdown', ...points[0], id);
  for (const p of points.slice(1)) c.fire('pointermove', ...p, id);
  c.fire('pointerup', ...points.at(-1), id);
};
const SCRIBBLE = [[50, 50], [120, 90], [200, 40], [300, 120]];

beforeEach(() => {
  drawn = [];
  bytesPerPixel = 0.01;
});

test('只點一下、點好幾下、或手抖一小段，都不算簽名', () => {
  const { pad, c } = open();
  assert.equal(pad.isEmpty(), true);
  line(c, [[50, 50]]);
  for (let i = 0; i < 20; i++) line(c, [[50 + i, 50], [52 + i, 51]]);
  assert.equal(pad.isEmpty(), true);
  assert.equal(pad.toImage(), null);
  line(c, SCRIBBLE);
  assert.equal(pad.isEmpty(), false);
  assert.match(pad.toImage(), /^data:image\/png;base64,/);
});

test('清除後不能送出', () => {
  let n = 0;
  const { pad, c } = open({ onChange: () => n++ });
  line(c, SCRIBBLE);
  assert.ok(n > 0);
  pad.clear();
  assert.equal(pad.isEmpty(), true);
  assert.equal(pad.toImage(), null);
});

test('手機轉向、畫面變寬後筆跡還在，位置照比例', () => {
  const { pad, c } = open();
  line(c, SCRIBBLE);
  drawn.length = 0;
  c.box = 800;
  resized();
  assert.ok(drawn.length >= SCRIBBLE.length);
  assert.deepEqual(drawn[0], [100, 100]);
  assert.equal(pad.isEmpty(), false);
});

test('第二根手指（手掌）不會畫線', () => {
  const { c } = open();
  c.fire('pointerdown', 50, 50, 1);
  c.fire('pointermove', 100, 50, 1);
  const n = drawn.length;
  c.fire('pointerdown', 300, 180, 2);
  c.fire('pointermove', 350, 180, 2);
  assert.equal(drawn.length, n);
});

test('圖檔超過 200 KB 會縮小；怎麼縮都太大就不給', () => {
  const { pad, c } = open();
  line(c, SCRIBBLE);
  bytesPerPixel = 1.2;
  assert.ok(pad.toImage().length <= 200 * 1024);
  bytesPerPixel = 100;
  assert.equal(pad.toImage(), null);
});
