// 後端的通知與每日工作，和 gas/後端.js 合成同一份。
// App 只寫一筆「有這件事」（pushJobs），誰會收到、寫什麼字都在這裡決定，不採用待發通知裡的其他內容。
// 記錄與錯誤訊息不能出現姓名、Gmail、手機編號，也不能照抄 Google 的回應。
//
// 指令碼屬性：
//   OWNER_EMAIL    第一位管理員的 Gmail（寫在 firestore.rules、不在名單裡的那位），部署時自己填；沒填就只通知名單上的管理員
//   DAILY          每日工作做到哪裡（程式自己寫）
//   PUSH_WAIT      沒有發送權限時，這個時間以前先不再試（程式自己寫，重新執行 setup 就清掉）

const BATCH = 50; // 一次最多發幾支手機
const SEND_TRIES = 3;
const DAY_MS = 86400000;
const BLOCKED_MS = 15 * 60 * 1000; // 沒有發送權限時隔多久再試，不然每次都白讀名單，會用完資料庫的免費額度
const JOB_MS = DAY_MS; // 超過一天的通知不補發
const URGENT = ['call', 'cancel', 'change']; // 先發的順序
const PURGE_LIMIT = 20; // 一天最多刪幾個人的保險資料，算錯時不會一次全刪
const DAILY_HOUR = 9;
const DAILY_TRIES = 3;
const EXTEND_DAYS = 3; // 展延後幾天內還會補通知
const RECENT_DAYS = 14; // 召集結束或取消後，還會補聯絡資料的天數
const RECHECK_MS = 60 * 60 * 1000; // 每次只看這段時間內有變動的報名，每日工作才全部看一次，節省資料庫的免費額度

const okId_ = (s) => typeof s === 'string' && s !== '' && !s.includes('/');
const okFid_ = (s) => /^[\w-]{10,200}$/.test(s);
// 一個案件可能召集好幾梯，編號的寫法見 js/lib/callout.js 的 caseOf。實際出勤（served）一個案件一份，不分梯次
const tripOf_ = (job) => job.trip || job.caseId;
const okTrip_ = (job) => okId_(job.caseId) && okId_(tripOf_(job)) && caseOf(tripOf_(job)) === job.caseId;
const hasActual_ = (served) => !!served && Object.keys(served.data.actual || {}).length > 0;
const isActive_ = (s) => ['pending', 'approved'].includes(s.status);
const newDoc_ = (path) => ({ name: name_(path) });
const twDay_ = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

// ---- 發送通知 ----

// 一次執行會呼叫兩次：一開始先發召集，最後再發這次新產生的。
// memo 是兩次共用的：stuck 是這次已經試過、要等下次的；blocked 代表沒有發送權限，不用再試
function sendPending_(run, stopAt, memo) {
  if (memo.blocked || Date.now() < Number(PropertiesService.getScriptProperties().getProperty('PUSH_WAIT'))) return;
  const { docs, readTime } = query_({
    from: [{ collectionId: 'pushJobs' }],
    where: where_('status', 'IN', encodeValue(['pending', 'sending'])),
    limit: 300,
  });
  const rank = (d) => (URGENT.includes(d.data.type) ? URGENT.indexOf(d.data.type) : URGENT.length);
  // 同一梯連續改了幾次集合資訊：文字都取最新的，只發最後一則
  const newest = {};
  const isChange = (d) => d.data.type === 'change' && okTrip_(d.data);
  docs.filter(isChange).forEach((d) => {
    const other = newest[tripOf_(d.data)];
    if (!other || Date.parse(d.data.at) > Date.parse(other.data.at)) newest[tripOf_(d.data)] = d;
  });
  const outdated = (d) => isChange(d) && newest[tripOf_(d.data)] !== d;
  docs.filter((d) => !memo.stuck.includes(d.id))
    .sort((a, b) => rank(a) - rank(b) || Date.parse(a.data.at) - Date.parse(b.data.at))
    .forEach((job) => {
      if (memo.blocked || Date.now() > stopAt) return;
      try {
        const drop = outdated(job) ? 'skipped' : Date.parse(readTime) - Date.parse(job.data.at) > JOB_MS ? 'expired' : '';
        sendJob_(job, drop, stopAt, memo);
      } catch (e) {
        memo.stuck.push(job.id);
        run.failed++;
        console.error(`有一則通知沒有發完：${e.message}`);
      }
    });
}

// 發送進度存在 pushRuns：帶隊官讀得到 pushJobs，手機編號不能放在那裡。規則沒有開放 pushRuns，只有後端讀得到。
//   left    還沒發的手機 [{ fid, email, tries }]
//   flying  正在發的那一批。發之前先記下來；下次看到它還在，代表中途斷掉、不知道有沒有發出去，不再重發
// drop：不用再發，直接記成這個狀態
function sendJob_(job, drop, stopAt, memo) {
  const [saved] = get_([`pushRuns/${job.id}`]);
  let progress = saved;
  const state = { left: [], flying: [], sent: 0, failed: 0, unknown: 0, ...(saved ? saved.data : {}) };
  state.unknown += state.flying.length;
  state.flying = [];
  const finish = (status) => {
    const { sent, failed, unknown } = state;
    must_([
      update_(job, { status, sent, failed, unknown }, { stamps: ['doneAt'] }),
      ...(progress ? [{ delete: progress.name }] : []),
    ]);
    if (sent || failed || unknown) console.log(`通知發出 ${sent} 支、失敗 ${failed} 支、不確定 ${unknown} 支`);
  };
  const save = () => {
    must_([{ update: { name: progress.name, fields: encodeFields(state) } }]);
  };

  if (drop) return finish(drop);
  const plan = plan_(job.data, memo); // 每次都重新判斷：發到一半召集取消了，就不再發下去
  if (!plan) return finish('skipped');
  if (!saved) {
    state.left = devicesOf_(plan.emails, memo).map((d) => ({ ...d, tries: 0 }));
    if (!state.left.length) return finish('done');
    progress = newDoc_(`pushRuns/${job.id}`);
    must_([update_(progress, state), update_(job, { status: 'sending' })]);
    // 上面改過這份文件，之後要用新的更新時間比對
    [job] = get_([`pushJobs/${job.id}`]);
  } else {
    state.left = state.left.filter((d) => plan.emails.includes(d.email)); // 上次之後被移除的人不再發
  }

  const { title, body, url } = plan.text;
  const data = { title, body, url, tag: job.data.type === 'change' ? `change~${tripOf_(job.data)}` : job.id };
  let todo = state.left;
  const again = []; // 暫時失敗的，下次執行再試
  while (todo.length) {
    if (Date.now() > stopAt) return save();
    // 手機可能剛換人登入或關掉通知，發之前再確認一次還是同一個人的
    const now = get_(todo.slice(0, BATCH).map((d) => `devices/${d.fid}`));
    const batch = todo.slice(0, BATCH).map((d, i) => ({ ...d, doc: now[i] })).filter((d) => d.doc && emailOf_(d.doc.data.email) === d.email);
    todo = todo.slice(BATCH);
    state.left = [...todo, ...again];
    state.flying = batch.map((d) => d.fid);
    save();
    const gone = [];
    const waiting = [];
    const replies = push_(batch.map((d) => ({ message: { fid: d.fid, data, webpush: { headers: { Urgency: 'high', TTL: String(JOB_MS / 1000) } } } })));
    // 401、403 而且沒有單支手機的錯誤代碼：這則通知還沒有任何人收到，才當成整個專案沒有權限
    const refused = ({ code, error }) => (code === 401 || code === 403) && !error.startsWith('THIRD_PARTY_');
    const anySent = state.sent > 0 || replies.some((r) => r.code === 200);
    replies.forEach((reply, i) => {
      const { code, error } = reply;
      const { fid, email, tries, doc } = batch[i];
      if (code === 200) state.sent++;
      else if (error === 'UNREGISTERED' || error === 'SENDER_ID_MISMATCH') {
        state.failed++;
        gone.push(doc);
      } else if (refused(reply) && !anySent) {
        memo.blocked = code;
        waiting.push({ fid, email, tries }); // 是設定的問題，不算這支手機失敗
      } else if ((code === 429 || code >= 500 || refused(reply)) && tries + 1 < SEND_TRIES) again.push({ fid, email, tries: tries + 1 });
      else state.failed++;
    });
    state.flying = [];
    state.left = [...waiting, ...todo, ...again];
    save();
    // 已經失效的手機刪掉登記；剛好重新登記過就不刪
    gone.forEach((d) => commit_([{ delete: d.name, currentDocument: { updateTime: d.updateTime } }]));
    if (memo.blocked) {
      PropertiesService.getScriptProperties().setProperty('PUSH_WAIT', Date.now() + BLOCKED_MS);
      throw new Error(`沒有發送的權限，發送服務回應 ${memo.blocked}，15 分鐘後再試`);
    }
  }
  if (!again.length) return finish('done');
  memo.stuck.push(job.id);
}

const must_ = (writes) => {
  if (!commit_(writes)) throw new Error('資料剛好有人在改，下次再試');
};

// 這則通知要給誰、寫什麼。不該發就回傳 null
function plan_(job, memo) {
  const { type, caseId, personId, count } = job;
  const people = (pids) => membersBy_('personId', pids.filter(okId_)).map((m) => m.email);
  const admins = () => [...membersBy_('role', ['admin']).map((m) => m.email), ...owner_()];
  if (type === 'bind') return { emails: admins(), text: pushText(type, null) };
  if (type === 'cleanup') return { emails: admins(), text: { title: '過期的保險資料還沒刪完', body: `還有 ${Number(count) || 0} 人，明天會繼續刪除`, url: '#/admin' } };
  if (type === 'extend' || type === 'expiring') return okId_(personId) ? { emails: people([personId]), text: pushText(type, null) } : null;

  if (!okTrip_(job)) return null;
  const trip = tripOf_(job);
  const [notice] = get_([`notices/${trip}`]);
  if (!notice) return null;
  const n = notice.data;
  const to = (emails) => ({ emails, text: pushText(type, { ...n, id: trip }) });
  if (type === 'call') {
    if (n.status !== 'open') return null;
    const audience = Array.isArray(n.audience) ? n.audience : [];
    const valid = (list) => list.filter((m) => m.valid).map((m) => m.email);
    if (n.drill) return to(valid(membersBy_('personId', audience.filter(okId_))));
    return to([...valid(members_(memo)), ...owner_()]);
  }
  if (type === 'change' || type === 'cancel') {
    if (!(type === 'change' ? ['open', 'ended'] : ['cancelled']).includes(n.status)) return null; // 結束報名後，已核准的人仍要知道集合變更
    return to(people(query_({ from: [{ collectionId: 'signups' }], where: where_('status', 'EQUAL', encodeValue('approved')) }, `cases/${caseId}`).docs
      .filter((d) => d.id === signupId(trip, d.data.personId)).map((d) => d.data.personId))); // 只通知這一梯的人
  }
  if (!['result', 'signup', 'withdraw'].includes(type) || !okId_(personId)) return null;
  const [signup, theCase] = get_([`cases/${caseId}/signups/${signupId(trip, personId)}`, `cases/${caseId}`]);
  if (!signup || !theCase) return null;
  if (type === 'result') return to(people([personId]));
  return to(people((theCase.data.aclLeaders || []).filter((pid) => pid !== personId)));
}

// 名單上的搜救員（學員不算）。valid：幹部以上，或效期還沒過
function members_(memo) {
  memo.members = memo.members || toMembers_(query_({ from: [{ collectionId: 'members' }] }).docs);
  return memo.members;
}
const toMembers_ = (docs) => docs
  .filter((d) => ['admin', 'staff', 'member'].includes(d.data.role))
  .map(({ id, data }) => ({ email: id, role: data.role, pid: data.personId || null, valid: data.role !== 'member' || Date.parse(data.validUntil) > Date.now() }));

// 只通知少數人時用查的，不讀整份，節省資料庫的免費額度。一次最多查 30 個
const chunks_ = (list, n = 30) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));
const membersBy_ = (field, values) => toMembers_(chunks_([...new Set(values)]).flatMap((some) => query_({ from: [{ collectionId: 'members' }], where: where_(field, 'IN', encodeValue(some)) }).docs));

function devicesOf_(emails, memo) {
  const list = [...new Set(emails)];
  if (memo.devices || list.length > 60) return devices_(memo).filter((d) => list.includes(d.email));
  return toDevices_(chunks_(list).flatMap((some) => query_({ from: [{ collectionId: 'devices' }], where: where_('email', 'IN', encodeValue(some)), select: { fields: [{ fieldPath: 'email' }] } }).docs));
}

function devices_(memo) {
  memo.devices = memo.devices || toDevices_(query_({ from: [{ collectionId: 'devices' }], select: { fields: [{ fieldPath: 'email' }] } }).docs);
  return memo.devices;
}
const toDevices_ = (docs) => docs.map((d) => ({ fid: d.id, email: emailOf_(d.data.email) })).filter((d) => d.email && okFid_(d.fid));

function owner_() {
  const email = emailOf_(PropertiesService.getScriptProperties().getProperty('OWNER_EMAIL'));
  return email ? [email] : [];
}

// 透過 Firebase 發送，照順序回傳 { code, error }。error 只留錯誤代碼，不留說明文字
function push_(messages) {
  const { project } = base_();
  if (!messages.length) return [];
  let replies = null;
  try {
    replies = UrlFetchApp.fetchAll(messages.map((m) => ({
      url: `https://fcm.googleapis.com/v1/projects/${project}/messages:send`,
      method: 'post',
      contentType: 'application/json',
      muteHttpExceptions: true,
      headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}`, 'x-goog-user-project': project },
      payload: JSON.stringify(m),
    })));
  } catch (e) {
    // 原本的訊息可能帶出內容，不能照抄
  }
  if (!replies) throw new Error('連不到發送服務');
  return replies.map((res) => {
    const code = res.getResponseCode();
    let error = '';
    try {
      const { details } = JSON.parse(res.getContentText()).error || {};
      error = ((details || []).find((d) => /^[A-Z_]+$/.test(d.errorCode)) || {}).errorCode || '';
    } catch (e) {
      // 不是 JSON，只看狀態碼
    }
    return { code, error };
  });
}

// setup 用：確認有發送的權限。validate_only 只檢查、不會真的發出；用不存在的手機編號，回 400、404 是正常的
function checkPush_() {
  const [{ code }] = push_([{ validate_only: true, message: { fid: 'setup-check-only-00000', data: { title: 'check' } } }]);
  if (![200, 400, 404].includes(code)) throw new Error(`還不能發通知，發送服務回應 ${code}。請確認 Firebase Cloud Messaging API 已啟用，並重新授權`);
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('PUSH_WAIT')) props.setProperty('PUSH_WAIT', '0');
}

// 後端自己產生的通知。編號固定，已經有同一則就不再產生
const pushJob_ = (id, set) => update_(newDoc_(`pushJobs/${id}`), { caseId: '', status: 'pending', by: 'backend', ...set }, { stamps: ['at'] });

// ---- 帶隊官加入的人：補聯絡資料 ----

// 帶隊官讀不到人員檔，加入別人時寫不出聯絡資料，由後端補。everything：每日工作時全部看一次
function fillContacts_(run, stopAt, everything = false) {
  const since = new Date(Date.now() - RECENT_DAYS * DAY_MS);
  const notices = new Map();
  [where_('status', 'EQUAL', encodeValue('open')), where_('updatedAt', 'GREATER_THAN', encodeValue(since))].forEach((where) => {
    query_({ from: [{ collectionId: 'notices' }], where, select: { fields: [{ fieldPath: 'status' }] } }).docs.forEach((d) => notices.set(d.id, d));
  });
  // 同一個案件的每一梯一起看，一個人只補一次
  for (const caseId of new Set([...notices.keys()].map(caseOf))) {
    if (Date.now() > stopAt) return false;
    const where = everything ? where_('kind', 'EQUAL', encodeValue('added')) : where_('updatedAt', 'GREATER_THAN', encodeValue(new Date(Date.now() - RECHECK_MS)));
    const signups = query_({ from: [{ collectionId: 'signups' }], where }, `cases/${caseId}`).docs.filter((d) => needsContact_(d));
    if (!signups.length) continue;
    const have = get_(signups.map((d) => `cases/${caseId}/contacts/${d.data.personId}`));
    const missing = signups.filter((_, i) => !have[i]);
    // 已經離開的，有實際出勤才要補
    const left = missing.filter((d) => !isActive_(d.data));
    const served = left.length ? get_(left.map((d) => `cases/${caseId}/served/${d.data.personId}`)) : [];
    const skip = left.filter((_, i) => !hasActual_(served[i]));
    missing.filter((d) => !skip.includes(d)).forEach((d) => {
      try {
        if (fillContact_(caseId, d.id, d.data.personId)) run.filled = (run.filled || 0) + 1;
      } catch (e) {
        run.failed++;
        console.error(`有一筆聯絡資料沒有補上：${e.message}`);
      }
    });
  }
  return true;
}

const needsContact_ = (d) => d.data.kind === 'added' && okId_(d.data.personId) && !d.data.personId.startsWith('guest-');

// id 是報名的文件編號，第二梯以後比人員編號多了梯次
function fillContact_(caseId, id, pid) {
  const trip = caseId + id.slice(pid.length);
  const paths = [`cases/${caseId}/signups/${id}`, `notices/${trip}`, `cases/${caseId}`, `peoplePrivate/${pid}`, `cases/${caseId}/contacts/${pid}`, `cases/${caseId}/served/${pid}`];
  return atomic_(paths, ([signup, notice, theCase, priv, contact, served]) => {
    if (!signup || !notice || !theCase || contact || !needsContact_(signup)) return [];
    if (!hasActual_(served) && (notice.data.status === 'cancelled' || !isActive_(signup.data))) return [];
    if (!priv) throw new Error('沒有人員檔');
    const set = tripField(trip);
    ['phone', 'emergency', 'expiry', 'validFrom'].forEach((f) => {
      if (priv.data[f] !== null && priv.data[f] !== undefined) set[f] = priv.data[f];
    });
    return [update_(newDoc_(paths[4]), set)];
  });
}

// ---- 每日工作 ----

// 台灣時間 9 點以後做一次。各項分開做，沒做完的下次再試，一天最多試 3 次
function dailyJobs_(run, stopAt, memo) {
  const works = { expiry: notifyExpiry_, contacts: (r, s) => fillContacts_(r, s, true), insurance: purgeInsurance_, signatures: purgeSignatures_ };
  const props = PropertiesService.getScriptProperties();
  const today = twDay_(Date.now());
  let state = JSON.parse(props.getProperty('DAILY') || '{"day":""}');
  if (state.day < today) {
    if (new Date(Date.now() + 8 * 3600000).getUTCHours() < DAILY_HOUR) return;
    state = { day: today, left: Object.keys(works), tries: 0 };
  }
  if (!state.left.length || state.tries >= DAILY_TRIES || Date.now() > stopAt) return;
  const save = () => props.setProperty('DAILY', JSON.stringify(state));
  memo.daily = { state, save };
  state.tries++; // 先記下來，做到一半被中斷也算一次
  save();
  let paused = false;
  state.left = state.left.filter((key) => {
    try {
      if (Date.now() <= stopAt && works[key](run, stopAt, memo) !== false) return false;
      paused = true;
    } catch (e) {
      run.failed++;
      console.error(`每日工作 ${key} 沒有做完：${e.message}`);
    }
    return true;
  });
  if (paused) state.tries--; // 只是時間不夠，不算失敗
  save();
}

// 效期展延、快到期：每段效期各通知一次。沒開啟通知的人先不產生，之後開啟了才收得到
function notifyExpiry_(run, stopAt, memo) {
  const today = twDay_(Date.now());
  const emails = devices_(memo).map((d) => d.email);
  const pids = [...new Set(members_(memo).filter((m) => okId_(m.pid) && emails.includes(m.email)).map((m) => m.pid))];
  if (!pids.length) return;
  const docs = get_(pids.flatMap((pid) => [`people/${pid}`, `peoplePrivate/${pid}`]));
  pids.forEach((pid, i) => {
    const [person, priv] = docs.slice(i * 2, i * 2 + 2);
    if (!person || !priv || dayIndex(priv.data.expiry) === null) return;
    const { expiry, extendedAt } = priv.data;
    try {
      if (Date.now() - Date.parse(extendedAt) < EXTEND_DAYS * DAY_MS) commit_([pushJob_(`extend~${pid}~${expiry}`, { type: 'extend', personId: pid })]);
      if (expiryNotice({ expiry, periodPoints: person.data.periodPoints }, today)) commit_([pushJob_(`expiring~${pid}~${expiry}`, { type: 'expiring', personId: pid })]);
    } catch (e) {
      run.failed++;
      console.error(`人員 ${pid} 的效期通知沒有產生：${e.message}`);
    }
  });
}

// 還沒結案的案件編號。transaction：在交易裡重新確認時傳入
const openCases_ = (transaction) => query_({ from: [{ collectionId: 'cases' }], select: { fields: [{ fieldPath: 'closedAtMs' }] } }, '', transaction).docs.filter((c) => !c.data.closedAtMs).map((c) => c.id);

// 這些人裡還要用到保險資料的：在沒結案的案件，任何一梯有報名，或有實際出勤。
// 先查有哪幾梯，再一次讀完，案件再多也只呼叫幾次
const BUSY_READ = 300; // 一次最多讀幾份
function busy_(pids, transaction) {
  const open = new Set(openCases_(transaction));
  const trips = new Set(query_({ from: [{ collectionId: 'notices' }], select: { fields: [{ fieldPath: '__name__' }] } }, '', transaction).docs.map((d) => d.id).filter((t) => open.has(caseOf(t))));
  open.forEach((c) => trips.add(c));
  const paths = pids.flatMap((pid) => [
    ...[...trips].map((t) => [pid, `cases/${caseOf(t)}/signups/${signupId(t, pid)}`, isActive_]),
    ...[...open].map((c) => [pid, `cases/${c}/served/${pid}`, null]),
  ]);
  const busy = new Set();
  for (let i = 0; i < paths.length; i += BUSY_READ) {
    const part = paths.slice(i, i + BUSY_READ);
    get_(part.map(([, path]) => path), transaction ? { transaction } : {}).forEach((d, n) => {
      const [pid, , active] = part[n];
      if (active ? d && active(d.data) : hasActual_(d)) busy.add(pid);
    });
  }
  return busy;
}

// 效期過了滿一年，刪掉保險資料。沒有效期的不刪（可能是還沒匯入）；還在沒結案的召集裡的，保險還要用，也先不刪
function purgeInsurance_(run, stopAt, memo) {
  const today = twDay_(Date.now());
  const due = (priv) => !!priv && dayIndex(priv.data.expiry) !== null && today > addYears(priv.data.expiry, 1);
  const have = query_({ from: [{ collectionId: 'insurance' }], select: { fields: [{ fieldPath: '__name__' }] } }).docs.map((d) => d.id);
  let pids = query_({ from: [{ collectionId: 'peoplePrivate' }], where: where_('expiry', 'LESS_THAN', encodeValue(today)), select: { fields: [{ fieldPath: 'expiry' }] } }).docs
    .filter((d) => due(d) && have.includes(d.id)).map((d) => d.id);
  if (!pids.length) return true;
  const busy = busy_(pids);
  pids = pids.filter((pid) => !busy.has(pid));

  // 今天刪過幾人記在 DAILY，中途出錯再試時才不會重新算起
  const { state, save } = memo.daily;
  let purged = 0;
  for (const pid of pids.slice(0, Math.max(0, PURGE_LIMIT - (state.purged || 0)))) {
    if (Date.now() > stopAt) break;
    const paths = [`peoplePrivate/${pid}`, `insurance/${pid}`];
    const gone = atomic_(paths, ([priv, insurance], transaction) => {
      if (!due(priv) || !insurance) return [];
      // 刪了救不回來：再確認一次沒有剛被加入召集、案件沒有剛重新開案
      if (busy_([pid], transaction).size) return [];
      return [
        ...['insurance', 'insuranceMine', 'insuranceStatus'].map((c) => ({ delete: name_(`${c}/${pid}`) })),
        update_(newDoc_(`audit/${Utilities.getUuid()}`), { by: 'backend', action: 'insurance.expire', target: pid, detail: { expiry: priv.data.expiry } }, { stamps: ['at'] }),
      ];
    });
    if (!gone) continue;
    purged++;
    state.purged = (state.purged || 0) + 1;
    save();
  }
  if (purged) {
    run.purged = purged;
    console.log(`已刪除 ${purged} 人過期滿一年的保險資料`);
  }
  // 就算因為時間不夠停下來，也等明天再刪，一天才不會超過上限
  if (pids.length > purged) commit_([pushJob_(`cleanup~${today}`, { type: 'cleanup', count: pids.length - purged })]);
  return true;
}

// 案件結案或刪除後，刪掉簽名圖檔；同意紀錄（signatures）留著
function purgeSignatures_(run, stopAt) {
  const images = query_({ from: [{ collectionId: 'signatureImages' }], select: { fields: [{ fieldPath: 'caseId' }] } }).docs.filter((d) => okId_(d.data.caseId));
  if (!images.length) return true;
  const open = openCases_();
  for (const d of images.filter((i) => !open.includes(i.data.caseId))) {
    if (Date.now() > stopAt) return false;
    // 刪之前再確認一次，可能剛好重新開案
    atomic_([`cases/${d.data.caseId}`], ([c]) => (c && !c.data.closedAtMs ? [] : [{ delete: d.name }]), ['closedAtMs']);
  }
  return true;
}

// ---- 交易 ----

// 讀取、判斷、寫入當成一件事：讀過的資料在寫入前被別人改了，就重讀再判斷。
// work 收到文件、回傳要寫的內容，空的代表不用寫。有寫入回傳 true。fields：只讀這些欄位
function atomic_(paths, work, fields) {
  return retry_(() => {
    const { transaction } = read_('beginTransaction', { options: { readWrite: {} } });
    let ended = false;
    try {
      const writes = work(get_(paths, { transaction, ...(fields ? { mask: { fieldPaths: fields } } : {}) }), transaction);
      if (!writes.length) return false;
      const ok = commit_(writes, transaction);
      ended = true; // 寫好了，或因為資料有人改過而被取消，交易都已經結束
      return ok ? true : RETRY;
    } finally {
      if (!ended) api_('rollback', { transaction }); // 不收尾的話，讀過的資料會被鎖住一陣子
    }
  });
}
