import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMemberText, planImport, writeEach, decodeMemberFile, batchSummary } from '../js/lib/memberImport.js';

const emails = (r) => r.entries.map((e) => e.email);

test('逗號、分號、空白、換行分隔都抓得到', () => {
  const r = parseMemberText('a@example.com, b@example.com;c@example.com d@example.com\ne@example.com\r\nf@example.com');
  assert.deepEqual(emails(r), ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com']);
  assert.deepEqual(r.invalid, []);
  assert.equal(r.duplicates, 0);
});

test('一律轉小寫，大小寫不同視為重複並合併', () => {
  const r = parseMemberText('Wang.Ming@Example.COM\nwang.ming@example.com\nWANG.MING@EXAMPLE.COM');
  assert.deepEqual(emails(r), ['wang.ming@example.com']);
  assert.equal(r.duplicates, 2);
});

test('全形符號與全形英數轉半形', () => {
  const r = parseMemberText('ａｂｃ＠ｅｘａｍｐｌｅ．ｃｏｍ，def@example.com；ghi＠example.com　jkl@example.com、mno@example.com');
  assert.deepEqual(emails(r), ['abc@example.com', 'def@example.com', 'ghi@example.com', 'jkl@example.com', 'mno@example.com']);
  assert.deepEqual(r.invalid, []);
});

test('無效格式列在 invalid，不影響其他筆', () => {
  const r = parseMemberText('ok@example.com\nno-domain@\n@example.com\nfoo@bar\na@@example.com\nx@example..com\ny@example,com\nz@example.c');
  assert.deepEqual(emails(r), ['ok@example.com']);
  assert.deepEqual(r.invalid, ['no-domain@', '@example.com', 'foo@bar', 'a@@example.com', 'x@example..com', 'y@example', 'z@example.c']);
});

test('有字但沒有 email 的行（標題列、備註、漏打 @）列在 noEmail；空行與純符號行不算', () => {
  const r = parseMemberText('姓名\tEmail\t電話\n\n   \n---\n備註：以下為第三小隊\n王小明 ming.example.com\nok@example.com');
  assert.deepEqual(r.entries, [{ email: 'ok@example.com', name: '' }]);
  assert.deepEqual(r.invalid, []);
  assert.deepEqual(r.noEmail, ['姓名 Email 電話', '備註:以下為第三小隊', '王小明 ming.example.com']);
});

test('格式不對的行不會同時算進 noEmail', () => {
  const r = parseMemberText('王小明 foo@bar');
  assert.deepEqual(r.invalid, ['foo@bar']);
  assert.deepEqual(r.noEmail, []);
});

test('CSV：引號包住的欄位、名字在前或在後、舊式 Mac 換行', () => {
  const r = parseMemberText('"王小明","wang@example.com"\r"lin@example.com","林美華","第二小隊"\rchen@example.com,陳大文');
  assert.deepEqual(r.entries, [
    { email: 'wang@example.com', name: '王小明' },
    { email: 'lin@example.com', name: '林美華' },
    { email: 'chen@example.com', name: '陳大文' },
  ]);
});

test('前後空白、不換行空白與 BOM 都去掉', () => {
  const r = parseMemberText('\uFEFF  Wang@Example.com \u00a0\n\tlin@example.com  ');
  assert.deepEqual(emails(r), ['wang@example.com', 'lin@example.com']);
  assert.deepEqual(r.invalid, []);
  assert.deepEqual(r.noEmail, []);
});

test('decodeMemberFile：UTF-8（含 BOM）、UTF-16LE、Big5 都讀得出名字', () => {
  const utf8 = new TextEncoder().encode('王小明,wang@example.com');
  assert.equal(decodeMemberFile(utf8), '王小明,wang@example.com');
  const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
  assert.deepEqual(parseMemberText(decodeMemberFile(withBom)).entries, [{ email: 'wang@example.com', name: '王小明' }]);
  const u16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...'林,l@example.com'].map((c) => c.charCodeAt(0))).buffer)]);
  assert.deepEqual(parseMemberText(decodeMemberFile(u16)).entries, [{ email: 'l@example.com', name: '林' }]);
  // 「王」的 Big5 是 A4 FD，不是合法的 UTF-8
  const big5 = new Uint8Array([0xa4, 0xfd, 0x2c, ...new TextEncoder().encode('w@example.com')]);
  assert.deepEqual(parseMemberText(decodeMemberFile(big5.buffer)).entries, [{ email: 'w@example.com', name: '王' }]);
});

test('Excel 複製（Tab 分隔）：同一行的姓名帶入，電話不算名字', () => {
  const r = parseMemberText('王小明\twang@example.com\t0912345678\n0987654321\tlin@example.com\t林美華');
  assert.deepEqual(r.entries, [
    { email: 'wang@example.com', name: '王小明' },
    { email: 'lin@example.com', name: '林美華' },
  ]);
});

test('「名字 <email>」與緊貼中文的 email', () => {
  const r = parseMemberText('"John Smith" <John@Example.com>\n陳大文chen@example.com\n信箱：lee@example.com。');
  assert.deepEqual(r.entries, [
    { email: 'john@example.com', name: 'John Smith' },
    { email: 'chen@example.com', name: '陳大文' },
    { email: 'lee@example.com', name: '' },
  ]);
});

test('同一行多個 email 不猜名字；結尾句點不算進 email', () => {
  const r = parseMemberText('小隊長 a@example.com b@example.com.');
  assert.deepEqual(r.entries, [
    { email: 'a@example.com', name: '' },
    { email: 'b@example.com', name: '' },
  ]);
});

test('重複時保留先出現的，名字缺的由後面補上', () => {
  const r = parseMemberText('a@example.com\n王小明 a@example.com\n別名 A@example.com');
  assert.deepEqual(r.entries, [{ email: 'a@example.com', name: '王小明' }]);
  assert.equal(r.duplicates, 2);
});

test('太長的文字不當名字', () => {
  const r = parseMemberText(`${'很'.repeat(31)} a@example.com`);
  assert.deepEqual(r.entries, [{ email: 'a@example.com', name: '' }]);
});

test('空字串、null 不會壞', () => {
  assert.deepEqual(parseMemberText(''), { entries: [], invalid: [], noEmail: [], duplicates: 0 });
  assert.deepEqual(parseMemberText(null), { entries: [], invalid: [], noEmail: [], duplicates: 0 });
});

test('planImport：已在名單內的略過（含管理員），比對不分大小寫', () => {
  const { entries } = parseMemberText('new@example.com\nadmin@example.com\nold@example.com');
  const plan = planImport(entries, ['Admin@Example.com', 'old@example.com', 'other@example.com']);
  assert.deepEqual(plan.add.map((e) => e.email), ['new@example.com']);
  assert.deepEqual(plan.existing.map((e) => e.email), ['admin@example.com', 'old@example.com']);
});

test('writeEach：部分失敗時其他筆照常寫入，回報成功與失敗', async () => {
  const entries = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => ({ email: `${x}@example.com`, name: '' }));
  const written = [];
  const progress = [];
  const r = await writeEach(
    entries,
    async (e) => {
      if (e.email.startsWith('c')) throw Object.assign(new Error('x'), { code: 'permission-denied' });
      if (e.email.startsWith('f')) throw new Error('壞了');
      written.push(e.email);
    },
    { concurrency: 3, onProgress: (done, total) => progress.push(`${done}/${total}`) }
  );
  assert.equal(r.ok.length, 5);
  assert.deepEqual(written.sort(), ['a@example.com', 'b@example.com', 'd@example.com', 'e@example.com', 'g@example.com']);
  assert.deepEqual(
    r.failed.map((f) => [f.email, f.error]).sort(),
    [['c@example.com', 'permission-denied'], ['f@example.com', '壞了']]
  );
  assert.equal(progress.at(-1), '7/7');
});

test('writeEach：寫入一直沒回應（離線排隊）算逾時失敗', async () => {
  const r = await writeEach([{ email: 'a@example.com', name: '' }], () => new Promise(() => {}), { timeoutMs: 20 });
  assert.deepEqual(r.ok, []);
  assert.equal(r.failed[0].error, '連線逾時');
});

test('writeEach：空清單', async () => {
  assert.deepEqual(await writeEach([], async () => {}), { ok: [], failed: [] });
});

test('被截斷或多打字的 email 不會被截短成另一個信箱，而是列為格式不對', () => {
  const r = parseMemberText('wang@example.com.t\nuser@mail.example.c\na@example.co.u\nb@example.com_x\nok@example.com.\nfine@example.com.tw');
  assert.deepEqual(emails(r), ['ok@example.com', 'fine@example.com.tw']);
  assert.deepEqual(r.invalid, ['wang@example.com.t', 'user@mail.example.c', 'a@example.co.u', 'b@example.com_x']);
});

test('writeEach：有一筆逾時後，還沒開始的不再送出，直接記為沒有送出', async () => {
  const entries = Array.from({ length: 12 }, (_, i) => ({ email: `u${i}@example.com`, name: '' }));
  const started = [];
  const r = await writeEach(
    entries,
    (e) => {
      started.push(e.email);
      return started.length <= 2 ? Promise.resolve() : new Promise(() => {});
    },
    { concurrency: 3, timeoutMs: 20 }
  );
  assert.equal(r.ok.length, 2);
  assert.equal(r.failed.length, 10);
  assert.ok(started.length <= 5, `送出了 ${started.length} 筆`);
  assert.equal(r.failed.filter((f) => f.error === '連線逾時').length, started.length - 2);
  assert.equal(r.failed.filter((f) => f.error === '連線中斷，沒有送出').length, 12 - started.length);
});

test('writeEach：中途離線就停止送出', async () => {
  const entries = Array.from({ length: 6 }, (_, i) => ({ email: `u${i}@example.com`, name: '' }));
  let sent = 0;
  const r = await writeEach(entries, async () => { sent++; }, { concurrency: 1, isOnline: () => sent < 2 });
  assert.equal(r.ok.length, 2);
  assert.deepEqual(r.failed.map((f) => f.error), Array(4).fill('連線中斷，沒有送出'));
});

test("local part 有 ' & / 等字元時不會切出另一個信箱，整個列為格式不對", () => {
  const r = parseMemberText("o'brien@example.com\na&b@example.com\nx/y@example.com\na!b#c=d@example.com\nok@example.com");
  assert.deepEqual(emails(r), ['ok@example.com']);
  assert.deepEqual(r.invalid, ["o'brien@example.com", 'a&b@example.com', 'x/y@example.com', 'a!b#c=d@example.com']);
});

test('單引號或括號包住的 email、mailto: 照常抓得到', () => {
  const r = parseMemberText("'q1@example.com'\n王小明 (q2@example.com)\n<mailto:q3@example.com>\nmailto:q4@example.com");
  assert.deepEqual(r.entries, [
    { email: 'q1@example.com', name: '' },
    { email: 'q2@example.com', name: '王小明' },
    { email: 'q3@example.com', name: '' },
    { email: 'q4@example.com', name: '' },
  ]);
  assert.deepEqual(r.invalid, []);
});

test('名字：引號裡的逗號不切開；欄位標題與角色不當名字', () => {
  const r = parseMemberText('"Wang, Xiao Ming",w@example.com\nm@example.com,隊員,王小明\n姓名：陳大文 Email：c@example.com\nMember\tn@example.com\ns@example.com,staff');
  assert.deepEqual(r.entries, [
    { email: 'w@example.com', name: 'Wang, Xiao Ming' },
    { email: 'm@example.com', name: '王小明' },
    { email: 'c@example.com', name: '陳大文' },
    { email: 'n@example.com', name: '' },
    { email: 's@example.com', name: '' },
  ]);
});

test('角色欄寫「學員」或 trainee 不會被當成名字', () => {
  const r = parseMemberText('s@example.com,學員,林小美\nTrainee\tt@example.com');
  assert.deepEqual(r.entries, [{ email: 's@example.com', name: '林小美' }, { email: 't@example.com', name: '' }]);
});

test('batchSummary：有人成功時照原本寫法', () => {
  const s = batchSummary({ ok: 3, skipped: 1, notSent: 2, bad: 1, name: '學員' });
  assert.equal(s.headline, '<b>成功加入 3 位學員</b>，1 位已在名單內而略過。');
  assert.equal(s.toast, '成功加入 3 位學員、2 位還沒送出、1 位沒有成功');
  assert.equal(batchSummary({ ok: 2, name: '隊員' }).toast, '成功加入 2 位隊員');
});

test('batchSummary：沒有人成功時不寫「成功加入 0 位」，略過人數照樣看得到', () => {
  const all = batchSummary({ ok: 0, skipped: 2, notSent: 5, name: '學員' });
  assert.equal(all.headline, '<b>還沒有人加入成功</b>，2 位已在名單內而略過。');
  assert.equal(all.toast, '還沒有人加入成功：5 位還沒送出');
  const fail = batchSummary({ ok: 0, bad: 3, name: '隊員' });
  assert.ok(!fail.headline.includes('成功加入') && !fail.toast.includes('0 位'));
  assert.equal(fail.toast, '還沒有人加入成功：3 位沒有成功');
});
