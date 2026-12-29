// 家屬填的內容和案件比對、套用。純函式，測試在 tests/familyForm.test.mjs。題目定義在 familyForm.js
import { getPath } from './path.js';
import { applyChanges, sameValue } from './caseDiff.js';

const text = (v) => (v == null ? '' : typeof v === 'object' ? '' : String(v)).trim();
const squash = (s) => text(s).replace(/\s+/g, ' ');
const listAt = (c, path) => (Array.isArray(getPath(c, path)) ? getPath(c, path) : []);
const person = (name, relation, phone) => [text(name) + (text(relation) ? `（${text(relation)}）` : ''), text(phone)].filter(Boolean).join('\n');
const linesOf = (s) => text(s).split('\n').map((x) => x.trim()).filter(Boolean);

const one = (key, label, path) => ({
  key, label,
  value: (a) => a[key],
  now: (c) => text(getPath(c, path)),
  changes: (a) => [{ path: path.split('.'), value: a[key] }],
});
// 清單接在現有的後面，已經有的不重複加
const many = (key, label, path, { rows, show }) => ({
  key, label, append: true,
  value: (a) => (rows(a).length ? rows(a).map(show).join('\n') : ''),
  now: (c) => listAt(c, path).map(show).filter(Boolean).join('\n'),
  missing: (a, c) => rows(a).filter((r, i, all) => all.findIndex((x) => squash(show(x)) === squash(show(r))) === i && !listAt(c, path).some((x) => squash(show(x)) === squash(show(r)))),
  changes(a, c) { return [{ path: path.split('.'), value: [...listAt(c, path), ...this.missing(a, c)] }]; },
});
const things = (x) => [x?.part, x?.item, x?.desc].map(text).filter(Boolean).join('　');

const ITEMS = [
  {
    // 三項一起採用，不會把一個人的名字配上另一個人的電話
    key: 'reporter', label: '通報人（填表人）',
    value: (a) => person(a.fillerName, a.fillerRelation, a.fillerPhone),
    now: (c) => person(c.reporter?.name, c.reporter?.relation, c.reporter?.phone),
    changes: (a, c) => [
      { path: ['reporter', 'name'], value: a.fillerName || '' },
      { path: ['reporter', 'relation'], value: a.fillerRelation || '' },
      { path: ['reporter', 'phone'], value: a.fillerPhone || '' },
      // 換了一個人，原本那位的 Line 不能留著
      ...(text(c.reporter?.line) && text(c.reporter?.name) !== text(a.fillerName) ? [{ path: ['reporter', 'line'], value: '' }] : []),
    ],
  },
  one('name', '失聯者姓名', 'subject.name'),
  one('gender', '性別', 'subject.gender'),
  one('age', '年齡', 'subject.age'),
  one('height', '身高 (cm)', 'subject.height'),
  one('weight', '體重 (kg)', 'subject.weight'),
  one('hair', '髮型與外觀特徵', 'subject.hair'),
  one('medical', '疾病史', 'subject.medical'),
  one('phone', '失聯者手機', 'subject.phone'),
  one('phoneOS', '手機系統／電信', 'subject.phoneOS'),
  one('experience', '登山經歷', 'subject.experience'),
  one('missingDate', '失蹤日期', 'meta.missingDate'),
  one('lastSeen', '最後目擊時間／地點', 'ipp.lastSeen'),
  one('lastContact', '最後可能交談的人', 'ipp.lastContact'),
  many('itinerary', '原定行程', 'itinerary', { rows: (a) => linesOf(a.itinerary).map((plan) => ({ day: '', date: '', plan })), show: (x) => [x?.day, x?.date, x?.plan].map(text).filter(Boolean).join('　') }),
  many('clothing', '當天穿著', 'clothing', { rows: (a) => linesOf(a.clothing).map((item) => ({ part: '', item, desc: '' })), show: things }),
  many('gear', '登山裝備', 'gear', { rows: (a) => linesOf(a.gear).map((item) => ({ item, desc: '' })), show: things }),
  many('social', '社群帳號', 'subject.social', { rows: (a) => linesOf(a.social).map((value) => ({ type: '家屬提供', value })), show: (x) => text(x?.value) }),
  many('other', '其他（加到質性分析）', 'subject.notes', {
    rows: (a) => (text(a.other) ? [{ source: person(a.fillerName, a.fillerRelation, '') || '家屬', text: text(a.other) }] : []),
    show: (x) => text(x?.text),
  }),
];

// 要並排的每一列：{ key, label, family, current, append, same }。家屬沒填的不列
export function familyRows(answers, c) {
  const a = answers || {};
  return ITEMS.filter((x) => text(x.value(a))).map((x) => {
    const family = text(x.value(a));
    const current = x.now(c);
    return { key: x.key, label: x.label, family, current, append: !!x.append, same: x.append ? !x.missing(a, c).length : squash(family) === squash(current) };
  });
}

// 把勾選的欄位套到案件上，回傳新的案件，其他欄位不動
export function applyFamily(c, answers, keys) {
  const changes = ITEMS.filter((x) => keys.includes(x.key) && text(x.value(answers))).flatMap((x) => x.changes(answers, c));
  return applyChanges(c, changes.filter((x) => !sameValue(x.path.reduce((o, k) => o?.[k], c), x.value)));
}

// 勾選的欄位裡，案件現在的內容真的是家屬填的那些（存檔時可能選了保留別人的）
export const adoptedKeys = (c, answers, keys) => familyRows(answers, c).filter((r) => keys.includes(r.key) && r.same).map((r) => r.key);
