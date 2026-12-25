// 人員 Excel：檔案本身的格式，以及「只靠這個檔就能把名冊、活動、積分還原」。人物都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle as wait } from './fixtures/cloudEnv.mjs';
import { remote, signInAs, calls } from './fixtures/fakeFirebase.mjs';
import { net, resetNet } from './fixtures/peopleFirebase.mjs';
import { resetDb } from './fixtures/memoryDb.mjs';
import { openZip } from '../js/lib/zip.js';
import { buildXlsx } from '../js/lib/xlsx.js';
import { CATEGORIES } from '../js/lib/roster.js';

const { OWNER_EMAIL } = await import('../js/config.js');
const cloud = await import('../js/cloud.js');
const people = await import('../js/people.js');
cloud.start({ current: null, reload: async () => {} });

// ---------- 讀回 Excel ----------
const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/_x005F_/g, '_');
async function parts(blob) {
  const out = {};
  for (const e of await openZip(blob)) out[e.name] = new TextDecoder().decode(await e.read());
  return out;
}
const colNo = (ref) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
// { 工作表名稱: [[格子…]…] }，數字是 number、文字是 string、空格是 ''
async function readXlsx(blob) {
  const files = await parts(blob);
  const names = [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]*)" sheetId="(\d+)"/g)];
  return Object.fromEntries(names.map(([, name, n]) => {
    const rows = [...files[`xl/worksheets/sheet${n}.xml`].matchAll(/<row [^>]*>(.*?)<\/row>/gs)].map(([, row]) => {
      const cells = [];
      for (const [, attrs, body] of row.matchAll(/<c ([^>]*)>(.*?)<\/c>/gs)) {
        const i = colNo(attrs.match(/r="([A-Z]+\d+)"/)[1]);
        cells[i] = attrs.includes('t="inlineStr"') ? unesc(body.match(/<t[^>]*>(.*?)<\/t>/s)[1]) : Number(body.match(/<v>(.*)<\/v>/)[1]);
      }
      return Array.from(cells, (c) => c ?? '');
    });
    return [unesc(name), rows];
  }));
}

test('buildXlsx：電話開頭的 0、特殊符號、換行都不變；= 開頭的是文字不是公式；數字是數字', async () => {
  const rows = [['電話', '說明', '分數'], ['0912345678', '山 <A> & "B"\n第二行', 12], ['=1+1', '  前後空白  ', 0], ['_x0041_', '', -1.5]];
  const blob = buildXlsx([{ name: '名冊', rows }, { name: '活動', rows: [['a']] }, { name: '積分', rows: [] }]);
  assert.equal(blob.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const book = await readXlsx(blob);
  assert.deepEqual(Object.keys(book), ['名冊', '活動', '積分']);
  assert.deepEqual(book.名冊, rows);
  const files = await parts(blob);
  assert.ok(!Object.values(files).some((x) => x.includes('<f>')), '不能有公式');
  for (const need of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels']) assert.ok(files[need], need);
});

test('buildXlsx：XML 不允許的控制字元會拿掉，超過 26 欄的欄名正確', async () => {
  const wide = Array.from({ length: 28 }, (_, i) => `c${i}`);
  const book = await readXlsx(buildXlsx([{ name: 'A', rows: [['王\u0000小\u000b明\uffff'], wide] }]));
  assert.equal(book.A[0][0], '王小明');
  assert.deepEqual(book.A[1], wide);
});

// ---------- 匯出再還原 ----------
const AT = '2026-10-11T01:30:00.123Z';
const P = (name, cohort, note, points, periodPoints) => ({ name, cohort, note, points, periodPoints, updatedAt: AT });
const V = (email, phone, start, expiry, x = {}) => ({ email, phone, emergency: { name: '', phone: '', relation: '' }, base: { start, expiry, reason: '' }, start, expiry, ...x });
const A = (name, date, category, days) => ({ name, date, category, days, by: 'staff@example.com', at: AT });
const SRC = {
  people: {
    p1: P('王小明', 3, '三期幹部', 13, 1),
    p2: P('林小華', 0, '', 4, 4),
    p3: P('陳阿山', null, '=備註 & <測試>\n第二行', 0, 0),
    p4: P('李大同', 9, '', 2, 2),
    p5: P('張美玲', 9, '', 3, 3),
  },
  peoplePrivate: {
    p1: V('ming@example.com', '0912345678', '2026-01-01', '2029-01-01', { validFrom: '2023-01-01', base: { start: '2023-01-01', expiry: '2026-01-01', reason: '匯入' }, extendedAt: AT, emergency: { name: '王太太', phone: '0223456789', relation: '配偶' } }),
    p2: V('', '', '2025-03-01', '2028-03-01'),
    p3: V('shan@example.com', '+886912000111', '2024-05-01', '2027-05-01'),
    p4: V('', '0900000000', '2025-01-01', '2028-01-01'),
    p5: V('ling@example.com', '', '2025-01-01', '2028-01-01'),
  },
  activities: { a1: A('秋季複訓', '2025-10-10', 'retrain', 1), a2: A('示範山協勤', '2025-11-01', 'mission', 2), a3: A('第九期 <新訓>', '2025-12-01', 'coach', 3), a4: A('協助活動', '2026-02-01', 'support', 1) },
  points: {},
};
for (const [aid, pid, points] of [['a1', 'p1', 1], ['a1', 'p2', 1], ['a1', 'p5', 1], ['a2', 'p1', 2], ['a2', 'p4', 2], ['a2', 'p5', 2], ['a3', 'p1', 9], ['a4', 'p1', 1], ['a4', 'p2', 1]])
  SRC.points[`${aid}_${pid}`] = { personId: pid, activityId: aid, ...SRC.activities[aid], points, changedAt: AT };
Object.assign(SRC.points.a2_p4, { voidedAt: '2026-10-12T00:00:00.000Z', voidedBy: 'staff@example.com', voidReason: '登記錯人', changedAt: '2026-10-12T00:00:00.000Z' });

// 核定出勤的任務積分：沒有對應的活動，多一欄案件編號
SRC.points['mission~c1~2026-03-01~1_p2'] = { personId: 'p2', activityId: 'mission~c1~2026-03-01~1', caseId: 'c1', ...A('示範山', '2026-03-01', 'mission', 1), points: 2, changedAt: AT };

// 只用 Excel 裡的內容重建四個集合
function rebuild(book) {
  const table = (name) => book[name].slice(1).map((r) => Object.fromEntries(book[name][0].map((h, i) => [h, r[i] ?? ''])));
  const time = (s) => new Date(s).toISOString();
  const cat = (label) => Object.keys(CATEGORIES).find((k) => CATEGORIES[k] === label);
  const out = { people: {}, peoplePrivate: {}, activities: {}, points: {} };
  for (const r of table('名冊')) {
    out.people[r.人員編號] = { name: r.姓名, cohort: r.期別 === '' ? null : r.期別, note: r.備註, points: r.總分, periodPoints: r.這段分數, updatedAt: time(r.更新時間) };
    out.peoplePrivate[r.人員編號] = {
      email: r.Gmail, phone: r.電話, emergency: { name: r.緊急聯絡人, phone: r.緊急聯絡人電話, relation: r.緊急聯絡人關係 },
      base: { start: r.計分起始日, expiry: r.計分到期日, reason: r.調整原因 }, start: r.效期開始, expiry: r.到期日, ...(r.展延時間 ? { extendedAt: time(r.展延時間) } : {}), ...(r.恢復資格日 ? { validFrom: r.恢復資格日 } : {}),
    };
  }
  for (const r of table('活動')) out.activities[r.活動編號] = { name: r.活動名稱, date: r.日期, category: cat(r.類別), days: r.天數, by: r.登記人, at: time(r.登記時間) };
  for (const r of table('積分'))
    out.points[r.積分編號] = {
      personId: r.人員編號, activityId: r.活動編號, name: r.活動名稱, date: r.日期, category: cat(r.類別), days: r.天數, points: r.分數, by: r.登記人, at: time(r.登記時間), changedAt: time(r.異動時間),
      ...(r.案件編號 ? { caseId: r.案件編號 } : {}),
      ...(r.作廢時間 ? { voidedAt: time(r.作廢時間), voidedBy: r.作廢人, voidReason: r.作廢原因 } : {}),
    };
  return out;
}

const signIn = async (mail) => {
  await signInAs(mail);
  await wait();
  calls.length = 0;
};
const audits = () => remote.ids('audit').map((id) => remote.get(`audit/${id}`));
beforeEach(async () => {
  navigator.onLine = true;
  await signInAs(null);
  remote.reset();
  resetDb();
  resetNet();
  remote.set('members/staff@example.com', { role: 'staff' });
  for (const [c, docs] of Object.entries(SRC)) for (const [id, d] of Object.entries(docs)) remote.set(`${c}/${id}`, structuredClone(d));
  await wait();
});

test('exportPeople：只用匯出的 Excel 就能重建名冊、活動、積分，和原資料完全相同', async () => {
  await signIn(OWNER_EMAIL);
  const book = await readXlsx(await people.exportPeople());
  assert.deepEqual(Object.keys(book), ['名冊', '活動', '積分']);
  assert.deepEqual([book.名冊.length, book.活動.length, book.積分.length], [6, 5, 11]);
  assert.deepEqual(rebuild(book), SRC);
  assert.ok(book.積分.some((r) => r.includes('王小明')), '積分表要有姓名，方便人看');
});

test('exportPeople：留下操作紀錄，只記筆數不記個資', async () => {
  await signIn(OWNER_EMAIL);
  await people.exportPeople();
  assert.equal(audits().length, 1);
  const [a] = audits();
  assert.deepEqual([a.action, a.by, a.detail], ['people.export', OWNER_EMAIL, { people: 5, activities: 4, points: 10 }]);
});

test('exportPeople：不是管理員、離線、操作紀錄寫不進去時，都不給檔案', async () => {
  await signIn('staff@example.com');
  await assert.rejects(people.exportPeople(), /只有管理員/);
  await signIn(OWNER_EMAIL);
  navigator.onLine = false;
  await assert.rejects(people.exportPeople(), /離線/);
  navigator.onLine = true;
  net.deny = true;
  await assert.rejects(people.exportPeople(), /沒有權限/);
  assert.equal(audits().length, 0);
});

test('exportPeople：還沒有效期資料的人也會列出來', async () => {
  remote.set('people/p6', { name: '新來的人' });
  await signIn(OWNER_EMAIL);
  const row = (await readXlsx(await people.exportPeople())).名冊.find((r) => r[0] === 'p6');
  assert.deepEqual(row.slice(0, 6), ['p6', '新來的人', '', '', 0, 0]);
});
