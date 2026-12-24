import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foundDays } from '../js/lib/caseSchema.js';
import { buildArchive } from '../js/lib/report.js';
import { fullCase, opts } from './fixtures/archiveCase.mjs';

const mk = (meta, time = '2026-10-13 11:36') => ({ meta: { status: '已尋獲', ...meta }, found: { time } });

test('有失蹤日期：從失蹤日算，當天是第 1 天', () => {
  assert.equal(foundDays(mk({ missingDate: '2026-10-09', reportDate: '2026-10-11' })), '失蹤後第 5 天尋獲');
  assert.equal(foundDays(mk({ missingDate: '2026-10-13' })), '失蹤後第 1 天尋獲');
});

test('沒有失蹤日期：改用通報日期，文字也註明是通報', () => {
  assert.equal(foundDays(mk({ reportDate: '2026-10-11' })), '通報後第 3 天尋獲');
});

test('跨月、跨年與常見的日期寫法', () => {
  assert.equal(foundDays(mk({ missingDate: '2026-12-31' }, '2027-01-01')), '失蹤後第 2 天尋獲');
  assert.equal(foundDays(mk({ missingDate: '2026-10-09' }, '2026/10/13 早上')), '失蹤後第 5 天尋獲');
  assert.equal(foundDays(mk({ missingDate: '2026-10-09' }, '2026 年 10 月 13 日')), '失蹤後第 5 天尋獲');
});

test('算不出來就不顯示：缺日期、沒寫年份、日期不存在、尋獲早於失蹤', () => {
  assert.equal(foundDays(mk({})), '');
  assert.equal(foundDays(mk({ missingDate: '2026-10-09' }, '10/13 11:36')), '');
  assert.equal(foundDays(mk({ missingDate: '2026-10-09' }, '2026-13-40')), '');
  assert.equal(foundDays(mk({ missingDate: '2026-10-14' })), '');
  assert.equal(foundDays({ meta: { missingDate: '2026-10-09' }, found: null }), '');
  assert.equal(foundDays({ meta: { missingDate: '2026-10-09' }, found: '舊資料文字' }), '');
});

test('結案照樣顯示，搜索中不顯示', () => {
  assert.equal(foundDays(mk({ status: '結案', missingDate: '2026-10-09' })), '失蹤後第 5 天尋獲');
  assert.equal(foundDays(mk({ status: '搜索中', missingDate: '2026-10-09' })), '');
});

test('存檔匯出包含失蹤日期與尋獲天數，不會掉進附錄', () => {
  const c = fullCase();
  c.meta.missingDate = '2026-10-09';
  const { sections } = buildArchive(c, [], opts);
  const rows = sections[0].blocks.find((b) => b.type === 'fields').rows;
  assert.ok(rows.some(([k, v]) => k === '失蹤日期' && v === '2026-10-09'));
  assert.ok(rows.some(([k, v]) => k === '尋獲天數' && v === '失蹤後第 5 天尋獲'));
  assert.ok(!JSON.stringify(sections).includes('meta.missingDate'));
});
