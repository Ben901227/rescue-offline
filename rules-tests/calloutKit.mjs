// 召集、報名、保險、出勤、推播的規則測試共用：虛構的人與案件，以及每一種操作「正確的整批寫入」長什麼樣子。
// App 照這裡的格式寫。每個操作回傳 [[寫法, 路徑, 內容], …]，測試用 run() 送出，或先改掉其中一項確認會被擋。
// 金額是假的（第一天 700、之後每天 300）；身分證字號用公開的檢查碼公式算出來，不是任何人的資料。
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc, writeBatch, serverTimestamp, increment, Timestamp } from 'firebase/firestore';

export const now = serverTimestamp;
export const mail = (n) => `${n}@example.com`;
export const ref = (db, path) => doc(db, ...path.split('/'));
const DAY = 86400000;
// 台灣時間從今天起第 n 天
export const day = (n) => new Date(Date.now() + 8 * 3600000 + n * DAY).toISOString().slice(0, 10);
export const DATES = [day(2), day(3), day(4)];

// 帳號 → 名單。leader 帶隊官、recorder 記錄人、joined 已在案件裡、fresh 與 other 是還沒報名的有效隊員、lapsed 已過期
const until = (n) => Timestamp.fromMillis(Date.now() + n * DAY);
export const MEMBERS = {
  admin: { role: 'admin' },
  staff: { role: 'staff', personId: 'p-staff' },
  insurer: { role: 'member', insurer: true, personId: 'p-ins', validUntil: until(400) },
  leader: { role: 'member', personId: 'p1', validUntil: until(400) },
  recorder: { role: 'member', personId: 'p2', validUntil: until(400) },
  joined: { role: 'member', personId: 'p3', validUntil: until(400) },
  fresh: { role: 'member', personId: 'p4', validUntil: until(400) },
  other: { role: 'member', personId: 'p5', validUntil: until(400) },
  lapsed: { role: 'member', personId: 'p6', validUntil: until(-400) },
  plain: { role: 'member' },
  trainee: { role: 'trainee', personId: 'p4' },
};
export const pidOf = (who) => MEMBERS[who]?.personId;
export const nameOf = (pid) => `虛構${pid}`;
const EVERYONE = ['p-staff', 'p-ins', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6'];

export const ID1 = 'A100000001';
export const ID2 = 'B200000004';
export const contactOf = () => ({ phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' } });
export const privOf = (pid) => ({ email: '', ...contactOf(), base: { start: '2026-01-01', expiry: pid === 'p6' ? day(-400) : day(399), reason: '' }, start: '2026-01-01', expiry: pid === 'p6' ? day(-400) : day(399) });
export const insuranceOf = (by, x = {}) => ({ idNo: ID1, birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: ID2, updatedAt: now(), by: mail(by), ...x });
export const mineOf = (x = {}) => ({ last4: ID1.slice(-4), birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryLast4: ID2.slice(-4), consentAt: now(), consentVersion: 1, ...x });

export const ACL = { aclLeaders: ['p1'], aclRecorders: ['p2'], aclPeople: ['p1', 'p2', 'p3'], aclNames: { p1: nameOf('p1'), p2: nameOf('p2'), p3: nameOf('p3') } };
export const noticeOf = (by, x = {}) => ({
  title: '示範山', area: '虛構山區', meetAt: `${DATES[0]}T08:00`, meetPlace: '虛構停車場', startDate: DATES[0], endDate: DATES[2], category: 'mission',
  groups: { field: { need: 2, note: '' }, support: { need: 1, note: '準備餐點' }, drone: { need: 0, note: '' } },
  capDays: 2, leaderNames: [nameOf('p1')], audience: ['all'], drill: false, status: 'open', approved: { field: 0, support: 0, drone: 0 }, rev: 1, updatedAt: now(), by: mail(by), ...x,
});
export const RATE = { first: 700, next: 300 };

export async function open(projectId, rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')) {
  const env = await initializeTestEnvironment({
    projectId,
    firestore: { rules, host: '127.0.0.1', port: 8085 },
  });
  const seed = (fn) => env.withSecurityRulesDisabled((ctx) => fn(ctx.firestore()));
  const as = (n) => (n === null ? env.unauthenticatedContext() : env.authenticatedContext(n, { email: n === 'owner' ? 'ben901227@gmail.com' : mail(n), email_verified: true })).firestore();
  const put = (docs) => seed(async (db) => {
    const b = writeBatch(db);
    for (const [path, data] of Object.entries(docs)) b.set(ref(db, path), data);
    await b.commit();
  });
  const reset = async () => {
    await env.clearFirestore();
    const docs = {
      'settings/access': { cases: 'restricted' },
      'settings/allowance': { ...RATE, updatedAt: until(-1), by: mail('admin') },
      'cases/c1': { id: 'c1', meta: { name: '示範山' }, report: '完整案情', ...ACL },
      'cases/c2': { id: 'c2', meta: { name: '別的案件' }, aclLeaders: ['p5'], aclRecorders: [], aclPeople: ['p5'], aclNames: {} },
      'notices/c1': noticeOf('leader', { updatedAt: until(-1) }),
      'notices/c2': noticeOf('other', { updatedAt: until(-1) }),
      'cases/c1/finance/rate': { ...RATE, at: until(-1), by: mail('staff') },
      'cases/c2/finance/rate': { ...RATE, at: until(-1), by: mail('staff') },
    };
    for (const [n, m] of Object.entries(MEMBERS)) docs[`members/${mail(n)}`] = m;
    for (const pid of EVERYONE) {
      docs[`people/${pid}`] = { name: nameOf(pid), cohort: 3, note: '', points: 0, periodPoints: 0 };
      docs[`peoplePrivate/${pid}`] = privOf(pid);
      docs[`insurance/${pid}`] = insuranceOf('admin', { updatedAt: until(-1) });
      docs[`insuranceMine/${pid}`] = mineOf({ consentAt: until(-1) });
      docs[`insuranceStatus/${pid}`] = { filled: true, at: until(-1) };
    }
    await put(docs);
  };
  // 送出一批。同一批的寫入要嘛全部成功、要嘛全部不寫
  const run = (who, ops) => {
    const db = as(who);
    const b = writeBatch(db);
    for (const [how, path, data, opt] of ops) how === 'delete' ? b.delete(ref(db, path)) : how === 'set' ? b.set(ref(db, path), data, opt || {}) : b.update(ref(db, path), data);
    return b.commit();
  };
  const read = async (path) => {
    let data;
    await seed(async (db) => {
      const { getDoc } = await import('firebase/firestore');
      data = (await getDoc(ref(db, path))).data();
    });
    return data;
  };
  return { env, seed, as, put, reset, run, read };
}

// 改掉某一個寫入的部分內容，或整個拿掉（null）。key 是路徑裡的集合名稱
export const tweak = (ops, changes) => ops.flatMap(([how, path, data, opt]) => {
  const key = Object.keys(changes).find((k) => path.split('/').includes(k) && (k !== 'cases' || path.split('/').length === 2));
  if (!key) return [[how, path, data, opt]];
  return changes[key] === null ? [] : [[how, path, { ...data, ...changes[key] }, opt]];
});

// 梯次編號：第一梯就是案件編號，之後是 c1.2、c1.3；報名的編號同樣是 p4、p4.2。第二梯以後另外寫 trip
export const caseOf = (t) => t.split('.')[0];
export const sid = (t, pid) => pid + t.slice(caseOf(t).length);
const ids = (t) => ({ caseId: caseOf(t), ...(t === caseOf(t) ? {} : { trip: t }) });
export const laterNotice = (by, t, x = {}) => noticeOf(by, { caseId: caseOf(t), batch: '第二梯', ...x });

// ---------- 報名（Task 5 用 commitSensitive 整批送出） ----------
export const signatureOps = (who, pid, { c = 'c1', t = c, seq = 1, dates = DATES, onBehalf = false } = {}) => [
  ['set', `signatures/${t}_${pid}_${seq}`, { ...ids(t), personId: pid, dates, consentVersion: 1, consentText: '同意內容全文', onBehalf, by: mail(who), at: now() }],
  ['set', `signatureImages/${t}_${pid}_${seq}`, { caseId: caseOf(t), image: 'data:image/png;base64,AAAA' }],
];
export const signupDoc = (who, pid, x = {}) => ({
  personId: pid, name: nameOf(pid), group: 'field', dates: DATES, approvedDates: [], signedDates: x.dates || DATES, status: 'pending', signSeq: 1, submitId: 's1', kind: 'self', at: now(), updatedAt: now(), by: mail(who), ...x,
});
// 實際出勤，第一次核准時由帶隊官建一份空的
export const servedDoc = (who, pid, actual = {}) => ({ name: nameOf(pid), actual, updatedAt: now(), by: mail(who) });
// 已核准名單。trips 是各梯的組別與日期
export const teamDoc = (pid, { group = 'field', dates = DATES, t = 'c1', others = {} } = {}) => ({ name: nameOf(pid), trips: { ...others, [t]: { group, dates } }, last: t });
export const contactDoc = (pid) => ({ ...contactOf(), expiry: privOf(pid).expiry });
// 第一次報名
export const signup = (who, { c = 'c1', t = c, pid = pidOf(who), dates = DATES, group = 'field' } = {}) => [
  ['set', `cases/${caseOf(t)}/signups/${sid(t, pid)}`, signupDoc(who, pid, { dates, group })],
  ...signatureOps(who, pid, { t, dates }),
  ['set', `cases/${caseOf(t)}/contacts/${pid}`, { ...contactDoc(pid), ...(t === c ? {} : { trip: t }) }],
  ['set', `pushJobs/signup~${t}~${pid}~1`, { type: 'signup', ...ids(t), personId: pid, status: 'pending', at: now(), by: mail(who) }],
];
// 帶隊官替別人加入。非搜救員（guest-…）另外帶聯絡資料與保險資料
export const addOps = (who, pid, { c = 'c1', t = c, dates = DATES, x = {} } = {}) => [
  ['set', `cases/${caseOf(t)}/signups/${sid(t, pid)}`, signupDoc(who, pid, { dates, kind: pid.startsWith('guest-') ? 'guest' : 'added', ...x })],
  ...signatureOps(who, pid, { t, dates, onBehalf: true }),
];
export const insuranceOps = (who, pid, { x = {}, mine = {}, filled = true } = {}) => [
  ['set', `insurance/${pid}`, insuranceOf(who, x)],
  ['set', `insuranceMine/${pid}`, mineOf(mine)],
  ['set', `insuranceStatus/${pid}`, { filled, at: now() }],
];

// ---------- 核准、取消、移除（Task 6；要連線，用交易先讀召集的 rev） ----------
const history = (who, id, kind = 'access') => ['set', `cases/c1/history/${id}`, { by: mail(who), byName: '甲', at: now(), kind, changes: [{ path: ['aclPeople'] }], routes: [] }];
let seq = 0;
export const approve = (who, pid, { dates = DATES, group = 'field', people = ACL.aclPeople, names = ACL.aclNames, rev = 2, was = null, sign = 1, t = 'c1', others = {}, first = !was } = {}) => {
  const id = `h${++seq}`;
  const count = was ? (was === group ? {} : { [`approved.${was}`]: increment(-1), [`approved.${group}`]: increment(1) }) : { [`approved.${group}`]: increment(1) };
  return [
    ['update', `cases/c1/signups/${sid(t, pid)}`, { status: 'approved', group, approvedDates: dates, updatedAt: now(), by: mail(who) }],
    ['set', `cases/c1/team/${pid}`, teamDoc(pid, { group, dates, t, others })],
    ...(!first ? [] : [['set', `cases/c1/served/${pid}`, servedDoc(who, pid)]]),
    ['update', 'cases/c1', { aclPeople: [...new Set([...people, pid])], aclNames: { ...names, [pid]: nameOf(pid) }, lastRev: id }],
    history(who, id),
    ['update', `notices/${t}`, { ...count, last: pid, rev, updatedAt: now(), by: mail(who) }],
    ['set', `pushJobs/result~${t}~${pid}~${sign}~${rev}`, { type: 'result', ...ids(t), personId: pid, status: 'pending', at: now(), by: mail(who) }],
  ];
};
// 核准過的人離開：本人取消（cancelled）或帶隊官移除（removed）
export const leave = (who, pid, { group = 'field', status = 'cancelled', people = [...ACL.aclPeople, pid], rev = 3, sign = 1, t = 'c1', others = null } = {}) => {
  const id = `h${++seq}`;
  const type = status === 'cancelled' ? 'withdraw' : 'result';
  return [
    ['update', `cases/c1/signups/${sid(t, pid)}`, { status, cancelReason: '臨時有事', updatedAt: now(), by: mail(who) }],
    // others：還在別梯，只拿掉這一梯，案件權限不動
    ...(others ? [['set', `cases/c1/team/${pid}`, { name: nameOf(pid), trips: others, last: t }]] : [
      ['delete', `cases/c1/team/${pid}`],
      ['update', 'cases/c1', { aclPeople: people.filter((p) => p !== pid), aclNames: ACL.aclNames, lastRev: id }],
      history(who, id),
    ]),
    ['update', `notices/${t}`, { [`approved.${group}`]: increment(-1), last: pid, rev, updatedAt: now(), by: mail(who) }],
    ['set', `pushJobs/${type}~${t}~${pid}~${type === 'withdraw' ? sign : `${sign}~${rev}`}`, { type, ...ids(t), personId: pid, status: 'pending', at: now(), by: mail(who) }],
  ];
};

// ---------- 出勤（Task 9；一個人一批） ----------
export const attendanceDoc = (who, pid, actual, rev = 1, x = {}) => ({ personId: pid, caseId: 'c1', title: '示範山', category: 'mission', actual, days: Object.keys(actual).length, rev, by: mail(who), at: now(), ...x });
// 積分編號最後的數字平常是 1；同一天要再補一筆（作廢過、改類別）才用核定的 rev，只有幹部能寫
export const pointDoc = (who, pid, date, rev = 1, x = {}) => ({
  personId: pid, activityId: `mission~c1~${date}~${rev}`, caseId: 'c1', name: '示範山', date, category: 'mission', days: 1, points: 2, by: mail(who), at: now(), changedAt: now(), ...x,
});
export const pointOp = (who, pid, date, rev = 1, x = {}) => ['set', `points/mission~c1~${date}~${rev}_${pid}`, pointDoc(who, pid, date, rev, x)];
// 補貼：dates 是哪幾天，由早到晚，每一天都要有出勤而且在效期內；paid 是那幾天的組別，不能有後勤
export const allowanceDoc = (who, dates, rev = 1, x = {}, groups = {}) => ({ days: dates.length, dates, paid: Object.fromEntries(dates.map((d) => [d, groups[d] || 'field'])), amount: dates.length ? RATE.first + (dates.length - 1) * RATE.next : 0, rev, by: mail(who), at: now(), log: [], ...x });
export const finalize = (who, pid, actual, { paid = Object.keys(actual).filter((d) => actual[d] !== 'support').sort().slice(0, 2), rev = 1 } = {}) => [
  ['set', `attendance/c1_${pid}`, attendanceDoc(who, pid, actual, rev)],
  ...Object.keys(actual).map((d) => pointOp(who, pid, d)),
  ['set', `cases/c1/allowances/${pid}`, allowanceDoc(who, paid, rev, {}, actual)],
];
export const voidOp = (who, id) => ['update', `points/${id}`, { voidedAt: now(), voidedBy: mail(who), voidReason: '更正出勤', changedAt: now() }];

// 直接放進資料庫的狀態：已核准的報名
export const approvedDocs = (pid, { group = 'field', dates = DATES, actual = {}, people = [...ACL.aclPeople, pid] } = {}) => ({
  [`cases/c1/signups/${pid}`]: signupDoc('fresh', pid, { group, dates, approvedDates: dates, status: 'approved' }),
  [`cases/c1/team/${pid}`]: teamDoc(pid, { group, dates }),
  [`cases/c1/served/${pid}`]: servedDoc('leader', pid, actual),
  [`cases/c1/contacts/${pid}`]: contactDoc(pid),
  'cases/c1': { id: 'c1', meta: { name: '示範山' }, report: '完整案情', ...ACL, aclPeople: [...new Set(people)] },
  'notices/c1': noticeOf('leader', { approved: { field: group === 'field' ? 1 : 0, support: group === 'support' ? 1 : 0, drone: 0 }, rev: 2 }),
});
