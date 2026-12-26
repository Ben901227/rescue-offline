// 記錄實際出勤的送出：先存在手機（一個帳號、一個案件、一個人一筆），再用交易和雲端比對後寫入。
// 離線時不交給 Firestore 排隊：它會直接蓋掉別人先送達的內容。別人也改過同一天時留著不送，請使用者選要留哪一份。
import { auth, fs, state, email, onChange, beforeSignOut } from './cloud.js';
import { kv, db as local } from './db.js';
import { HELD } from './config.js';
import * as log from './log.js';
import { fail } from './people.js';
import { servedDays } from './lib/attendance.js';
import { toast } from './ui.js';
import { doc, runTransaction, getDocFromServer, FieldPath, deleteField, serverTimestamp } from '../vendor/firebase/firebase.js';

const BOX = 'servedOutbox:';
const WAIT = 15000;
const KEEP_DAYS = 30; // 別的帳號留下、一直沒有回來送的，最多留幾天
const DENIED = '沒有權限，沒有存進去。請重新打開這一頁再試。';
const GONE = '找不到這個人的出勤，沒有存進去。';
const me = () => auth.currentUser?.uid || null;
const keyOf = ({ uid, caseId, pid }) => `${BOX}${uid}~${caseId}~${pid}`;
const mapOf = (actual) => Object.fromEntries(servedDays(actual));
const same = (a, b) => JSON.stringify(servedDays(a)) === JSON.stringify(servedDays(b));
const pick = (actual, dates) => Object.fromEntries(dates.filter((d) => actual[d]).map((d) => [d, actual[d]]));
const diff = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter((d) => a[d] !== b[d]);
const changed = () => window.dispatchEvent(new Event('served-outbox'));

// 一筆的內容：
//   first：記的時候還沒有人記過。整份都要一樣才算相同；all 是整份 { 日期: 組別 }
//   days：改了哪幾天 { 日期: { from: 原本的, to: 改成的 } }，沒到是 null。first 時不用
//   past：送過但不知道有沒有送達的舊內容（first 是整份，否則是 { 日期: 組別或 null }）。雲端是這些內容就是自己寫的，不算衝突
//   clash：{ actual } 和別人記的衝突，當時雲端的內容；error：雲端不收的原因，不會再試
async function items(uid = me()) {
  const out = [];
  for (const k of await local.keys('kv')) if (String(k).startsWith(BOX)) out.push(await kv.get(k));
  return out.filter((x) => x && (uid === null || x.uid === uid));
}
const itemOf = (caseId, pid) => kv.get(keyOf({ uid: me(), caseId, pid }));
// 自己還沒送達的（包括還沒選的），不含雲端不收的
export const pendingServed = async () => (me() ? (await items()).filter((x) => !x.error) : []);

const target = (x) => Object.fromEntries(Object.entries(x.days).map(([d, v]) => [d, v.to]));
// 把待送的疊到雲端讀到的那一份上，畫面才看得到自己記的。served 是 { actual, actualBy, … }
export function withPending(served, x) {
  const base = { ...served, clash: false, failed: null };
  if (!x) return base;
  if (x.error) return { ...base, failed: x.error };
  if (x.clash) return { ...base, clash: true, pending: true };
  return { ...base, actual: x.first ? x.all : mapOf({ ...served.actual, ...target(x) }), actualBy: x.by, pending: true };
}
export const servedItems = async (caseId) => new Map((me() ? await items() : []).filter((x) => x.caseId === caseId).map((x) => [x.pid, x]));

// 和雲端比對：{ write: 要寫的 { 日期: 組別或 null } } 或 { clash: [日期] }；都一樣是 {}
function compare(x, cloud) {
  const now = mapOf(cloud.actual);
  const mine = cloud.actualBy === x.by;
  if (x.first) {
    const dates = diff(now, x.all);
    if (cloud.actualBy && !dates.length) return {};
    if (cloud.actualBy && !(mine && x.past.some((p) => same(p, now)))) return { clash: dates };
    return { write: Object.fromEntries(dates.map((d) => [d, x.all[d] || null])) };
  }
  const want = target(x);
  const at = (d) => now[d] || null;
  const todo = Object.keys(want).sort().filter((d) => at(d) !== want[d]);
  if (!todo.length) return {};
  const ours = (d) => mine && x.past.some((p) => d in p && p[d] === at(d));
  const clash = todo.filter((d) => at(d) !== x.days[d].from && !ours(d));
  return clash.length ? { clash } : { write: Object.fromEntries(todo.map((d) => [d, want[d]])) };
}

// 送一筆：'sent'、'queued'（沒送到，留著再試）、'conflict'，或雲端不收的原因 { error }
async function settle(x) {
  if (!navigator.onLine) return x.clash ? 'conflict' : 'queued';
  const ref = doc(fs, 'cases', x.caseId, 'served', x.pid);
  let expired = false;
  let wrote = false;
  let timer;
  const stop = () => {
    if (expired || me() !== x.uid) throw fail('已經停止', 'cancelled'); // 逾時或換了帳號，就不能再寫
  };
  const run = runTransaction(fs, async (tx) => {
    const snap = await tx.get(ref);
    stop();
    if (!snap.exists()) throw fail(GONE, 'not-found');
    const cloud = snap.data();
    const { write, clash } = compare(x, cloud);
    if (clash) return { clash: mapOf(cloud.actual) };
    if (!write) return {};
    tx.update(ref, ...Object.entries(write).flatMap(([d, g]) => [new FieldPath('actual', d), g || deleteField()]), 'actualBy', x.by, 'updatedAt', serverTimestamp());
    wrote = true;
    return {};
  });
  run.catch(() => {});
  try {
    const out = await Promise.race([run, new Promise((_, no) => (timer = setTimeout(() => ((expired = true), no(fail('逾時', 'timeout'))), WAIT)))]);
    if (me() !== x.uid) return 'queued';
    if (out.clash) {
      await kv.set(keyOf(x), { ...x, clash: { actual: out.clash } });
      return 'conflict';
    }
    await kv.del(keyOf(x));
    return 'sent';
  } catch (e) {
    if (me() !== x.uid) return 'queued';
    const error = { 'permission-denied': DENIED, 'not-found': GONE }[e.code];
    if (error) {
      log.warn('出勤', '實際出勤沒有存進去', e.code);
      return { error };
    }
    if (wrote) await kv.set(keyOf(x), { ...x, tried: true });
    return x.clash ? 'conflict' : 'queued';
  } finally {
    clearTimeout(timer);
  }
}

// 儲存、補送、選擇排成一列，不會同時動同一筆
let line = Promise.resolve();
function oneAtATime(fn) {
  const run = line.then(fn);
  line = run.catch(() => {});
  return run;
}

// next：整份 { 日期: 組別 }；old：畫面打開時的整份（已經疊上待送的）；recorded：之前已經記錄過
export function saveServed(caseId, pid, next, old, recorded) {
  return oneAtATime(async () => {
    const uid = me();
    if (!uid) throw fail('請先登入');
    const found = await itemOf(caseId, pid);
    if (found?.clash) return 'conflict'; // 先選好上一次的
    const before = found?.error ? null : found;
    const moved = diff(old, next);
    if (!moved.length && recorded) return before ? 'queued' : 'sent';
    const first = before ? before.first : !recorded;
    const days = { ...before?.days };
    if (!first) for (const d of moved) days[d] = { from: days[d] ? days[d].from : old[d] || null, to: next[d] || null };
    const past = before?.tried ? [...before.past, before.first ? before.all : target(before)] : before?.past || [];
    const x = { uid, by: email(), caseId, pid, first, all: first ? next : null, days, past, at: new Date().toISOString() };
    await kv.set(keyOf(x), x); // 先存起來：送到一半 App 被關掉也不會不見
    const how = await settle(x);
    if (how.error) {
      // 之前離線記的還沒送達：不能跟著無聲消失，留著寫出原因
      if (before) await kv.set(keyOf(x), { ...x, error: how.error });
      else await kv.del(keyOf(x));
    }
    changed();
    if (how.error) throw fail(how.error, 'refused');
    return how;
  });
}

// 補送自己待送的。沒有網路、還沒確認身分時不做事
export function flushServed() {
  return oneAtATime(async () => {
    const old = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
    for (const x of await items(null)) if ((x.uid !== me() || x.error) && x.at < old) await kv.del(keyOf(x));
    if (!navigator.onLine || !state.role) return;
    const results = [];
    for (const { caseId, pid } of (await pendingServed()).filter((x) => !x.clash)) {
      const x = await itemOf(caseId, pid); // 前一筆送出期間可能已經登出
      if (!x) continue;
      const how = await settle(x);
      if (how === 'queued') continue;
      if (how.error) await kv.set(keyOf(x), { ...x, error: how.error });
      // 交易不會更新手機上的快取：再讀一次，之後離線打開才是新的
      if (how === 'sent') getDocFromServer(doc(fs, 'cases', caseId, 'served', pid)).catch(() => {});
      results.push(how);
    }
    if (!results.length) return;
    changed();
    if (location.hash.startsWith('#/attendance')) return; // 就在出勤頁：卡片上已經寫了
    if (results.includes('conflict')) toast('離線記的出勤，別人也記過，還沒存進去。請打開「出勤」選擇要留哪一份', 8000);
    else if (results.some((r) => r.error)) toast('離線記的出勤沒有存進去。請打開「出勤」看原因', 8000);
  });
}

const clashView = (x) => {
  const now = x.clash.actual;
  const { clash: dates = [] } = compare(x, { actual: now });
  const all = x.first ? diff(now, x.all) : dates;
  // more：除了衝突的日子，還改了別的，選對方的也會照存
  return x.first
    ? { first: true, more: false, dates: [...new Set([...Object.keys(now), ...all, ...Object.keys(x.all)])].sort(), mine: x.all, theirs: now }
    : { first: false, more: Object.keys(x.days).length > dates.length, dates, mine: pick(target(x), dates), theirs: pick(now, dates) };
};
// 打開選擇視窗前用：有連線就先和雲端再比一次。不用選了（內容已經一樣）是 null
export function clashOf(caseId, pid) {
  return oneAtATime(async () => {
    const x = await itemOf(caseId, pid);
    if (!x?.clash) return null;
    const how = await settle(x);
    if (how.error) await kv.set(keyOf(x), { ...x, error: how.error });
    if (how !== 'conflict') return changed(), null;
    return clashView(await itemOf(caseId, pid));
  });
}
// keep：'mine' 用我記的；'theirs' 留對方的，我改的其他日子照存。選完到寫入之間又有人改過，會再回傳 'conflict'
export function resolveServed(caseId, pid, keep) {
  return oneAtATime(async () => {
    const x = await itemOf(caseId, pid);
    if (!x?.clash) return 'sent';
    const { actual } = x.clash;
    const { dates } = clashView(x);
    let days = { ...x.days };
    if (x.first) days = keep === 'mine' ? Object.fromEntries(diff(actual, x.all).map((d) => [d, { from: actual[d] || null, to: x.all[d] || null }])) : {};
    else for (const d of dates) {
      if (keep === 'mine') days[d] = { from: actual[d] || null, to: days[d].to };
      else delete days[d];
    }
    const next = { ...x, first: false, all: null, days, past: [], tried: false };
    delete next.clash;
    let how = 'sent';
    if (Object.keys(days).length) {
      await kv.set(keyOf(x), next);
      how = await settle(next);
      if (how.error) await kv.set(keyOf(x), { ...next, error: how.error });
    } else await kv.del(keyOf(x));
    changed();
    if (how.error) throw fail(how.error, 'refused');
    return how;
  });
}
// 看過「沒有存進去」的原因
export const dropServed = (caseId, pid) => oneAtATime(async () => {
  const x = await itemOf(caseId, pid);
  if (x?.error) await kv.del(keyOf(x));
});

// 使用者自己登出、被移出成員名單：一起刪（畫面會先說明，js/views/settings.js）。選錯帳號而登出（wipe 是 false）時留著
async function clear(uid) {
  if (uid) for (const x of await items(uid)) await kv.del(keyOf(x));
}
beforeSignOut.add(async (wipe) => {
  if (wipe) await clear(me());
});
onChange((s) => {
  if (s.status === 'denied' && !HELD) clear(me()).catch(() => {});
});
