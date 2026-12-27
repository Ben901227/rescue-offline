// 家屬表單：題目整理、代號、和案件比對與套用。人物與案件全部虛構
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FAMILY_FIELDS, FAMILY_CODE_TITLE, FAMILY_CODE_CHARS, familyText, familyAnswers, isFamilyCode, isFamilyTemplate, familyLink } from '../js/lib/familyForm.js';
import { familyRows, applyFamily, adoptedKeys } from '../js/lib/familyReview.js';
import { planSave } from '../js/lib/caseDiff.js';
import { validateCase } from '../js/lib/caseSchema.js';

const T = Object.fromEntries(FAMILY_FIELDS.map((f) => [f.key, f.title]));
const CODE = 'abcdefghijkmnpqrstuvwxyz';
const TEMPLATE = 'https://docs.google.com/forms/d/e/1FAIpQLS_demo-1/viewform?usp=pp_url&entry.123456=CASECODE';
const theCase = (x = {}) => ({ id: 'c1', meta: { name: '示範山' }, subject: { name: '示範甲', age: 60, notes: [{ source: '隊友', text: '走得慢' }] }, reporter: { name: '示範乙', relation: '友', phone: '0900000001', line: 'demo-line' }, clothing: [{ part: '上身', item: '外套', desc: '紅色' }], ...x });

test('答案照題目對到欄位；全形、空白不影響題目比對', () => {
  const { code, answers } = familyAnswers([
    ['案件代號(請不要修改) ', [` ${CODE.toUpperCase()}\n`]],
    [T.name, [' 示範甲 ']], [T.age, ['６２']], [T.gender, ['男']], [T.missingDate, ['2026-10-12']],
    [T.clothing, ['紅色外套\n黑色長褲']], [T.medical, ['']],
  ]);
  assert.equal(code, CODE);
  assert.deepEqual(answers, { name: '示範甲', age: 62, gender: '男', missingDate: '2026-10-12', clothing: '紅色外套\n黑色長褲' });
});

test('格式不對或對不到題目的，併進「其他」，不丟掉', () => {
  const { answers } = familyAnswers([[T.age, ['約七十']], [T.missingDate, ['2026-02-30']], [T.gender, ['不詳']], ['自己加的題目', ['內容']], [T.other, ['怕冷']]]);
  assert.deepEqual(answers, { other: '怕冷\n失聯者年齡：約七十\n哪一天失去聯絡：2026-02-30\n失聯者性別：不詳\n自己加的題目：內容' });
  assert.deepEqual(familyAnswers([[T.age, ['121']]]).answers, { other: '失聯者年齡：121' });
});

test('每一欄都有上限，控制字元與改變方向的字元去掉，不會切壞字', () => {
  for (const f of FAMILY_FIELDS.filter((x) => ['line', 'text', 'list'].includes(x.type))) {
    const v = familyAnswers([[f.title, ['𠮷'.repeat(9000)]]]).answers[f.key];
    assert.equal(Array.from(v).length, f.max, f.key);
    assert.ok(v.isWellFormed());
  }
  assert.equal(familyText('a\u0000\u202eb\u200bc\t d', 50, false), 'abc d');
  assert.equal(familyText('a\r\n\r\n\r\n\r\nb', 50), 'a\n\nb');
  assert.equal(familyText('<img src=x onerror=alert(1)>', 100), '<img src=x onerror=alert(1)>'); // 不改字，由畫面跳脫
});

test('代號 24 碼、32 種字；連結只收 Google 表單的預填網址', () => {
  assert.equal(new Set(FAMILY_CODE_CHARS).size, 32);
  assert.ok([...FAMILY_CODE_CHARS].every((c) => isFamilyCode(c.repeat(24))));
  for (const bad of ['', 'c1', CODE.slice(1), `${CODE}a`, 'l'.repeat(24), '1'.repeat(24), null, `${CODE.slice(1)}/`]) assert.equal(isFamilyCode(bad), false);
  assert.equal(familyLink(TEMPLATE, CODE), TEMPLATE.replace('CASECODE', CODE));
  assert.equal(familyLink(TEMPLATE, 'c1'), null);
  assert.ok(isFamilyTemplate(TEMPLATE.replace('/d/e/', '/u/0/d/e/')));
  for (const bad of ['', undefined, 'javascript:alert(1)', TEMPLATE.replace('docs.google.com', 'example.com'), TEMPLATE.replace('CASECODE', 'x'), `${TEMPLATE}&entry.2=x`]) assert.equal(isFamilyTemplate(bad), false);
});

test('並排：相同、不同、案件沒填、清單接在後面；家屬沒填的不列', () => {
  const rows = familyRows({ fillerName: '示範丙', fillerPhone: '0900000002', name: '示範甲', age: 62, hair: '短髮', clothing: '黑色長褲\n上身　外套　紅色' }, theCase());
  assert.deepEqual(rows.map((r) => [r.key, r.same, r.append, r.current]), [
    ['reporter', false, false, '示範乙（友）\n0900000001'],
    ['name', true, false, '示範甲'],
    ['age', false, false, '60'],
    ['hair', false, false, ''],
    ['clothing', false, true, '上身　外套　紅色'],
  ]);
  assert.deepEqual(familyRows(undefined, theCase()), []);
});

test('只改勾選的欄位；通報人三項一起換；清單加在後面、不重複', () => {
  const c = theCase();
  const a = { fillerName: '示範丙', fillerRelation: '兄', fillerPhone: '0900000002', age: 62, hair: '短髮', clothing: '黑色長褲', itinerary: '第一天到營地\n第二天下山', gear: '頭燈', social: 'https://example.com/demo', other: '怕冷' };
  const one = applyFamily(c, a, ['age']);
  assert.deepEqual(one, { ...c, subject: { ...c.subject, age: 62 } });
  assert.equal(c.subject.age, 60); // 原本的不動
  const keys = familyRows(a, c).map((r) => r.key);
  const all = applyFamily(c, a, keys);
  assert.deepEqual(all.reporter, { name: '示範丙', relation: '兄', phone: '0900000002', line: '' });
  assert.deepEqual(all.clothing, [...c.clothing, { part: '', item: '黑色長褲', desc: '' }]);
  assert.deepEqual(all.itinerary.map((x) => x.plan), ['第一天到營地', '第二天下山']);
  assert.deepEqual(all.subject.notes, [...c.subject.notes, { source: '示範丙（兄）', text: '怕冷' }]);
  assert.deepEqual(all.subject.social, [{ type: '家屬提供', value: 'https://example.com/demo' }]);
  assert.deepEqual(validateCase(all), []);
  assert.deepEqual(applyFamily(all, a, keys), all); // 再套一次不會重複
  assert.deepEqual(adoptedKeys(all, a, keys), keys);
  assert.deepEqual(adoptedKeys(one, a, ['age', 'hair']), ['age']);
});

test('「其他」寫滿時，併進來的內容仍然留著；同一份裡重複的行只加一次', () => {
  const { answers } = familyAnswers([[T.other, ['長'.repeat(4000)]], [T.age, ['約六十']]]);
  assert.equal(Array.from(answers.other).length, 4000);
  assert.ok(answers.other.endsWith('失聯者年齡：約六十'));
  assert.deepEqual(applyFamily(theCase(), { gear: '頭燈\n頭燈\n雨衣' }, ['gear']).gear.map((x) => x.item), ['頭燈', '雨衣']);
});

test('通報人當成一組：隊友只改了電話，保留對方的時候整組都不換', () => {
  const base = theCase();
  const next = applyFamily(base, { fillerName: '示範丙', fillerRelation: '兄', fillerPhone: '0900000002', age: 62 }, ['reporter', 'age']);
  const current = { ...base, reporter: { ...base.reporter, phone: '0900000005' } };
  const paths = (x) => planSave({ base, next, current, ...x }).conflicts.map((c) => c.path.join('.')).sort();
  assert.deepEqual(paths({ together: ['reporter'] }), ['reporter.line', 'reporter.name', 'reporter.phone', 'reporter.relation']);
  assert.deepEqual(paths(), ['reporter.phone']); // 一般編輯照舊
});

test('README 的建立步驟列出每一題，文字和程式相同', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const t of [FAMILY_CODE_TITLE, ...FAMILY_FIELDS.map((f) => f.title)]) assert.ok(readme.includes(`| ${t} |`), t);
});
