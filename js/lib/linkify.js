// 把文字裡的網址切出來，讓畫面和 Word 匯出都能變成可點的連結。
// 只認 http(s):// 和 www. 開頭；網址只吃 ASCII 字元，所以「網址+中文」不會把中文吃進去，
// 結尾的標點（句點、逗號、右括號…）也不算網址的一部分。

const URL_RE = /\b(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;
const TRAIL_RE = /[.,;:!?'"]+$/;

// 去掉結尾標點；右括號只有在網址裡沒有對應的左括號時才拿掉
function trimUrl(raw) {
  let url = raw;
  for (;;) {
    const before = url;
    url = url.replace(TRAIL_RE, '');
    for (const [open, close] of [['(', ')'], ['[', ']']]) {
      if (url.endsWith(close) && url.split(close).length > url.split(open).length) url = url.slice(0, -1);
    }
    if (url === before) return url;
  }
}

export const hrefOf = (url) => (/^www\./i.test(url) ? `https://${url}` : url);

// 拆成 [{ text }, { url, text }, …]，依原本順序
export function splitLinks(text) {
  const s = String(text ?? '');
  const parts = [];
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    const url = trimUrl(m[0]);
    if (url.replace(/^(https?:\/\/|www\.)/i, '') === '') continue;
    if (m.index > last) parts.push({ text: s.slice(last, m.index) });
    parts.push({ url: hrefOf(url), text: url });
    last = m.index + url.length;
  }
  if (last < s.length) parts.push({ text: s.slice(last) });
  return parts;
}

// 畫面／PDF 上顯示用：太長的網址截成一行，結尾加「…」（點下去仍是完整網址）。
// 52 字在 A4 內文寬度一定放得下一行；手機更窄時再由 CSS 截掉。
export const URL_DISPLAY_MAX = 52;
export const shortUrl = (text, max = URL_DISPLAY_MAX) =>
  text.length > max ? `${text.slice(0, max - 1).replace(/[&?=#/,;.:+-]+$/, '')}…` : text;
