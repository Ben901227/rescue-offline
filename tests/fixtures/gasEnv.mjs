// 在 Node 裡執行合成後的 Apps Script 後端。fetch 由測試決定要接假回應還是本機模擬器，絕不連到外面
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { buildGas } from '../../scripts/build-gas.mjs';

const code = buildGas();

// daily：要測每日工作時設成 true；平常當成今天已經做過，測試結果才不會隨執行的時間改變
export function loadGas({ fetch, project = 'demo-gas', locked = false, daily = false }) {
  const store = new Map(project ? [['PROJECT_ID', project]] : []);
  if (!daily) store.set('DAILY', '{"day":"9999-12-31","left":[],"tries":0}');
  const triggers = [];
  const logs = [];
  const calls = [];
  const log = (...a) => logs.push(a.join(' '));
  let uuid = 0;
  const request = (url, o) => {
    const call = { url, kind: url.split(':').pop(), body: o.payload ? JSON.parse(o.payload) : null, headers: o.headers };
    calls.push(call);
    const { status, text } = fetch(call);
    return { getResponseCode: () => status, getContentText: () => text };
  };
  const ctx = vm.createContext({
    console: { log, warn: log, error: log },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => store.get(k) ?? null, setProperty: (k, v) => void store.set(k, String(v)) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !locked, releaseLock() {} }) },
    ScriptApp: {
      getOAuthToken: () => 'T',
      getProjectTriggers: () => [...triggers],
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (f) => ({ timeBased: () => ({ everyMinutes: (m) => ({ create: () => triggers.push({ f, m, getHandlerFunction: () => f }) }) }) }),
    },
    Utilities: { getUuid: () => `${Date.now()}-${process.pid}-${Math.random()}-${uuid++}` },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (text) => ({ setMimeType: () => text }) },
    UrlFetchApp: {
      fetch: request,
      fetchAll: (list) => list.map(({ url, ...o }) => request(url, o)),
    },
  });
  vm.runInContext(code, ctx);
  vm.runInContext('globalThis.setClock = (f) => { Date.now = f; };', ctx); // 測試逾時用
  return { ctx, store, triggers, logs, calls };
}

const LOCAL = 'http://127.0.0.1:8085/';

// 接到本機 Firestore 模擬器，用後端身分（略過規則）。Apps Script 的網路呼叫是同步的，所以用 curl
export function emulator({ url, body }) {
  const local = url.replace(/^https:\/\/firestore\.googleapis\.com\//, LOCAL);
  if (!local.startsWith(`${LOCAL}v1/projects/demo-`)) throw new Error(`測試不能連到外面：${url}`);
  const out = execFileSync('curl', ['-s', '-g', '-w', '\n%{http_code}', '-X', 'POST', '-H', 'Authorization: Bearer owner', '-H', 'Content-Type: application/json', '--data-binary', '@-', local], { input: JSON.stringify(body), maxBuffer: 5e7 }).toString();
  const i = out.lastIndexOf('\n');
  return { status: Number(out.slice(i + 1)), text: out.slice(0, i) };
}

// 後端執行到一半時，模擬別人剛好改了一份文件（fields 是 REST 格式）
export function changeNow(project, path, fields) {
  const root = `projects/${project}/databases/(default)/documents`;
  const r = emulator({ url: `${LOCAL}v1/${root}:commit`, body: { writes: [{ update: { name: `${root}/${path}`, fields }, updateMask: { fieldPaths: Object.keys(fields) } }] } });
  if (r.status !== 200) throw new Error(r.text);
}

// Firebase 發送的假回應，不會真的發出。sent 記下每一則；answer(編號) 可以回傳 [狀態碼, 錯誤代碼]。其他的都接到本機模擬器
export const isPush = (call) => call.url.startsWith('https://fcm.googleapis.com/');
export function fakeFcm(answer = () => null) {
  const sent = [];
  const fetch = (call) => {
    if (!isPush(call)) return emulator(call);
    const { fid, data } = call.body.message;
    sent.push({ fid, ...data, project: call.url.split('/')[5], check: call.body.validate_only === true });
    const [status, errorCode] = answer(fid) || [200];
    if (status === 200) return { status, text: '{"name":"x"}' };
    return { status, text: JSON.stringify({ error: { status: 'X', message: `內部說明 ${fid}`, details: errorCode ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] : [] } }) };
  };
  return { sent, fetch };
}

// 假的 Google 表單，資料都在記憶體。titles：題目文字，編號是 q0、q1…；add 模擬家屬送出一份。fail 可以讓某些呼叫失敗
export const isForm = (call) => call.url.startsWith('https://forms.googleapis.com/');
export function fakeForm(titles, { id = 'form-1', rest = emulator, pageSize = 100 } = {}) {
  const responses = [];
  const form = { responses, fail: () => null, asked: [] };
  form.add = (answers, { rid = `r${responses.length + 1}`, at = new Date().toISOString() } = {}) => {
    responses.push({ responseId: rid, createTime: at, lastSubmittedTime: at, answers: Object.fromEntries(Object.entries(answers).map(([t, v]) => {
      const questionId = `q${titles.indexOf(t)}`;
      return [questionId, { questionId, textAnswers: { answers: [v].flat().map((value) => ({ value })) } }];
    })) });
    return rid;
  };
  const answer = (url) => {
    const u = new URL(url);
    const path = u.pathname.replace('/v1/forms/', '').split('/');
    if (path[0] !== id) return { status: 404, body: { error: { message: '內部說明' } } };
    if (path.length === 1) return { status: 200, body: { formId: id, items: [{ title: '說明', textItem: {} }, ...titles.map((title, i) => ({ title, questionItem: { question: { questionId: `q${i}` } } }))] } };
    if (path.length === 3) {
      const one = responses.find((r) => r.responseId === path[2]);
      return one ? { status: 200, body: one } : { status: 404, body: {} };
    }
    const since = /^timestamp >= (\S+Z)$/.exec(u.searchParams.get('filter'))[1];
    const list = responses.filter((r) => Date.parse(r.lastSubmittedTime) >= Date.parse(since));
    const from = Number(u.searchParams.get('pageToken') || 0);
    return { status: 200, body: { responses: list.slice(from, from + pageSize), ...(from + pageSize < list.length ? { nextPageToken: String(from + pageSize) } : {}) } };
  };
  form.fetch = (call) => {
    if (!isForm(call)) return rest(call);
    form.asked.push(call.url);
    const { status, body } = form.fail(call.url) || answer(call.url);
    return { status, text: JSON.stringify(body) };
  };
  return form;
}
