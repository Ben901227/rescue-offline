// LINE 整理的 AI 轉接程式（Cloudflare Worker）。設定步驟在 ai-worker/README.md。
// 金鑰只放在這裡；App 只送登入憑證、案件編號、模型和遮蔽後的文字。
// 文字與整理結果不保存、不寫進記錄：這個檔案不能用 console，錯誤也只回代碼，不帶服務商或資料庫的回應。
import { OWNER_EMAIL } from '../js/config.js';
import { PROD_HOST, TEST_HOST, PROD_PROJECT, LEGACY_PROJECT } from '../js/lib/site.js';
import { caseCaps } from '../js/lib/caseAccess.js';
import { MODELS, MAX_TEXT, modelOf } from '../js/lib/lineAi.js';
import { rulesFor } from '../js/lib/lineCase.js';

const ORIGINS = [`https://${PROD_HOST}`, `https://${TEST_HOST}`];
const PROJECTS = [PROD_PROJECT, LEGACY_PROJECT];
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const MAX_BODY = 200000; // 位元組。中文一個字 3 個位元組，再加上跳脫字元
const MODEL_MS = 110000;
const DB_MS = 10000;

class Refuse extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
const refuse = (status, code) => {
  throw new Refuse(status, code);
};

// Gemini 免費版（GEMINI_PAID 是 "test"）會拿內容去訓練，只給測試站
const isFree = (model, env) => model.by === 'Google' && env.GEMINI_PAID === 'test';
const isOpen = (model, env, origin) => (model.by === 'Google' ? !!env.GEMINI_KEY && (env.GEMINI_PAID === 'yes' || (isFree(model, env) && origin === `https://${TEST_HOST}`)) : !!env.AI);

// ---------- 權限 ----------
// 只讀出憑證寫的專案和帳號，不在這裡驗簽章：接著用同一個憑證去讀 Firestore，簽章不對或過期就讀不到
function claims(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (x) => x.charCodeAt(0))));
    if (PROJECTS.includes(c.aud) && typeof c.email === 'string' && c.email && typeof c.sub === 'string' && c.sub) return { project: c.aud, email: c.email.toLowerCase(), uid: c.sub };
  } catch {
    // 不是登入憑證
  }
  return refuse(401, 'signin');
}

async function read(project, token, path, fields, optional) {
  const mask = fields.map((f) => `mask.fieldPaths=${f}`).join('&');
  let res;
  try {
    res = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/${path}?${mask}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(DB_MS) });
    if (res.ok) return (await res.json()).fields || {};
  } catch {
    return refuse(503, 'failed');
  }
  if (res.status === 404 && optional) return null;
  if (res.status === 401) return refuse(401, 'signin');
  return refuse(...(res.status === 403 || res.status === 404 ? [403, 'denied'] : [503, 'failed']));
}

// 和 App 的 caps(c).manage 同一個判斷（js/lib/caseAccess.js）
async function authorize(token, caseId) {
  const { project, email, uid } = claims(token);
  const [me, c, access] = await Promise.all([
    read(project, token, `members/${encodeURIComponent(email)}`, ['role', 'personId'], true),
    read(project, token, `cases/${encodeURIComponent(caseId)}`, ['aclLeaders', 'closedAtMs']),
    read(project, token, 'settings/access', ['cases'], true),
  ]);
  const closed = c.closedAtMs;
  const caps = caseCaps(
    { role: email === OWNER_EMAIL ? 'admin' : me?.role?.stringValue, pid: me?.personId?.stringValue, restricted: access?.cases?.stringValue === 'restricted', practice: false },
    { aclLeaders: (c.aclLeaders?.arrayValue?.values || []).map((v) => v.stringValue), closedAtMs: closed && !('nullValue' in closed) ? Number(Object.values(closed)[0]) : null },
  );
  if (!caps.manage) refuse(403, 'denied');
  return { uid, project };
}

// ---------- 模型 ----------
// 不同模型的回應格式不一樣：對話格式、單一文字、分段輸出
function answer(r) {
  const c = r?.choices?.[0];
  // 不是正常結束（太長、被內容過濾擋下…）都算沒寫完
  if (c) return { text: c.message?.content, cut: !!c.finish_reason && c.finish_reason !== 'stop' };
  if (typeof r?.response === 'string') return { text: r.response, cut: false };
  const parts = (Array.isArray(r?.output) ? r.output : []).filter((o) => o?.type === 'message').flatMap((o) => o.content || []);
  return { text: parts.map((p) => p?.text || '').join(''), cut: r?.status === 'incomplete' };
}

async function ask(model, text, env) {
  const body = { messages: [{ role: 'system', content: rulesFor(model) }, { role: 'user', content: `對話：\n${text}` }], max_tokens: 16000, temperature: 0.2 };
  if (model.by !== 'Google') {
    try {
      return answer(await env.AI.run(model.upstream, body));
    } catch (e) {
      // 3036：Workers AI 每天的免費額度用完
      const why = `${e?.code ?? ''} ${e?.message ?? ''}`;
      return refuse(429, /\b3036\b|daily free allocation/i.test(why) ? 'quota' : 'busy');
    }
  }
  const res = await fetch(GEMINI, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.GEMINI_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model.upstream, ...body }),
    signal: AbortSignal.timeout(MODEL_MS),
  });
  if (res.status === 429 && isFree(model, env)) refuse(429, 'free');
  if (res.status === 402) refuse(502, 'credit'); // 預付的額度用完
  if (!res.ok) refuse(502, res.status === 429 || res.status === 503 ? 'busy' : 'failed');
  return answer(await res.json());
}

async function withLimit(work, ms) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Refuse(504, 'timeout')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// ---------- 進入點 ----------
async function extract(req, env, origin) {
  const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1] || refuse(401, 'signin');
  const size = Number(req.headers.get('Content-Length'));
  if (!size || size > MAX_BODY) refuse(413, 'long');
  const b = await req.json().catch(() => null);
  const caseId = typeof b?.caseId === 'string' ? b.caseId : '';
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  const model = modelOf(b?.model);
  if (!model || !text || !caseId || caseId.length > 200 || /^\.{1,2}$|\//.test(caseId)) refuse(400, 'failed');
  if (text.length > MAX_TEXT) refuse(413, 'long');
  const { uid, project } = await authorize(token, caseId);
  if (!isOpen(model, env, origin) || (isFree(model, env) && project !== LEGACY_PROJECT)) refuse(409, 'off');
  if (env.LIMITER && !(await env.LIMITER.limit({ key: uid })).success) refuse(429, 'slow');
  const out = await withLimit(ask(model, text, env), MODEL_MS + 2000);
  if (typeof out.text !== 'string' || !out.text.trim()) refuse(502, 'empty');
  return out;
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin');
    if (!ORIGINS.includes(origin)) return new Response(null, { status: 403 });
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '3600' } });
    const reply = (data, status = 200) => Response.json(data, { status, headers });
    try {
      const { pathname } = new URL(req.url);
      if (req.method === 'GET' && pathname === '/models') {
        const list = MODELS.filter((m) => isOpen(m, env, origin));
        return reply({ open: list.map((m) => m.id), free: list.filter((m) => isFree(m, env)).map((m) => m.id) });
      }
      if (req.method === 'POST' && pathname === '/extract') return reply(await extract(req, env, origin));
      return reply({ error: 'failed' }, 404);
    } catch (e) {
      if (e instanceof Refuse) return reply({ error: e.code }, e.status);
      return reply({ error: e?.name === 'TimeoutError' ? 'timeout' : 'failed' }, 502);
    }
  },
};
