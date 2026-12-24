// Gmail 綁定的比對。人物與號碼全部虛構
import test from 'node:test';
import assert from 'node:assert/strict';
import { normName, normPhone, decideBind, looksLike, MAX_ATTEMPTS } from '../js/lib/bindMatch.js';

const person = (x = {}) => ({ personId: 'p1', name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', email: null, ...x });
const input = (x = {}) => ({ name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02', ...x });
const account = (x = {}) => ({ email: 'a@example.com', role: null, personId: null, ...x });
const run = (x = {}) => decideBind({ input: input(), attempts: 0, account: account(), restricted: true, candidates: [person()], ...x });
const LINKED = { status: 'linked', personId: 'p1' };

test('normName：全形、空白、括號備註都去掉', () => {
  assert.equal(normName(' 王　小 明 '), '王小明');
  assert.equal(normName('王小明（三期幹部）'), '王小明');
  assert.equal(normName('王小明(三期(副))【備註】'), '王小明');
  assert.equal(normName('Ａｍｙ\u200b'), 'Amy');
  for (const v of ['', null, undefined, '（只有備註）']) assert.equal(normName(v), '');
});

test('normPhone：國碼、少了開頭的 0、分隔符號、全形', () => {
  for (const v of ['0912345678', '0912-345-678', '+886912345678', '+886 0912 345 678', '886912345678', '00886912345678', '912345678', 912345678, '０９１２３４５６７８']) {
    assert.equal(normPhone(v), '0912345678', String(v));
  }
  for (const v of ['', null, undefined, '無']) assert.equal(normPhone(v), '');
  assert.notEqual(normPhone('0912345678/0987654321'), '0912345678');
});

test('四項全對就綁定，寫法不同也可以', () => {
  assert.deepEqual(run(), LINKED);
  assert.deepEqual(run({ input: input({ name: '王 小明', phone: '+886912345678' }), candidates: [person({ name: '王小明（六期）', phone: '912345678' })] }), LINKED);
});

test('各錯一項都是資料不符，回傳內容完全一樣，看不出是哪一項', () => {
  for (const x of [{ name: '王大明' }, { cohort: 5 }, { phone: '0912345679' }, { birthday: '1990-01-03' }]) {
    assert.deepEqual(run({ input: input(x), attempts: 1 }), { status: 'mismatch', reason: 'wrong', attempts: 2 });
  }
});

test('缺欄位或格式不對的申請不會對到人', () => {
  for (const x of [{ name: '' }, { cohort: undefined }, { cohort: '6' }, { phone: '' }, { phone: '0912345' }, { birthday: '' }, { birthday: undefined }]) {
    assert.notEqual(run({ input: input(x) }).status, 'linked');
  }
  // 名冊和申請同樣空白，也不能當成相符
  assert.equal(run({ input: input({ phone: '' }), candidates: [person({ phone: '' })] }).status, 'mismatch');
  assert.equal(run({ input: {}, candidates: [{ personId: 'p1' }] }).status, 'mismatch');
});

test('被移出過名單的人：換 Gmail、四項全對也不自動綁定，申請人只看到資料不符', () => {
  assert.deepEqual(run({ candidates: [person({ hold: true })] }), { status: 'mismatch', reason: 'removed', attempts: 1 });
  assert.deepEqual(run({ candidates: [person({ hold: true })], attempts: 4 }), { status: 'manual', reason: 'removed', attempts: 5 });
});

test('第 5 次錯轉人工；已經錯滿 5 次的，全對也不自動綁定', () => {
  const wrong = input({ birthday: '1990-01-03' });
  assert.equal(MAX_ATTEMPTS, 5);
  assert.deepEqual(run({ input: wrong, attempts: 3 }), { status: 'mismatch', reason: 'wrong', attempts: 4 });
  assert.deepEqual(run({ input: wrong, attempts: 4 }), { status: 'manual', reason: 'wrong', attempts: 5 });
  assert.deepEqual(run({ attempts: 5 }), { status: 'manual', reason: 'attempts' });
});

test('名冊找不到、缺手機或生日、符合多人', () => {
  assert.deepEqual(run({ candidates: [] }), { status: 'mismatch', reason: 'notFound', attempts: 1 });
  // 只有手機一樣，不算找到這個人
  assert.deepEqual(run({ input: input({ name: '李大華', birthday: '1980-01-01' }) }), { status: 'mismatch', reason: 'notFound', attempts: 1 });
  assert.deepEqual(run({ candidates: [person({ phone: '' })] }), { status: 'mismatch', reason: 'incomplete', attempts: 1 });
  assert.deepEqual(run({ candidates: [person({ birthday: null })] }), { status: 'mismatch', reason: 'incomplete', attempts: 1 });
  assert.deepEqual(run({ candidates: [person({ cohort: null })] }), { status: 'mismatch', reason: 'incomplete', attempts: 1 });
  assert.deepEqual(run({ candidates: [person(), person({ personId: 'p2' })] }), { status: 'mismatch', reason: 'many', attempts: 1 });
});

test('同名的人只有一位四項全對，就綁那一位', () => {
  assert.deepEqual(run({ candidates: [person({ personId: 'p2', cohort: 3, phone: '0900000000', birthday: null }), person()] }), LINKED);
});

test('對方已綁其他 Gmail：填對填錯，申請人看到的都一樣', () => {
  const taken = [person({ email: 'b@example.com' })];
  assert.deepEqual(run({ candidates: taken }), { status: 'mismatch', reason: 'taken', attempts: 1 });
  assert.deepEqual(run({ candidates: taken, input: input({ cohort: 5 }) }), { status: 'mismatch', reason: 'wrong', attempts: 1 });
});

test('學員帳號、尚未切換且不在名單內直接轉人工（和填的內容無關）；帳號已綁別人不綁定', () => {
  assert.deepEqual(run({ account: account({ role: 'trainee' }) }), { status: 'manual', reason: 'trainee' });
  assert.deepEqual(run({ restricted: false }), { status: 'manual', reason: 'notOpen' });
  assert.deepEqual(run({ account: account({ role: 'member', personId: 'p9' }) }), { status: 'mismatch', reason: 'accountLinked', attempts: 1 });
});

test('已在名單內的帳號，切換前也能綁定；重做一次結果相同', () => {
  assert.deepEqual(run({ account: account({ role: 'staff' }), restricted: false }), LINKED);
  assert.deepEqual(run({ account: account({ role: 'member', personId: 'p1' }), candidates: [person({ email: 'A@example.com' })] }), LINKED);
});

test('名冊上是這個 Gmail，但帳號已經被移出名單：不能靠申請自己回來', () => {
  assert.deepEqual(run({ candidates: [person({ email: 'a@example.com' })] }), { status: 'mismatch', reason: 'removed', attempts: 1 });
});

test('同一個人被錯滿 5 次（不管用幾個帳號）：之後填對也不自動綁定', () => {
  const candidates = [person({ fails: 5 })];
  assert.deepEqual(run({ candidates }), { status: 'mismatch', reason: 'guessed', attempts: 1 });
  assert.deepEqual(run({ candidates, input: input({ cohort: 5 }) }), { status: 'mismatch', reason: 'guessed', attempts: 1 });
  assert.deepEqual(run({ candidates: [person({ fails: 4 })] }), LINKED);
});

test('looksLike：姓名相同，或另外三項都相同', () => {
  assert.equal(looksLike(input({ cohort: 5, phone: '0900000000' }), person()), true);
  assert.equal(looksLike(input({ name: '李大華' }), person()), true);
  assert.equal(looksLike(input({ name: '李大華', cohort: 5 }), person()), false);
});

test('沒綁定成功的申請，不管原因是什麼，狀態和次數都一樣；第 5 次一律轉人工', () => {
  const cases = [
    { input: input({ cohort: 5 }) }, { candidates: [] }, { candidates: [person({ phone: '' })] }, { candidates: [person(), person({ personId: 'p2' })] },
    { candidates: [person({ email: 'b@example.com' })] }, { candidates: [person({ email: 'a@example.com' })] }, { candidates: [person({ fails: 5 })] },
    { account: account({ role: 'member', personId: 'p9' }) },
  ];
  const seen = (r) => [r.status, r.attempts];
  for (const x of cases) {
    for (const n of [0, 1, 2, 3]) assert.deepEqual(seen(run({ ...x, attempts: n })), ['mismatch', n + 1]);
    assert.deepEqual(seen(run({ ...x, attempts: 4 })), ['manual', 5]);
  }
});
