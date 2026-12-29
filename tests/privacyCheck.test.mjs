import test from 'node:test';
import assert from 'node:assert/strict';
import { addedLines, checkPath, checkText, isTaiwanId, pushedRefs } from '../tools/privacy-check.mjs';

// 測試值用拼接的，否則這個檔案自己會被擋
const ID = 'A1' + '23456789';
const PHONE = '0987' + '123456';
const EMAIL = 'someone' + '@gmail.com';

test('身分證號：檢查碼正確才算', () => {
  assert.ok(isTaiwanId(ID));
  assert.ok(!isTaiwanId('A1' + '23456780'));
  assert.deepEqual(checkText(`編號 ${ID}。`), ['身分證或居留證號']);
  assert.deepEqual(checkText('A1' + '23456780'), []);
  assert.deepEqual(checkText('a1' + '23456789'), ['身分證或居留證號']);
  assert.deepEqual(checkText('A100000001 b200000004'), []); // 測試用的虛構證號
  assert.deepEqual(checkText('AA' + '00000009'), ['身分證或居留證號']); // 舊式居留證
});

test('手機號碼：各種寫法都抓，虛構的放行', () => {
  for (const p of [PHONE, `電話${PHONE}`, '0987-' + '123-456', '0987 ' + '123 456', '+886 987' + '123456', '+886-987-' + '123-456',
    '0987.' + '123.456', '(0987)' + '123456', '09-87' + '123456', '0987-12' + '-34-56', '+8860987' + '123456', '+886 (0)987' + '123456', '０９８７' + '１２３４５６', '_0987' + '123456', '.0987' + '123456', '0987–' + '123–456']) {
    assert.deepEqual(checkText(p), ['手機號碼'], p);
  }
  assert.deepEqual(checkText('0912-345-678、0987-654-321、0900-000-000、0900-000-009'), []);
  assert.deepEqual(checkText('0900-00' + '0-010'), ['手機號碼']);
  assert.deepEqual(checkText('121.' + PHONE + ' 1' + PHONE + ' ' + PHONE + '12'), []);
});

test('email：example 和 noreply 放行', () => {
  assert.deepEqual(checkText(`<${EMAIL}>`), ['email']);
  assert.deepEqual(checkText('a@example.com user@mail.example 1+a@users.noreply.github.com noreply@anthropic.com'), []);
  assert.deepEqual(checkText('me@notexample' + '.com'), ['email']);
});

test('自訂字詞', () => {
  assert.deepEqual(checkText('失聯者王小明', ['王小明']), ['自訂禁止字詞']);
});

test('檔案類型與位置', () => {
  for (const p of ['a.gpx', 'x/B.KMZ', 'list.csv', 'photo.jpg', 'a.tar.gz', 'b.webm', 'c.svg', 'cases/案件備份_x.json', 'js/a.png', 'gas/a.json', 'private/a.json', 'docs/a.md']) assert.equal(checkPath(p).length, 1, p);
  for (const p of ['js/app.js', 'icons/icon-180.png', 'vendor/leaflet/images/layers.png', 'docs/backup.md', 'cases/template.json', 'gas/appsscript.json', 'README.md']) assert.deepEqual(checkPath(p), [], p);
});

test('diff：只取新增的行，內容像標頭也不會看錯', () => {
  const log = ['diff --git a/a.md b/a.md', '--- a/a.md', '+++ b/a.md', '@@ -3 +3,2 @@', '-old', '+++ b/fake', '+new', '@@ -9,0 +11 @@', '+last'].join('\n');
  assert.deepEqual(addedLines(log), [
    { path: 'a.md', line: 3, text: '++ b/fake' }, { path: 'a.md', line: 4, text: 'new' }, { path: 'a.md', line: 11, text: 'last' },
  ]);
});

test('二進位內容不放行', () => {
  assert.deepEqual(checkText('a\0b'), ['無法檢查的二進位內容']);
});

test('推送的 ref：名稱含空白也取對欄位，刪除的略過', () => {
  const zero = '0'.repeat(40);
  assert.deepEqual(pushedRefs(`:/hello world abc refs/heads/main ${zero}\n(delete) ${zero} refs/heads/x abc\n`), [{ sha: 'abc', ref: 'refs/heads/main' }]);
});
