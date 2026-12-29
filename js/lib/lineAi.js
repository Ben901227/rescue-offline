// 用 AI 整理遮蔽後的 LINE 對話：App 和轉接程式（ai-worker/）共用的模型清單，以及整理結果的核對。純函式，測試在 tests/lineAi.test.mjs。

export const MAX_TEXT = 30000; // 一次最多送幾個字，超過轉接程式會擋
// id 給 App 和轉接程式溝通用；upstream 是服務商的模型名稱；secs 是試過的平均秒數
export const MODELS = [
  { id: 'gpt-oss-120b', name: 'GPT-OSS 120B', by: 'Cloudflare', upstream: '@cf/openai/gpt-oss-120b', secs: 45 },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', by: 'Google', upstream: 'gemini-3.5-flash-lite', secs: 3 },
  { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', by: 'Google', upstream: 'gemini-3.1-flash-lite', secs: 4 },
];
export const modelOf = (id) => MODELS.find((m) => m.id === id) || null;
// 選過的還開放就用它，不然用第一個開放的
export const pickModel = (open, chosen) => (open?.includes(chosen) ? chosen : open?.[0] ?? null);
// 對話會送到哪裡。轉接程式在 Cloudflare，選 Google 的模型時會再轉過去
export const sentTo = (m) => (m?.by === 'Google' ? 'Cloudflare，再由它轉給 Google' : 'Cloudflare');

const SOON = '，請稍後再試';
const ERRORS = {
  offline: '連不上 AI 整理，請到訊號好的地方再試',
  signin: '登入已經過期，請重新登入再試',
  denied: '你不能整理這個案件的對話',
  long: '這一段對話太長，沒辦法用 AI 整理',
  slow: '按太多次了，請等一分鐘再試',
  quota: '今天的免費額度用完了，早上 8 點會恢復',
  credit: '這個 AI 的付費額度用完了，請管理員儲值，或換另一個 AI',
  free: '免費版的次數用完了。請等一分鐘再試；還是不行就是今天的額度用完，請換另一個 AI',
  busy: `AI 現在太忙${SOON}`,
  off: '這個 AI 目前沒有開放',
  timeout: `等太久了${SOON}`,
  empty: `這次沒有整理出內容${SOON}`,
};
export const errorText = (code) => (Object.hasOwn(ERRORS, code) ? ERRORS[code] : `整理失敗${SOON}`);

// AI 常加的程式碼框、條列符號、粗體拿掉；一行一則。「-5 度」的負號要留著
export const tidy = (text) =>
  String(text ?? '')
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('```'))
    .map((x) => x.replace(/\*\*/g, '').replace(/^(?:-(?!\d)|-(?=\d{1,2}[:：]\d{2})|[*•・]|\d{1,2}[.)、](?!\d))\s*/, ''))
    .join('\n');

const half = (s) => s.replace(/[０-９．：]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const TEN = { 十: 10, 百: 100, 千: 1000 };
// 「一千五百八十」→ 1580。看不懂的照舊
function chinese(w) {
  if (!/[十百千]/.test(w)) return w.length === 1 ? DIGIT[w] : w;
  let sum = 0;
  let n = null;
  for (const c of w) {
    if (c in DIGIT) n = DIGIT[c];
    else {
      sum += (n ?? 1) * TEN[c];
      n = null;
    }
  }
  return sum + (n ?? 0);
}
const plain = (s) => half(s).replace(/(?<![\d.])\d{1,3}(?:,\d{3})+(?![\d.])/g, (n) => n.replaceAll(',', '')).replace(/零下\s*/g, '-');
const spoken = (s) => plain(s).replace(/[零〇一二兩三四五六七八九十百千]+/g, (w) => chinese(w));

// 內容裡提到的時刻（14:30、2 點半、9 點 50 分）。上午下午常常省略，所以 2:30 和 14:30 當成一樣
const CLOCK = /(?<![\d.]|\d:)(\d{1,2})(?::([0-5]\d)(?![\d:])|\s*[點点]\s*(?:(半)|(\d{1,2})\s*分?)?)/g;
const minutes = (h, m) => (h % 12) * 60 + m;
const clocks = (s) => [...s.matchAll(CLOCK)].map((x) => ({ text: x[0].trim(), at: minutes(Number(x[1]), x[3] ? 30 : Number(x[2] || x[4] || 0)) }));
const compact = (n) => (/^(?:[01]\d|2[0-3])[0-5]\d$/.test(n) ? minutes(Number(n.slice(0, 2)), Number(n.slice(2))) : null); // 0930

// 數字連同單位一起比：「一組 6 人」變成「1 人」才抓得到
const UNITS = [[/^(?:個)?人|^[名位]/, '人'], [/^組/, '組'], [/^(?:公尺|米|m(?![a-z]))/i, '米'], [/^(?:公里|km?(?![a-z]))/i, 'K'], [/^度/, '度']];
const numbers = (s) =>
  [...s.replace(CLOCK, ' ').matchAll(/(?<![0-9A-Za-z.])-?\d+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map((x) => {
    const after = s.replace(CLOCK, ' ').slice(x.index + x[0].length).trimStart();
    return { text: x[0], n: Number(x[0]), unit: UNITS.find(([re]) => re.test(after))?.[1] || '' };
  });

const codes = (s) => (s.match(/(?:失聯者|報案人|聯絡人)(?: ?[A-Z]+(?![A-Za-z]))?|(?:隊員|人員) ?[A-Z]+(?![A-Za-z])|〔[^〕]{1,6}〕/g) || []).map((x) => x.replace(' ', ''));
const spaced = (c) => c.replace(/^([^A-Z〔]+)([A-Z]+)$/, '$1 $2');
const uniq = (list) => [...new Set(list)];

// 「08:00 隊員 A：內容」→ 時間、發言者、內容
function parts(line) {
  const l = plain(line);
  const mt = l.match(/^(\d{1,2}:\d{2})(?!\d)\s*/);
  const rest = mt ? l.slice(mt[0].length) : l;
  const who = rest.match(/^((?:失聯者|報案人|聯絡人|隊員|人員)(?: ?[A-Z]+)?)(?:（[^）]*）)?\s*:/)?.[1].replace(' ', '');
  return { time: mt?.[1].padStart(5, '0'), who, body: rest };
}

// 整理結果裡和原本對話對不上的地方：訊息時間、誰說的、內容的時刻與數字、代號。只能抓明顯的錯，內容還是要人看
export function mismatches(source, output) {
  const src = source.split('\n').map((l) => parts(l));
  const out = output.split('\n').filter(Boolean).map((l) => parts(l));
  const said = src.map((x) => spoken(x.body)).join('\n');
  const wrote = out.map((x) => x.body).join('\n');
  const known = numbers(said);
  const at = new Set([...clocks(said).map((c) => c.at), ...known.map((k) => compact(k.text)).filter((x) => x != null)]);
  const has = new Set(codes(source));
  const okCode = (c) => has.has(c) || (/^(?:失聯者|報案人|聯絡人)$/.test(c) && source.includes(c));
  const spoke = (x) => src.filter((y) => y.time === x.time);
  return {
    times: uniq([...out.filter((x) => x.time && !spoke(x).length).map((x) => x.time), ...clocks(wrote).filter((c) => !at.has(c.at)).map((c) => c.text)]),
    who: uniq(out.filter((x) => x.time && x.who && okCode(x.who) && spoke(x).length && !spoke(x).some((y) => y.who === x.who)).map((x) => `${x.time} ${spaced(x.who)}`)),
    numbers: uniq(numbers(wrote).filter((o) => !known.some((k) => k.n === o.n && (!k.unit || !o.unit || k.unit === o.unit)) && !at.has(compact(o.text))).map((o) => o.text)),
    codes: uniq(codes(output).filter((c) => !okCode(c))).map(spaced),
  };
}
