// 綁定申請的欄位檢查、狀態說明、管理頁的分組與比對。人物都是虛構的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formErrors, requestView, compareFields, bindRows, approveBlocked, backendNote, needsHelp } from '../js/lib/bindView.js';

const ok = { name: '王小明', cohort: '6', phone: '0912-345-678', birthday: '1990-01-02' };
const TODAY = '2026-12-25';

test('formErrors：整理成規則收的格式', () => {
  assert.deepEqual(formErrors(ok, TODAY), { errors: {}, value: { name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02' } });
  assert.equal(formErrors({ ...ok, cohort: '9' }, TODAY).value.cohort, 9);
  assert.equal(formErrors({ ...ok, cohort: '0', phone: '+886 912 345 678' }, TODAY).value.cohort, 0);
});

test('formErrors：每個欄位各有說明', () => {
  assert.deepEqual(Object.keys(formErrors({}, TODAY).errors), ['name', 'cohort', 'phone', 'birthday']);
  const bad = { name: ['  ', '（備註）', '王'.repeat(61)], cohort: ['', '10', '21', '100', '-1', '1.5', 'x'], phone: ['0223456789', '091234567'], birthday: ['', '2026-12-26', '1990-02-30', '1890-01-01'] };
  for (const [k, list] of Object.entries(bad)) for (const v of list) assert.deepEqual(Object.keys(formErrors({ ...ok, [k]: v }, TODAY).errors), [k], `${k}=${v}`);
});

test('requestView：申請人只看得到五種結果，不說是哪一項不符', () => {
  assert.equal(requestView(null).form, true);
  assert.equal(requestView({ status: 'pending' }).form, false);
  assert.match(requestView({ status: 'pending' }).title, /核對中/);
  const miss = requestView({ status: 'mismatch', attempts: 2 });
  assert.equal(miss.form, true);
  assert.match(miss.title, /資料不符/);
  assert.match(miss.text, /還可以再試 3 次/);
  assert.match(requestView({ status: 'manual', attempts: 5 }).title, /轉給管理員/);
  assert.match(requestView({ status: 'rejected' }).title, /沒有通過/);
  assert.match(requestView({ status: 'linked' }).title, /已綁定/);
  // 就算文件裡被多寫了原因，也不會顯示
  for (const reason of ['taken', 'notFound', 'incomplete']) assert.deepEqual(requestView({ status: 'mismatch', attempts: 1, reason }), requestView({ status: 'mismatch', attempts: 1 }));
});

test('compareFields：相同、不同、名冊沒有、已刪除、看不到', () => {
  const req = { name: '王小明', cohort: 6, phone: '0912345678', birthday: '1990-01-02' };
  const p = { name: '王小明（三期）', cohort: 5, phone: '+886912345678', birthday: '1990-01-02' };
  const r = (a, b) => Object.fromEntries(compareFields(a, b).map((x) => [x.key, x.result]));
  assert.deepEqual(r(req, p), { name: 'same', cohort: 'diff', phone: 'same', birthday: 'same' });
  assert.deepEqual(r(req, { ...p, cohort: null, phone: '', birthday: undefined }), { name: 'same', cohort: 'none', phone: 'none', birthday: 'hidden' });
  assert.equal(r(req, { ...p, birthday: null }).birthday, 'none');
  assert.deepEqual(r({ name: '王小明', cohort: 6 }, p), { name: 'same', cohort: 'diff', phone: 'gone', birthday: 'gone' });
});

const people = [{ id: 'p1', name: '王小明', cohort: 6 }, { id: 'p2', name: '林小華', cohort: 1 }];
test('bindRows：待處理、可能要幫忙、已綁定、沒通過', () => {
  const requests = [
    { email: 'b@example.com', status: 'manual', at: '2026-12-02' },
    { email: 'a@example.com', status: 'pending', at: '2026-12-01' },
    { email: 'c@example.com', status: 'mismatch', at: '2026-12-01' },
    { email: 'd@example.com', status: 'mismatch', at: '2026-12-01' },
    { email: 'e@example.com', status: 'rejected', at: '2026-12-01' },
    { email: 'm@example.com', status: 'linked', at: '2026-12-01' },
  ];
  const members = [{ email: 'm@example.com', role: 'staff', personId: 'p1' }, { email: 'z@example.com', role: 'member' }];
  const privs = [{ id: 'p1', email: 'M@example.com' }, { id: 'p2', email: 'gone@example.com' }];
  const reasons = { 'c@example.com': 'taken', 'd@example.com': 'wrong' };
  const r = bindRows({ requests, members, people, privs, reasons });
  assert.deepEqual(r.todo.map((x) => x.email), ['a@example.com', 'b@example.com']); // 先申請的在前
  assert.deepEqual(r.help.map((x) => x.email), ['c@example.com']);
  assert.deepEqual(r.rejected.map((x) => x.email), ['e@example.com']);
  // 已移出名單、但人員檔還記著的 Gmail 也要列出，不然沒辦法解除
  assert.deepEqual(r.linked.map((x) => [x.email, x.personId, x.name, x.inList]), [['gone@example.com', 'p2', '林小華', false], ['m@example.com', 'p1', '王小明', true]]);
});

test('needsHelp：自己重填也沒用的原因才提早列出', () => {
  for (const x of ['taken', 'incomplete', 'many', 'guessed', 'accountLinked', 'removed']) assert.equal(needsHelp(x), true, x);
  for (const x of ['wrong', 'notFound', undefined]) assert.equal(needsHelp(x), false, String(x));
});

test('approveBlocked：不能核准的情況', () => {
  const base = { email: 'a@example.com', owner: false, role: null, accountPid: null, personId: 'p1', holders: [], boundPids: [] };
  assert.equal(approveBlocked(base), '');
  assert.equal(approveBlocked({ ...base, role: 'staff', accountPid: 'p1', holders: ['A@example.com'], boundPids: ['p1'] }), '');
  assert.match(approveBlocked({ ...base, personId: '' }), /選/);
  assert.match(approveBlocked({ ...base, owner: true }), /第一位管理員/);
  assert.match(approveBlocked({ ...base, role: 'trainee' }), /學員/);
  assert.match(approveBlocked({ ...base, holders: ['b@example.com'] }), /b@example.com/);
  assert.match(approveBlocked({ ...base, accountPid: 'p2' }), /別人/);
  assert.match(approveBlocked({ ...base, boundPids: ['p2'] }), /別人/);
});

test('backendNote：沒設定、30 分鐘沒執行、有沒處理完的', () => {
  const now = Date.parse('2026-12-25T10:00:00Z');
  const at = (min) => new Date(now - min * 60000).toISOString();
  assert.match(backendNote(null, now).text, /手動核准.*結算/);
  assert.match(backendNote({ lastRunAt: null }, now).text, /手動核准.*結算/);
  assert.equal(backendNote({ lastRunAt: at(30), failed: 0 }, now), null);
  assert.match(backendNote({ lastRunAt: at(31), failed: 0 }, now).text, /沒有在執行.*手動核准.*結算/);
  assert.match(backendNote({ lastRunAt: at(1), failed: 2 }, now).text, /2 筆/);
});
