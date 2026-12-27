// 投保名單匯出：內容、檔名、誰不完整、上次匯出後有沒有變。人物是虛構的，身分證字號是用公開公式算的
import test from 'node:test';
import assert from 'node:assert/strict';
import { openZip } from '../js/lib/zip.js';
import { buildXlsx } from '../js/lib/xlsx.js';
import { exportSheet, exportName, exportDetail, exportRows, incomplete, leftOut, toCheck, changedSince } from '../js/lib/insuredExport.js';

const row = (x = {}) => ({
  personId: 'p1', name: '王小明', kind: 'self', status: 'approved', groups: ['field'], dates: ['2030-01-01', '2030-01-02'], phone: '0900000000', emergency: { name: '虛構親友', phone: '0200000001' },
  idNo: 'A100000001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: 'B200000004', signedAt: '2029-12-01T00:00:00Z', image: null, archived: false, missing: [], served: [], waiting: [], ...x,
});

test('工作表：八個欄位加組別與日期；只有已核准的人；缺的留空白', () => {
  const s = exportSheet([row(), row({ personId: 'p2', name: '林小華', groups: ['field', 'drone'], idNo: 'A1', missing: ['idNo'] }), row({ status: 'pending' }), row({ status: 'removed' })]);
  assert.deepEqual(s.rows, [
    ['姓名', '身分證字號', '出生年月日', '聯絡電話', '緊急聯絡人姓名', '緊急聯絡人電話', '保險受益人姓名', '受益人身分證字號', '組別', '投保日期'],
    ['王小明', 'A100000001', '1990-01-01', '0900000000', '虛構親友', '0200000001', '虛構受益人', 'B200000004', '現場', '2030-01-01、2030-01-02'],
    ['林小華', '', '1990-01-01', '0900000000', '虛構親友', '0200000001', '虛構受益人', 'B200000004', '現場、空拍', '2030-01-01、2030-01-02'],
  ]);
});

test('Excel：每一格都是文字，沒有公式；開頭的 0 和 = + - @ 都照原樣', async () => {
  const odd = ['=1+1', '+886900000000', '-2', '@SUM(A1)'];
  const blob = buildXlsx([exportSheet([row({ name: odd[0], phone: odd[1], beneficiary: odd[2], emergency: { name: odd[3], phone: 912345678 } })])]);
  const sheet = (await openZip(blob)).find((e) => e.name.endsWith('sheet1.xml'));
  const xml = new TextDecoder().decode(await sheet.read());
  const cells = [...xml.matchAll(/<c ([^>]*)>/g)];
  assert.equal(cells.length, 20);
  assert.ok(cells.every(([, a]) => a.includes('t="inlineStr"')));
  assert.doesNotMatch(xml, /<f>|<v>/);
  for (const t of [...odd, '912345678']) assert.ok(xml.includes(`>${t}</t>`), t);
  const plain = buildXlsx([exportSheet([row()])]);
  const text = new TextDecoder().decode(await (await openZip(plain)).find((e) => e.name.endsWith('sheet1.xml')).read());
  assert.ok(text.includes('>0900000000</t>') && text.includes('>0200000001</t>'));
});

test('檔名有案名和第幾梯；不能用的符號拿掉；沒有案名也有檔名', () => {
  const name = (x) => exportName({ id: 'c1', title: '示範山', batch: '', ...x }, '2030-01-01');
  assert.equal(name({}), '投保名單_示範山_第一梯_20300101.xlsx');
  assert.equal(name({ id: 'c1.2' }), '投保名單_示範山_第二梯_20300101.xlsx');
  assert.equal(name({ id: 'c1.2', batch: '第 3 梯' }), '投保名單_示範山_第 3 梯_20300101.xlsx');
  assert.equal(name({ title: '../示範\\山:*?"<>|\n\u202e' }), '投保名單_.. 示範 山_第一梯_20300101.xlsx');
  assert.equal(name({ title: undefined }), '投保名單_召集_第一梯_20300101.xlsx');
});

test('不完整的、不在檔案裡的都列得出來', () => {
  const rows = [row(), row({ name: '甲', missing: ['idNo', 'phone'], signedAt: null }), row({ name: '乙', archived: true }), row({ name: '丙', status: 'pending', missing: ['idNo'] }), row({ name: '丁', status: 'removed' })];
  assert.deepEqual(incomplete(rows), [{ name: '甲', problems: ['缺身分證字號', '缺聯絡電話', '沒有簽名'] }, { name: '乙', problems: ['保險資料已封存'] }]);
  assert.deepEqual(leftOut(rows).map((x) => x.name), ['丙', '丁']);
  assert.equal(exportRows(rows).length + leftOut(rows).length, rows.length); // 沒有人默默不見
});

test('上次匯出後的變動：人數、換人、日期、組別；缺不缺資料因承辦人權限而異，不算；順序不同不算；紀錄裡沒有個資', () => {
  const two = [row(), row({ personId: 'p2', name: '林小華', missing: ['phone'] })];
  const last = exportDetail(two);
  assert.deepEqual(Object.keys(last), ['count', 'mark']);
  assert.match(last.mark, /^[0-9a-f]{8}$/);
  assert.equal(changedSince(last, [...two].reverse()), '');
  assert.equal(changedSince(last, [...two, row({ personId: 'p9', status: 'pending' })]), '');
  assert.match(changedSince(last, [...two, row({ personId: 'p3' })]), /3 人.*多 1 人/);
  assert.match(changedSince(last, [row()]), /1 人.*少 1 人/);
  assert.equal(changedSince(last, [row(), row({ personId: 'p2', missing: [] })]), '');
  for (const x of [{ personId: 'p3' }, { personId: 'p2', dates: ['2030-01-01'] }, { personId: 'p2', groups: ['drone'] }]) assert.match(changedSince(last, [row(), row(x)]), /人數一樣/);
});

test('要確認的日期與組別：還沒核准的加報、核准以外的出勤、實際組別不同；都一致就不列', () => {
  const rows = [
    row({ served: [['2030-01-01', 'field']] }),
    row({ name: '甲', waiting: ['2030-01-03'] }),
    row({ name: '乙', served: [['2030-01-02', 'drone'], ['2030-01-04', 'field']] }),
    row({ name: '丙', status: 'pending', waiting: ['2030-01-03'] }),
  ];
  assert.deepEqual(toCheck(rows), [
    { name: '甲', problems: ['1/3 還沒核准，沒有列入'] },
    { name: '乙', problems: ['出勤紀錄有 1/4 現場，不在核准的日期，沒有列入', '出勤紀錄是 1/2 空拍，和核准的組別不同'] },
  ]);
});
