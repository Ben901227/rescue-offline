// 保險資料與身分證字號檢查。號碼都由公開的檢查碼公式算出來，不是任何人的資料
import test from 'node:test';
import assert from 'node:assert/strict';
import { CONSENT, normId, idError, last4, insuranceErrors, missingFields } from '../js/lib/insurance.js';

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
  for (const s of ['', '   ', null, undefined, 12345, {}, 'A12345678', 'A1234567890', 'A323456789', 'AB' + '23456789', '1123456789', 'ZZTOP']) {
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

const ME = fake('A', '10000000');
const HEIR = fake('B', '20000001');
const insurance = { idNo: ME, birthday: '1990-02-28', beneficiary: '陳虛構', beneficiaryId: HEIR };

test('insuranceErrors：四項都對就沒有錯誤，錯哪一項只標哪一項', () => {
  assert.deepEqual(insuranceErrors(insurance), {});
  assert.deepEqual(Object.keys(insuranceErrors({})).sort(), ['beneficiary', 'beneficiaryId', 'birthday', 'idNo']);
  assert.deepEqual(Object.keys(insuranceErrors(undefined)).length, 4);
  const cases = [
    ['idNo', { idNo: 'A100000000' }], ['beneficiaryId', { beneficiaryId: 'B200000000' }],
    ['beneficiary', { beneficiary: ' 　' }], ['beneficiary', { beneficiary: '長'.repeat(61) }],
    ['birthday', { birthday: '1990-02-30' }], ['birthday', { birthday: '1990/02/28' }], ['birthday', { birthday: '0079-01-01' }],
  ];
  for (const [field, x] of cases) assert.deepEqual(Object.keys(insuranceErrors({ ...insurance, ...x })), [field], JSON.stringify(x));
  assert.deepEqual(insuranceErrors({ ...insurance, birthday: '2030-01-01' }, '2030-01-01'), {});
  assert.deepEqual(Object.keys(insuranceErrors({ ...insurance, birthday: '2030-01-02' }, '2030-01-01')), ['birthday']);
});

test('insuranceErrors：受益人不能是本人，全形小寫也認得出來', () => {
  const wide = [...ME.toLowerCase()].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join('');
  for (const beneficiaryId of [ME, wide]) assert.deepEqual(Object.keys(insuranceErrors({ ...insurance, beneficiaryId })), ['beneficiaryId']);
});

test('insuranceErrors：錯誤訊息沒有填寫的內容', () => {
  const s = JSON.stringify([
    insuranceErrors({ idNo: ME, birthday: '1990-02-30', beneficiary: '陳虛構'.repeat(30), beneficiaryId: ME }),
    insuranceErrors({ idNo: 'A100000000', birthday: '1990-02-28', beneficiary: '陳虛構', beneficiaryId: 'B200000000' }),
  ]);
  assert.doesNotMatch(s, /陳虛構|1990|[AB]\d{4}/);
});

const full = { name: '王小明', phone: '0900000000', emergency: { name: '王小華', phone: '0900000001', relation: '' }, insurance };

test('missingFields：八個欄位都有是空陣列；各缺一個時只回傳那一個', () => {
  assert.deepEqual(missingFields(full), []);
  const without = {
    name: { name: ' ' }, phone: { phone: null },
    emergencyName: { emergency: { ...full.emergency, name: '' } }, emergencyPhone: { emergency: { ...full.emergency, phone: undefined } },
    idNo: { insurance: { ...insurance, idNo: '' } }, birthday: { insurance: { ...insurance, birthday: null } },
    beneficiary: { insurance: { ...insurance, beneficiary: '' } }, beneficiaryId: { insurance: { ...insurance, beneficiaryId: undefined } },
  };
  for (const [field, x] of Object.entries(without)) assert.deepEqual(missingFields({ ...full, ...x }), [field]);
  assert.deepEqual(missingFields({}), Object.keys(without).sort((a, b) => missingFields({}).indexOf(a) - missingFields({}).indexOf(b)));
  assert.equal(missingFields({ name: null, phone: null, emergency: null, insurance: null }).length, 8);
});

test('missingFields：本人只讀得到末四碼，也算有填；號碼不正確算沒填', () => {
  const mine = { last4: ME.slice(-4), birthday: '1990-02-28', beneficiary: '陳虛構', beneficiaryLast4: HEIR.slice(-4) };
  assert.deepEqual(missingFields({ ...full, insurance: mine }), []);
  assert.deepEqual(missingFields({ ...full, insurance: { ...mine, last4: '', beneficiaryLast4: '' } }), ['idNo', 'beneficiaryId']);
  assert.deepEqual(missingFields({ ...full, insurance: { ...insurance, idNo: 'A100000000' } }), ['idNo']);
});

test('同意內容有版本號與兩段全文，不能被改動', () => {
  assert.equal(CONSENT.version, 2);
  assert.match(CONSENT.purpose, /^【個人資料怎麼使用】\n東搜.*登山險/);
  assert.match(CONSENT.insure, /^【我同意】\n1\. /);
  assert.equal(CONSENT.insure.split('\n').length, 5);
  assert.doesNotMatch(CONSENT.purpose + CONSENT.insure, /草稿/);
  assert.deepEqual(Object.keys(CONSENT).sort(), ['insure', 'purpose', 'version']);
  assert.ok(Object.isFrozen(CONSENT));
});
