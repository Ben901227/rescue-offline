// 請轉接程式（ai-worker/）用 AI 把遮蔽後的對話整理成案件欄位。只送遮蔽後的文字；內容和結果不存、不記錄。
// 失敗時只回代碼（說明在 js/lib/lineAi.js 的 errorText），不丟出原本的錯誤：那可能帶到對話。
import { LINE_AI_URL } from './config.js';
import { auth } from './cloud.js';
import { MODELS } from './lib/lineAi.js';

export const hasLineAi = () => !!LINE_AI_URL;

const LIST_MS = 10000;
const ASK_MS = 120000;

// 不用 AbortSignal.any：iOS 17.4 以前沒有
async function call(path, init, ms, signal) {
  const stop = new AbortController();
  let late = false;
  const quit = () => stop.abort();
  const timer = setTimeout(() => {
    late = true;
    quit();
  }, ms);
  signal?.addEventListener('abort', quit);
  if (signal?.aborted) quit();
  try {
    const res = await fetch(LINE_AI_URL + path, { ...init, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: stop.signal });
    const data = await res.json().catch(() => (stop.signal.aborted ? Promise.reject(new Error('stopped')) : null)); // 錯誤網頁不是 JSON
    if (res.ok && data) return data;
    return { error: typeof data?.error === 'string' ? data.error : 'failed' };
  } catch {
    return { error: signal?.aborted ? 'stopped' : late ? 'timeout' : 'offline' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', quit);
  }
}

// 現在能選的模型編號：open 全部、free 其中的免費版（只能放虛構對話）；連不上回傳 null
export async function openModels() {
  const r = await call('/models', {}, LIST_MS);
  if (!Array.isArray(r?.open)) return null;
  const open = MODELS.map((m) => m.id).filter((id) => r.open.includes(id));
  return { open, free: open.filter((id) => Array.isArray(r.free) && r.free.includes(id)) };
}

// 訊號不好時拿不到憑證，不能說成登入過期：在山上登出就登不回來了
const EXPIRED = ['auth/user-token-expired', 'auth/user-disabled', 'auth/user-not-found', 'auth/invalid-user-token'];
async function loginToken() {
  if (!auth.currentUser) return { error: 'signin' };
  let timer;
  const late = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error('timeout')), LIST_MS);
  });
  try {
    return { ok: await Promise.race([auth.currentUser.getIdToken(), late]) };
  } catch (e) {
    return { error: EXPIRED.includes(e?.code) ? 'signin' : 'offline' };
  } finally {
    clearTimeout(timer);
  }
}

// 回傳 { text, cut } 或 { error }。text 是 JSON，用 js/lib/lineCase.js 的 readJson 讀
export async function extract({ caseId, model, text, signal }) {
  const token = await loginToken();
  if (token.error) return token;
  const r = await call('/extract', { method: 'POST', headers: { Authorization: `Bearer ${token.ok}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ caseId, model, text }) }, ASK_MS, signal);
  return r?.error || typeof r?.text === 'string' ? r : { error: 'failed' };
}
