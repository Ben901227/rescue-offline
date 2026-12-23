import test from 'node:test';
import assert from 'node:assert/strict';
import { cutName, shortEmail, personLabel, pickName } from '../js/lib/people.js';

test('personLabel：有名字用名字，沒有就用 email @ 前面', () => {
  assert.equal(personLabel({ by: 'a.b@example.com', byName: '王小明' }), '王小明');
  assert.equal(personLabel({ by: 'a.b@example.com', byName: '  ' }), 'a.b');
  assert.equal(personLabel({ by: 'a.b@example.com' }), 'a.b');
  assert.equal(personLabel({}), '');
  assert.equal(personLabel(null), '');
});

test('cutName：去掉前後空白、最多 30 字、不是字串回空字串', () => {
  assert.equal(cutName('  小明 '), '小明');
  assert.equal(cutName('字'.repeat(40)).length, 30);
  assert.equal(cutName(undefined), '');
  assert.equal(cutName(123), '');
  assert.equal(shortEmail(undefined), '');
});

test('pickName：名單名字 > Google 名字 > 登入名字', () => {
  assert.equal(pickName({ name: '小明', googleName: 'Ming' }, 'G'), '小明');
  assert.equal(pickName({ name: '', googleName: 'Ming' }, 'G'), 'Ming');
  assert.equal(pickName(null, ' G '), 'G');
  assert.equal(pickName(null, ''), '');
});
