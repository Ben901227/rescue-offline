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
  const out = { all: 0, admin: 0, member: 0, trainee: 0 };
  for (const m of list || []) {
    out.all++;
    if (m?.role in out) out[m.role]++;
  }
  return out;
}

export function logErrorCount(text) {
  return typeof text === 'string' ? (text.match(/\[錯誤\]/g) || []).length : 0;
}

const toMs = (t) => {
  if (!t) return NaN;
  if (typeof t.toMillis === 'function') return t.toMillis();
  if (t instanceof Date) return t.getTime();
  return new Date(t).getTime();
};

// 使用記錄：關鍵字比對帳號、手機；filter 是 'all'、'errors'（有錯誤）、'week'（7 天內有上傳）
export function logMatches(l, { q = '', filter = 'all', now = Date.now() } = {}) {
  if (filter === 'errors' && !logErrorCount(l?.text)) return false;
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
