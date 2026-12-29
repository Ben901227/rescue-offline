// 不留快取的讀寫：保險個資與簽名直接連 Firestore，不經過 SDK，才不會進手機的離線資料庫，也不會被排隊晚點自動送出。
// 用目前登入的身分，能讀寫什麼仍由 firestore.rules 決定。
//
// 失敗時丟出 SensitiveError，只有 kind 和固定的說明，不帶路徑、內容或原本的錯誤（會進使用記錄）：
//   offline  連不上。寫入時代表還沒送出，一定沒有寫進去
//   denied   沒登入、帳號已換人，或規則不允許
//   exists   create 的文件已經存在，整批都沒有寫
//   server   其他原因被拒絕，寫入時整批都沒有寫。busy 是 true 時只是暫時忙線或額度用完，之後可以再試
//   unknown  只有寫入會有：已經送出，但不知道有沒有寫成功。要先讀回來確認，不能直接當成失敗或成功，也不能盲目重送
import { FIREBASE } from './config.js';
import { auth } from './cloud.js';
import { encodeFields, decodeFields } from './lib/restValue.js';

const MESSAGES = {
  offline: '目前連不上網路',
  denied: '沒有權限',
  exists: '資料已經存在',
  server: '伺服器沒有接受',
  unknown: '不確定有沒有送出',
};
export class SensitiveError extends Error {
  constructor(kind, busy = false) {
    super(MESSAGES[kind]);
    this.name = 'SensitiveError';
    this.kind = kind;
    this.busy = busy;
  }
}
const fail = (kind, busy) => {
  throw new SensitiveError(kind, busy);
};
const isBusy = (status) => status >= 500 || status === 408 || status === 429;

const rootName = () => `projects/${FIREBASE.projectId}/databases/(default)/documents`;
// 文件路徑：集合與文件編號成對，不能有空的或會往上一層的部分
function segments(path) {
  const parts = typeof path === 'string' ? path.split('/') : [];
  return parts.length && parts.length % 2 === 0 && parts.every((s) => s && s !== '.' && s !== '..') ? parts : fail('server');
}

// 還是同一個人登入才繼續，回傳這個人
const sameUser = (uid) => (auth.currentUser && auth.currentUser.uid === uid ? auth.currentUser : fail('denied'));

// 送出一次。sent 記錄是否已經交給網路：之後才出錯，寫入的結果就不明。
// 從頭到尾只用一開始的那個人（sent.uid），中途換人登入就停下來
async function request(url, init, uid, signal, sent) {
  if (navigator.onLine === false) fail('offline');
  await auth.authStateReady?.(); // 剛開 App 時還沒讀到登入狀態，不能當成沒登入
  sent.uid = uid || auth.currentUser?.uid || fail('denied');
  for (let again = false; ; again = true) {
    let token;
    const user = sameUser(sent.uid);
    try {
      token = await user.getIdToken(again);
    } catch (e) {
      // 帳號確定不能用了才算沒有權限；其他（斷線、要求太多次）之後再試就好
      fail(['auth/user-token-expired', 'auth/user-disabled', 'auth/user-not-found', 'auth/invalid-user-token'].includes(e?.code) ? 'denied' : 'offline');
    }
    sameUser(sent.uid); // 等憑證時換人登入
    if (signal.aborted) fail('offline'); // 已經回報逾時，不能再送出去
    sent.yes = true;
    const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` }, cache: 'no-store', signal });
    if (res.status !== 401 || again) return res;
    sent.yes = false; // 憑證過期，伺服器沒有處理這次的內容：換新的再試一次
  }
}

// 有時間限制地執行；任何不是 SensitiveError 的錯誤都換成固定的種類，不讓原本的訊息跑出去
async function limited(ms, work, lost) {
  const stop = new AbortController();
  const sent = { yes: false };
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error('timeout'));
    }, ms);
  });
  try {
    return await Promise.race([work(stop.signal, sent), late]);
  } catch (e) {
    throw e instanceof SensitiveError ? e : new SensitiveError(sent.yes ? lost : 'offline');
  } finally {
    clearTimeout(timer);
  }
}

// 讀一份文件，不存在是 null。時間欄位讀出來是字串。
//   uid：只允許這個帳號讀，換人登入就是 denied
export function readSensitive(path, { ms = 10000, uid } = {}) {
  return limited(ms, async (signal, sent) => {
    const url = `https://firestore.googleapis.com/v1/${rootName()}/${segments(path).map(encodeURIComponent).join('/')}`;
    const res = await request(url, {}, uid, signal, sent);
    if (res.status === 404) return null;
    if (res.status === 401 || res.status === 403) fail('denied');
    if (!res.ok) fail('server', isBusy(res.status));
    let body;
    try {
      body = await res.json();
    } catch (e) {
      fail(e instanceof SyntaxError ? 'server' : 'offline'); // 收到一半斷線是 offline
    }
    sameUser(sent.uid); // 讀到的是前一個人的資料，不能交給下一個人的畫面
    return decodeFields(body.fields);
  }, 'offline');
}

// 列出一個集合的全部文件，只讀 fields 這些欄位，回傳 [{ id, data }]
export function listSensitive(collectionId, fields, { ms = 20000, uid } = {}) {
  return limited(ms, async (signal, sent) => {
    const url = `https://firestore.googleapis.com/v1/${rootName()}:runQuery`;
    const body = JSON.stringify({ structuredQuery: { from: [{ collectionId }], select: { fields: fields.map((f) => ({ fieldPath: quoted(f) })) } } });
    const res = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, uid, signal, sent);
    if (res.status === 401 || res.status === 403) fail('denied');
    if (!res.ok) fail('server', isBusy(res.status));
    let rows;
    try {
      rows = await res.json();
    } catch (e) {
      fail(e instanceof SyntaxError ? 'server' : 'offline');
    }
    sameUser(sent.uid);
    // 可能回了 200 才在中途出錯；漏看會把「沒讀到」當成「沒有」
    if (!Array.isArray(rows) || !rows.some((r) => r.readTime) || rows.some((r) => r.error)) fail('server');
    return rows.filter((r) => r.document).map((r) => ({ id: r.document.name.split('/').pop(), data: decodeFields(r.document.fields) }));
  }, 'offline');
}

const quoted = (k) => (/^[A-Za-z_]\w*$/.test(k) ? k : `\`${k.replace(/[\\`]/g, '\\$&')}\``);

// 一筆寫入。只動 set、serverTime、remove 列出的最上層欄位，其他欄位保留；文件不存在就新增
function toWrite({ path, set = {}, serverTime = [], create = false, remove = [], delete: gone = false }) {
  const name = `${rootName()}/${segments(path).join('/')}`;
  if (gone) return { delete: name };
  return {
    update: { name, fields: encodeFields(set) },
    updateMask: { fieldPaths: [...new Set([...Object.keys(set), ...remove])].map(quoted) },
    ...(serverTime.length ? { updateTransforms: serverTime.map((k) => ({ fieldPath: quoted(k), setToServerValue: 'REQUEST_TIME' })) } : {}),
    ...(create ? { currentDocument: { exists: false } } : {}),
  };
}

// 整批寫入，全部成功或全部不寫：
//   path        文件路徑
//   set         要寫的欄位（最上層；裡面的物件整個換掉）
//   serverTime  寫成伺服器時間的欄位
//   remove      要刪掉的欄位
//   create      一定要是新文件，已經存在就整批不寫（exists）
//   delete      刪除整份文件，其他設定都不看
// uid：只允許這個帳號送出。離線時存下來、之後才送的內容一定要帶，避免用到下一個人的身分
export async function commitSensitive(writes, { ms = 20000, uid } = {}) {
  if (!writes.length) return;
  let body;
  try {
    body = JSON.stringify({ writes: writes.map(toWrite) });
  } catch {
    fail('server'); // 路徑或內容不對
  }
  await limited(ms, async (signal, sent) => {
    const url = `https://firestore.googleapis.com/v1/${rootName()}:commit`;
    const res = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, uid, signal, sent);
    if (res.ok) return;
    if (res.status === 401 || res.status === 403) fail('denied');
    if (res.status >= 500 || res.status === 408) fail('unknown'); // 可能寫完才出錯
    // 409 有兩種：文件已經存在，或同時有人在寫（ABORTED）。後者可以重試，不能當成已經存在
    const status = await res.json().then((r) => r?.error?.status, () => null);
    fail(status === 'ALREADY_EXISTS' ? 'exists' : 'server', isBusy(res.status) || status === 'ABORTED');
  }, 'unknown');
}
