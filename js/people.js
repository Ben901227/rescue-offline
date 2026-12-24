// 人員、活動、積分的雲端讀寫。規則見 firestore.rules，計分與展延的算法見 js/lib/points.js。
//   people/{pid} 姓名、期別、分數    peoplePrivate/{pid} 效期、電話、緊急聯絡人
//   activities/{id} 活動             points/{活動_人員} 積分        audit/{id} 誰改了什麼
// 讀取：離線時用手機上的快取，staleSince() 會說是什麼時候的。
// 寫入：一律要連線，而且等伺服器確認才算成功；沒成功就丟出看得懂的錯誤，畫面不能顯示成功。
import { fs, email, isAdmin, isStaff } from './cloud.js';
import { kv, db as local } from './db.js';
import * as log from './log.js';
import { OWNER_EMAIL } from './config.js';
import { pokeBackend } from './backend.js';
import { RATES, settle } from './lib/points.js';
import { byCohort, contactErrors, activityErrors, newPersonErrors, cohortText, validUntilOf, exportSheets } from './lib/roster.js';
import { buildXlsx } from './lib/xlsx.js';
import {
  doc, collection, query, where, getDoc, getDocs, getDocFromServer, getDocsFromServer, updateDoc, writeBatch, serverTimestamp, deleteField, waitForPendingWrites,
} from '../vendor/firebase/firebase.js';

const MAX_OPS = 500; // Firestore 一批最多幾筆
const WAIT = 15000;
const READ_WAIT = 20000;
const col = (name) => collection(fs, name);
const ref = (name, id) => doc(fs, name, id);
const first = (errors) => Object.values(errors)[0];
const fail = (message, code = 'invalid') => Object.assign(new Error(message), { code });
// 雲端時間統一成 ISO 文字；沒有就是 null
const iso = (v) => (v?.toDate ? v.toDate().toISOString() : v instanceof Date ? v.toISOString() : v || null);

function explain(e) {
  const text = {
    'permission-denied': '沒有權限，沒有存進去。你的身分可能已經改變，請重新打開 App 再試。',
    unavailable: '連不上雲端，沒有完成。請到訊號好的地方再試一次。',
  }[e.code];
  return text ? fail(text, e.code) : e;
}

// ---------- 讀取 ----------
// kv：每一份資料上次從伺服器讀到的時間。登出時手機上的資料會清掉，這個也要一起清
const READ_KEY = 'peopleRead:';
const readKey = (what) => `${READ_KEY}${email()}:${what}`;
const stale = new Map();
const pending = new Set(); // 哪幾份裡面有還沒送到雲端的內容
window.addEventListener('cloud-signout', async () => {
  stale.clear();
  pending.clear();
  for (const k of await local.keys('kv')) if (String(k).startsWith(READ_KEY)) await kv.del(k);
});

// 畫面上這一份是手機上的舊資料時，回傳上次讀到的時間（ISO）；剛從伺服器讀到的是 null。what：'people'、'activities' 或人員編號
export const staleSince = (what) => stale.get(what) ?? null;
// 剛讀到的這一份裡，有這支手機還沒送到雲端的修改（之後可能被拒絕，不能當成存好了）
export const hasPending = (what) => pending.has(what);

// snaps：剛讀到的結果。有任何一份來自手機快取就算舊的；以前沒有完整讀過就不能用，不然會把「沒下載」看成「沒有」
const NOT_YET = '這一頁還沒有下載過，請連上網路再打開。';
async function noteRead(what, snaps) {
  pending[snaps.some((s) => s?.metadata?.hasPendingWrites) ? 'add' : 'delete'](what);
  if (snaps.some((s) => s?.metadata?.fromCache)) {
    const at = await kv.get(readKey(what));
    if (!at) throw fail(NOT_YET, 'offline');
    stale.set(what, at);
  } else {
    stale.delete(what);
    await kv.set(readKey(what), new Date().toISOString());
  }
}
async function reading(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.code === 'permission-denied') throw fail('沒有權限讀取。', e.code);
    if (e.code === 'unavailable') throw fail(NOT_YET, 'offline');
    throw e;
  }
}

const personOf = (d) => {
  const p = d.data();
  return { id: d.id, name: p.name || '', cohort: p.cohort ?? null, note: p.note || '', points: p.points || 0, periodPoints: p.periodPoints || 0, updatedAt: iso(p.updatedAt) };
};
const pointOf = (d) => {
  const p = { id: d.id, ...d.data() };
  for (const k of ['at', 'changedAt', 'voidedAt']) if (p[k]) p[k] = iso(p[k]);
  return p;
};
const activityOf = (d) => ({ id: d.id, ...d.data(), at: iso(d.data().at) });
const privOf = (d) => {
  const p = { ...d.data() };
  if (p.extendedAt) p.extendedAt = iso(p.extendedAt);
  return p;
};
const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.at || '').localeCompare(a.at || '');

// 全部人員，依期別、姓名排序：[{ id, name, cohort, note, points, periodPoints, updatedAt }]，id 就是 personId。
// points 是上次結算時的總分。只有有效搜救員和幹部以上讀得到，其他人會丟出 permission-denied；離線而且沒讀過也會丟錯
export const listPeople = () =>
  reading(async () => {
    const snap = await getDocs(col('people'));
    // 被移出名單又加回來時，手機上的資料清空了但讀取時間還在：快取是空的就當作沒下載過
    if (snap.metadata.fromCache && !snap.docs.length) throw fail(NOT_YET, 'offline');
    await noteRead('people', [snap]);
    return snap.docs.map(personOf).sort(byCohort);
  });

// 全部活動，新的在前面
export const listActivities = () =>
  reading(async () => {
    const snap = await getDocs(col('activities'));
    await noteRead('activities', [snap]);
    return snap.docs.map(activityOf).sort(byDateDesc);
  });

// 自己的人員編號；帳號還沒連到名冊就是 null。離線時用上次記下的，從來沒查過就丟錯
export async function myPid() {
  if (!email()) return null;
  const key = readKey('@me');
  let snap;
  try {
    snap = await getDoc(ref('members', email()));
  } catch (e) {
    const old = e.code === 'unavailable' && (await kv.get(key));
    if (old) return old.pid;
    throw e.code === 'unavailable' ? fail(NOT_YET, 'offline') : e;
  }
  const pid = (snap.exists() && snap.data().personId) || null;
  await kv.set(key, { pid });
  return pid;
}
// 離線時讀手機上沒有的文件會失敗，當成「快取裡沒有」。以前有沒有完整讀過由 noteRead 判斷
const cachedDoc = (r) =>
  getDoc(r).catch((e) => {
    if (e.code !== 'unavailable') throw e;
    return { exists: () => false, metadata: { fromCache: true } };
  });

// 一個人的資料：{ person, priv, points }。
//   priv（效期、電話）只有本人和幹部以上讀得到，其他人是 null
//   過期的人仍看得到自己的 priv，但讀不到 people 和 points，這兩個會是 null
export const getPerson = (pid) =>
  reading(async () => {
    const mine = (await myPid().catch(() => null)) === pid;
    const orNull = (p) => p.catch((e) => {
      if (mine && e.code === 'permission-denied') return null;
      throw e;
    });
    const [person, points, priv] = await Promise.all([
      orNull(cachedDoc(ref('people', pid))),
      orNull(getDocs(query(col('points'), where('personId', '==', pid)))),
      mine || isStaff() ? cachedDoc(ref('peoplePrivate', pid)) : null,
    ]);
    await noteRead(pid, [person, points, priv]);
    return {
      person: person?.exists() ? personOf(person) : null,
      priv: priv?.exists() ? privOf(priv) : null,
      // 自己的名冊資料不在快取裡，表示效期過了讀不到；積分也一樣，不能當成 0 分
      points: points && !(mine && person?.metadata.fromCache && !person.exists()) ? points.docs.map(pointOf).sort(byDateDesc) : null,
    };
  });

// ---------- 寫入 ----------
const needNet = () => {
  if (!navigator.onLine) throw fail('目前離線，沒有送出。連上網路後再按一次。', 'offline');
};
// 要改資料之前先讀伺服器上最新的，不能用手機快取。
// 讀到的會疊上這支手機還在排隊的寫入（上次逾時的），那些可能被拒絕：等它們有結果後再讀一次
// 這裡失敗代表這一次什麼都還沒寫，所以錯誤代碼用 unsent，和寫入後的 timeout 分開
async function fresh(get) {
  needNet();
  const read = async () => {
    let timer;
    const late = new Promise((_, rej) => {
      timer = setTimeout(() => rej(fail('雲端一直沒有回應。請確認訊號；如果同時開著兩個 App 分頁，請全部關掉再重新打開。', 'unsent')), READ_WAIT);
    });
    return Promise.race([get(), late]).finally(() => clearTimeout(timer));
  };
  try {
    const got = await read();
    if (![got].flat().some((s) => s?.metadata?.hasPendingWrites)) return got;
    let timer;
    const late = new Promise((_, rej) => {
      timer = setTimeout(() => rej(fail('上一次送出的內容還在等雲端確認。請到訊號好的地方等一下，再試一次。', 'unsent')), WAIT);
    });
    await Promise.race([waitForPendingWrites(fs), late]).finally(() => clearTimeout(timer));
    return await read();
  } catch (e) {
    throw explain(e);
  }
}

// 送出並等伺服器確認。what 會寫進使用記錄，不能放姓名、電話
async function send(write, what) {
  needNet();
  let timer;
  try {
    const sent = write();
    sent.catch(() => {}); // 逾時之後才失敗的，不要變成沒人處理的錯誤
    await Promise.race([
      sent,
      new Promise((_, rej) => {
        timer = setTimeout(() => rej(fail('訊號太弱，還沒收到雲端的確認。訊號恢復後可能會自己送出，請等一下重新打開這一頁，看有沒有存進去。', 'timeout')), WAIT);
      }),
    ]);
    log.info('人員', what);
  } catch (e) {
    log.warn('人員', `${what}沒有成功`, e.code || e.message);
    throw explain(e);
  } finally {
    clearTimeout(timer);
  }
}
function sendOps(ops, what) {
  return send(() => {
    const batch = writeBatch(fs);
    for (const op of ops) op(batch);
    return batch.commit();
  }, what);
}
// 操作紀錄，和要記的那次修改放在同一批，才不會只成功一半
const audit = (action, target, detail) => (b) => b.set(doc(col('audit')), { at: serverTimestamp(), by: email(), action, target, detail });

// 本人改自己的電話與緊急聯絡人
export async function saveMyContact(input) {
  const { errors, value } = contactErrors(input);
  if (first(errors)) throw fail(first(errors));
  needNet();
  const pid = await fresh(myPid);
  if (!pid) throw fail('你的帳號還沒有連到名冊，請告訴管理員。');
  await send(() => updateDoc(ref('peoplePrivate', pid), value), '修改自己的聯絡資料');
}

const basics = ({ name = '', cohort = null, note = '' }) => ({ name, cohort, note });
// 管理員：改姓名、期別、備註。was 是表單打開時的內容：只寫有改的欄位，同一欄別人剛改過就先擋下
export async function savePerson(pid, input, was = null) {
  const after = { name: String(input.name ?? '').trim(), cohort: input.cohort ?? null, note: String(input.note ?? '').trim() };
  if (!after.name || after.name.length > 60) throw fail('請填姓名，最多 60 個字');
  if (after.cohort !== null && !(Number.isInteger(after.cohort) && after.cohort >= 0)) throw fail('期別要是數字');
  const cur = await fresh(() => getDocFromServer(ref('people', pid)));
  if (!cur.exists()) throw fail('名冊上找不到這個人');
  const before = basics(cur.data());
  const keys = Object.keys(after).filter((k) => after[k] !== (was || before)[k]);
  if (was && keys.some((k) => before[k] !== was[k])) throw fail('別人剛改過這個人的資料，沒有儲存。請關掉這個視窗、重新打開這一頁再改。');
  if (!keys.length) return;
  const change = Object.fromEntries(keys.map((k) => [k, after[k]]));
  await sendOps([(b) => b.update(ref('people', pid), { ...change, updatedAt: serverTimestamp() }), audit('person.save', pid, { before, after: { ...before, ...change } })], '修改名冊');
}

// 新增人員用的編號。和活動一樣，畫面在第一次送出前先取好，重送時用同一個
export const newPersonId = () => doc(col('people')).id;

// 管理員：在名冊新增一個人。名冊、效期、操作紀錄同一批寫入，回傳人員編號。
// 姓名和期別都相同時丟出 code 'same'，確定是不同人才帶 allowSame 再送
export async function addPerson({ id, ...input }, { allowSame = false } = {}) {
  if (!isAdmin()) throw fail('只有管理員可以新增人員', 'permission-denied');
  const { errors, value: v } = newPersonErrors(input);
  if (first(errors)) throw fail(first(errors));
  const pid = id || newPersonId();
  const person = { name: v.name, cohort: v.cohort, note: v.note, points: 0, periodPoints: 0 };
  const base = { start: v.start, expiry: v.expiry, reason: '新增人員' };
  const contact = { phone: v.phone, emergency: v.emergency };
  const [people, priv] = await fresh(() => Promise.all([getDocsFromServer(col('people')), getDocFromServer(ref('peoplePrivate', pid))]));
  const old = people.docs.find((d) => d.id === pid);
  if (old) {
    // 上一次逾時的其實有送到
    const { phone, emergency = {}, base: b = {} } = priv.data() || {};
    const flat = (p, e, x) => JSON.stringify([p.name, p.cohort, p.note, x.phone, x.emergency.name, x.emergency.phone, x.emergency.relation, e.start, e.expiry]);
    if (flat(old.data(), b, { phone, emergency }) === flat(person, base, contact)) return pid;
    throw fail('這個人剛才已經新增了，內容和現在填的不同。請關掉這個視窗，到名單上點他的名字再修改。');
  }
  if (!allowSame && people.docs.some((d) => d.data().name === v.name && d.data().cohort === v.cohort)) throw fail(`名冊上已經有${cohortText(v.cohort)}的「${v.name}」，還沒有新增。`, 'same');
  await sendOps(
    [
      (b) => b.set(ref('people', pid), { ...person, updatedAt: serverTimestamp() }),
      (b) => b.set(ref('peoplePrivate', pid), { email: '', ...contact, base, start: v.start, expiry: v.expiry, validFrom: v.start }),
      audit('person.add', pid, { name: v.name, cohort: v.cohort, note: v.note, start: v.start, expiry: v.expiry }),
    ],
    '新增人員'
  );
  return pid;
}

// 一次登記用的編號。畫面在第一次送出前先取好，重送時用同一個，才不會登記成兩場
export const newActivityId = () => doc(col('activities')).id;

// 幹部以上：登記一場活動，並替每個人記一筆積分。回傳活動編號。
// 帶 id 重送時只補還沒寫進去的；同一個編號但內容不同會拒絕
export async function addActivity({ id, name, date, category, days }, personIds) {
  const body = { name: String(name ?? '').trim(), date, category, days };
  const wrong = first(activityErrors(body));
  if (wrong) throw fail(wrong);
  const pids = [...new Set(personIds)];
  if (!pids.length) throw fail('請至少勾選一個人');
  const activityId = id || newActivityId();
  const stamp = () => ({ by: email(), at: serverTimestamp() });

  const todo = async () => {
    const [act, pts] = await fresh(() => Promise.all([getDocFromServer(ref('activities', activityId)), getDocsFromServer(query(col('points'), where('activityId', '==', activityId)))]));
    if (act.exists() && Object.keys(body).some((k) => act.data()[k] !== body[k])) throw fail('這次活動已經登記過了，內容和現在填的不同。請回到登記頁重新填一次。');
    const have = new Set(pts.docs.map((d) => d.data().personId));
    return [
      ...(act.exists() ? [] : [(b) => b.set(ref('activities', activityId), { ...body, ...stamp() })]),
      ...pids.filter((p) => !have.has(p)).map((personId) => (b) =>
        b.set(ref('points', `${activityId}_${personId}`), { personId, activityId, ...body, points: RATES[category] * days, ...stamp(), changedAt: serverTimestamp() })),
    ];
  };

  const ops = await todo();
  for (let i = 0; i < ops.length; i += MAX_OPS) {
    try {
      await sendOps(ops.slice(i, i + MAX_OPS), `登記活動（${pids.length} 人）`);
    } catch (e) {
      // 被拒絕的可能是上一次其實有送到（積分不能覆寫）：重讀一次，都在了就算成功
      // 重讀失敗就當作不確定（不能丟出 unsent，前幾批可能已經寫進去了）
      if (e.code === 'permission-denied' && !(await todo().catch(() => [0])).length) break;
      if (i) throw Object.assign(fail(`只登記了一部分，還沒完成。請再送一次，不會重複登記。（${e.message}）`, e.code), { partial: true });
      throw e;
    }
  }
  pokeBackend();
  return activityId;
}

// 幹部以上：作廢一筆積分。原紀錄留著，不能復原
export async function voidPoint(id, reason) {
  const why = String(reason ?? '').trim();
  if (!why) throw fail('請填作廢的原因');
  if (why.length > 200) throw fail('原因太長了，請縮短一點');
  const cur = await fresh(() => getDocFromServer(ref('points', id)));
  if (!cur.exists()) throw fail('找不到這筆積分');
  if (cur.data().voidedAt) throw fail('這筆已經作廢了');
  await sendOps(
    [(b) => b.update(ref('points', id), { voidedAt: serverTimestamp(), voidedBy: email(), voidReason: why, changedAt: serverTimestamp() }), audit('point.void', id, { reason: why })],
    '作廢積分'
  );
  pokeBackend();
}

// ---------- 結算與調整效期（管理員） ----------
// 依 base 和全部積分重算一個人，回傳 { before, after, ops }；沒有要改的 ops 是空的。
// ops 同時改三個地方：peoplePrivate 的效期、people 的分數、帳號（members）的期限
function recompute({ pid, person, priv, points, accounts, base = priv?.base }) {
  if (!base?.start || !base?.expiry) throw fail('沒有效期資料，請先按「調整效期」');
  const s = settle({ base, points });
  const before = { start: priv?.start ?? null, expiry: priv?.expiry ?? null, points: person.points || 0, periodPoints: person.periodPoints || 0 };
  const after = { start: s.start, expiry: s.expiry, points: s.total, periodPoints: s.periodPoints };
  const until = validUntilOf(s.expiry);
  const reset = base !== priv?.base;
  const stillValid = !!priv?.expiry && Date.now() < validUntilOf(priv.expiry).getTime();
  const keepFrom = stillValid && (base.start === priv.start || new Date(`${base.start}T00:00:00+08:00`).getTime() > Date.now());
  const ops = [];
  if (before.points !== after.points || before.periodPoints !== after.periodPoints) ops.push((b) => b.update(ref('people', pid), { points: after.points, periodPoints: after.periodPoints, updatedAt: serverTimestamp() }));
  if (before.start !== after.start || before.expiry !== after.expiry || reset) {
    // extendedAt：因為積分而展延的時間，提醒本人用；效期縮回來就拿掉
    const later = before.expiry && after.expiry > before.expiry;
    const extendedAt = later && s.extended ? serverTimestamp() : before.expiry === after.expiry ? undefined : deleteField();
    // base、validFrom 只有調整效期時才寫。validFrom 是從哪天起有效，算補貼用；start 是計分的開始日，提前展延後會是未來的日期，
    // 而「調整效期」的視窗會先填好它。所以還在效期內、開始日沒有改或是未來時，不寫 validFrom，不然原本有效的日子會變成沒有補貼。
    // 結算也寫的話，會把別台手機剛調整的蓋回舊的，之後再結算也救不回來
    ops.push((b) => b.set(ref('peoplePrivate', pid), { ...(reset ? { base, ...(keepFrom ? {} : { validFrom: base.start }) } : {}), start: after.start, expiry: after.expiry, ...(extendedAt === undefined ? {} : { extendedAt }) }, { merge: true }));
  }
  for (const m of accounts) {
    if (m.email === OWNER_EMAIL) continue; // 第一位管理員一直有效，規則也不讓改
    const now = m.validUntil?.toDate ? m.validUntil.toDate() : m.validUntil && new Date(m.validUntil);
    if (now && now.getTime() === until.getTime()) continue;
    // 批次加入的標記還在的話，規則不讓改（見 firestore.rules）；其他標記（bind）留著
    ops.push((b) => b.update(ref('members', m.email), { validUntil: until, ...(m.via === 'batch' ? { via: deleteField() } : {}) }));
  }
  return { before, after, ops };
}
export { col, ref, iso, fail, fresh, send, sendOps, audit }; // 綁定（js/bind.js）共用
const accountsOf = (snap) => snap.docs.map((d) => ({ email: d.id, ...d.data() }));

// 管理員：手動調整效期，之後從這一段重新計分。reason 必填
export async function resetValidity(pid, { start, expiry, reason }) {
  const why = String(reason ?? '').trim();
  if (!why) throw fail('請填調整效期的原因');
  if (why.length > 200) throw fail('原因太長了，請縮短一點');
  const base = { start, expiry, reason: why };
  settle({ base, points: [] }); // 日期不對先擋下來
  const [person, priv, points, members] = await fresh(() =>
    Promise.all([
      getDocFromServer(ref('people', pid)),
      getDocFromServer(ref('peoplePrivate', pid)),
      getDocsFromServer(query(col('points'), where('personId', '==', pid))),
      getDocsFromServer(query(col('members'), where('personId', '==', pid))),
    ])
  );
  if (!person.exists()) throw fail('名冊上找不到這個人');
  const { before, after, ops } = recompute({ pid, person: person.data(), priv: priv.exists() ? privOf(priv) : null, points: points.docs.map(pointOf), accounts: accountsOf(members), base });
  const span = ({ start: s, expiry: e }) => ({ start: s, expiry: e });
  await sendOps([...ops, audit('validity.reset', pid, { reason: why, base: span(base), before: span(before), after: span(after) })], '調整效期');
}

// 管理員：依積分重算每個人的總分與效期。write: false 只預覽，不寫任何東西。
// seen：畫面上預覽的內容。重算後不一樣就不寫，丟出 code 'changed' 並附上新的 rows，讓人重看一次。
// 回傳有變動的人 [{ pid, name, cohort, before, after }]；資料不完整算不出來的是 { pid, name, cohort, error }
export async function settleAll({ write, seen }) {
  const [people, privs, points, members] = await fresh(() => Promise.all(['people', 'peoplePrivate', 'points', 'members'].map((c) => getDocsFromServer(col(c)))));
  const privBy = new Map(privs.docs.map((d) => [d.id, privOf(d)]));
  const pointsBy = group(points.docs.map(pointOf), (p) => p.personId);
  const accountsBy = group(accountsOf(members).filter((m) => m.personId), (m) => m.personId);
  const rows = [];
  const jobs = [];
  for (const { id: pid, name, cohort, ...person } of people.docs.map(personOf).sort(byCohort)) {
    try {
      const { before, after, ops } = recompute({ pid, person, priv: privBy.get(pid) || null, points: pointsBy.get(pid) || [], accounts: accountsBy.get(pid) || [] });
      if (!ops.length) continue;
      rows.push({ pid, name, cohort, before, after });
      jobs.push({ pid, before, after, ops });
    } catch (e) {
      rows.push({ pid, name, cohort, error: e.message });
    }
  }
  if (write && seen && JSON.stringify(seen) !== JSON.stringify(rows)) throw Object.assign(fail('剛才又有人登記或修改，內容和你看到的不同，還沒有寫入。請重新看一次再確定。', 'changed'), { rows });
  if (!write || !jobs.length) return rows;
  // 同一個人的修改一定在同一批；每一批各附一筆操作紀錄
  const packs = [];
  for (const j of jobs) {
    if (!packs.length || packs.at(-1).ops.length + j.ops.length > MAX_OPS - 1) packs.push({ ops: [], changes: [] });
    packs.at(-1).ops.push(...j.ops);
    packs.at(-1).changes.push({ pid: j.pid, before: j.before, after: j.after });
  }
  let done = 0;
  for (const { ops, changes } of packs) {
    try {
      await sendOps([...ops, audit('settle', 'people', { count: changes.length, changes })], `結算（${changes.length} 人）`);
    } catch (e) {
      throw done ? fail(`只完成前 ${done} 人，其他人還沒改。請再按一次「結算」。（${e.message}）`, e.code) : e;
    }
    done += changes.length;
  }
  return rows;
}

// ---------- 匯出 Excel（管理員） ----------
// 名冊、活動、積分三張表。先記下誰匯出過，記不進去就不給檔案。生日等保險資料不在裡面
export async function exportPeople() {
  if (!isAdmin()) throw fail('只有管理員可以匯出人員資料', 'permission-denied');
  const [ppl, privs, acts, pts] = await fresh(() => Promise.all(['people', 'peoplePrivate', 'activities', 'points'].map((c) => getDocsFromServer(col(c)))));
  const privBy = new Map(privs.docs.map((d) => [d.id, privOf(d)]));
  const data = {
    people: ppl.docs.map((d) => ({ ...personOf(d), priv: privBy.get(d.id) || null })).sort(byCohort),
    activities: acts.docs.map(activityOf).sort(byDateDesc),
    points: pts.docs.map(pointOf).sort(byDateDesc),
  };
  const file = buildXlsx(exportSheets(data));
  try {
    await sendOps([audit('people.export', 'people', { people: data.people.length, activities: data.activities.length, points: data.points.length })], '匯出人員資料');
  } catch (e) {
    const why = { timeout: '訊號太弱。請到訊號好的地方再試一次。', 'permission-denied': '沒有權限。你的身分可能已經改變，請重新打開 App 再試。' }[e.code];
    throw why ? fail(why, e.code) : e;
  }
  return file;
}

function group(list, keyOf) {
  const m = new Map();
  for (const x of list) m.has(keyOf(x)) ? m.get(keyOf(x)).push(x) : m.set(keyOf(x), [x]);
  return m;
}
