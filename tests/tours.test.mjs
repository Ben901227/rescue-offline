import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { TOURS, GROUPS, OPEN_ACTIONS, CLEANUPS, NEEDS, menuGroups, tourById, blockedReason, pageName } from '../js/lib/tours.js';

const guide = readFileSync(new URL('../guide.html', import.meta.url), 'utf8');

test('教學目錄第 3 到 27 節都有導覽，順序和目錄一樣，代號不重複', () => {
  assert.deepEqual(TOURS.map((t) => t.guide), Array.from({ length: 25 }, (_, i) => `s${i + 3}`));
  assert.equal(new Set(TOURS.map((t) => t.id)).size, TOURS.length);
  for (const t of TOURS) assert.ok(GROUPS.includes(t.group), t.id);
});

test('每段都有標題、說明、至少 3 步，每步都有標題和說明', () => {
  for (const t of TOURS) {
    assert.ok(t.title && t.desc, t.id);
    assert.ok(t.steps.length >= 3, t.id);
    for (const s of t.steps) assert.ok(s.title && s.text, `${t.id}: ${s.title}`);
  }
});

test('第一步一定先切到這段導覽的頁面', () => {
  for (const t of TOURS) assert.equal(t.steps[0].page, t.page, t.id);
  for (const t of TOURS) assert.ok(['summary', 'map', 'gps', 'tasks', 'list', 'cases', 'admin', 'report', 'backup', 'callout', 'attendance', 'settings', 'activity', 'access', 'history', 'insurance', 'linechat', 'family'].includes(pageName(t.page)), t.id);
});

test('對應的教學章節存在，而且有「在 App 裡帶我看一次」按鈕', () => {
  for (const t of TOURS) {
    assert.ok(guide.includes(`id="${t.guide}"`), t.guide);
    const start = t.page.includes('{case}') ? 'list' : t.page;
    assert.ok(guide.includes(`?tour=${t.id}#/${start}"`), `guide.html 缺少 ${t.id} 的導覽按鈕`);
  }
});

test('open、cleanup、needs 都是認得的值', () => {
  for (const t of TOURS) {
    for (const s of t.steps) if (s.open) assert.ok(OPEN_ACTIONS.includes(s.open), s.open);
    for (const c of t.cleanup || []) assert.ok(CLEANUPS.includes(c), c);
    for (const n of t.needs || []) assert.ok(NEEDS.includes(n), n);
  }
});

test('打開畫路線或面板的導覽，結束時會收回', () => {
  for (const t of TOURS) {
    const opens = t.steps.map((s) => s.open);
    if (opens.includes('route')) assert.ok(t.cleanup?.includes('cancelRoute'), t.id);
    if (opens.includes('layers') || opens.includes('batch')) assert.ok(t.cleanup?.includes('closeSheet'), t.id);
  }
});

test('menuGroups：只列目前可以用的，照目錄分組', () => {
  const ids = (ctx) => menuGroups(ctx).flatMap((g) => g.tours.map((t) => t.id));
  // 沒登入、沒案件：只剩不用案件的
  assert.deepEqual(ids({}), ['login', 'locate', 'report-pos', 'editcase']);
  // 隊員、有案件：沒有管理員的三段
  const member = ids({ hasCase: true, signedIn: true, role: 'member' });
  assert.ok(!member.includes('members') && !member.includes('export') && !member.includes('backup'));
  assert.ok(member.includes('practice') && member.includes('route'));
  // 幹部、有案件：可以匯出和備份，不能管理名單
  const staff = ids({ hasCase: true, signedIn: true, role: 'staff' });
  assert.ok(staff.includes('export') && staff.includes('backup') && !staff.includes('members'));
  // 管理員、有案件：全部
  assert.equal(ids({ hasCase: true, signedIn: true, role: 'admin', leads: true, records: true, history: true, push: true }).length, TOURS.length);
  // 召集與出勤：一般隊員只有報名；記錄人多出勤；學員都沒有
  const callouts = (ctx) => ids({ hasCase: true, signedIn: true, ...ctx }).filter((x) => ['join', 'callout', 'attendance'].includes(x));
  assert.deepEqual(callouts({ role: 'member' }), ['join']);
  assert.deepEqual(callouts({ role: 'member', records: true }), ['join', 'attendance']);
  assert.deepEqual(callouts({ role: 'member', leads: true, records: true }), ['join', 'callout', 'attendance']);
  assert.deepEqual(callouts({ role: 'trainee' }), []);
  // 學員：沒有練習模式（本來就在裡面）
  assert.ok(!ids({ hasCase: true, signedIn: true, role: 'trainee' }).includes('practice'));
  // 分組順序照目錄，沒有導覽的分組不列
  assert.deepEqual(menuGroups({ hasCase: true, signedIn: true, role: 'admin' }).map((g) => g.group), GROUPS);
});

test('新功能的導覽：只列給用得到的人', () => {
  const NEW = ['points', 'activity', 'participants', 'history', 'insurance', 'push', 'linechat', 'family'];
  const ids = (ctx) => menuGroups({ hasCase: true, signedIn: true, ...ctx }).flatMap((g) => g.tours.map((t) => t.id)).filter((x) => NEW.includes(x));
  assert.deepEqual(ids({ role: 'member' }), ['points', 'insurance']);
  assert.deepEqual(ids({ role: 'member', history: true, push: true }), ['points', 'history', 'insurance', 'push']);
  assert.deepEqual(ids({ role: 'member', leads: true, history: true, push: true }), ['points', 'participants', 'history', 'insurance', 'push', 'linechat', 'family']);
  assert.deepEqual(ids({ role: 'staff', leads: true, history: true, push: true }), NEW);
  assert.deepEqual(ids({ role: 'trainee' }), []);
  assert.deepEqual(ids({ signedIn: false }), []);
});

test('手機通知還沒啟用時不能開始，並說明原因', () => {
  assert.match(blockedReason(tourById('push'), { signedIn: true, role: 'member', push: false }), /還沒啟用/);
  assert.equal(blockedReason(tourById('push'), { signedIn: true, role: 'member', push: true }), null);
  assert.match(blockedReason(tourById('history'), { hasCase: true, signedIn: true, role: 'member' }), /修改歷史/);
});

// 畫面改了編號、導覽沒跟著改時，步驟會默默跳過或框不到東西
test('導覽要框的編號和屬性，畫面的程式裡都還在', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  const files = ['../js/', '../js/views/'].flatMap((dir) => readdirSync(new URL(dir, import.meta.url)).filter((f) => f.endsWith('.js')).map((f) => dir + f));
  const views = [...files, '../index.html'].map(read).join('\n');
  for (const t of TOURS) {
    for (const { el = '', title } of t.steps) {
      for (const [, id] of el.matchAll(/#([A-Za-z][\w-]*)/g)) assert.ok(views.includes(`id="${id}"`) || views.includes(`id = '${id}'`), `${t.id}「${title}」：#${id}`);
      for (const [, name] of el.matchAll(/\[(data-[\w-]+)/g)) assert.ok(views.includes(name), `${t.id}「${title}」：${name}`);
      for (const [, value] of el.matchAll(/\[data-tour="([\w-]+)"/g)) assert.ok(views.includes(`data-tour="${value}"`), `${t.id}「${title}」：${value}`);
    }
  }
});

test('pageName 去掉參數', () => {
  assert.equal(pageName('report?id={case}'), 'report');
  assert.equal(pageName('map'), 'map');
});

test('tourById', () => {
  assert.equal(tourById('route').guide, 's9');
  assert.equal(tourById('export').page, 'report?id={case}');
  assert.equal(tourById('nope'), null);
});

test('blockedReason：前提不符時用白話說原因', () => {
  assert.match(blockedReason(tourById('map'), { hasCase: false }), /案件/);
  assert.match(blockedReason(tourById('export'), { hasCase: true, signedIn: true, role: 'member' }), /管理員/);
  assert.equal(blockedReason(tourById('export'), { hasCase: true, signedIn: true, role: 'staff' }), null);
  assert.match(blockedReason(tourById('export'), { hasCase: true, signedIn: false }), /幹部.*登入/);
  assert.match(blockedReason(tourById('members'), { signedIn: true, role: 'staff' }), /管理員/);
  assert.equal(blockedReason(tourById('map'), { hasCase: true }), null);
  assert.match(blockedReason(tourById('members'), { signedIn: true, role: 'member' }), /管理員/);
  assert.equal(blockedReason(tourById('members'), { signedIn: true, role: 'admin' }), null);
  assert.match(blockedReason(tourById('join'), {}), /登入/);
  assert.match(blockedReason(tourById('join'), { signedIn: true, role: 'trainee' }), /搜救員/);
  assert.match(blockedReason(tourById('callout'), { hasCase: true, signedIn: true, role: 'member' }), /帶隊官/);
  assert.match(blockedReason(tourById('attendance'), { hasCase: true, signedIn: true, role: 'member' }), /記錄人/);
  assert.match(blockedReason(tourById('practice'), { signedIn: false }), /登入/);
  assert.match(blockedReason(tourById('practice'), { signedIn: true, role: 'trainee' }), /學員/);
  assert.equal(blockedReason(tourById('practice'), { signedIn: true, role: 'member' }), null);
});
