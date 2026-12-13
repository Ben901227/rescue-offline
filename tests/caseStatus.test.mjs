import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseStatus } from '../js/lib/caseSchema.js';

const withFound = (status, found) => ({ meta: { status }, found });
const coord = { lat: 23.492411, lng: 121.053519 };

test('填了發現座標：搜索中或沒設定都變已尋獲', () => {
  assert.equal(caseStatus(withFound('搜索中', coord)), '已尋獲');
  assert.equal(caseStatus(withFound('', coord)), '已尋獲');
  assert.equal(caseStatus(withFound(undefined, coord)), '已尋獲');
});

test('手動設的暫停、結案不被發現座標改掉', () => {
  assert.equal(caseStatus(withFound('暫停', coord)), '暫停');
  assert.equal(caseStatus(withFound('結案', coord)), '結案');
});

test('沒有發現座標時照設定的狀態', () => {
  assert.equal(caseStatus(withFound('搜索中', { lat: null, lng: null })), '搜索中');
  assert.equal(caseStatus(withFound('搜索中', null)), '搜索中');
  assert.equal(caseStatus(withFound('已尋獲', null)), '已尋獲');
});

test('沒設定狀態的舊資料：有發現資料算已尋獲，否則搜索中', () => {
  assert.equal(caseStatus(withFound('', { lat: null, lng: null, time: '' })), '已尋獲');
  assert.equal(caseStatus(withFound('', null)), '搜索中');
  assert.equal(caseStatus({ meta: {} }), '搜索中');
});
