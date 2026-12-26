// 出勤：實際出勤的紀錄、核定、任務積分、補貼。寫入格式見 firestore.rules，計算見 js/lib/attendance.js、js/lib/allowance.js，畫面見 js/views/attendance.js。
//
// 核定與補貼一律走 js/sensitive.js：整批成功或整批不寫，不會離線排隊晚點才送，金額也不留在手機的離線資料庫。
// 重複按、逾時重送、兩人同時核定都不會多給積分：每次都從雲端現在的內容重新算「還差什麼」，已經寫好就什麼都不送；
// 規則再用核定次數（rev）與固定的積分編號擋住同時寫入。
// 金額不能寫進使用記錄、操作紀錄或錯誤訊息。
import { auth, fs, state, email, isAdmin, isStaff } from './cloud.js';
import * as log from './log.js';
import { col, ref, fail, fresh } from './people.js';
import { pokeBackend } from './backend.js';
import { readSensitive, commitSensitive } from './sensitive.js';
import { todayTW } from './lib/roster.js';
import { RATES } from './lib/points.js';
import { servedDays, attendanceDays, pointChanges, isGuest } from './lib/attendance.js';
import { calcAllowance } from './lib/allowance.js';
import { needsCover } from './lib/callout.js';
import { toast } from './ui.js';
import { collection, doc, query, where, getDoc, getDocs, getDocsFromServer, getDocFromServer, updateDoc, FieldPath, deleteField, serverTimestamp, waitForPendingWrites } from '../vendor/firebase/firebase.js';

const WAIT = 15000;
const TRIES = 3; // 結果不明或同時有人在寫時，重讀再算幾次
const TOGETHER = 5; // 同時核定幾個人
const listOf = (c, k) => (Array.isArray(c?.[k]) ? c[k] : []);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameActual = (a, b) => same(servedDays(a), servedDays(b));
// 實際出勤一個人在一個案件一份，不分梯次；類別與補貼上限照第一梯的召集（notices/案件編號）
const servedRef = (caseId, pid) => doc(fs, 'cases', caseId, 'served', pid);

// 這個人能做什麼。真正擋住的是規則；結案後也一樣能記錄與核定
export function attendanceRights(c) {
  const mine = (k) => state.role === 'member' && !!state.personId && listOf(c, k).includes(state.personId);
  const lead = isStaff() || mine('aclLeaders');
  return { lead, record: lead || mine('aclRecorders'), staff: isStaff() };
}

// ---------- 畫面的一列 ----------
// money 只有帶隊官以上才傳：{ rate, contact, allowance }；其他人的列裡沒有 pay。
// state：new 還沒記錄、open 還沒核定、final 已核定、changed 核定後改過出勤或類別、pay 只有補貼要重算、guest 非搜救員
// pay：{ days, amount, final }；還沒設定單價是 null；算不出來是 { error }
// person：{ id, name, status: 'approved' 還在名單上 | 'left', plan: 核准的 { 日期: 組別 }, actual, actualBy, pending }
export function rowOf({ person: s, notice, attendance: a = null, points = null, money = null, today = todayTW() }) {
  const guest = isGuest(s.id);
  const recorded = !!s.actualBy;
  // 還沒記錄時先帶入核准的日子，還沒到的不帶
  const actual = recorded ? Object.fromEntries(servedDays(s.actual)) : Object.fromEntries(servedDays(s.plan).filter(([d]) => d <= today));
  const days = attendanceDays(actual);
  const row = { id: s.id, name: s.name, plan: s.plan, status: s.status, guest, recorded, actual, was: Object.fromEntries(servedDays(s.actual)), days, pending: !!s.pending, missing: recorded && s.status === 'approved' ? Object.keys(s.plan).filter((d) => d <= today && !actual[d]).sort() : [], points: guest ? 0 : days * RATES.mission };
  if (guest) return { ...row, state: 'guest' };
  if (!recorded) row.state = 'new';
  else if (!a) row.state = 'open';
  else if (!sameActual(a.actual, actual) || a.category !== notice.category) row.state = 'changed';
  else {
    row.state = 'final';
    if (points) row.points = points.reduce((n, p) => n + p.points, 0); // 核定過的以真正登記的積分為準
  }
  if (!money) return row;
  const { rate, contact, allowance } = money;
  let calc = null;
  if (rate && !contact && paidDays(actual).length) row.pay = { error: '還沒有效期資料' };
  else {
    calc = calcAllowance({ actual, capDays: notice.capDays, rate, expiry: contact?.expiry ?? null, validFrom: contact?.validFrom ?? null });
    row.pay = calc && { days: calc.days, amount: calc.amount, final: false };
  }
  if (row.state === 'final' && rate) {
    if (allowance && (!calc || samePay(allowance, calc))) row.pay = { days: allowance.days, amount: allowance.amount, final: true };
    else row.state = 'pay';
  }
  return row;
}
const paidDays = (actual) => servedDays(actual).filter(([, g]) => g !== 'support');
const samePay = (a, b) => a.days === b.days && a.amount === b.amount && same(a.dates, b.dates) && sameActual(a.paid, b.paid);

// ---------- 讀取 ----------
// 各梯核准的日子合在一起。同一天兩梯都有時，留要投保的那一組
export function planOf(signups) {
  const plan = {};
  for (const { group, approvedDates } of signups) for (const d of approvedDates) if (!plan[d] || needsCover(group)) plan[d] = group;
  return plan;
}
const rows = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id, pending: !!d.metadata?.hasPendingWrites }));
// 讀不到（沒有權限、離線又沒有快取）就是 null
const orNull = (p) => p.catch((e) => {
  if (['permission-denied', 'unavailable'].includes(e.code)) return null;
  throw e;
});

// 出勤頁要的全部內容：{ rights, notice, rows, rate: 有沒有單價（帶隊官以上才有）, money: 讀到金額了沒, moneyError: 有連線但讀不到金額 }。
// notice 是 null：沒有召集；unreadable 是 true 時是讀不到，不知道有沒有。金額要連線才讀，不留在手機
export async function loadAttendance(c, today = todayTW()) {
  const rights = attendanceRights(c);
  if (!rights.record) throw fail('只有這個案件的帶隊官、記錄人和幹部可以看。', 'permission-denied');
  const n = await orNull(getDoc(ref('notices', c.id)));
  if (!n?.exists() || n.data().status === 'draft') return { rights, notice: null, unreadable: !n, rows: [], money: false };
  const notice = n.data();
  const sub = (name) => getDocs(collection(fs, 'cases', c.id, name)).catch((e) => {
    throw e.code === 'permission-denied' ? fail('沒有權限讀取。', e.code) : fail('這一頁還沒有下載過，請連上網路再打開。', 'offline');
  });
  const [served, signups] = await Promise.all([sub('served'), sub('signups')]);
  if (!served.docs.length && served.metadata?.fromCache) throw fail('這一頁還沒有下載過，請連上網路再打開。', 'offline');
  const ofCase = (name) => orNull(getDocs(query(col(name), where('caseId', '==', c.id))));
  const [att, pts] = await Promise.all([ofCase('attendance'), ofCase('points')]);
  const attBy = new Map((att ? rows(att) : []).map((a) => [a.personId, a]));
  const approved = rows(signups).filter((s) => s.status === 'approved');
  const people = rows(served).map((s) => ({ s, mine: approved.filter((x) => x.personId === s.id) }))
    .map(({ s, mine }) => ({ ...s, status: mine.length ? 'approved' : 'left', plan: planOf(mine) }))
    .filter((s) => s.status === 'approved' || attendanceDays(s.actual) || attBy.has(s.id));
  const pointsOf = (pid) => pts && rows(pts).filter((p) => p.personId === pid && !p.voidedAt);

  let money = null;
  let moneyError = false;
  if (rights.lead && navigator.onLine) {
    money = await readMoney(c.id, people, attBy, rights.staff).catch((e) => {
      // 出勤還是要能看、能記，不因為補貼讀不到就整頁打不開
      moneyError = e.kind !== 'offline';
      if (moneyError) log.warn('出勤', '讀不到補貼', e.kind || e.name);
      return null;
    });
  }
  return {
    rights, notice, rate: !!money?.rate, money: !!money, moneyError, unread: !att,
    rows: people.map((s) => rowOf({ person: s, notice, today, attendance: attBy.get(s.id), points: pointsOf(s.id), money: money && { rate: money.rate, ...money.by.get(s.id) } }))
      .sort((a, b) => a.guest - b.guest || a.name.localeCompare(b.name, 'zh-Hant')),
  };
}
async function readMoney(caseId, people, attBy, staff) {
  const uid = auth.currentUser?.uid;
  const read = (path) => readSensitive(path, { uid });
  const rate = await read(`cases/${caseId}/finance/rate`);
  const by = new Map(await Promise.all(people.filter((s) => !isGuest(s.id)).map(async (s) => {
    const [allowance, contact, now] = await Promise.all([
      attBy.has(s.id) ? read(`cases/${caseId}/allowances/${s.id}`) : null,
      read(`cases/${caseId}/contacts/${s.id}`),
      staff ? read(`peoplePrivate/${s.id}`) : null, // 幹部看得到最新的效期：核定後改過就會提示重算
    ]);
    const c = now || contact;
    return [s.id, { allowance, contact: c && { expiry: c.expiry ?? null, validFrom: c.validFrom ?? null } }];
  })));
  return { rate, by };
}

// 出勤履歷，新的在前面；更正成 0 天的不列。沒帶 pid 是全部人。沒有金額
export async function listAttendance(pid = null) {
  let snap;
  try {
    snap = await getDocs(pid ? query(col('attendance'), where('personId', '==', pid)) : col('attendance'));
  } catch (e) {
    throw e.code === 'permission-denied' ? fail('沒有權限讀取。', e.code) : fail('出勤履歷還沒有下載過，請連上網路再打開。', 'offline');
  }
  if (snap.metadata?.fromCache && !snap.docs.length) throw fail('出勤履歷還沒有下載過，請連上網路再打開。', 'offline');
  const last = (a) => servedDays(a.actual).at(-1)[0];
  return rows(snap).filter((a) => attendanceDays(a.actual)).sort((a, b) => last(b).localeCompare(last(a)));
}

// 這支手機排隊中的寫入都有結果之後
export const whenSent = () => waitForPendingWrites(fs).catch(() => {});

// 這支手機還有沒有沒送達的寫入（離線記的出勤、案件修改）。登出會清掉，所以登出前要先問
export const hasUnsent = () => soon(whenSent().then(() => 'none'), 800).then((r) => r !== 'none');

// 幾秒內讀不到就算了，是 null
const soon = (p, ms = 4000) => {
  let timer;
  return Promise.race([p.catch(() => null), new Promise((res) => (timer = setTimeout(res, ms, null)))]).finally(() => clearTimeout(timer));
};

// ---------- 記錄實際出勤 ----------
// 記錄人、帶隊官。actual 是 { 日期: 組別 }，都沒到就是 {}。離線可以先記，連上網路會自動送出。
//   was：畫面打開時的內容。只送有改的那幾天，別人同時改的其他天才不會被蓋掉；沒給就用手機上的
//   recorded：之前已經記錄過。都沒有改就不寫
// 回傳 'sent' 已送達、'queued' 還在手機上等
export async function setActual(caseId, pid, actual, { was, recorded = false } = {}) {
  const days = servedDays(actual);
  if (days.some(([d]) => d > todayTW())) throw fail('還沒到的日子不能記錄出勤');
  const target = servedRef(caseId, pid);
  if (!was) {
    const s = await getDoc(target);
    if (!s.exists()) throw fail('找不到這個人的出勤');
    was = s.data().actual || {};
    recorded = !!s.data().actualBy;
  }
  const next = Object.fromEntries(days);
  const old = Object.fromEntries(servedDays(was));
  const changed = [...new Set([...Object.keys(old), ...Object.keys(next)])].sort().filter((d) => old[d] !== next[d]);
  if (!changed.length && recorded) return 'sent';
  // 有連線時先看雲端現在的內容：別人剛記過或改過同一天就不蓋掉。讀不到（訊號差、離線）就照舊排隊，之後以最後送達的為準
  const now = navigator.onLine && (await soon(getDocFromServer(target)));
  if (now && now.exists()) {
    const cloudDays = now.data().actual || {};
    const taken = !recorded && now.data().actualBy && !sameActual(cloudDays, next);
    if (taken || changed.some((d) => cloudDays[d] !== old[d] && cloudDays[d] !== next[d])) throw fail('別人剛記過這個人的出勤，你的沒有存進去。現在是最新的內容，請確認後再改。', 'changed');
  }
  const sent = updateDoc(target, ...changed.flatMap((d) => [new FieldPath('actual', d), next[d] || deleteField()]), 'actualBy', email(), 'updatedAt', serverTimestamp());
  let late = false;
  const done = sent.then(() => 'sent', async (e) => {
    // 內容和雲端現在的一樣時，規則會當成沒有改而拒絕，不算失敗
    const now = e.code === 'permission-denied' && (await getDocFromServer(target).catch(() => null));
    if (now && now.exists() && now.data().actualBy && changed.every((d) => now.data().actual?.[d] === next[d])) return 'sent';
    log.warn('出勤', '實際出勤沒有存進去', e.code || e.name);
    if (late) toast('剛才離線記的出勤沒有存進去，請重新打開出勤頁確認', 8000);
    throw fail(e.code === 'permission-denied' ? '沒有權限，沒有存進去。請重新打開這一頁再試。' : '沒有存進去，請再試一次。', e.code);
  });
  done.catch(() => {}); // 排隊之後才失敗的，上面已經說過
  let timer;
  const wait = new Promise((res) => {
    timer = setTimeout(() => ((late = true), res('queued')), navigator.onLine ? WAIT : 0);
  });
  return Promise.race([done, wait]).finally(() => clearTimeout(timer));
}

// ---------- 核定 ----------
const FIXED = '更正出勤'; // 重新核定時作廢積分的原因；其他原因都是幹部另外作廢的
const KIND = {
  offline: '目前連不上網路，沒有核定。請到訊號好的地方再試。',
  denied: '沒有權限，或剛才有人改過。請重新打開這一頁再試。',
  unknown: '不確定有沒有核定成功。請重新打開這一頁確認，再按一次不會重複加分。',
};
const explain = (e) => (e.name === 'SensitiveError' ? fail(KIND[e.kind] || '雲端沒有接受，請再試一次。', e.kind) : e);
// 照抄雲端的時間：伺服器的時間到百萬分之一秒，轉成 Date 會少掉尾數，規則就認不得
class ExactTime extends Date {
  constructor(text) {
    super(text);
    this.text = text;
  }
  toISOString() {
    return this.text;
  }
}

// 算出一個人還差哪些寫入；都寫好了是空的。資料不齊、不該核定的丟出看得懂的錯誤
async function plan(caseId, pid, { uid, seen }) {
  const read = (path) => readSensitive(path, { uid });
  if (isGuest(pid)) throw fail('非搜救員不用核定，沒有積分和補貼');
  const snap = await fresh(() => getDocFromServer(servedRef(caseId, pid))); // 手機上還沒送出的出勤會先等它送達
  if (!snap.exists()) throw fail('找不到這個人的出勤');
  const s = snap.data();
  if (!s.actualBy) throw fail('還沒記錄實際出勤');
  if (seen && !sameActual(seen, s.actual)) throw fail('出勤紀錄剛改過，還沒核定。請重新打開這一頁，確認後再核定。', 'changed');
  const served = servedDays(s.actual);
  if (served.some(([d]) => d > todayTW())) throw fail('有還沒到的日子，不能核定');
  // 先讀出勤再讀積分：中間有人核定的話，核定次數對不上，規則會擋下，不會用舊的積分算
  const [notice, was] = await Promise.all([read(`notices/${caseId}`), read(`attendance/${caseId}_${pid}`)]);
  if (!notice || notice.status === 'draft') throw fail('召集還沒發送，不能核定');
  if (notice.drill) throw fail('這是演練，不能核定出勤');
  const pts = await fresh(() => getDocsFromServer(query(col('points'), where('personId', '==', pid))));
  const existing = pts.docs.map((d) => ({ ...d.data(), id: d.id }));

  const by = email();
  const actual = Object.fromEntries(served);
  const writes = [];
  const redo = !was || !sameActual(was.actual, actual) || was.category !== notice.category;
  const rev = redo ? (was?.rev || 0) + 1 : was.rev;
  if (redo) {
    writes.push({ path: `attendance/${caseId}_${pid}`, set: { personId: pid, caseId, title: notice.title, category: notice.category, actual, days: served.length, rev, by }, serverTime: ['at'] });
    // 上次核定過、積分卻已經作廢的日子，是幹部另外作廢的，不能因為重新核定又加回來
    const ofCase = existing.filter((p) => p.id.startsWith(`mission~${caseId}~`));
    const live = new Set(ofCase.filter((p) => !p.voidedAt).map((p) => p.date));
    const byHand = ofCase.filter((p) => p.voidedAt && p.voidReason !== FIXED).map((p) => p.date);
    const voided = new Set([...servedDays(was?.actual).map(([d]) => d), ...byHand].filter((d) => !live.has(d)));
    const { create, voidIds, needsStaff } = pointChanges({
      caseId, personId: pid, title: notice.title, category: notice.category, rev, existing, actual: Object.fromEntries(served.filter(([d]) => !voided.has(d))),
    });
    if (needsStaff && !isStaff()) throw fail('這個人的積分作廢過，或案件改過類別，要請幹部核定');
    for (const { id, ...p } of create) writes.push({ path: `points/${id}`, set: { ...p, by }, serverTime: ['at', 'changedAt'], create: true });
    for (const id of voidIds) writes.push({ path: `points/${id}`, set: { voidedBy: by, voidReason: FIXED }, serverTime: ['voidedAt', 'changedAt'] });
  }
  writes.push(...(await payWrites({ caseId, pid, read, notice, actual, rev, redo, by })));
  return writes;
}

// 補貼：沒有單價就不寫。內容沒變、出勤也沒重新核定就不用寫
async function payWrites({ caseId, pid, read, notice, actual, rev, redo, by }) {
  const [rate, was, saved, now] = await Promise.all([
    read(`cases/${caseId}/finance/rate`), read(`cases/${caseId}/allowances/${pid}`), read(`cases/${caseId}/contacts/${pid}`), isStaff() ? read(`peoplePrivate/${pid}`) : null,
  ]);
  if (!rate) return [];
  const contact = now || saved; // 幹部用最新的效期，並抄回這個案件
  if (!contact && paidDays(actual).length) throw fail('還沒有這個人的效期資料，不能算補貼。請稍後再試，或請幹部核定。');
  const pay = calcAllowance({ actual, capDays: notice.capDays, rate, expiry: contact?.expiry ?? null, validFrom: contact?.validFrom ?? null });
  if (!pay) return [];
  if (pay.days > 30) throw fail('一個人的補貼超過 30 天，App 沒辦法記錄，請把補貼天數上限改到 30 天以內');
  if (was && !redo && samePay(was, pay)) return [];
  const writes = [];
  const period = (c) => [c?.expiry ?? null, c?.validFrom ?? null];
  // 有現場或空拍的日子就抄，就算補貼變成 0 也要抄，不然帶隊官會用舊的效期把補貼算回來
  if (now && paidDays(actual).length && !(saved && same(period(saved), period(now)))) {
    const keys = ['phone', 'emergency', 'expiry', 'validFrom'];
    const has = keys.filter((k) => now[k] != null);
    writes.push({ path: `cases/${caseId}/contacts/${pid}`, set: Object.fromEntries(has.map((k) => [k, now[k]])), remove: keys.filter((k) => !has.includes(k)) });
  }
  const line = ({ days, dates, amount, by: who, at }) => ({ days, dates, amount, by: who, at: new ExactTime(at) });
  writes.push({ path: `cases/${caseId}/allowances/${pid}`, set: { ...pay, rev, by, log: was ? [...was.log, was].map(line) : [] }, serverTime: ['at'] });
  return writes;
}

async function finalizeOne(caseId, pid, opt) {
  let last;
  for (let i = 0; i < TRIES; i++) {
    try {
      const writes = await plan(caseId, pid, opt);
      if (!writes.length) return;
      await commitSensitive(writes, { uid: opt.uid });
      return;
    } catch (e) {
      // 結果不明、或同時有人寫入：重讀一次，已經寫好就會沒有要寫的
      if (e.name !== 'SensitiveError' || e.kind === 'offline') throw last?.kind === 'unknown' ? last : e;
      last = last?.kind === 'unknown' ? last : e;
    }
  }
  throw last;
}

// 帶隊官以上：核定這些人的出勤、積分與補貼。一個人一批，有人失敗不影響其他人；已經核定而且沒有改過的不會再寫。
//   seen：畫面上看到的出勤 { 人員編號: actual }，和雲端不同就不核定，避免核定到沒看過的內容
// 回傳 { done, failed: 人員編號, reasons: { 人員編號: 說明 } }
export async function finalizeAttendance(caseId, pids, { seen = {} } = {}) {
  const uid = auth.currentUser?.uid;
  const reasons = {};
  const todo = [...new Set(pids)];
  const one = async (pid) => {
    try {
      await finalizeOne(caseId, pid, { uid, seen: seen[pid] });
    } catch (e) {
      const err = explain(e);
      reasons[pid] = err.code ? err.message : '出勤資料有問題，沒有核定';
      log.warn('出勤', '核定沒有成功', err.code || err.name);
    }
  };
  for (let i = 0; i < todo.length; i += TOGETHER) await Promise.all(todo.slice(i, i + TOGETHER).map(one));
  const failed = todo.filter((p) => reasons[p]);
  const done = todo.filter((p) => !reasons[p]);
  if (done.length) {
    log.info('出勤', `核定出勤（${done.length} 人）`);
    pokeBackend();
  }
  return { done, failed, reasons };
}

// ---------- 補貼單價 ----------
const isRate = (r) => [r?.first, r?.next].every((n) => Number.isInteger(n) && n >= 0);
// 幹部以上。還沒設定是 null
export async function getAllowanceRate() {
  const r = await readSensitive('settings/allowance').catch((e) => {
    throw explain(e);
  });
  return r && { first: r.first, next: r.next };
}
// 管理員。只影響之後開的案件
export async function setAllowanceRate({ first, next }) {
  if (!isAdmin()) throw fail('只有管理員可以設定單價', 'permission-denied');
  if (!isRate({ first, next })) throw fail('金額要是 0 以上的整數');
  try {
    await commitSensitive([
      { path: 'settings/allowance', set: { first, next, by: email() }, serverTime: ['updatedAt'] },
      { path: `audit/${doc(col('audit')).id}`, set: { by: email(), action: 'allowance.rate', target: 'settings', detail: {} }, serverTime: ['at'] },
    ]);
  } catch (e) {
    const now = e.kind === 'unknown' && (await getAllowanceRate().catch(() => null));
    if (now && now.first === first && now.next === next) return;
    throw e.kind === 'unknown' ? fail('不確定有沒有存進去，請重新打開這一頁確認。', 'unknown') : fail(e.kind === 'offline' ? '目前連不上網路，沒有儲存。' : '沒有儲存，請再試一次。', e.kind);
  }
}
// 幹部以上：把目前的單價抄到案件，抄過就不會再變。回傳 'copied'、'exists' 已經有了、'none' 管理員還沒設定
export async function copyRate(caseId) {
  const path = `cases/${caseId}/finance/rate`;
  const uid = auth.currentUser?.uid;
  try {
    if (await readSensitive(path, { uid })) return 'exists';
    const rate = await readSensitive('settings/allowance', { uid });
    if (!rate) return 'none';
    try {
      await commitSensitive([{ path, set: { first: rate.first, next: rate.next, by: email() }, serverTime: ['at'], create: true }], { uid });
      return 'copied';
    } catch (e) {
      // 結果不明，或剛好別人也抄了：重讀一次
      if (e.kind !== 'offline' && (await readSensitive(path, { uid }))) return 'exists';
      throw e;
    }
  } catch (e) {
    throw e.kind ? fail({ offline: '目前連不上網路，單價還沒抄到這個案件。', denied: '沒有權限抄單價，請找幹部。' }[e.kind] || '單價還沒抄到這個案件，請再試一次。', e.kind) : e;
  }
}
