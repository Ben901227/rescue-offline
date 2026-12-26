// 家屬表單的題目與答案整理。App 與後端（gas/家屬表單.js）共用，測試在 tests/familyForm.test.mjs。
// 會和後端程式合成同一份，所以不 import 其他檔案，頂層名稱也不能重複。
// 家屬填的內容一律當純文字：去掉看不見的控制字元、限制長度，顯示時由畫面跳脫。

// 題目文字就是對應的依據，Google 表單上要一字不差（README「家屬表單」）
export const FAMILY_CODE_TITLE = '案件代號（請不要修改）';
// type：line 一行、text 多行、number、date、choice、list 一行一項
export const FAMILY_FIELDS = [
  { key: 'fillerName', title: '填表人姓名', type: 'line', max: 60, required: true },
  { key: 'fillerRelation', title: '填表人和失聯者的關係', type: 'line', max: 60, required: true },
  { key: 'fillerPhone', title: '填表人電話', type: 'line', max: 30, required: true },
  { key: 'name', title: '失聯者姓名', type: 'line', max: 60, required: true },
  { key: 'gender', title: '失聯者性別', type: 'choice', options: ['男', '女', '其他'] },
  { key: 'age', title: '失聯者年齡', type: 'number', max: 120 },
  { key: 'height', title: '失聯者身高（公分）', type: 'line', max: 20 },
  { key: 'weight', title: '失聯者體重（公斤）', type: 'line', max: 20 },
  { key: 'hair', title: '髮型與外觀特徵', type: 'line', max: 200 },
  { key: 'medical', title: '疾病史與平常吃的藥', type: 'text', max: 1000 },
  { key: 'phone', title: '失聯者手機號碼', type: 'line', max: 60 },
  { key: 'phoneOS', title: '失聯者的手機機型與電信公司', type: 'line', max: 100 },
  { key: 'experience', title: '登山經驗', type: 'text', max: 2000 },
  { key: 'missingDate', title: '哪一天失去聯絡', type: 'date' },
  { key: 'lastSeen', title: '最後一次見面或聯絡的時間、地點', type: 'text', max: 1000 },
  { key: 'lastContact', title: '最後和他聯絡的人', type: 'line', max: 200 },
  { key: 'itinerary', title: '原定行程', type: 'list', max: 2000 },
  { key: 'clothing', title: '當天穿著', type: 'list', max: 1000 },
  { key: 'gear', title: '攜帶的裝備', type: 'list', max: 1000 },
  { key: 'social', title: '社群帳號', type: 'list', max: 500 },
  { key: 'other', title: '其他想告訴我們的事', type: 'text', max: 4000 },
];

const FAMILY_CUT = '…（太長，後面沒有存）';
// 控制字元、會改變文字方向的字元、零寬字元；換行留著
const FAMILY_HIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

export function familyText(value, max, lines = true) {
  let s = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(FAMILY_HIDDEN, '');
  s = (lines ? s.replace(/\n{3,}/g, '\n\n') : s.replace(/\s+/g, ' ')).trim();
  const chars = Array.from(s); // 用字數切，不會把一個字切成兩半
  return chars.length > max ? chars.slice(0, max - FAMILY_CUT.length).join('') + FAMILY_CUT : s;
}

function familyDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const familyTitle = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, '');

// pairs：[[題目, [答案, …]], …] → { code, answers }。沒填的不放。
// 格式不對、或題目對不到欄位的，併進「其他」，不丟掉家屬寫的內容
export function familyAnswers(pairs) {
  const answers = {};
  const extra = [];
  let code = '';
  for (const [title, values] of pairs) {
    const raw = (values || []).map((v) => String(v ?? '')).join('\n');
    if (familyTitle(title) === familyTitle(FAMILY_CODE_TITLE)) {
      code = raw.trim().toLowerCase().slice(0, 100);
      continue;
    }
    if (!familyText(raw, 10)) continue;
    const f = FAMILY_FIELDS.find((x) => familyTitle(x.title) === familyTitle(title));
    const plain = familyText(raw.normalize('NFKC'), 100, false);
    if (f && f.type === 'number' && /^\d{1,3}$/.test(plain) && Number(plain) <= f.max) answers[f.key] = Number(plain);
    else if (f && ((f.type === 'date' && familyDay(plain)) || (f.type === 'choice' && f.options.includes(plain)))) answers[f.key] = plain;
    else if (f && ['line', 'text', 'list'].includes(f.type)) answers[f.key] = familyText(raw, f.max, f.type !== 'line');
    else extra.push(`${familyText(title, 60, false)}：${familyText(raw, 500, false)}`);
  }
  if (extra.length) {
    // 「其他」寫很長時，先替併進來的留位置
    const { max } = FAMILY_FIELDS.find((x) => x.key === 'other');
    const added = familyText(extra.join('\n'), Math.max(max / 2, max - Array.from(answers.other || '').length - 1));
    answers.other = [familyText(answers.other || '', max - Array.from(added).length - 1), added].filter(Boolean).join('\n');
  }
  return { code, answers };
}

// 案件代號：24 碼，每碼 32 種（去掉容易看錯的 l、o、0、1）
export const FAMILY_CODE_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
export const isFamilyCode = (s) => typeof s === 'string' && /^[a-kmnp-z2-9]{24}$/.test(s);

// 表單的「預先填寫」連結，代號那一題填 CASECODE。只收 Google 表單的網址
export const isFamilyTemplate = (s) => typeof s === 'string' && /^https:\/\/docs\.google\.com\/forms\/(?:u\/\d+\/)?d\/e\/[\w-]+\/viewform\?(?:usp=pp_url&)?entry\.\d+=CASECODE$/.test(s);
export const familyLink = (template, code) => (isFamilyTemplate(template) && isFamilyCode(code) ? template.replace('CASECODE', code) : null);
