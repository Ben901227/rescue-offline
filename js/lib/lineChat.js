// 解析 LINE 匯出的聊天記錄（.txt）。純函式，測試在 tests/lineChat.test.mjs。
// 格式：一行日期，下面每則是「時間 Tab 名字 Tab 內容」；系統訊息沒有名字。iPhone 的多行訊息會用引號包起來。
// 電腦版用空白隔開欄位，名字和內容分不清楚時以第一個詞當名字。

const PART = '上午|下午|凌晨|清晨|早上|中午|晚上|am|pm';
const TIME = `(?:(${PART}) ?)?(\\d{1,2}):(\\d{2})(?: ?(上午|下午|am|pm))?`;
const TAB_LINE = new RegExp(`^${TIME}\\t(.*)$`, 'i');
const SPACE_LINE = new RegExp(`^${TIME} +(\\S.*)$`, 'i');
const DATE_LINE = /^(\d{4})[/.\-年](\d{1,2})[/.\-月](\d{1,2})日?\s*(?:[(（]?(?:週|周|星期)?([日一二三四五六])[)）]?)?\s*$/;
const SAVED = /^(?:儲存日期|保存日期|Saved on)\s*[:：]\s*(.+?)(?:\s+\S*\d{1,2}:\d{2}.*)?$/i;
const MEDIA = /^(?:\[(?:照片|圖片|貼圖|影片|語音訊息|檔案|相簿|聯絡資訊)\]|照片|圖片|貼圖|影片|語音訊息|檔案|☎.*)$/;
const SYSTEM = /^(?:(?:您|你)?已收回訊息|訊息已收回)[。]?$/;
// 系統訊息裡的人名：「甲邀請乙加入」「甲將乙退出群組」「甲加入聊天」「甲已收回訊息」
const TWO = /^(.+?)已?(?:邀請|新增|將|讓)(.+?)(?:加入|進入|退出|離開|移出)/;
const ONE = /^(.+?)已?(?:加入|退出|離開|收回|變更|更改|建立|取消|新增|刪除|設定)/;

const pad = (n) => String(n).padStart(2, '0');

function readDate(line) {
  const mt = line.match(DATE_LINE);
  if (!mt) return null;
  const [y, m, d] = mt.slice(1, 4).map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  if (mt[4] && '日一二三四五六'[t.getUTCDay()] !== mt[4]) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function readTime(before, hh, mm, after) {
  const part = (before || after || '').toLowerCase();
  let h = Number(hh);
  if (h > 23 || Number(mm) > 59) return null;
  if (['上午', '凌晨', '清晨', '早上', 'am'].includes(part) && h === 12) h = 0;
  else if (['下午', 'pm'].includes(part) && h < 12) h += 12;
  else if (part === '中午' && h < 11) h += 12;
  else if (part === '晚上') h = h === 12 ? 0 : h < 12 ? h + 12 : h;
  return `${pad(h)}:${mm}`;
}

function headOf(line, tab) {
  const mt = line.match(tab ? TAB_LINE : SPACE_LINE);
  const time = mt && readTime(mt[1], mt[2], mt[3], mt[4]);
  return time ? { time, rest: mt[5] } : null;
}

// 用空白隔開的格式：同一個詞開頭的訊息都接著同一個詞，那個詞也是名字的一部分（例如 Tony Bear）
function spacedNames(lines) {
  const seen = new Map();
  for (const line of lines) {
    const words = headOf(line, false)?.rest.split(/ +/);
    if (!words || words.length < 2) continue;
    const was = seen.get(words[0]) || { n: 0, next: words[1], same: true };
    was.n++;
    was.same &&= was.next === words[1] && words.length > 2;
    seen.set(words[0], was);
  }
  return new Map([...seen].filter(([, s]) => s.same && s.n >= 3).map(([w, s]) => [w, `${w} ${s.next}`]));
}

function namesIn(text) {
  const mt = text.match(TWO) || text.match(ONE);
  return mt ? mt.slice(1).flatMap((x) => (x || '').split(/[、,，]/)).map((x) => x.trim()).filter((x) => x && x.length <= 30 && !/^[你您]$/.test(x)) : [];
}

// 回傳 { messages: [{ i, date, time, name, text, kind }], names, days: [{ date, count }] }
// kind：text 一般訊息、media 照片貼圖等只有固定文字、system 系統訊息（name 可能是空字串）
export function parseChat(raw) {
  const lines = String(raw ?? '').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const tab = lines.some((l) => TAB_LINE.test(l));
  const spaced = tab ? new Map() : spacedNames(lines);
  const saved = readDate(lines.slice(0, 5).map((l) => l.match(SAVED)?.[1]).find(Boolean) || '');

  // 訊息裡也可能有單獨一行日期（行程表）：後面緊接著一則訊息的才算換日；匯出檔的日期前面有空行時，也要有空行
  const isDay = (n) => {
    if (!readDate(lines[n])) return false;
    let k = n + 1;
    while (k < lines.length && !lines[k].trim()) k++;
    return k < lines.length && !!headOf(lines[k], tab);
  };
  const dayAt = lines.flatMap((_, n) => (isDay(n) ? [n] : []));
  const blank = (n) => !n || !lines[n - 1].trim();
  // 換日後時間變早，才確定是「日期之間沒有空行」的檔案；不然就是只有一天、訊息裡剛好寫了日期
  const goesBack = (n) => {
    let a = n - 1;
    while (a > 0 && !headOf(lines[a], tab)) a--;
    let b = n + 1;
    while (!lines[b].trim()) b++;
    const was = headOf(lines[a], tab);
    return !!was && headOf(lines[b], tab).time < was.time;
  };
  const rest = dayAt.slice(1);
  const spacedDays = rest.filter(blank).length * 2 > rest.length || (dayAt.length > 0 && blank(dayAt[0]) && !rest.some((n) => !blank(n) && goesBack(n)));

  const messages = [];
  const names = new Set();
  let date = null;
  let last = null;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (isDay(n)) {
      const d = readDate(line);
      if (!date || (d > date && (!saved || d <= saved) && (!spacedDays || blank(n)))) {
        date = d;
        last = null;
        continue;
      }
    }
    const head = date && headOf(line, tab);
    // 空白隔開的格式：比上一則早的時間是訊息裡寫的行程，不是新的一則
    if (!head || (!tab && last && head.time < last.time)) {
      if (last) last.text += `\n${line}`;
      continue;
    }
    let name = '';
    let text = head.rest;
    if (tab) {
      const at = text.indexOf('\t');
      if (at >= 0) [name, text] = [text.slice(0, at).trim(), text.slice(at + 1)];
    } else {
      const first = text.split(/ +/, 1)[0];
      const who = spaced.get(first) || first;
      if (text.length > who.length) [name, text] = [who, text.slice(who.length).trim()];
    }
    if (name && text.startsWith('"') && !(text.length > 1 && text.endsWith('"'))) {
      let end = n + 1;
      while (end < lines.length && !headOf(lines[end], tab) && !lines[end].endsWith('"')) end++;
      if (end < lines.length && !headOf(lines[end], tab)) {
        text = [text.slice(1), ...lines.slice(n + 1, end + 1)].join('\n').slice(0, -1);
        n = end;
      }
    }
    last = { i: messages.length, date, time: head.time, name, text, kind: name ? 'text' : 'system' };
    messages.push(last);
    if (name) names.add(name);
    else namesIn(text).forEach((x) => names.add(x));
  }
  const count = new Map();
  for (const m of messages) {
    m.text = m.text.trimEnd();
    if (SYSTEM.test(m.text)) m.kind = 'system';
    else if (m.name && MEDIA.test(m.text)) m.kind = 'media';
    count.set(m.date, (count.get(m.date) || 0) + 1);
  }
  return { messages, names: [...names], days: [...count].map(([d, c]) => ({ date: d, count: c })) };
}

export const inRange = (messages, from = '', to = '') => messages.filter((m) => (!from || m.date >= from) && (!to || m.date <= to));
