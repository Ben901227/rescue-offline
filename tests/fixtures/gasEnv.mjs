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
    const call = { url, kind: url.split(':').pop(), body: JSON.parse(o.payload), headers: o.headers };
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
