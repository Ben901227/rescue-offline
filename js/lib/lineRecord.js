// 遮蔽後的 LINE 對話 → 可以複製的文字、每日搜救紀錄草稿，以及併進案件的 log 欄位。純函式，測試在 tests/lineRecord.test.mjs。

const week = (d) => '日一二三四五六'[new Date(`${d}T00:00:00Z`).getUTCDay()];
export const dayTitle = (d) => `${d.replaceAll('-', '/')}（${week(d)}）`;
export const logDate = (d) => d.slice(5).replace('-', '/');

export function chatText(messages, mask) {
  const out = [];
  let day = '';
  for (const m of messages) {
    if (m.date !== day) out.push(`${day ? '\n' : ''}${dayTitle((day = m.date))}`);
    out.push(`${m.time} ${m.name ? `${mask.speaker(m.name)}：` : ''}${mask.text(m)}`);
  }
  return out.join('\n');
}

// 一則一行。照片、貼圖、系統訊息沒有內容，不放
export const draftFor = (messages, date, mask) =>
  messages
    .filter((m) => m.date === date && m.kind === 'text')
    .map((m) => `${m.time} ${mask.speaker(m.name)}：${mask.text(m).replace(/\s*\n\s*/g, ' ')}`)
    .join('\n');

export const dayEntries = (text) => String(text).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

// 紀錄的日期是手打的（10/11、2026/10/11、10 月 11 日…）→ 毫秒；沒寫年份就用離 near 最近的那一年。看不懂回傳 null
function dayOf(v, near) {
  const s = String(v ?? '');
  const mt = s.match(/^\s*(?:(\d{4})\s*[-/.年]\s*)?(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/);
  if (!mt) return null;
  const at = (y) => Date.UTC(y, mt[2] - 1, mt[3]);
  if (mt[1]) return at(Number(mt[1]));
  const y = new Date(near).getUTCFullYear();
  return [y - 1, y, y + 1].map(at).sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0];
}

export const findDay = (log, date) => {
  const want = Date.parse(date);
  return (Array.isArray(log) ? log : []).findIndex((l) => dayOf(l?.date, want) === want);
};

const listOf = (v) => (Array.isArray(v) ? v : v ? [v] : []);
export const entriesOn = (log, date) => {
  const at = findDay(log, date);
  return at < 0 ? [] : listOf(log[at].entries);
};

// 把這一天的紀錄加進 log：已經有這一天就接在後面（一樣的句子不重複），沒有就依日期插入。不改原本的陣列
export function addToLog(log, date, entries) {
  const out = [...(Array.isArray(log) ? log : [])];
  const at = findDay(out, date);
  if (at >= 0) {
    const had = listOf(out[at].entries);
    out[at] = { ...out[at], entries: [...had, ...entries.filter((e) => !had.includes(e))] };
    return out;
  }
  const want = Date.parse(date);
  const next = out.findIndex((l) => dayOf(l?.date, want) > want);
  out.splice(next < 0 ? out.length : next, 0, { date: logDate(date), entries: [...entries] });
  return out;
}
