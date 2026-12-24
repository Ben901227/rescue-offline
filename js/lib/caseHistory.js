// 修改歷史：每次儲存留下誰、改了什麼（修改前後），之後可以還原。純函式，測試在 tests/caseHistory.test.mjs。
// 一筆紀錄（Rev）：{ at, by, byName, kind, changes: [{ path, before?, after? }], routes: [{ id, before?, after? }], truncated? }
//   沒有 before＝這次新增的；沒有 after＝這次刪掉的（truncated 時是因為太大沒存）。at 由寫入時填伺服器時間
import { encode } from './fsCodec.js';
import { sameValue } from './caseDiff.js';

export const REV_LIMIT = 900 * 1024; // Firestore 一份文件最多 1 MiB，留一點空間
export class TooBig extends Error {}

const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const at = (obj, path) => path.reduce((o, k) => (o && typeof o === 'object' && !Array.isArray(o) ? o[k] : undefined), obj);
const key = (path) => path.join('.');

// 寫進 Firestore 大約佔多少位元組（字串 UTF-8 長度＋1、數字與時間 8、布林與空值 1、欄位名稱同字串）
const utf8 = new TextEncoder();
export function docSize(v) {
  if (typeof v === 'string') return utf8.encode(v).length + 1;
  if (typeof v === 'number' || v instanceof Date) return 8;
  if (Array.isArray(v)) return v.reduce((n, x) => n + docSize(x), 0);
  if (v && typeof v === 'object') return Object.entries(v).reduce((n, [k, x]) => (x === undefined ? n : n + utf8.encode(k).length + 1 + docSize(x)), 0);
  return 1;
}

// 座標只改了一半（緯度或經度）時，沒變的另一半也記下來：還原才會是整個點，不會拼出沒存在過的位置
function withPairs(before, changes) {
  const has = new Set(changes.map((c) => key(c.path)));
  return changes.flatMap((c) => {
    const other = { lat: 'lng', lng: 'lat' }[c.path.at(-1)];
    const path = other && [...c.path.slice(0, -1), other];
    return !path || has.has(key(path)) || at(before, path) === undefined ? [c] : [c, { path, value: at(before, path) }];
  });
}

// before：改之前的案件；changes：這次送出的欄位（見 caseDiff.js）；
// routes：{ before: 改之前的路線, write: 要寫的, remove: 要刪的 id }
// 太大時先不存修改後的內容（目前的案件裡就有），修改前的一定要留著才能還原；還是放不下就丟出 TooBig
export function buildRev({ before = {}, changes = [], routes = {}, kind, by, byName = '' }) {
  const old = new Map((routes.before || []).map((r) => [r.id, r]));
  changes = withPairs(before, changes);
  const rev = {
    by,
    byName: String(byName || '').slice(0, 60),
    kind,
    changes: changes.filter((c) => key(c.path) !== 'meta.updated').map(({ path, value }) => clean({ path: [...path], before: at(before, path), after: value })),
    routes: [
      ...(routes.write || []).filter((r) => !sameValue(r, old.get(r.id))).map((r) => clean({ id: r.id, before: old.get(r.id), after: r })),
      ...(routes.remove || []).map((id) => clean({ id, before: old.get(id) })),
    ],
  };
  if (docSize(encode(rev)) <= REV_LIMIT) return rev;
  const drop = ({ after, ...x }) => x;
  const small = { ...rev, changes: rev.changes.map(drop), routes: rev.routes.map(drop), truncated: true };
  if (docSize(encode(small)) > REV_LIMIT) throw new TooBig('這次改動的內容太大，沒辦法留下修改紀錄，所以沒有儲存。請分幾次修改，每次改少一點再儲存');
  return small;
}

// 從雲端讀回來的：內容規則檢查不到，格式不對的項目丟掉，免得一筆壞紀錄讓整頁打不開
export const tidyRev = (rev) => ({
  ...rev,
  changes: (Array.isArray(rev.changes) ? rev.changes : []).filter((c) => Array.isArray(c?.path) && c.path.length && c.path.every((k) => typeof k === 'string' && k !== '__proto__')),
  routes: (Array.isArray(rev.routes) ? rev.routes : []).filter((r) => typeof r?.id === 'string' && [r.before, r.after].every((x) => x === undefined || (x && Array.isArray(x.points)))),
});
export const isEmptyRev = (rev) => !rev.changes.length && !rev.routes.length;
// 建立案件的那一筆：沒有「之前」可以還原
export const isCreation = (rev) => rev.changes.some((c) => key(c.path) === 'meta' && c.before === undefined);
export const pathKey = key;

// 還原要送的欄位。paths：只還原這些（'subject.age'）；不給＝全部
export const restoreChanges = (rev, paths) =>
  rev.changes.filter((c) => !paths || paths.includes(key(c.path))).map((c) => ({ path: c.path, value: c.before }));
// 還原要做的路線變動（見 route.js 的 planRoutes）
export const restoreRoutes = (rev, ids) =>
  rev.routes.filter((r) => !ids || ids.includes(r.id)).map((r) => (r.before ? { set: r.before } : { remove: r.id }));
