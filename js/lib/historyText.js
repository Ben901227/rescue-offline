// 修改歷史給人看的文字：欄位名稱、修改前後的內容。純函式，測試在 tests/historyText.test.mjs。
import { sameValue } from './caseDiff.js';

const blank = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(blank));
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// 一個值變成一段文字（多行）。label(欄位) 回傳中文名稱：'' 是不用寫名稱，null 是不要列出來
export function valueText(v, label = (k) => k) {
  if (blank(v)) return '';
  if (Array.isArray(v)) {
    if (v.every((x) => typeof x === 'number')) return v.join(', ');
    return v.map((x) => valueText(x, label)).filter(Boolean).map((t) => `・${t.replace(/\n/g, '\n　')}`).join('\n');
  }
  if (isObj(v)) {
    return Object.entries(v)
      .filter(([k, x]) => k !== 'id' && label(k) !== null && !blank(x))
      .map(([k, x]) => {
        const [name, text] = [label(k), valueText(x, label)];
        return name ? `${name}：${text.includes('\n') || text.startsWith('・') ? '\n' : ''}${text}` : text;
      })
      .join('\n');
  }
  return String(v);
}

// 清單只列出不一樣的項目，免得要在十天的紀錄裡找改了哪一天。回傳 { before, after, same: 沒變的筆數 }
export function onlyChanged(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || !before.length || !after.length) return { before, after, same: 0 };
  const left = [...after];
  const gone = before.filter((x) => {
    const i = left.findIndex((y) => sameValue(x, y));
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  if (!gone.length && !left.length) return { before, after, same: 0 }; // 只換了順序
  return { before: gone, after: left, same: before.length - gone.length };
}

// 緯度、經度合成一項：分開還原會變成一半新、一半舊的座標。回傳 [{ paths, path, before, after }]
export function groupChanges(changes) {
  const out = [];
  const coords = new Map();
  for (const c of changes) {
    const last = c.path.at(-1);
    if (last !== 'lat' && last !== 'lng') {
      out.push({ paths: [c.path], path: c.path, before: c.before, after: c.after });
      continue;
    }
    const parent = c.path.slice(0, -1);
    const k = parent.join('.');
    if (!coords.has(k)) {
      const g = { paths: [], path: parent, coord: true, parts: {} };
      coords.set(k, g);
      out.push(g);
    }
    const g = coords.get(k);
    g.paths.push(c.path);
    g.parts[last] = c;
    const pair = (when) => ['lat', 'lng'].map((x) => g.parts[x]?.[when]).filter((x) => x != null).join(', ');
    g.before = pair('before');
    g.after = pair('after');
  }
  return out.map(({ parts, ...g }) => g);
}
