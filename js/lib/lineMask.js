// 遮蔽 LINE 對話裡的個資：電話、身分證字號、email、已知姓名、姓＋稱謂。純函式，測試在 tests/lineMask.test.mjs。
// 只能抓到寫法固定的內容和已經知道的名字；沒列在名單上的暱稱、地址一定要靠人檢查。

// 全形英數與符號轉半形、各種橫線與空白統一、英文轉小寫。每個字都對應原本的位置，長度不變
export const fold = (s) => String(s).replace(/[^\n]/g, (c) => {
  const n = c.charCodeAt(0);
  if (n >= 0xff01 && n <= 0xff5e) c = String.fromCharCode(n - 0xfee0);
  else if ('‐‑‒–—―−﹣'.includes(c)) return '-';
  else if (/[\s\u200b-\u200d\u2060\ufeff]/.test(c)) return ' ';
  const low = c.toLowerCase();
  return low.length === 1 ? low : c;
});

// ---------- 寫法固定的個資（都對 fold 過的文字比對） ----------
const EMAIL = /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g;
const IDNO = /(?:(?<![a-z])|(?<=(?<![a-z])id))[a-z](?:[ -]?[1289]\d{8}|[a-d]\d{8}|[1289](?:\d{3}[ -]\d{5}|\d{4}[ -]\d{4}|\d\d(?:[ -]\d{3}){2}))(?!\d)/g;
// 先避開座標：台灣一帶的經緯度（小數四位以上），和 TWD97 的六位、七位數字（台灣範圍內）
const COORDS = [/(?<![\d.])(?:2[0-6]|1[12]\d)\.\d{4,}/g, /(?<![\d.])(?:1[4-9]|2\d|3[0-6])\d{4}(?:\.\d+)?[^\d\n]{1,6}2[3-9]\d{5}(?:\.\d+)?(?!\d)/g];
const S = '[ .)-]{0,3}';
const M = '[ .)/_~·-]{0,3}'; // 手機號碼中間常見的分隔
const EXT = '(?: ?(?:#|分機|轉|ext\\.?) ?\\d{1,6})?';
const PHONES = [
  '00[1-9]\\d{9,12}(?!\\d)',
  `\\(?(?:\\+|00)?886${S}\\(?0?${S}[2-9](?:${S}\\d){7,8}(?!\\d)${EXT}`,
  `\\(?09(?:${M}\\d){8}(?!\\d)`,
  `\\(?0[2-8]${S}\\d{3,4}[ .-]{0,3}\\d{4}(?!\\d)${EXT}`,
  `\\(?0(?:37|49|82|89)${S}\\d{3}[ .-]{0,3}\\d{3,4}(?!\\d)${EXT}`,
  `\\(?08[23]6[)-]?\\d{5}(?!\\d)${EXT}`,
  '\\+\\d{1,3}(?:[ ()-]{0,3}\\d){7,12}(?!\\d)',
].map((p) => new RegExp(`(?<!\\d)${p}`, 'g'));
// 沒有區碼的市話，前面寫了「電話」才算
const CUED = /(?:電話|手機|市話|專線|tel|phone)[\s:.是為號碼(]{0,6}(\d(?:[ -]?\d){6,9})(?![\d.])/g;
const isTime = (g) => /^(?:[01]\d|2[0-3])[0-5]\d$/.test(g);
// 「0600-1030 12人」「0630 2850 12人」「09/12 2026 10:30」是時段、海拔、人數、日期，不是手機
function isClock(text, after) {
  const g = text.match(/\d+/g);
  const shape = g.map((x) => x.length).join('-');
  if (shape === '4-4-2') return isTime(g[0]) && (isTime(g[1]) || /^ ?[人個名位米公度]/.test(after));
  if (shape === '4-1-4-1') return isTime(g[0]) && isTime(g[2]);
  return shape === '2-2-4-2' && g[2].startsWith('20');
}

function patternSpans(f) {
  const out = [];
  const add = (start, end, kind) => out.push({ start, end, code: `〔${kind}〕`, rank: 1 });
  for (const m of f.matchAll(EMAIL)) add(m.index, m.index + m[0].length, 'email');
  if (!/\d{4}|\d[ .)-]+\d/.test(f)) return out;
  for (const m of f.matchAll(IDNO)) add(m.index, m.index + m[0].length, '身分證字號');
  let rest = f;
  for (const re of COORDS) rest = rest.replace(re, (x) => '\u0001'.repeat(x.length));
  for (const re of PHONES) {
    rest = rest.replace(re, (x, ...a) => {
      const at = a.at(-2);
      if (x.replace(/\D/g, '').startsWith('09') && isClock(x, rest.slice(at + x.length))) return x;
      add(at, at + x.length, '電話');
      return '\u0001'.repeat(x.length);
    });
  }
  for (const m of rest.matchAll(CUED)) add(m.index + m[0].length - m[1].length, m.index + m[0].length, '電話');
  return out;
}

// ---------- 名字 ----------
// 這些字常出現在暱稱裡，但不是人名；整份遮掉會看不懂
const COMMON = new Set(['平安', '安全', '大家', '不明', '沒有', '成員', '東搜', '搜救', '搜救隊', '山搜', '救難', '後勤', '現場', '空拍', '隊長', '副隊長', '領隊', '副領隊', '帶隊官', '記錄人', '隊員', '幹部', '學員', '志工', '家屬', '報案人', '教練', '老師', '先生', '小姐', '女士', '太太', '妻子', '丈夫', '父親', '母親', '爸爸', '媽媽', '哥哥', '姊姊', '姐姐', '弟弟', '妹妹', '兒子', '女兒', '家人', '親友', '朋友', '友人', '同事', '隊友', '緊急聯絡人', '消防', '警察', '指揮所', '留守', '總務', '管理員', 'line', 'all', 'unknown', 'the', 'and']);
const isCommon = (w) => COMMON.has(w) || /^(?:東搜|北搜|中搜|南搜)?第?[\d一二三四五六七八九十]*(?:期|組|隊)?$/.test(w);
const CJK = /^[\u3400-\u9fff]+$/;
const LATIN = /[a-z0-9]/;
const SPLIT = /[\s\-_/|()[\]{}.,:;~!?'"…、。·•【】「」《》〈〉#*+=&@]|\ufe0f|\p{Extended_Pictographic}|(?<=[\u3400-\u9fff])(?=[a-z])|(?<=[a-z])(?=[\u3400-\u9fff])/u;
const given = (n) => (CJK.test(n) && (n.length === 3 || n.length === 4) && !isCommon(n.slice(-2)) ? n.slice(-2) : null);
// 可以在內文裡整份比對的名字：至少兩個字，不是純數字或常用詞
const usable = (w) => w.length >= 2 && /\p{L}/u.test(w) && !isCommon(w);

// ---------- 姓＋稱謂（張隊長、張小明先生、陳姓山友） ----------
const SURNAMES = '王李張陳林黃吳劉蔡楊許鄭謝郭洪邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾游彭詹胡施沈余盧梁趙顏柯翁魏孫戴范方宋鄧杜傅侯曹薛丁卓馬阮董唐溫藍石蔣田康鄒白尤巫姚湯汪龔嚴古黎金童陸夏柳涂塗邵錢伍倪駱麥熊紀程雷甘尹姜辜龍史段凌喬萬錡毛樊俞裴丘闕佘粘冉鄔饒辛蒲';
// 也常當一般用字的姓，只在先生、小姐前面才算。向、和、應、時太容易誤遮（請向隊長回報），不列
const RARE = '任連安關常管包成符官祝區孔韓鐘歐池練易項柏華卜';
// 前面接這些字時是別的詞：下游隊員、對方隊長、謝謝隊長
const NOT_AFTER = { 李: '行', 方: '警對雙我校軍院各地東西南北後前上下遠敵友男女園', 游: '上中下', 謝: '謝感多道', 許: '也或允准', 何: '任如為', 曾: '未不', 程: '工課流行里回去全單', 文: '英中國作語', 段: '階路前後上中下尾一二三四五六七八九十兩', 童: '兒', 史: '歷', 溫: '體失高低保', 康: '健', 伍: '隊', 張: '主開緊兩幾', 金: '基', 林: '森雲樹竹', 石: '落岩', 周: '本下上每', 馬: '羅', 簡: '精', 施: '措設實', 洪: '山防', 孫: '子祖', 葉: '樹落', 雷: '打', 尤: '其', 賴: '依信', 高: '提最', 任: '擔接現前新歷兼曾主責專信', 安: '平保公治早晚午', 關: '有相機海無', 連: '接相', 常: '平經日時正', 管: '主保監', 成: '完達', 官: '警軍法長教', 區: '地山各園營', 白: '明', 池: '電水', 練: '訓教', 易: '容交簡', 項: '事各', 華: '中' };
// 姓開頭的一般詞和地名，不是名字
const PHRASES = '高雄|高山|高繞|高度|高中|高處|林口|林道|林務|林班|林園|林業|林內|林邊|林地|金門|金山|金屬|馬祖|馬公|馬上|石門|石碇|石岡|石頭|白河|白沙|白天|江口|江邊|古道|古坑|古蹟|溫泉|溫度|田中|田尾|方向|方便|方面|方才|張貼|許可|許多|謝謝|何時|何處|何地|黃色|黃昏|藍色|龍潭|龍井|龍山|蘇澳|萬華|萬里|萬丹|萬一|楊梅|鄭重|程序|程度|段落|文件|文化|柳營|夏天|嚴重|嚴格|康復|簡易|簡單|簡報|尤其|游泳|施工|施救|施作|周邊|周圍|周末|周[一二三四五六日]|雷達|雷雨|童軍|連絡|連續|連同|安全|安排|安置|關於|關閉|關心|常見|管理|管制|包括|包含|成員|成功|成立|任務|任何|曾經|曾任|曾是|曾有|董事|洪水|紀錄|紀念|華山|辛苦|凌晨|陸續|程車|羅東|卓溪|卓蘭';
const COURTESY = '先生|小姐|女士|太太|夫人';
// 「小林回報隊長」的「回報」不是名字
const VERBS = '回報|通知|報告|聯絡|連絡|請示|詢問|轉告|告知|協調|感謝|辛苦|麻煩';
const TITLES = '(?:副|代理)?(?:大隊長|中隊長|分隊長|小隊長|隊長|領隊|隊員|組長|組員|班長|分局長|局長|所長|站長|署長|部長|股長|店長|處長|科長|課長|院長|會長|執行長|主任|主委|理事長|總幹事|指揮官|消防員|義消|志工|協作|警員|員警|警官|巡官|巡佐|偵查佐|督察|檢察官|法醫|村長|里長|鄉長|鎮長|市長|縣長|議員|立委|代表|專員|秘書|經理|老闆|董事長|校長|教官|教練|教授|老師|助教|律師|醫師|醫生|護理師|護士|嚮導|司機|師傅|師兄|師姊|師姐|記者|同學|學長|學姊|學姐|學弟|學妹|大哥|大姊|大姐|阿姨|阿嬤|阿公|伯伯|伯父|伯母|叔叔|爺爺|奶奶|媽媽|爸爸|哥哥|弟弟|姊姊|姐姐|妹妹)';
const GIVEN = '[^\\P{Script=Han}的是在跟對請找給由到了說要會去這那擔位個們各兩副姓色衣髮市縣區鄉鎮村局處站所路口校隊組搜救消防警帶叫問等讓把被將就都也已還再沒不而及或與從當助陪扶揹背送接派]';
const one = (list) => `(?:歐陽|司馬|上官|諸葛|張簡|范姜|(?<!(?<![隊組人警官成動])員|(?<![護女博碩])士)林(?<![${NOT_AFTER.林}]林)|${[...list].filter((c) => c !== '林').map((c) => (NOT_AFTER[c] ? `(?<![${NOT_AFTER[c]}])${c}` : c)).join('|')})`;
const ALL = one(SURNAMES + RARE);
// 名字一或兩個字，前面可以再有一個姓（陳林美玉）；職稱前面的最後一字不能是「分、大、中、小」，那是分隊長、大隊長
const NAME = `(?:[${SURNAMES}]?(?!${VERBS})${GIVEN}{1,2}(?<!分|[大中小](?=隊長)|[山溪尾鞍峰湖潭坑](?=[隊組]員)))`;
const GAP = ' {0,3}(?:\\((?=[^()]{1,6}\\)))?';
// 每個群組的名稱都要不同：同名群組在 iOS 16 和較舊的 Android 會讓整個 App 打不開
const TITLED = new RegExp(
  [
    `(?!(?:${PHRASES})(?:${COURTESY}))(?<name1>${ALL}${NAME}??)${GAP}(?<title1>${COURTESY})`,
    `(?<name2>${one(SURNAMES)}|(?!${PHRASES})${one(SURNAMES)}${NAME})${GAP}(?<title2>${TITLES})`,
    `(?<name3>(?![藍白])${one(SURNAMES)})(?<title3>副?隊(?![伍友形列裡內])|[哥姐姊])`,
    `(?<!同|貴|百)(?:(?<sur1>${ALL})姓(?!名|氏)|姓(?<sur2>${ALL}))`,
  ].join('|'),
  'gu',
);
function* titledIn(f) {
  for (const m of f.matchAll(TITLED)) {
    const g = m.groups;
    const name = g.name1 || g.name2 || g.name3;
    const title = (g.title1 || g.title2 || g.title3 || '').replace(/^(副?)隊$/, '$1隊長');
    const sur = g.sur1 || g.sur2;
    const single = !sur && (name.length === 1 || /^(?:歐陽|司馬|上官|諸葛|張簡|范姜)$/.test(name));
    const start = m.index;
    const end = start + m[0].length + (m[0].includes('(') ? 1 : 0);
    // key：同一個人的不同寫法都一樣（張隊、張 隊長 → 張隊長；周大山先生 → 周大山）
    yield { start, end, name, title, sur, single, key: sur ? `${sur}姓` : single ? name + title : name };
  }
}
// 單獨出現也要遮的全名：至少三個字，而且不像地名或日子
const learnable = (t) => !t.sur && !t.single && t.name.length >= 3 && !/^[隊組]員$/.test(t.title) && !/[今明昨]天$/.test(t.name);

const listOf = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const words = (v) => listOf(v).filter((x) => typeof x === 'string').flatMap((x) => x.split(/[\s、,，;；/()（）:：]+/)).filter(Boolean);
const memberWords = (v) => words(v).filter((w) => (CJK.test(w) ? w.length >= 2 && w.length <= 4 && !/[組隊人名員官長]$/.test(w) : /^[A-Za-z]{3,}$/.test(w)) && !isCommon(fold(w)));
const ORG = /(?:派出所|分駐所|分局|分隊|大隊|中隊|警局|消防局|管理處|管理站|工作站|公所|中心|山莊|民宿|山屋|辦公室|協會|醫院)$/;

// 案件裡已知的人：[{ name, role, aliases }]，以及帳號 [{ name, label }]。extra：不在案件文件裡的參與者（非搜救員）
export function caseNames(c, extra = []) {
  const out = [];
  // 一格寫了好幾個人（許小橋、許小河）就拆開；小名跟著第一個
  const add = (name, role, aliases = []) => typeof name === 'string' && name.split(/[、,，;；/\n]/).map((n) => n.trim()).filter(Boolean).forEach((n, i) => out.push({ name: n, role, aliases: i ? [] : aliases }));
  const subjects = typeof c?.subject?.name === 'string' ? c.subject.name.split(/[、,，/]/).filter((x) => x.trim()) : [];
  const nick = words(c?.subject?.nickname);
  if (!subjects.length && nick.length) subjects.push(nick.shift());
  subjects.forEach((n, i) => add(n, 'subject', i ? [] : nick));
  add(c?.reporter?.name, 'reporter');
  for (const n of [...Object.values(c?.aclNames || {}), ...extra]) add(n, 'member');
  for (const t of listOf(c?.teams)) memberWords(t?.members).forEach((n) => add(n, 'member'));
  for (const l of listOf(c?.log)) memberWords(l?.names).forEach((n) => add(n, 'member'));
  for (const p of [...listOf(c?.ipp?.contacts), ...listOf(c?.area?.localContacts)]) if (!ORG.test(String(p?.name || '').trim())) add(p?.name, 'contact');
  const account = (v, label) => typeof v === 'string' && v.trim().length >= 4 && !/^https?:/i.test(v.trim()) && out.push({ name: v.trim(), label });
  account(c?.reporter?.line, 'LINE ID');
  for (const s of listOf(c?.subject?.social)) account(s?.value, '社群帳號');
  return out;
}

const letters = (n) => (n < 26 ? '' : letters(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));
const ROLE = { subject: '失聯者', reporter: '報案人', contact: '聯絡人', member: '隊員', other: '人員' };
const SOMEONE = '某人';

// texts：全部訊息的內容，用來先找出姓＋稱謂的人，代號才會固定
export function createMasker({ known = [], speakers = [], texts = [] }) {
  const people = []; // { id, role, code, names }
  const index = new Map(); // fold 過的字 → { person } 或 { label }；person 是 null 代表有兩個人都叫這個名字
  const speakerOf = new Map();
  const newPerson = (role, name) => {
    const p = { id: people.length, role, code: '', names: [name] };
    people.push(p);
    return p;
  };
  // from：這個字是從哪個發言者的暱稱拆出來的
  const put = (word, person, from = null) => {
    const w = fold(word).trim();
    if (!usable(w)) return;
    const was = index.get(w);
    index.set(w, was && was.person !== person ? { person: null } : { person, from });
  };
  // 名字旁邊常有備註、稱謂或英文名（王曉明（45歲）、林大樹 Tree）：拆開來，每一段都算這個人
  const pieces = (f) => f.split(SPLIT).filter((w) => w && w !== f && !/^\d/.test(w) && !isCommon(w) && (/[^a-z]/.test(w) || w.length >= 3));
  const coreOf = (f) => {
    const plain = f.replace(/\([^)]*\)/g, ' ').trim() || f;
    const seg = plain.split(SPLIT).filter((w) => w && !isCommon(w) && !/^\d/.test(w));
    return seg.find((w) => CJK.test(w) && w.length >= 2 && w.length <= 4) || seg.join(' ') || f;
  };

  // 全名一樣就當同一個人；先放全名，再放只有名字的部分
  const full = new Map();
  for (const k of known) {
    const f = fold(k.name).trim();
    if (k.label) {
      index.set(f, { label: k.label });
      continue;
    }
    const core = coreOf(f);
    if (!full.has(core)) full.set(core, newPerson(k.role, k.name));
    const p = full.get(core);
    for (const w of new Set([f, core, ...pieces(f)])) put(w, p);
    k.aliases?.forEach((a) => put(a, p));
  }
  for (const [f, p] of full) if (given(f) && !full.has(given(f))) put(given(f), p);

  // 發言者：整個暱稱、其中一段、或包含的全名對到唯一一個已知的人，就是同一個人
  const parts = new Map();
  for (const name of speakers) {
    const f = fold(name).trim();
    if (speakerOf.has(f)) continue;
    const seg = f.split(SPLIT).filter((w) => w && w !== f);
    const hits = new Set([f, ...seg].map((w) => index.get(w)?.person).filter(Boolean));
    if (!hits.size) for (const [n, p] of full) if (n.length >= 3 && f.includes(n)) hits.add(p);
    const p = hits.size === 1 ? [...hits][0] : newPerson('member', name);
    if (!p.names.includes(name)) p.names.push(name);
    p.speaks = true;
    speakerOf.set(f, p);
    for (const w of [...seg, given(f)]) if (w && (/[^a-z]/.test(w) || w.length >= 3)) parts.set(w, parts.has(w) && parts.get(w).p !== p ? { p: null } : { p, f });
  }
  for (const [f, p] of speakerOf) if (!index.has(f)) put(f, p, f);
  for (const [w, { p, f }] of parts) if (p && !index.has(w)) put(w, p, f); // 好幾個暱稱都有的字多半不是名字，不用

  const counts = {};
  const total = (role) => people.filter((p) => p.role === role).length;
  const giveCode = (p) => {
    const n = (counts[p.role] = (counts[p.role] ?? -1) + 1);
    p.code = (p.role === 'subject' || p.role === 'reporter') && total(p.role) === 1 ? ROLE[p.role] : `${ROLE[p.role]} ${letters(n)}`;
  };
  people.filter((p) => p.speaks).forEach(giveCode);
  people.filter((p) => !p.code).forEach(giveCode);

  const byFirst = new Map();
  const findable = (w) => byFirst.set(w[0], [...(byFirst.get(w[0]) || []), w].sort((a, b) => b.length - a.length));
  for (const w of index.keys()) findable(w);
  const mentions = [...speakerOf.keys()].sort((a, b) => b.length - a.length);

  // ---------- 人工調整 ----------
  const manual = new Map(); // fold 過的字 → { person } 或 { label }，整份對話都遮
  const manualAt = []; // 只遮一處 { i, start, end, person, label }
  const off = new Set(); // 整份都不要遮的字
  const offAt = new Map(); // 只有這一處不要遮：`i:start:end` → 字
  const keyOf = (s) => `${s.i}:${s.start}:${s.end}`;
  const codeOf = (e) => (e.label ? `〔${e.label}〕` : e.person ? e.person.code + (e.title ? `（${e.title}）` : '') : SOMEONE);

  function nameSpans(f) {
    const out = [];
    for (let at = 0; at < f.length; at++) {
      if (f[at] === '@' && !(at && LATIN.test(f[at - 1]))) {
        const who = mentions.find((n) => f.startsWith(n, at + 1) && !off.has(n));
        const token = who || f.slice(at + 1).match(/^[^\s@,.:;!?()，。]{1,20}/)?.[0];
        if (token && (who || !/^(?:\d|all$|here$|everyone$|所有人|全體|大家)/.test(token)) && !off.has(token)) {
          const hit = who ? null : [...(byFirst.get(token[0]) || [])].find((w) => token.startsWith(w));
          if (!hit) {
            out.push({ start: at + 1, end: at + 1 + token.length, code: who ? speakerOf.get(who).code : SOMEONE, rank: 2 });
            at += token.length;
            continue;
          }
        }
      }
      const w = byFirst.get(f[at])?.find((x) => f.startsWith(x, at) && !off.has(x) && !(LATIN.test(x[0]) && at && LATIN.test(f[at - 1])) && !(LATIN.test(x.at(-1)) && LATIN.test(f[at + x.length] || '')));
      if (!w) continue;
      out.push({ start: at, end: at + w.length, code: codeOf(index.get(w)), rank: 2 });
      at += w.length - 1;
    }
    return out;
  }

  // 姓＋稱謂要看前後文，每一處都重新判斷：有一位「謝隊長」時，「謝謝隊長」仍然不能遮
  const others = new Map(); // key → 人
  const tight = (w) => w.replace(/ /g, '');
  const learnedName = (w) => index.get(w)?.person === others.get(w);
  // 人工調整一個稱呼時，同一個人的其他寫法一起調整
  const personKey = (f) => {
    const t = [...titledIn(f)].find((x) => x.start === 0 && x.end === f.length && others.has(x.key));
    return t ? t.key : others.has(tight(f)) ? tight(f) : f;
  };
  function titledSpans(f, names) {
    const out = [];
    for (const t of titledIn(f)) {
      const { start, end, name, title, key } = t;
      const word = tight(f.slice(start, end));
      // 名單上的人照原本的代號；只有名字一樣、姓不同的是另一個人
      const isKnown = (w) => index.has(w) && index.get(w).person?.role !== 'other';
      if (isKnown(word) || (name && names.some((s) => s.start >= start && s.end <= start + name.length && (s.end - s.start >= 3 || s.end - s.start === name.length) && isKnown(f.slice(s.start, s.end))))) continue;
      if (off.has(key)) continue;
      const changed = manual.get(key);
      if (changed) {
        out.push({ start, end, code: codeOf(changed), rank: 0 });
        continue;
      }
      if (!others.has(key)) {
        others.set(key, newPerson('other', key));
        giveCode(others.get(key));
      }
      if (learnable(t) && !index.has(key)) {
        index.set(key, { person: others.get(key) });
        findable(key);
      }
      out.push({ start, end, code: codeOf({ person: others.get(key), title }), rank: 2 });
    }
    return out;
  }
  for (const t of texts) {
    const f = fold(t);
    titledSpans(f, nameSpans(f));
  }

  function spans({ i = -1, text }) {
    const f = fold(text);
    const names = nameSpans(f);
    const titled = titledSpans(f, names);
    // 「周大山先生」整段是一個代號，裡面的「周大山」不另外算
    const inTitled = (s) => index.get(f.slice(s.start, s.end))?.person?.role === 'other' && titled.some((t) => t.start <= s.start && t.end >= s.end);
    const all = [...patternSpans(f), ...names.filter((s) => !inTitled(s)), ...titled];
    // 「謝隊長」這類稱呼上面已經看過前後文，不能整份直接比對
    for (const [w, e] of manual) if (!others.has(w) || learnedName(w)) for (let at = f.indexOf(w); at >= 0; at = f.indexOf(w, at + w.length)) all.push({ start: at, end: at + w.length, code: codeOf(e), rank: 0 });
    for (const m of manualAt) if (m.i === i) all.push({ start: m.start, end: m.end, code: codeOf(m), rank: 0, pin: true });
    all.sort((a, b) => a.start - b.start || b.end - a.end);
    // 重疊的合成一段，免得露出一半；代號用人工加的優先，再來是固定寫法
    const merged = [];
    for (const s of all) {
      const top = merged.at(-1);
      if (!top || s.start >= top.end) {
        merged.push({ ...s, parts: [s] });
        continue;
      }
      // 人工加的短字剛好在一個更長的名字裡：照長的那個算
      const inside = !s.pin && s.end <= top.end && s.end - s.start < top.end - top.start;
      if (s.rank < top.rank && !inside) Object.assign(top, { code: s.code, rank: s.rank });
      top.pin ||= s.pin;
      top.end = Math.max(top.end, s.end);
      top.parts.push(s);
    }
    const isOff = (s) => !s.pin && (off.has(f.slice(s.start, s.end)) || offAt.has(keyOf({ i, ...s })));
    // 取消一大段時，裡面較短的個資仍然要遮
    const kept = merged.flatMap((s) => (isOff(s) ? s.parts.filter((p) => p.end - p.start < s.end - s.start && !isOff(p)) : [s]));
    const out = [];
    for (const s of kept) if (!out.length || s.start >= out.at(-1).end) out.push({ start: s.start, end: s.end, code: s.code, text: text.slice(s.start, s.end) });
    return out;
  }

  function text(msg) {
    let out = '';
    let at = 0;
    for (const s of spans(msg)) {
      out += msg.text.slice(at, s.start) + s.code;
      at = s.end;
    }
    return out + msg.text.slice(at);
  }

  return {
    spans,
    text,
    // 發言者一律用代號；取消遮蔽的才顯示名字
    speaker(name) {
      const f = fold(name).trim();
      if (manual.has(f)) return codeOf(manual.get(f));
      const p = speakerOf.get(f);
      return p && !off.has(f) ? p.code : text({ text: name });
    },
    people: () => people.map(({ id, code, names }) => ({ id, code, names: [...names] })),
    // text：整份相同的字；at：{ i, start, end } 只遮那一處。person：已有的人的 id 或 'new'；不是人就給 label
    add({ text: word = '', at = null, person = null, label = '' }) {
      const f = fold(word).trim();
      if (!at && !f) return false;
      let who = null;
      if (person === 'new') {
        who = newPerson('member', at ? '' : word.trim());
        giveCode(who);
      } else if (person != null) {
        who = people[person];
        if (!at && !who.names.includes(word.trim())) who.names.push(word.trim());
      }
      const entry = who ? { person: who } : { label: label || '個資' };
      if (at) {
        manualAt.push({ ...at, ...entry, word: f });
        for (const k of offAt.keys()) {
          const [i, s, e] = k.split(':').map(Number);
          if (i === at.i && s < at.end && e > at.start) offAt.delete(k);
        }
      } else {
        // 換掉一個發言者的代號：從他暱稱拆出來的短名一起換
        if (who && speakerOf.has(f)) for (const e of index.values()) if (e.from === f) e.person = who;
        const key = personKey(f);
        manual.set(key, entry);
        off.delete(key);
        for (const [k, w] of offAt) if (w.includes(f)) offAt.delete(k);
      }
      return true;
    },
    // text：整份相同的字都不遮；i、start、end：只有這一處不遮
    remove({ text: word = '', i = null, start, end }) {
      const f = fold(word).trim();
      if (i == null) {
        const key = personKey(f);
        manual.delete(key);
        off.add(key);
        for (let k = manualAt.length - 1; k >= 0; k--) if (manualAt[k].word === f) manualAt.splice(k, 1);
        return;
      }
      for (let k = manualAt.length - 1; k >= 0; k--) if (manualAt[k].i === i && manualAt[k].start < end && manualAt[k].end > start) manualAt.splice(k, 1);
      offAt.set(keyOf({ i, start, end }), f);
    },
  };
}
