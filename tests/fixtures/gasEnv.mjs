// 在 Node 裡執行合成後的 Apps Script 後端。fetch 由測試決定要接假回應還是本機模擬器，絕不連到外面
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { buildGas } from '../../scripts/build-gas.mjs';

const code = buildGas();

export function loadGas({ fetch, project = 'demo-gas', locked = false }) {
  const store = new Map(project ? [['PROJECT_ID', project]] : []);
  const triggers = [];
  const logs = [];
  const calls = [];
  const log = (...a) => logs.push(a.join(' '));
  let uuid = 0;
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
      fetch(url, o) {
        const call = { url, kind: url.split(':').pop(), body: JSON.parse(o.payload), headers: o.headers };
        calls.push(call);
        const { status, text } = fetch(call);
        return { getResponseCode: () => status, getContentText: () => text };
      },
    },
  });
  vm.runInContext(code, ctx);
  vm.runInContext('globalThis.setClock = (f) => { Date.now = f; };', ctx); // 測試逾時用
  return { ctx, store, triggers, logs, calls };
}

// 接到本機 Firestore 模擬器，用後端身分（略過規則）。Apps Script 的網路呼叫是同步的，所以用 curl
export function emulator({ url, body }) {
  const local = url.replace(/^https:\/\/firestore\.googleapis\.com\//, 'http://127.0.0.1:8085/');
  if (!local.startsWith('http://127.0.0.1:8085/v1/projects/demo-')) throw new Error(`測試不能連到外面：${url}`);
  const out = execFileSync('curl', ['-s', '-g', '-w', '\n%{http_code}', '-X', 'POST', '-H', 'Authorization: Bearer owner', '-H', 'Content-Type: application/json', '--data-binary', '@-', local], { input: JSON.stringify(body), maxBuffer: 5e7 }).toString();
  const i = out.lastIndexOf('\n');
  return { status: Number(out.slice(i + 1)), text: out.slice(0, i) };
}
