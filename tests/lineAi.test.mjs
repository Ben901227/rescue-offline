// AI 整理：結果的核對、App 的連線、轉接程式的權限。網路全部是假的，內容全部虛構。
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tidy, mismatches, errorText, pickModel, sentTo, modelOf, MODELS, MAX_TEXT } from '../js/lib/lineAi.js';
import worker from '../ai-worker/index.js';
import { OWNER_EMAIL } from '../js/config.js';
import { PROD_PROJECT, LEGACY_PROJECT, PROD_URL, TEST_HOST } from '../js/lib/site.js';

const none = { times: [], who: [], numbers: [], codes: [] };

test('整理輸出：拿掉程式碼框、條列符號、粗體，時間和小數不受影響', () => {
  assert.equal(tidy('```\n- 08:00 隊員 A：**出發**\n\n2. 09:00 隊員 B：到 7.4K\n```'), '08:00 隊員 A：出發\n09:00 隊員 B：到 7.4K');
  assert.equal(tidy('08:00 隊員 A：出發\r\n7.4K 有痕跡'), '08:00 隊員 A：出發\n7.4K 有痕跡');
  assert.equal(tidy(undefined), '');
});

test('核對：對話裡沒有的數字、代號，和對不上的時間', () => {
  const source = '08:00 隊員 A：消防局 8 人到\n09:05 隊員 B：在 24.1234, 121.2345，9 點 50 分看到，電話〔電話〕\n09:10 隊員 B：找到失聯者了';
  assert.deepEqual(mismatches(source, '8:00 隊員A：消防局８人\n09:05 隊員 B：09:50 看到，24.1234, 121.2345〔電話〕\n09:10 隊員 B：找到失聯者'), none);
  assert.deepEqual(mismatches(source, '08:00 隊員 A：消防局 6 人\n09:06 隊員 K：24.1243〔地址〕'), { times: ['09:06'], who: [], numbers: ['6', '24.1243'], codes: ['隊員 K', '〔地址〕'] });
});

const diff = (a, b) => Object.fromEntries(Object.entries(mismatches(a, b)).filter(([, v]) => v.length));

test('核對：訊息時間不能當成內容的根據；時刻整個一起比', () => {
  assert.deepEqual(diff('07:00 隊員 A：6 人出發\n09:30 隊員 B：到了', '07:00 隊員 A：9 人出發'), { numbers: ['9'] });
  assert.deepEqual(diff('12:40 隊員 A：預計 14:30 到\n14:00 隊員 B：好', '12:40 隊員 A：預計 14:00 到'), { times: ['14:00'] });
  assert.deepEqual(diff('12:40 隊員 A：預計 14:30 到，15 米', '12:40 隊員 A：預計 15:30 到，15 米'), { times: ['15:30'] });
  assert.deepEqual(diff('08:00 隊員 A：下午兩點半集合，9 點 50 分看到，0930 出發', '08:00 隊員 A：14:30 集合，09:50 看到，09:30 出發'), {});
});

test('核對：人數變了、負號不見要抓到；換寫法不要亂提醒', () => {
  assert.deepEqual(diff('08:00 隊員 A：一組 6 人', '08:00 隊員 A：一組 1 人'), { numbers: ['1'] });
  assert.deepEqual(diff('08:00 隊員 A：氣溫 -5 度', '08:00 隊員 A：氣溫 5 度'), { numbers: ['5'] });
  assert.deepEqual(diff('08:00 隊員 A：三個人在 2,850 公尺，零下五度，兩百米外，24.1234,121.2345', '08:00 隊員 A：3 人在 2850 米，-5 度，200 公尺外，24.1234, 121.2345'), {});
  assert.deepEqual(diff('08:00 隊員 A：2850 米，一千五百八十公尺', '08:00 隊員 A：2,850 公尺，1580 米，有一點冷'), {});
  assert.equal(tidy('-5 度\n-08:00 隊員 A：好'), '-5 度\n08:00 隊員 A：好');
});

test('核對：憑空出現的失聯者、換了發言的人', () => {
  assert.deepEqual(diff('08:00 隊員 A：人員 A 找到水瓶', '08:00 隊員 A：失聯者找到水瓶'), { codes: ['失聯者'] });
  assert.deepEqual(diff('08:00 隊員 A：出發\n09:00 隊員 B：到了', '08:00 隊員 B：出發\n09:00 隊員 B：到了'), { who: ['08:00 隊員 B'] });
  assert.deepEqual(diff('08:00 報案人：他穿紅外套\n08:00 隊員 A：收到', '08:00 報案人：他穿紅外套'), {});
});

test('每個錯誤代碼都有說明，不認得的用一般說明', () => {
  for (const c of ['offline', 'signin', 'denied', 'long', 'slow', 'quota', 'credit', 'free', 'busy', 'off', 'timeout', 'empty']) assert.notEqual(errorText(c), errorText('failed'), c);
  assert.equal(errorText('constructor'), errorText('failed'));
});

// ---------- 轉接程式 ----------
const ORIGIN = new URL(PROD_URL).origin;
const token = (c = {}) => `x.${Buffer.from(JSON.stringify({ aud: PROD_PROJECT, email: 'a@example.com', sub: 'u1', ...c })).toString('base64url')}.y`;
const str = (v) => ({ stringValue: v });
const ok = { choices: [{ message: { content: '08:00 隊員 A：出發' }, finish_reason: 'stop' }] };
let docs, sent, runs, gemini, logs;
const env = (more) => ({ AI: { run: async (...a) => (runs.push(a), ok) }, GEMINI_PAID: 'yes', GEMINI_KEY: 'test-key', ...more });
const realFetch = globalThis.fetch;
beforeEach(() => {
  docs = { 'members/a%40example.com': { role: str('staff') }, 'cases/demo': {} };
  sent = [];
  runs = [];
  logs = 0;
  gemini = () => Response.json(ok);
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    sent.push({ url: u, init });
    if (u.host.startsWith('generativelanguage.')) return gemini();
    assert.equal(u.host.split('.')[0], 'firestore');
    const d = docs[u.pathname.split('/documents/')[1]];
    return typeof d === 'number' ? new Response('{}', { status: d }) : d ? Response.json({ fields: d }) : new Response('{}', { status: 404 });
  };
  for (const k of ['log', 'error', 'warn', 'info']) {
    const old = console[k];
    console[k] = () => logs++;
    restore.push(() => (console[k] = old));
  }
});
const restore = [];
afterEach(() => {
  globalThis.fetch = realFetch;
  restore.splice(0).forEach((f) => f());
});

async function post(body = {}, { headers = {}, e = env(), auth = token() } = {}) {
  const text = JSON.stringify({ caseId: 'demo', model: 'gpt-oss-120b', text: '08:00 隊員 A：出發', ...body });
  const res = await worker.fetch(new Request('https://ai.test/extract', { method: 'POST', headers: { Origin: ORIGIN, Authorization: `Bearer ${auth}`, 'Content-Length': String(Buffer.byteLength(text)), ...headers }, body: text }), e);
  return { status: res.status, ...(res.headers.get('Content-Type') ? await res.json() : {}) };
}

test('幹部可以整理：兩家都通，文字不放在網址，也不寫記錄', async () => {
  assert.deepEqual(await post(), { status: 200, text: '08:00 隊員 A：出發', cut: false });
  assert.equal(runs[0][0], '@cf/openai/gpt-oss-120b');
  assert.match(runs[0][1].messages[1].content, /隊員 A：出發/);
  assert.equal((await post({ model: 'gemini-3.5-flash-lite' })).status, 200);
  const g = sent.find((s) => s.url.host.startsWith('generativelanguage.'));
  assert.equal(JSON.parse(g.init.body).model, 'gemini-3.5-flash-lite');
  assert.ok(sent.every((s) => !decodeURIComponent(s.url.href).includes('出發') && !s.url.href.includes('test-key')));
  assert.equal(logs, 0);
});

test('權限和 App 一樣：帶隊官只有切換之後、還沒結案才可以', async () => {
  const me = 'members/a%40example.com';
  const lead = { aclLeaders: { arrayValue: { values: [str('p1')] } } };
  docs[me] = { role: str('member'), personId: str('p1') };
  docs['cases/demo'] = lead;
  assert.equal((await post()).error, 'denied');
  docs['settings/access'] = { cases: str('restricted') };
  assert.equal((await post()).status, 200);
  docs['cases/demo'] = { ...lead, closedAtMs: { nullValue: null } };
  assert.equal((await post()).status, 200);
  docs['cases/demo'] = { ...lead, closedAtMs: { integerValue: '1' } };
  assert.equal((await post()).error, 'denied');
  docs['cases/demo'] = {};
  docs[me] = { role: str('member') };
  assert.equal((await post()).error, 'denied');
  docs[me] = undefined;
  assert.equal((await post()).error, 'denied');
  assert.equal((await post({}, { auth: token({ email: OWNER_EMAIL.toUpperCase() }) })).status, 200);
  assert.equal(runs.length, 3);
});

test('登入不對、案件讀不到、別的專案：都不會呼叫模型', async () => {
  for (const auth of ['abc', token({ aud: 'other' }), token({ email: '' }), token({ sub: undefined })]) assert.equal((await post({}, { auth })).error, 'signin');
  docs['cases/demo'] = 403;
  assert.equal((await post()).error, 'denied');
  docs['cases/demo'] = 401;
  assert.equal((await post({}, { auth: token({ email: OWNER_EMAIL }) })).error, 'signin');
  docs['cases/demo'] = 500;
  assert.equal((await post()).status, 503);
  docs['cases/demo'] = undefined;
  assert.equal((await post()).error, 'denied');
  assert.equal((await post({ caseId: '../members/x' })).status, 400);
  assert.equal(runs.length, 0);
});

test('來源、長度、模型、次數不對會擋下', async () => {
  assert.equal((await post({}, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await post({ text: 'あ'.repeat(MAX_TEXT + 1) })).error, 'long');
  assert.equal((await post({}, { headers: { 'Content-Length': '999999' } })).error, 'long');
  assert.equal((await post({ model: 'other' })).status, 400);
  assert.equal((await post({ text: ' ' })).status, 400);
  assert.equal((await post({}, { e: env({ LIMITER: { limit: async ({ key }) => ({ success: key !== 'u1' }) } }) })).error, 'slow');
  assert.equal(runs.length, 0);
});

test('Gemini 沒有打開付費開關就不能用，也不會列出來', async () => {
  const off = env({ GEMINI_PAID: 'no' });
  assert.equal((await post({ model: 'gemini-3.1-flash-lite' }, { e: off })).error, 'off');
  assert.ok(!sent.some((s) => s.url.host.startsWith('generativelanguage.')));
  const list = async (e) => (await worker.fetch(new Request('https://ai.test/models', { headers: { Origin: ORIGIN } }), e)).json();
  assert.deepEqual(await list(off), { open: ['gpt-oss-120b'], free: [] });
  assert.deepEqual(await list(env()), { open: MODELS.map((m) => m.id), free: [] });
});

test('Gemini 免費版：只有測試站、測試資料庫能用，正式站看不到也送不出去', async () => {
  const e = env({ GEMINI_PAID: 'test' });
  const model = 'gemini-3.5-flash-lite';
  const headers = { Origin: `https://${TEST_HOST}` };
  const auth = token({ aud: LEGACY_PROJECT });
  const google = () => sent.filter((s) => s.url.host.startsWith('generativelanguage.')).length;
  const list = async (origin, x = e) => (await worker.fetch(new Request('https://ai.test/models', { headers: { Origin: origin } }), x)).json();
  assert.deepEqual(await list(ORIGIN), { open: ['gpt-oss-120b'], free: [] });
  assert.deepEqual(await list(headers.Origin), { open: MODELS.map((m) => m.id), free: MODELS.filter((m) => m.by === 'Google').map((m) => m.id) });
  assert.deepEqual((await list(headers.Origin, env({ GEMINI_PAID: 'test', GEMINI_KEY: undefined }))).open, ['gpt-oss-120b']);
  assert.equal((await post({ model }, { e, auth })).error, 'off'); // 正式站網址
  assert.equal((await post({ model }, { e, headers })).error, 'off'); // 正式資料庫的帳號
  assert.equal(google(), 0);
  assert.equal((await post({ model }, { e, headers, auth })).status, 200);
  assert.equal(google(), 1);
  gemini = () => new Response('', { status: 429 });
  assert.equal((await post({ model }, { e, headers, auth })).error, 'free');
});

test('選 AI：記得選過的；關掉了就回到第一個開放的；寫清楚會送到哪裡', () => {
  const all = MODELS.map((m) => m.id);
  assert.equal(pickModel(all, null), 'gpt-oss-120b');
  assert.equal(pickModel(all, 'gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
  assert.equal(pickModel(['gpt-oss-120b'], 'gemini-3.5-flash-lite'), 'gpt-oss-120b');
  assert.equal(pickModel([], 'gpt-oss-120b'), null);
  assert.equal(pickModel(null, null), null);
  assert.doesNotMatch(sentTo(null), /Google/);
  for (const m of MODELS) assert.equal(/Google/.test(sentTo(modelOf(m.id))), m.by === 'Google');
});

test('服務商出錯：只回代碼，不帶原本的訊息', async () => {
  const bad = (message) => env({ AI: { run: async () => { throw new Error(message); } } });
  assert.deepEqual(await post({}, { e: bad('3036: You have used up your daily free allocation') }), { status: 429, error: 'quota' });
  assert.deepEqual(await post({}, { e: bad('隊員 A：出發') }), { status: 429, error: 'busy' });
  gemini = () => new Response('隊員 A：出發', { status: 429 });
  assert.deepEqual(await post({ model: 'gemini-3.5-flash-lite' }), { status: 502, error: 'busy' });
  gemini = () => new Response('隊員 A：出發', { status: 402 });
  assert.deepEqual(await post({ model: 'gemini-3.5-flash-lite' }), { status: 502, error: 'credit' });
  gemini = () => new Response('隊員 A：出發');
  assert.deepEqual(await post({ model: 'gemini-3.5-flash-lite' }), { status: 502, error: 'failed' });
  assert.deepEqual(await post({}, { e: env({ AI: { run: async () => ({ choices: [{ message: { content: ' ' } }] }) } }) }), { status: 502, error: 'empty' });
  assert.equal(logs, 0);
});

test('不同的回應格式、被截斷', async () => {
  const run = async (r) => post({}, { e: env({ AI: { run: async () => r } }) });
  assert.deepEqual(await run({ response: '好' }), { status: 200, text: '好', cut: false });
  assert.deepEqual(await run({ status: 'incomplete', output: [{ type: 'reasoning', content: [{ text: '想' }] }, { type: 'message', content: [{ text: '好' }] }] }), { status: 200, text: '好', cut: true });
  for (const why of ['length', 'content_filter']) assert.equal((await run({ choices: [{ message: { content: '好' }, finish_reason: why }] })).cut, true);
});

test('公開的設定裡沒有金鑰；免費版只開給測試站', () => {
  const conf = readFileSync(new URL('../ai-worker/wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(conf, /"GEMINI_PAID": "test"/);
  assert.match(conf, /"observability": \{ "enabled": false \}/);
  assert.doesNotMatch(conf, /GEMINI_KEY|AIza/);
});
