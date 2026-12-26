// 投保名單匯出成 Excel 的內容與判斷。純函式，測試在 tests/insuredExport.test.mjs。
// rows 是 js/insurance.js 的 insuredList 給的；裡面都是個資，只在記憶體裡用，不能存起來或寫進記錄。
import { GROUPS, tripName } from './callout.js';

export const FIELDS = { name: '姓名', idNo: '身分證字號', birthday: '出生年月日', phone: '聯絡電話', emergencyName: '緊急聯絡人姓名', emergencyPhone: '緊急聯絡人電話', beneficiary: '保險受益人姓名', beneficiaryId: '受益人身分證字號' };
export const valuesOf = (r) => ({
  name: r.name, idNo: r.idNo, birthday: r.birthday, phone: r.phone, emergencyName: r.emergency.name, emergencyPhone: r.emergency.phone, beneficiary: r.beneficiary, beneficiaryId: r.beneficiaryId,
});
export const isSigned = (r) => !!(r.image || r.signedAt);

// 會放進檔案的人：已核准的。還在等審核、已離開的不放，由 leftOut 列出來
export const exportRows = (rows) => rows.filter((r) => r.status === 'approved');
// 放進檔案、但資料不完整的人：[{ name, problems: [文字] }]
export const incomplete = (rows) => exportRows(rows).map((r) => ({
  name: r.name,
  problems: [...(r.archived ? ['保險資料已封存'] : r.missing.map((k) => `缺${FIELDS[k]}`)), ...(isSigned(r) ? [] : ['沒有簽名'])],
})).filter((x) => x.problems.length);
export const leftOut = (rows) => rows.filter((r) => r.status !== 'approved').map((r) => ({ name: r.name, reason: r.status === 'pending' ? '等待審核' : '已離開，但有到現場或空拍的紀錄' }));

// 日期或組別要承辦人自己確認的人。檔案只照核准的寫，差別在這裡說明：
// 加報還沒核准的日期、核准以外的日子有現場或空拍的出勤紀錄、實際組別和核准的不同
const short = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
export const toCheck = (rows) => exportRows(rows).map((r) => {
  const out = r.served.filter(([d]) => !r.dates.includes(d));
  const other = r.served.filter(([d, g]) => r.dates.includes(d) && !r.groups.includes(g));
  const list = (days) => days.map(([d, g]) => `${short(d)} ${GROUPS[g]}`).join('、');
  return {
    name: r.name,
    problems: [
      ...(r.waiting.length ? [`${r.waiting.map(short).join('、')} 還沒核准，沒有列入`] : []),
      ...(out.length ? [`出勤紀錄有 ${list(out)}，不在核准的日期，沒有列入`] : []),
      ...(other.length ? [`出勤紀錄是 ${list(other)}，和核准的組別不同`] : []),
    ],
  };
}).filter((x) => x.problems.length);

// 工作表：標題一列，之後一人一列。全部是文字，buildXlsx 會存成文字格：開頭的 0 不會掉，= + - @ 開頭的也不會當成公式。
// 缺的欄位（包括號碼不正確的）留空白，和畫面一致
export function exportSheet(rows) {
  const line = (r) => [
    ...Object.entries(valuesOf(r)).map(([k, v]) => (r.missing.includes(k) ? '' : String(v ?? ''))),
    r.groups.map((g) => GROUPS[g]).join('、'), r.dates.join('、'),
  ];
  return { name: '投保名單', rows: [[...Object.values(FIELDS), '組別', '投保日期'], ...exportRows(rows).map(line)] };
}

// 「投保名單_案名_第二梯_20300101.xlsx」。檔名不能用的符號換成空白
export function exportName({ id, title, batch }, today) {
  const safe = (s) => [...String(s || '').replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 60).join('');
  return `投保名單_${safe(title) || '召集'}_${safe(tripName({ id, batch }))}_${today.replaceAll('-', '')}.xlsx`;
}

// 寫進匯出紀錄的內容：人數，加上一個 8 碼的記號，用來看出之後名單有沒有變。
// 記號只由人員編號、組別、日期算出來。不用姓名、號碼或缺哪幾欄：前兩種是個資，後一種會因承辦人的權限不同而不一樣
export function exportDetail(rows) {
  const text = exportRows(rows).map((r) => [r.personId, r.groups, r.dates].join('|')).sort().join('\n');
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return { count: exportRows(rows).length, mark: h.toString(16).padStart(8, '0') };
}

// 上次匯出後人員、組別、日期有沒有變，沒有變是空字串。號碼、受益人等內容改過看不出來，畫面要說明
export function changedSince(last, rows) {
  const now = exportDetail(rows);
  const diff = now.count - last.count;
  if (diff) return `現在是 ${now.count} 人，比上次${diff > 0 ? '多' : '少'} ${Math.abs(diff)} 人`;
  return now.mark === last.mark ? '' : '人數一樣，但有人換過，或組別、日期有變';
}
