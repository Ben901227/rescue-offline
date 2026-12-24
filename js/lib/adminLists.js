// 管理頁的成員名單、使用記錄：搜尋、篩選、計數（純函式，方便測試）

export const PAGE_SIZE = 10;

// 分頁：page 從 1 開始；超出範圍（例如刪掉最後一頁唯一的一位）時退回最近的一頁
export function paginate(list, page = 1, size = PAGE_SIZE) {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return { items: list.slice((p - 1) * size, p * size), page: p, pages, total };
}

const norm = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

// 成員：關鍵字比對名字、Google 名字、email；role 是 'all' 或角色
export function memberMatches(m, { q = '', role = 'all' } = {}) {
  if (role !== 'all' && m?.role !== role) return false;
  const k = norm(q);
  if (!k) return true;
  return [m?.name, m?.googleName, m?.email].some((v) => norm(v).includes(k));
}

export function countByRole(list) {
  const out = { all: 0, admin: 0, staff: 0, member: 0, trainee: 0 };
  for (const m of list || []) {
    out.all++;
    if (m?.role in out) out[m.role]++;
  }
  return out;
}

export function logErrorCount(text) {
  return typeof text === 'string' ? (text.match(/\[錯誤\]/g) || []).length : 0;
}

// 一筆記錄的錯誤數：新格式由手機上傳時算好，舊格式從內文算
export function logErrors(l) {
  if (!l?.split) return logErrorCount(l?.text);
  return Number.isInteger(l.errorCount) && l.errorCount > 0 ? l.errorCount : 0;
}

// 清單上方的說明：搜尋、篩選和數字涵蓋哪些記錄
export function logScope({ total, more, cached }) {
  if (cached) return '現在讀不到雲端，只列出這支手機之前讀過的記錄，可能不完整。';
  if (more) return `只在最近更新的 ${total} 筆記錄中搜尋和計數，更舊的請按「載入更多」。`;
  return total ? `搜尋和計數包含全部 ${total} 筆記錄。` : '';
}

// 「載入更多」：接著上一批往下讀，再把這段時間剛上傳的補到最前面。
// 剛上傳的手機會跳到清單最前面，只往下讀會漏掉它，所以一定要先讀 older、再讀 newer。
// older(cursor)：下一批；newer(since)：更新時間在 since 以後的（含），由新到舊
export async function loadMoreLogs({ logs, cursor }, { older, newer }) {
  const r = await older(cursor);
  const since = logs.find((l) => l.updatedAt)?.updatedAt; // 自己剛寫、還沒送達的那筆沒有時間
  const fresh = since ? await newer(since) : [];
  const seen = new Set();
  return {
    logs: [...fresh, ...logs, ...r.logs].filter((l) => !seen.has(l.id) && seen.add(l.id)),
    cursor: r.cursor || cursor,
    more: r.more,
  };
}

// 按「查看」：回傳全文，note 是內容可能不是最新時要顯示的提示。
// 舊格式的全文就在清單資料裡，不用再讀；listCached 是清單本身來自手機快取
export async function openLog(l, { listCached = false, read } = {}) {
  const snap = l.split ? await read() : null;
  const cached = snap ? snap.metadata.fromCache : listCached;
  if (snap && !snap.exists()) throw new Error(cached ? '現在連不到雲端' : '雲端沒有這份記錄的內容');
  return {
    text: (snap ? snap.data() : l).text || '',
    note: cached ? '現在連不到雲端，這是這支手機上次讀過的內容，可能是舊的。' : '',
  };
}

const toMs = (t) => {
  if (!t) return NaN;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t instanceof Date) return t.getTime();
  return new Date(t).getTime();
};

// 使用記錄：關鍵字比對帳號、手機；filter 是 'all'、'errors'（有錯誤）、'week'（7 天內有上傳）
export function logMatches(l, { q = '', filter = 'all', now = Date.now() } = {}) {
  if (filter === 'errors' && !logErrors(l)) return false;
  if (filter === 'week') {
    const ms = toMs(l?.updatedAt);
    if (!(ms >= now - 7 * 86400000)) return false;
  }
  const k = norm(q);
  if (!k) return true;
  return [l?.account, l?.device, l?.version].some((v) => norm(v).includes(k));
}

export function countLogs(logs, now = Date.now()) {
  const out = { all: 0, errors: 0, week: 0 };
  for (const l of logs || []) {
    out.all++;
    if (logMatches(l, { filter: 'errors', now })) out.errors++;
    if (logMatches(l, { filter: 'week', now })) out.week++;
  }
  return out;
}

// 「加入成員」表單填到已在名單上的人：身分會變低時回傳不能加入的原因，其他情況回傳 null。
// 表單預設是隊員，只想補名字時很容易把幹部降級；要降級請用名單上的按鈕（會先問一次）
const RANK = { trainee: 0, member: 1, staff: 2, admin: 3 };
const LABEL = { admin: '管理員', staff: '幹部', member: '隊員' };
export function addBlocked(cur, role) {
  if (!cur || RANK[role] >= RANK[cur.role]) return null;
  return role === 'trainee' ? `已經是${LABEL[cur.role]}，要改成學員請先移除再加入` : `已經是${LABEL[cur.role]}，要換身分請用下面名單上的按鈕`;
}
