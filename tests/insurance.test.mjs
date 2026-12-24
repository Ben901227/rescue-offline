// 身分證字號檢查。號碼都由公開的檢查碼公式算出來，不是任何人的資料
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT, normId, idError, last4 } from '../js/lib/insurance.js';

// 測試自己算檢查碼：字母對應的兩位數照內政部的表
const LETTERS = { A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17, I: 34, J: 18, K: 19, L: 20, M: 21, N: 22, O: 35, P: 23, Q: 24, R: 25, S: 26, T: 27, U: 28, V: 29, W: 32, X: 30, Y: 31, Z: 33 };
const fake = (letter, digits) => {
  const all = [...String(LETTERS[letter]), ...digits].map(Number);
  const sum = all.reduce((n, d, i) => n + d * [1, 9, 8, 7, 6, 5, 4, 3, 2, 1][i], 0);
  return letter + digits + ((10 - (sum % 10)) % 10);
};

test('每個字母的本國號碼和新式居留證號都通過', () => {
  for (const l of Object.keys(LETTERS)) for (const d of ['1', '2', '8', '9']) assert.equal(idError(fake(l, `${d}0000000`)), null, l + d);
});

test('檢查碼錯、任一碼打錯都擋下', () => {
  const ok = fake('A', '12345678');
  for (let i = 1; i < 10; i++) {
    const wrong = ok.slice(0, i) + ((Number(ok[i]) + 1) % 10) + ok.slice(i + 1);
    assert.ok(idError(wrong), String(i));
  }
});

test('全形、小寫、空白、連字號會整理', () => {
  const ok = fake('F', '20000000');
  const wide = [...ok.toLowerCase()].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
  assert.equal(normId(` ${wide.slice(0, 4)}－${wide.slice(4)}\u200b `), ok);
  assert.equal(idError(wide), null);
});

test('格式不對的都有錯誤，而且不照抄輸入', () => {
  for (const s of ['', '   ', null, undefined, 12345, {}, 'A12345678', 'A1234567890', 'A323456789', 'AB23456789', '1123456789', 'ZZTOP']) {
    const e = idError(s);
    assert.equal(typeof e, 'string', String(s));
    if (typeof s === 'string' && s.trim()) assert.ok(!e.includes(s));
  }
  assert.ok(!idError('A987654321').includes('987654321'));
});

test('last4：只給末四碼；號碼不完整時不回傳，避免露出整串', () => {
  const ok = fake('B', '20000001');
  assert.equal(last4(ok.toLowerCase()), ok.slice(-4));
  for (const s of ['1234', '12', '', null]) assert.equal(last4(s), '');
});

test('同意內容標明是草稿，有版本號', () => {
  assert.ok(Number.isInteger(CONSENT.version) && CONSENT.version > 0);
  for (const k of ['purpose', 'insure']) assert.match(CONSENT[k], /草稿/);
  assert.ok(Object.isFrozen(CONSENT));
});
