import test from 'node:test';
import assert from 'node:assert/strict';
import { accessFrom } from '../js/lib/memberAccess.js';

const now = Date.parse('2026-12-24T00:00:00Z');
const member = (role, expiresAt) => ({ fields: { ...(role && { role: { stringValue: role } }), ...(expiresAt && { expiresAt: { timestampValue: expiresAt } }) } });

test('沒有權限時：只有確定不在名單或學員到期才算真的不能用', () => {
  assert.equal(accessFrom(200, member('member'), now), true);
  assert.equal(accessFrom(200, member('staff'), now), true);
  assert.equal(accessFrom(200, member('trainee'), now), true);
  assert.equal(accessFrom(200, member('trainee', '2026-12-31T00:00:00Z'), now), true);
  assert.equal(accessFrom(200, member('trainee', '2026-12-23T00:00:00Z'), now), false);
  assert.equal(accessFrom(200, member(null), now), false);
  assert.equal(accessFrom(404, null, now), false);
  for (const s of [0, 401, 403, 429, 500, 503]) assert.equal(accessFrom(s, null, now), null, String(s));
});
