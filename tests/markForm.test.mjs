import test from 'node:test';
import assert from 'node:assert/strict';
import './fixtures/cloudEnv.mjs';
const { state } = await import('../js/cloud.js');
const { mayShare } = await import('../js/marks.js');

test('未登入、本機案件、無權編輯只存手機，結案幹部仍可分享', () => {
  const c = { _sync: { source: 'cloud' }, aclPeople: ['p1'] };
  assert.equal(mayShare(c), false);
  Object.assign(state, { user: { email: 'a@example.test' }, role: 'member', restricted: true, personId: 'p1' });
  assert.equal(mayShare({}), false);
  assert.equal(mayShare(c), true);
  c.closedAtMs = Date.now();
  assert.equal(mayShare(c), false);
  state.role = 'staff';
  assert.equal(mayShare(c), true);
});
