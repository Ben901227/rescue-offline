// 召集的三頁（#/callout、#/notice、#/signups）網址沒有案件編號或編號不對時，要說找不到，不能空白或丟錯。人物與案件都是虛構的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
import { isTripId } from '../js/lib/callout.js';

// 只夠 page()、startPage() 用的假元素
const element = () => ({
  innerHTML: '', className: '', dataset: {}, isConnected: true, children: [], style: {},
  replaceChildren(...x) { this.children = x; }, querySelector: () => null, querySelectorAll: () => [], contains: () => false, addEventListener() {}, removeEventListener() {},
});
Object.assign(globalThis.document, { createElement: element, addEventListener() {}, removeEventListener() {}, body: element(), activeElement: null });

const cloud = await import('../js/cloud.js');
const callout = await import('../js/views/callout.js');
const signups = await import('../js/views/signups.js');
const attendance = await import('../js/views/attendance.js');

const PAGES = { callout: callout.detail, notice: callout.editor, signups };
const show = async (view, hash, app = { cases: [], current: null, reload: async () => {} }) => {
  globalThis.location.hash = hash;
  const el = element();
  await view.render(el, app);
  const html = el.children[0].innerHTML;
  view.destroy();
  return html;
};
const be = (role) => Object.assign(cloud.state, { user: { email: 'staff@example.com' }, authKnown: true, role, personId: 'p1', restricted: true });

test('召集的編號：案件編號，或加上第幾梯；空的、有斜線、梯次不對都不算', () => {
  for (const id of ['c1', 'case-2030-01', 'c1.2', 'c1.12']) assert.equal(isTripId(id), true, id);
  for (const id of ['', '.', '.2', 'c1.', 'c1.1', 'c1.02', 'c1.x', 'c1.2.3', 'a/b', undefined]) assert.equal(isTripId(id), false, String(id));
});

test('沒有案件編號：每一頁都說找不到這個召集，並能回案件目錄', async () => {
  for (const role of ['staff', 'member']) {
    be(role);
    for (const [name, view] of Object.entries(PAGES)) for (const tail of ['', '?id=', '?id=.2', '?id=a%2Fb', '?id=c1.x']) {
      const html = await show(view, `#/${name}${tail}`);
      assert.match(html, /找不到這個召集/, `${role} ${name}${tail}`);
      assert.match(html, /href="#\/list"[^>]*>[^<]*回案件目錄/, name);
    }
  }
});

test('還沒登入時先請他登入，不說找不到', async () => {
  Object.assign(cloud.state, { user: null, role: null });
  assert.match(await show(callout.detail, '#/callout'), /登入後才能看召集/);
});

test('出勤頁沒有案件編號時用目前的案件；沒有案件就說找不到，並能回案件目錄', async () => {
  be('staff');
  const html = await show(attendance, '#/attendance');
  assert.match(html, /找不到這個案件/);
  assert.match(html, /href="#\/list"/);
});
