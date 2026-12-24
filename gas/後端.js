// 開隊流程的後端（Google Apps Script）：Gmail 自動綁定、積分與效期重算。
// 判斷都用和 App 共用的純函式（decideBind、settle），這裡只負責讀寫。先用 scripts/build-gas.mjs 合成再部署。
//
// 網址是公開的，誰都能呼叫，所以呼叫的內容一律不看，只會檢查一次待處理的工作；每 5 分鐘也會自己檢查。
// 它用部署者的權限讀寫，不受 firestore.rules 限制：每筆寫入都要比對讀取時的更新時間，有人改過就重讀再判斷。
// 記錄與錯誤訊息不能出現姓名、電話、生日、Gmail，也不能照抄資料庫的回應。
//
// 指令碼屬性：
//   PROJECT_ID     Firebase 專案代號，部署時自己填
//   POINTS         積分處理到哪裡（程式自己寫；刪掉就全部重算一次，結果相同）

const TRIGGER = 'runPending';
// Apps Script 一次最多 6 分鐘，留時間收尾，沒做完的下次做。重算先停，綁定才不會一直輪不到
const SETTLE_MS = 2.5 * 60 * 1000;
const BIND_MS = 4 * 60 * 1000;
const OVERLAP_MS = 2 * 60 * 1000; // 伺服器時間較早的寫入可能較晚才看得到，每次往回多看 2 分鐘
const MAX_TRIES = 3;

// ---- 進入點 ----

// 第一次在編輯器執行：完成授權、確認連得到資料庫，再建立每 5 分鐘一次的定時執行
function setup() {
  get_(['settings/backend']);
  teardown();
  ScriptApp.newTrigger(TRIGGER).timeBased().everyMinutes(5).create();
  console.log('連得到資料庫，已建立每 5 分鐘一次的定時執行');
}

// 停掉定時執行。設定都留著，移交失敗時再執行 setup 就能恢復。公開網址要另外到「管理部署作業」停用
function teardown() {
  ScriptApp.getProjectTriggers().filter((t) => t.getHandlerFunction() === TRIGGER).forEach((t) => ScriptApp.deleteTrigger(t));
}

function doPost() {
  let ok = true;
  try {
    runPending();
  } catch (e) {
    ok = false; // 原因已經寫在記錄裡，不回給呼叫的人
  }
  return ContentService.createTextOutput(JSON.stringify({ ok })).setMimeType(ContentService.MimeType.JSON);
}

// 處理全部待處理的工作。上一次還沒跑完就回傳 null
function runPending() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return null;
  try {
    const run = { bound: 0, settled: 0, failed: 0 };
    const began = Date.now();
    let broken = null;
    // 先算效期再綁定，剛綁定的人就拿到最新的效期。其中一項整個失敗，另一項照做
    [[settleChanged_, SETTLE_MS], [bindPending_, BIND_MS]].forEach(([work, ms]) => {
      try {
        work(run, began + ms);
      } catch (e) {
        console.error(`${work.name} 沒有做完：${e.message}`);
        broken = broken || e;
      }
    });
    if (broken) throw broken; // 不更新執行時間；定時執行失敗時 Google 會寄信給部署的人
    commit_([{
      update: { name: name_('settings/backend'), fields: fields_({ failed: run.failed }) },
      updateMask: { fieldPaths: ['failed'] },
      updateTransforms: [now_('lastRunAt')],
    }]);
    if (run.bound || run.settled || run.failed) console.log(`綁定 ${run.bound} 筆、重算 ${run.settled} 人、失敗 ${run.failed} 筆`);
    return run;
  } finally {
    lock.releaseLock();
  }
}

// ---- 積分與效期 ----

// 找出上次處理之後新增或作廢的積分，重算這些人。進度存在 POINTS：
//   cursor  這個時間以前的全部處理完了，有人沒算完就不推進
//   seen    這個時間以前的積分已經看過，下次從這裡往後找
//   todo    看過但還沒算完的人，每次都再試
// 分成兩個時間，是因為只靠 cursor 的話，一個人算不出來就會每 5 分鐘重讀全部積分，用完資料庫的免費額度
function settleChanged_(run, stopAt) {
  const props = PropertiesService.getScriptProperties();
  const state = JSON.parse(props.getProperty('POINTS') || '{"cursor":"1970-01-01T00:00:00.000Z","todo":[]}');
  const from = state.seen || state.cursor;
  const { docs, readTime } = query_({
    from: [{ collectionId: 'points' }],
    where: where_('changedAt', 'GREATER_THAN', { timestampValue: from }),
    select: { fields: [{ fieldPath: 'personId' }] },
  });
  const fresh = docs.map((d) => d.data.personId).filter((pid) => typeof pid === 'string' && pid && !pid.includes('/'));

  const todo = [...new Set([...fresh, ...state.todo])].filter((pid) => {
    if (Date.now() > stopAt) return true;
    try {
      settlePerson_(pid);
      run.settled++;
      return false;
    } catch (e) {
      run.failed++;
      console.error(`人員 ${pid} 沒有算完：${e.message}`);
      return true;
    }
  });

  const reached = new Date(Math.max(Date.parse(readTime) - OVERLAP_MS, Date.parse(from))).toISOString();
  const cursor = todo.length ? state.cursor : reached;
  const saved = JSON.stringify({ cursor, seen: reached, todo });
  // 屬性一格上限 9 KB；放不下就從 cursor 重新找一次
  props.setProperty('POINTS', saved.length > 8000 ? JSON.stringify({ cursor, todo: [] }) : saved);
}

// 從起算的那段效期和全部積分重算一個人。沒有人員檔或起算效期就丟錯，留到下次：可能只是還沒匯入完
function settlePerson_(pid) {
  retry_(() => {
    // 先讀要寫的文件、後讀積分：讀完之後有別人算過，更新時間就會不同，不會用舊的積分蓋掉新的結果
    const [person, priv] = get_([`people/${pid}`, `peoplePrivate/${pid}`]);
    if (!person || !priv || !priv.data.base) throw new Error('沒有人員檔或起算效期');
    settle({ base: priv.data.base, points: [] }); // 效期不對先停，不用讀積分
    const members = accountsOf_(pid);
    const points = query_({ from: [{ collectionId: 'points' }], where: where_('personId', 'EQUAL', enc_(pid)) }).docs.map((d) => d.data);
    const r = settle({ base: priv.data.base, points });

    const writes = [];
    if (person.data.points !== r.total || person.data.periodPoints !== r.periodPoints) {
      writes.push(update_(person, { points: r.total, periodPoints: r.periodPoints }, { stamps: ['updatedAt'] }));
    }
    const old = priv.data.expiry;
    if (old !== r.expiry || priv.data.start !== r.start) {
      const longer = !!old && r.expiry > old && r.extended > 0;
      writes.push(update_(priv, { start: r.start, expiry: r.expiry }, {
        stamps: longer ? ['extendedAt'] : [],
        remove: old === r.expiry ? [] : ['extendedAt'], // 不是因為積分展延而變動，就拿掉展延時間
      }));
    }
    const until = validUntil_(r.expiry);
    members.filter((m) => Date.parse(m.data.validUntil) !== Date.parse(until)).forEach((m) => writes.push(update_(m, { validUntil: new Date(until) })));
    return commit_(writes) ? true : RETRY;
  });
}

// ---- Gmail 綁定 ----

function bindPending_(run, stopAt) {
  const { docs } = query_({ from: [{ collectionId: 'bindRequests' }], where: where_('status', 'EQUAL', enc_('pending')), limit: 100 });
  docs.forEach((d) => {
    if (Date.now() > stopAt) return; // 還是 pending，下次再做
    try {
      if (bindOne_(d.id) === 'linked') run.bound++;
    } catch (e) {
      run.failed++;
      console.error(`有一筆綁定申請沒有處理完：${e.message}`);
    }
  });
}

// 處理一筆申請，回傳結果；已經被處理過就是 null
function bindOne_(email) {
  return retry_(() => {
    const [request, member, access] = get_([`bindRequests/${email}`, `members/${email}`, 'settings/access']);
    if (!request || request.data.status !== 'pending') return null;
    const input = request.data;
    const attempts = Number.isInteger(input.attempts) ? input.attempts : 0;
    const found = candidates_(input, email);
    // 人員檔上已經記著這個 Gmail 的人：就算帳號被移出名單，也不能改綁別人
    const owns = query_({ from: [{ collectionId: 'peoplePrivate' }], where: where_('email', 'EQUAL', enc_(email)), limit: 5 }).docs.map((d) => d.id);
    const role = member ? member.data.role : null;
    const mine = found.filter((f) => f.candidate.email === email).map((f) => f.candidate.personId);
    const result = decideBind({
      input,
      attempts,
      account: { email, role, personId: (member && member.data.personId) || owns.find((pid) => !mine.includes(pid)) || null },
      restricted: !!access && access.data.cases === 'restricted',
      candidates: found.map((f) => f.candidate),
    });

    const writes = [];
    const audit = { result: result.status };
    // 填錯時，被猜的那個人也累計一次。只有幹部以上和本人讀得到人員檔，申請人看不到
    const miss = result.status === 'mismatch' || (result.reason === 'attempts' && attempts < MAX_ATTEMPTS);
    const near = found.filter((f) => looksLike(input, f.candidate));
    if (near.length) audit.near = near.map((f) => f.candidate.personId);
    if (miss) near.filter((f) => f.priv).forEach((f) => writes.push(update_(f.priv, { bindFails: f.candidate.fails + 1 })));
    if (result.status === 'linked') {
      const { person, priv, insurance } = found.find((f) => f.candidate.personId === result.personId);
      const set = { personId: result.personId };
      if (priv.data.expiry) set.validUntil = new Date(validUntil_(priv.data.expiry));
      if (!member) Object.assign(set, { role: 'member', name: person.data.name, via: 'bind', addedBy: 'backend', addedAt: new Date().toISOString() });
      writes.push(
        update_(member || { name: name_(`members/${email}`) }, set, { remove: ['validUntil'] }),
        update_(priv, { email }, { remove: ['bindFails'] }),
        // 判斷用到但不用改的資料：寫回同樣的值，只為了確認讀完之後沒有人改過
        update_(person, { name: person.data.name }),
        update_(insurance, { birthday: insurance.data.birthday }),
        ...(member ? [] : [update_(access, { cases: access.data.cases })]),
        update_(request, { status: 'linked', personId: result.personId }, { remove: ['phone', 'birthday'] }),
      );
      audit.personId = result.personId;
      delete audit.near;
    } else if (result.status === 'mismatch') {
      writes.push(update_(request, { status: 'mismatch', attempts: result.attempts }, { remove: ['phone', 'birthday'] }));
      audit.attempts = result.attempts;
    } else {
      // 轉人工：手機與生日留著讓管理員比對，處理完才刪。原因不能寫在申請裡，本人讀得到
      writes.push(update_(request, { status: 'manual', ...(result.reason === 'attempts' ? { attempts: MAX_ATTEMPTS } : {}) }));
      audit.reason = result.reason;
    }
    writes.push(update_({ name: name_(`audit/${Utilities.getUuid()}`) }, { by: 'backend', action: 'bind.auto', target: email, detail: audit }, { stamps: ['at'] }));
    return commit_(writes) ? result.status : RETRY;
  });
}

// 名冊上姓名或手機可能相符的人，連同已綁的 Gmail
function candidates_(input, applicant) {
  const ids = new Set();
  const name = normName(input.name);
  const phone = normPhone(input.phone);
  if (name) query_({ from: [{ collectionId: 'people' }], where: where_('name', 'EQUAL', enc_(name)), limit: 20 }).docs.forEach((d) => ids.add(d.id));
  if (phone) query_({ from: [{ collectionId: 'peoplePrivate' }], where: where_('phone', 'EQUAL', enc_(phone)), limit: 20 }).docs.forEach((d) => ids.add(d.id));
  return [...ids].map((pid) => {
    const [person, priv, insurance] = get_([`people/${pid}`, `peoplePrivate/${pid}`, `insurance/${pid}`]);
    if (!person) return null;
    // 管理員可能只改了名單：名單上有別的帳號用這個人員編號，也算已經綁定
    const holders = accountsOf_(pid).map((d) => d.id);
    const own = priv ? emailOf_(priv.data.email) : null;
    const others = [own, ...holders].filter((e) => e && e !== applicant);
    return {
      person,
      priv,
      insurance,
      candidate: {
        personId: pid,
        name: person.data.name,
        cohort: person.data.cohort,
        phone: priv ? priv.data.phone : null,
        birthday: insurance ? insurance.data.birthday : null,
        email: others[0] || own,
        fails: (priv && priv.data.bindFails) || 0,
      },
    };
  }).filter(Boolean);
}

// 名單上用這個人員編號的帳號
const accountsOf_ = (pid) => query_({ from: [{ collectionId: 'members' }], where: where_('personId', 'EQUAL', enc_(pid)) }).docs;
const emailOf_ = (v) => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null);
// 到期日當天仍有效，所以是隔天 00:00（台灣時間），也就是到期日的 16:00 UTC
const validUntil_ = (expiry) => `${expiry}T16:00:00Z`;

// ---- Firestore REST ----

const RETRY = {};
// work 回傳 RETRY 代表寫入前資料被別人改過：重讀、重新判斷
function retry_(work) {
  for (let i = 0; i < MAX_TRIES; i++) {
    const r = work();
    if (r !== RETRY) return r;
  }
  throw new Error('資料一直有人在改，下次再試');
}

function base_() {
  const project = PropertiesService.getScriptProperties().getProperty('PROJECT_ID');
  if (!project) throw new Error('請先在「專案設定 → 指令碼屬性」填 PROJECT_ID');
  return { project, root: `projects/${project}/databases/(default)/documents` };
}
const name_ = (path) => `${base_().root}/${path}`;

function api_(method, body) {
  const { project, root } = base_();
  const res = UrlFetchApp.fetch(`https://firestore.googleapis.com/v1/${root}:${method}`, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}`, 'x-goog-user-project': project },
    payload: JSON.stringify(body),
  });
  const code = res.getResponseCode();
  let data = null;
  try {
    data = JSON.parse(res.getContentText());
  } catch (e) {
    // 解析失敗的訊息會帶出內容，不能照抄
  }
  // 讀取是一段一段回的，可能回了 200 才在中途出錯；漏看會把「沒讀到」當成「沒有」
  const broken = Array.isArray(data) && data.find((r) => r.error);
  if (code === 200 && data && !broken) return { data };
  // 只留狀態代碼：回應的說明文字可能有文件名稱（Gmail）或內容
  const error = broken ? broken.error : data && data.error;
  const status = error && /^[A-Z_]+$/.test(error.status) ? error.status : '';
  return { error: `資料庫回應 ${code} ${status}`.trim(), status };
}

function read_(method, body) {
  const { data, error } = api_(method, body);
  if (error) throw new Error(error);
  return data;
}

// 一次讀多份文件，照順序回傳；不存在的是 null
function get_(paths) {
  const names = paths.map(name_);
  const got = {};
  read_('batchGet', { documents: names }).forEach((r) => {
    if (r.found) got[r.found.name] = doc_(r.found);
    if (r.missing) got[r.missing] = null;
  });
  if (names.some((n) => !(n in got))) throw new Error('資料庫的回應不完整');
  return names.map((n) => got[n]);
}

function query_(structuredQuery) {
  const rows = read_('runQuery', { structuredQuery });
  const readTime = rows.map((r) => r.readTime).filter(Boolean).pop(); // 查不到任何資料時也會有
  if (!readTime) throw new Error('資料庫的回應不完整');
  return { docs: rows.filter((r) => r.document).map((r) => doc_(r.document)), readTime };
}

const doc_ = (d) => ({ id: d.name.split('/').pop(), name: d.name, updateTime: d.updateTime, data: dec_({ mapValue: { fields: d.fields } }) });
const where_ = (field, op, value) => ({ fieldFilter: { field: { fieldPath: field }, op, value } });
const now_ = (fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' });

// 一筆寫入：只動 set、stamps（伺服器時間）、remove 列出的欄位。
// doc 是讀到的文件，寫入時比對更新時間；沒有 updateTime 代表新文件，已經存在就不寫
function update_(doc, set, { stamps = [], remove = [] } = {}) {
  return {
    update: { name: doc.name, fields: fields_(set) },
    updateMask: { fieldPaths: [...new Set([...Object.keys(set), ...remove])].filter((k) => !stamps.includes(k)) },
    ...(stamps.length ? { updateTransforms: stamps.map(now_) } : {}),
    currentDocument: doc.updateTime ? { updateTime: doc.updateTime } : { exists: false },
  };
}

// 全部成功或全部不寫。資料被別人改過回傳 false，其他錯誤丟出
function commit_(writes) {
  if (!writes.length) return true;
  const { error, status } = api_('commit', { writes });
  if (!error) return true;
  if (['FAILED_PRECONDITION', 'ABORTED', 'ALREADY_EXISTS', 'NOT_FOUND'].includes(status)) return false;
  throw new Error(error);
}

// 一般資料 ↔ Firestore 的 REST 格式。時間讀出來是字串，寫入用 Date；用不到的型別讀成 null
const fields_ = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, enc_(v)]));
function enc_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc_) } };
  return { mapValue: { fields: fields_(v) } };
}
function dec_(v) {
  if ('integerValue' in v) return Number(v.integerValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec_);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec_(x)]));
  for (const k of ['stringValue', 'booleanValue', 'doubleValue', 'timestampValue']) if (k in v) return v[k];
  return null;
}
