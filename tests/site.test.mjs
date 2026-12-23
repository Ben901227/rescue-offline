import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { siteFor, isTester, gateView, changedFrom, PROD_PROJECT, LEGACY_PROJECT } from '../js/lib/site.js';
import { settingsFor, OWNER_EMAIL } from '../js/config.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('只有正式網址連新專案，只有舊網址擋非測試人員', () => {
  assert.deepEqual(siteFor('eastern-rescue.github.io'), { project: PROD_PROJECT, testersOnly: false });
  assert.deepEqual(siteFor('ben901227.github.io'), { project: LEGACY_PROJECT, testersOnly: true });
  for (const h of ['localhost', '127.0.0.1', 'eastern-rescue.github.io.example.com', '', undefined]) {
    assert.deepEqual(siteFor(h), { project: LEGACY_PROJECT, testersOnly: false });
  }
});

test('兩組設定的各個值都屬於同一個專案', () => {
  for (const [host, project] of [['eastern-rescue.github.io', PROD_PROJECT], ['ben901227.github.io', LEGACY_PROJECT]]) {
    const { clientId, firebase } = settingsFor(host);
    assert.equal(firebase.projectId, project);
    assert.equal(firebase.authDomain, `${project}.firebaseapp.com`);
    assert.equal(firebase.storageBucket, `${project}.firebasestorage.app`);
    assert.ok(clientId.startsWith(`${firebase.messagingSenderId}-`));
    assert.ok(firebase.appId.startsWith(`1:${firebase.messagingSenderId}:web:`));
  }
});

test('第一位管理員在 config.js 與 firestore.rules 一致', () => {
  assert.equal(read('firestore.rules').match(/function OWNER\(\) \{ return '([^']+)'/)[1], OWNER_EMAIL);
});

test('測試人員：第一位管理員或名單上有標記', () => {
  assert.equal(isTester(OWNER_EMAIL, null, OWNER_EMAIL), true);
  assert.equal(isTester('a@example.com', { role: 'member', tester: true }, OWNER_EMAIL), true);
  assert.equal(isTester('a@example.com', { role: 'admin' }, OWNER_EMAIL), false);
  assert.equal(isTester('a@example.com', { role: 'admin', tester: 'yes' }, OWNER_EMAIL), false);
  assert.equal(isTester('a@example.com', null, OWNER_EMAIL), false);
});

test('擋頁狀態', () => {
  const g = (x) => gateView({ testersOnly: true, authKnown: true, user: {}, tester: null, ...x });
  assert.equal(g({ testersOnly: false, authKnown: false, user: null }), 'open');
  assert.equal(g({ authKnown: false, user: null }), 'checking');
  assert.equal(g({ user: null }), 'signed-out');
  assert.equal(g({}), 'checking');
  assert.equal(g({ tester: false }), 'blocked');
  assert.equal(g({ tester: true }), 'open');
});

test('換專案：舊手機第一次開新版、全新手機、之後再開、退回舊專案', () => {
  assert.equal(changedFrom({ usedBefore: true, project: PROD_PROJECT }), LEGACY_PROJECT);
  assert.equal(changedFrom({ usedBefore: false, project: PROD_PROJECT }), null);
  assert.equal(changedFrom({ saved: PROD_PROJECT, usedBefore: true, project: PROD_PROJECT }), null);
  assert.equal(changedFrom({ saved: PROD_PROJECT, usedBefore: true, project: LEGACY_PROJECT }), PROD_PROJECT);
  assert.equal(changedFrom({ usedBefore: true, project: LEGACY_PROJECT }), null);
});
