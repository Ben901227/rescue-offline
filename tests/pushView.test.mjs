// 通知的畫面文字與「誰還沒開啟」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notEnabled, jobView } from '../js/lib/pushView.js';

const now = Date.parse('2030-01-01T00:00:00Z');
const until = (n) => new Date(now + n * 86400000);

test('誰還沒開啟：只列有效搜救員；不分大小寫；依名字排序', () => {
  const members = [
    { email: 'a@example.com', name: '王小明', role: 'member', personId: 'p1', validUntil: until(1) },
    { email: 'b@example.com', name: '陳阿山', role: 'member', personId: 'p2', validUntil: until(1) },
    { email: 'c@example.com', name: '過期的人', role: 'member', personId: 'p3', validUntil: until(-1) },
    { email: 'd@example.com', name: '沒有效期', role: 'member', personId: 'p4' },
    { email: 'e@example.com', name: '學員', role: 'trainee', validUntil: until(1) },
    { email: 'f@example.com', name: '幹部', role: 'staff' },
    { email: 'g@example.com', name: '時間物件', role: 'member', validUntil: { toMillis: () => now + 1 } },
  ];
  const r = notEnabled(members, [{ email: 'A@example.com' }, { email: 'a@example.com' }, { email: 'zz@example.com' }], now);
  assert.deepEqual(r.missing.map((m) => m.email).sort(), ['b@example.com', 'f@example.com', 'g@example.com']);
  assert.deepEqual([r.total, r.on], [4, 1]);
});

test('發送結果：支數、失敗、結果不明', () => {
  const at = now - 60000;
  assert.deepEqual(jobView({ status: 'done', at, sent: 12, failed: 0 }, now), { text: '已通知 12 支手機', tone: 'ok' });
  assert.equal(jobView({ status: 'done', at, sent: 12, failed: 3, unknown: 2 }, now).text, '已通知 12 支手機，失敗 3 支，2 支不確定有沒有收到');
  assert.match(jobView({ status: 'done', at, sent: 0, failed: 0 }, now).text, /沒有人開啟通知.*LINE/);
  assert.match(jobView({ status: 'done', at, sent: 0, failed: 2 }, now).text, /失敗 2 支.*LINE/);
});

test('還沒完成：10 分鐘內是發送中，之後提醒改用 LINE；過期、沒有發的也要提醒', () => {
  for (const status of ['pending', 'sending']) {
    assert.match(jobView({ status, at: now - 9 * 60000 }, now).text, /發送中/);
    assert.deepEqual(jobView({ status, at: now - 10 * 60000 }, now), { text: '通知可能沒有發出，請用 LINE 通知', tone: 'warn' });
  }
  assert.match(jobView({ status: 'sending', at: { toMillis: () => now - 11 * 60000 }, sent: 5 }, now).text, /LINE/);
  assert.match(jobView({ status: 'pending', at: null }, now).text, /發送中/); // 剛寫入，還沒有伺服器時間
  for (const status of ['expired', 'skipped', 'unknown-status']) assert.match(jobView({ status, at: now }, now).text, /LINE/);
  assert.equal(jobView(null, now), null);
});

test('發到一半停止（例如召集取消）：要說已經有幾支收到，不能說沒有發出', () => {
  for (const status of ['skipped', 'expired']) assert.deepEqual(jobView({ status, at: now, sent: 3, failed: 1 }, now), { text: '已通知 3 支手機，其他的沒有發出，請用 LINE 通知', tone: 'warn' });
  assert.match(jobView({ status: 'skipped', at: now, sent: 0, unknown: 2 }, now).text, /不確定/);
});
