// 召集、報名審核的雲端讀寫。寫入格式與誰能寫見 firestore.rules，判斷在 js/lib/callout.js。
// 報名與簽名的送出在 js/insurance.js（簽名不能進 Firestore 的離線快取）。
//
// 寫入一律要連線，而且用交易：先讀召集的 rev 再加一，兩個人同時核准時後到的會重讀再做，人數才會正確。
// 一個案件可以有好幾梯，下面的 trip 是梯次編號（js/lib/callout.js 的 caseOf）。召集、報名每梯一份；
// 名單（team）、實際出勤（served）、聯絡資料一個案件一份，所以離開其中一梯時，還在別梯的人不會移出案件。
// 交易不會在離線時排隊，沒有成功就是沒有寫（逾時除外，會說「不確定」）。
import { fs, state, email, isStaff, myName, listMembers } from './cloud.js';
import { db as local } from './db.js';
import * as log from './log.js';
import { fail, fresh, iso, ref, sendOps, saveMyContact, myPid } from './people.js';
import { submitSignup, isInsured } from './insurance.js';
import { pokeBackend } from './backend.js';
import { contactErrors, todayTW } from './lib/roster.js';
import { caseOf, tripNo, signupId, tripField, needsCover, GROUPS, infoOf, mapUrlOf, noticeErrors, canSelfCancel, seat } from './lib/callout.js';
import { hasRequest, isActive } from './lib/calloutView.js';
import { buildRev } from './lib/caseHistory.js';
import { sameValue } from './lib/caseDiff.js';
import { encode } from './lib/fsCodec.js';
import { doc, collection, query, where, onSnapshot, runTransaction, increment, deleteField, serverTimestamp, getDoc, getDocs, getDocFromServer, getDocsFromServer } from '../vendor/firebase/firebase.js';

const WAIT = 20000;
const TRIES = 4; // 別人搶先寫入時最多重做幾次
const REASON_MAX = 200; // 和 firestore.rules 相同
const SENT = ['open', 'cancelled', 'ended'];
const line = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const first = (errors) => Object.values(errors)[0];
const stamp = () => ({ updatedAt: serverTimestamp(), by: email() });
const needReason = (s) => {
  const why = line(s);
  if (!why) throw fail('請填原因');
  if (why.length > REASON_MAX) throw fail(`原因最多 ${REASON_MAX} 字`);
  return why;
};

// ---------- 監聽 ----------
// 每一個都回傳停止監聽的函式。cb(內容, 錯誤)：讀不到時內容是 null
const watch = (target, cb, map) => onSnapshot(target, (snap) => cb(map(snap), null), (e) => cb(null, e));
const at = (...path) => doc(fs, ...path);
const noticeOf = (d) => (d.exists() ? { ...d.data(), id: d.id, updatedAt: iso(d.data().updatedAt) } : null);
const rowOf = (d) => ({ ...d.data(), id: d.id, ...(d.data().at ? { at: iso(d.data().at) } : {}) });

// 自己看得到的召集，開始日期新的在前。草稿不列；幹部看得到全部，隊員只看給全隊或指定自己的
export function watchNotices(cb) {
  const all = collection(fs, 'notices');
  const mine = query(all, where('audience', 'array-contains-any', ['all', ...(state.personId ? [state.personId] : [])]), where('status', 'in', SENT));
  return watch(isStaff() ? all : mine, cb, (snap) => snap.docs.map(noticeOf).filter((n) => SENT.includes(n.status)).sort((a, b) => b.startDate.localeCompare(a.startDate) || a.id.localeCompare(b.id)));
}
export const watchNotice = (trip, cb) => watch(at('notices', trip), cb, noticeOf);
const isLater = (d) => tripNo(d.id) > 1;
// 同一個案件的每一梯，照順序。manage：帶隊官以上，連草稿都列；其他人只列自己看得到的
export function watchTrips(caseId, manage, cb) {
  const inOrder = (list) => list.sort((a, b) => tripNo(a.id) - tripNo(b.id));
  if (!manage) return watchNotices((list, e) => cb(list && inOrder(list.filter((n) => caseOf(n.id) === caseId)), e));
  let first;
  let later;
  const both = (e) => (e ? cb(null, e) : first !== undefined && later && cb(inOrder([...(first ? [first] : []), ...later]), null));
  const stops = [
    watchNotice(caseId, (n, e) => ((first = n), both(e))),
    watch(query(collection(fs, 'notices'), where('caseId', '==', caseId)), (list, e) => ((later = list), both(e)), (snap) => snap.docs.filter(isLater).map(noticeOf)),
  ];
  return () => stops.forEach((off) => off());
}
// 填召集時只要讀一次。連線時一定問過雲端，不會拿到手機上不完整的清單
export async function listTrips(caseId) {
  const [first, later] = await Promise.all([getDoc(at('notices', caseId)), getDocs(query(collection(fs, 'notices'), where('caseId', '==', caseId)))]);
  return [...(first.exists() ? [first] : []), ...later.docs.filter(isLater)].map(noticeOf).sort((a, b) => tripNo(a.id) - tripNo(b.id));
}
// 報名的 id 是人員編號，不是文件編號（第二梯以後的文件編號多了梯次）
const signupOf = (d) => ({ ...rowOf(d), id: d.data().personId });
export const watchMySignup = (trip, pid, cb) => watch(signupRef(trip, pid), cb, (d) => (d.exists() ? signupOf(d) : null));
export const watchSignups = (trip, cb) => watch(collection(fs, 'cases', caseOf(trip), 'signups'), cb, (snap) => snap.docs.filter((d) => d.id === signupId(trip, d.data().personId)).map(signupOf));
// 整個案件每一梯的報名，同一個人可能有好幾份
export const watchCaseSignups = (caseId, cb) => watch(collection(fs, 'cases', caseId, 'signups'), cb, (snap) => snap.docs.map(signupOf));
// 實際出勤，一個人一份：[{ id, name, actual }]
export const watchServed = (caseId, cb) => watch(collection(fs, 'cases', caseId, 'served'), cb, (snap) => snap.docs.map(rowOf));
// 同案的人看得到的名單：[{ id, name, trips: { 梯次編號: { group, dates } } }]
export const watchTeam = (caseId, cb) => watch(collection(fs, 'cases', caseId, 'team'), cb, (snap) => snap.docs.map(rowOf));
// 電話、緊急聯絡人、效期：只有帶隊官、幹部與保險承辦人讀得到
// 結案 30 天後，非搜救員的聯絡與保險資料封存，只有管理員讀得到；整份名單就不能一次讀，改用 contactsOf
export const watchContacts = (caseId, cb) => watch(collection(fs, 'cases', caseId, 'contacts'), cb, (snap) => snap.docs.map(rowOf));

// 只讀這幾個人的，讀不到的略過
export async function contactsOf(caseId, pids) {
  const got = await Promise.all(pids.map((pid) => getDocFromServer(at('cases', caseId, 'contacts', pid)).catch(noAccess)));
  return got.filter((d) => d.exists?.()).map(rowOf);
}

// ---------- 寫入 ----------
// 待發通知。編號固定，重送不會變成兩筆；內容只有種類與編號，文字由後端組
export function newPushJob(type, { trip, personId, signSeq, rev }) {
  const tail = { change: [rev], result: [personId, signSeq, rev], signup: [personId, signSeq], withdraw: [personId, signSeq] }[type] || [];
  return { id: [type, trip, ...tail].join('~'), data: { type, caseId: caseOf(trip), ...tripField(trip), ...(personId ? { personId } : {}), status: 'pending', at: serverTimestamp(), by: email() } };
}

const DENIED = '沒有權限，沒有存進去。你的身分或這個案件可能剛有變動，請重新打開這一頁再試。';
// 做一次交易。body({ tx, notice, read, job })：read(路徑) 讀一份，沒有是 null；要全部讀完才能寫
// blind：不讀召集（效期已過的人讀不到，但能取消自己的報名），這時 notice 是 null
// 送出去了但沒收到回覆，丟出的錯誤帶 unsure: true；settled 等到這次交易有結果為止（不管成功或失敗）
const UNSURE = '訊號太弱，不確定有沒有完成。請等一下重新打開這一頁確認。';
async function change(trip, what, body, { denied = DENIED, blind = false } = {}) {
  if (!state.user) throw fail('請先登入');
  if (!navigator.onLine) throw fail('目前離線，沒有送出。連上網路後再按一次。', 'offline');
  for (let turn = 1; ; turn++) {
    const revs = new Map(); // 這次讀到的每一份召集：改補貼上限時會同時動到第一梯
    let timer;
    let wrote = false; // 有沒有送出過寫入
    let expired = false; // 已經告訴使用者逾時：還沒送出的就不要再送，免得晚一點自己寫進去
    const giveUp = () => {
      if (expired) throw fail('已經逾時', 'timeout');
    };
    const late = new Promise((_, no) => {
      timer = setTimeout(() => {
        expired = true;
        no(wrote ? unsure('timeout') : fail('訊號太弱，沒有完成。請到訊號好的地方再按一次。', 'timeout'));
      }, WAIT);
    });
    const unsure = (code) => Object.assign(fail(UNSURE, code), { unsure: true, settled: run.then(() => {}, () => {}) });
    const run = runTransaction(fs, async (tx) => {
      const read = async (...path) => {
        const d = await tx.get(at(...path));
        giveUp();
        const data = d.exists() ? d.data() : null;
        if (path[0] === 'notices') revs.set(path[1], data?.rev ?? null);
        return data;
      };
      const notice = blind ? null : await read('notices', trip);
      const job = (type, x = {}) => {
        const j = newPushJob(type, { trip, ...x });
        tx.set(at('pushJobs', j.id), j.data);
      };
      const out = await body({ tx, notice, read, job });
      giveUp();
      wrote = true;
      return out;
    });
    run.catch(() => {}); // 逾時之後才失敗的，不要變成沒人處理的錯誤
    try {
      const out = await Promise.race([run, late]);
      log.info('召集', what);
      pokeBackend();
      return out;
    } catch (e) {
      // 規則要求 rev 剛好加一：別人搶先寫入時，雲端可能直接拒絕而不是要求重做。rev 真的變了就重讀再做
      if (e.code === 'permission-denied' && !blind && turn < TRIES) {
        const moved = await Promise.all([...revs].map(async ([id, rev]) => {
          const now = await getDocFromServer(at('notices', id)).catch(() => null);
          return now && (now.exists() ? now.data().rev : null) !== rev;
        }));
        if (moved.some(Boolean)) continue;
      }
      log.warn('召集', `${what}沒有成功`, e.code || e.name);
      if (e.code === 'permission-denied') throw fail(denied, e.code);
      if (wrote && ['unavailable', 'deadline-exceeded'].includes(e.code)) throw unsure(e.code);
      if (['unavailable', 'aborted', 'failed-precondition', 'deadline-exceeded'].includes(e.code)) throw fail('雲端忙線或連不上，沒有完成。請稍後再按一次。', e.code);
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------- 召集 ----------
const LABEL = { title: '案名', batch: '第幾梯', info: '給大家的說明', area: '大概地區', meetAt: '集合時間', meetPlace: '集合地點', mapUrl: '地圖網址', startDate: '開始日期', endDate: '結束日期', category: '任務類別', capDays: '補貼天數上限', groups: '各組名額', leaderNames: '帶隊官', whole: '要不要全程參加', drill: '演練', audience: '通知對象' };
// 只拿召集該有的欄位：表單或案件的其他內容不能跟著存進去
const pickNotice = (n) => ({
  title: line(n.title), batch: line(n.batch), info: infoOf(n.info), area: line(n.area), meetAt: n.meetAt || '', meetPlace: line(n.meetPlace), mapUrl: mapUrlOf(n.mapUrl), startDate: n.startDate || '', endDate: n.endDate || '', category: n.category || '',
  capDays: n.capDays ?? null,
  groups: Object.fromEntries(Object.keys(GROUPS).map((g) => [g, { need: n.groups?.[g]?.need ?? 0, note: line(n.groups?.[g]?.note) }])),
  leaderNames: (n.leaderNames || []).map(line).filter(Boolean),
  whole: !!n.whole, drill: !!n.drill, audience: n.drill ? [...new Set(n.audience || [])].filter((x) => x !== 'all') : ['all'],
});
export const sameNotice = (a, b) => sameValue(pickNotice(a), pickNotice(b));
// 草稿可以沒填完，但填了的不能太長或格式不對
function draftError(n) {
  const errors = noticeErrors(n);
  return ['title', 'batch', 'info', 'area', 'meetPlace', 'mapUrl'].map((k) => n[k] && errors[k]).find(Boolean) || (n.drill && errors.audience) || (/^(名額|工作)/.test(errors.groups || '') && errors.groups) || (n.capDays !== null && errors.capDays) || '';
}
const clashText = (keys) => `別人剛改過：${keys.map((k) => LABEL[k]).join('、')}。沒有儲存，請重新打開這一頁再改。`;
// 這次改的欄位疊到雲端最新的上面。base 是打開表單時的內容；別人也改了同一欄就先擋下。
// own：自己先前送出、當時沒收到回覆的內容。雲端現在和它一樣，就是自己改的，不算別人
function changedFrom(latest, next, base, own = []) {
  const [now, was] = [pickNotice(latest), pickNotice(base || latest)];
  const ours = (k) => !sameValue(now[k], was[k]) && own.some((o) => sameValue(o[k], now[k]));
  const keys = Object.keys(next).filter((k) => !sameValue(next[k], now[k]) && (!sameValue(next[k], was[k]) || ours(k))); // 自己剛改的又改回來，也是這次的修改
  const clash = keys.filter((k) => !sameValue(now[k], was[k]) && !ours(k));
  if (clash.length) throw fail(clashText(clash), 'clash');
  return Object.fromEntries(keys.map((k) => [k, next[k]]));
}

const DRILL = '這是幹部準備的演練，只有幹部能改和發送。';
// 補貼天數上限、類別、是不是演練，整個案件共用，記在第一梯；出勤和補貼都照第一梯的核定。
// 第二梯以後的那一份只是照抄。上限在每一梯都能改，改了就寫回第一梯
const sharedOf = (first) => ({ capDays: first.capDays ?? null, category: first.category, drill: first.drill });
const NO_FIRST = '第一梯還沒有發送，請先完成第一梯的召集。';
async function firstOf(trip, read) {
  if (tripNo(trip) === 1) return null;
  const first = await read('notices', caseOf(trip));
  if (!first || first.status === 'draft') throw fail(NO_FIRST);
  return first;
}
function saveCap(tx, trip, first, diff) {
  if (first && 'capDays' in diff && diff.capDays !== first.capDays) tx.update(at('notices', caseOf(trip)), { capDays: diff.capDays, rev: first.rev + 1, ...stamp() });
}
// 第二梯以後的表單先帶入的共用設定，給畫面用
export const withShared = (notice, first) => (first ? { ...notice, ...sharedOf(first) } : notice);

// 存草稿，不會通知任何人。回傳存好之後的 rev（沒有改就不變）。base 是打開表單時的內容，null 表示那時還沒有召集。
// cap：再開一梯時，打開表單那時第一梯的補貼上限；和它不同才是使用者改的
export async function saveNotice(trip, input, { base, cap } = {}) {
  const next = pickNotice(input);
  const wrong = draftError(next);
  if (wrong) throw fail(wrong);
  return change(trip, '存召集草稿', async ({ tx, notice, read }) => {
    const first = await firstOf(trip, read);
    if (first) Object.assign(next, { category: first.category, drill: first.drill });
    if (!notice) {
      if (first && next.capDays === null) throw fail(NO_CAP);
      if (first && cap !== undefined && next.capDays !== first.capDays) {
        if (next.capDays === cap) next.capDays = first.capDays; // 沒有動，跟著第一梯
        else if (first.capDays !== cap) throw fail(clashText(['capDays']), 'clash');
      }
      tx.set(at('notices', trip), { ...next, ...(first ? { caseId: caseOf(trip) } : {}), status: 'draft', approved: { field: 0, support: 0, drone: 0 }, rev: 1, ...stamp() });
      saveCap(tx, trip, first, next);
      return 1;
    }
    if (notice.status !== 'draft') throw fail('這次召集已經發送，請重新打開這一頁再修改。');
    if (notice.drill && !isStaff()) throw fail(DRILL);
    const now = withShared(notice, first);
    if (base === null && !sameValue(pickNotice(now), next)) throw fail('別人剛存了這一梯的召集草稿。沒有儲存，請重新打開這一頁確認。', 'clash');
    const mine = changedFrom(now, next, base);
    if (first && mine.capDays === null) throw fail(NO_CAP);
    const diff = { ...stale(notice, first), ...mine };
    if (!Object.keys(diff).length) return notice.rev;
    tx.update(at('notices', trip), { ...diff, rev: notice.rev + 1, ...stamp() });
    saveCap(tx, trip, first, mine);
    return notice.rev + 1;
  });
}
// 這一梯照抄的共用設定已經和第一梯不同：一起更新
const NO_CAP = '請填補貼天數上限（0 以上的整數）';
const stale = (notice, first) => (first ? Object.fromEntries(Object.entries(sharedOf(first)).filter(([k, v]) => notice[k] !== v)) : {});

export const NOT_RESTRICTED = '現在所有隊員都看得到全部案件，還不能發送召集。請管理員先改成「只有參與的人看得到」。';
// 發送召集：草稿變成召集中，並請後端通知。已經發送過就不做事。seen：預覽時看到的內容，和雲端不同就不送
export async function sendCallout(trip, { seen = null } = {}) {
  if (!state.restricted) throw fail(NOT_RESTRICTED);
  await change(trip, '發送召集', async ({ tx, notice, read, job }) => {
    if (!notice) throw fail('請先存好召集內容再發送。');
    if (notice.status === 'open') return;
    if (notice.status !== 'draft') throw fail('這次召集已經取消或結束，不能再發送。');
    if (notice.drill && !isStaff()) throw fail(DRILL);
    await firstOf(trip, read);
    if ((await read('cases', caseOf(trip)))?.closedAtMs != null) throw fail('案件已結案，不能發送召集。');
    if (seen && !sameValue(pickNotice(seen), pickNotice(notice))) throw fail('召集內容剛被改過，還沒有發送。請重新看一次再發送。', 'clash');
    const wrong = first(noticeErrors(notice));
    if (wrong) throw fail(wrong);
    tx.update(at('notices', trip), { status: 'open', rev: notice.rev + 1, ...stamp() });
    job('call');
  });
}

// 修改已經發送的召集。集合時間或地點變了，而且有人已核准，才通知他們。通知對象與演練發送後不能改
// 送出去但沒收到回覆時丟出 unsure；之後用 updateResult 查，或再按一次（不會重複通知）
export async function updateNotice(trip, input, { base = null } = {}) {
  const next = pickNotice(input);
  const kept = sentOut.get(trip);
  const mine = kept?.by === email() ? kept : { by: email(), tries: [], settled: null };
  sentOut.set(trip, mine);
  let out;
  try {
    out = await writeUpdate(trip, next, base, mine.tries);
    // 內容已經是這樣，或只多改了別的：先前沒收到回覆的那次可能已經通知了，要照實說
    if (!out.notified && mine.tries.some((x) => x.notified && x.rev !== out.rev)) out = { ...out, ...(await landed(trip, mine.tries.filter((x) => x.notified))) };
  } catch (e) {
    if (!e.unsure && !mine.settled) sentOut.delete(trip);
    // 這次沒送出去，但上一次還不知道結果：不能說沒有存
    if (!e.unsure && !(mine.settled && NO_REPLY.includes(e.code))) throw e;
    mine.settled = Promise.all([mine.settled, e.settled]);
    throw Object.assign(e, { message: UPDATE_UNSURE, unsure: true });
  }
  sentOut.delete(trip);
  return out.notified ? { notified: true, rev: out.rev } : { notified: false };
}
const NO_REPLY = ['offline', 'timeout', 'unavailable', 'aborted', 'failed-precondition', 'deadline-exceeded'];
export const UPDATE_UNSURE = '訊號太弱，還不確定有沒有存好、有沒有發通知。App 會繼續確認，結果會寫在這裡。再按一次也不會重複通知。';
// 送出去的召集修改，還沒確定結果的：梯次編號 → { by, tries: [{ rev, notified, diff, next }], settled }
const sentOut = new Map();

// 送出去的那幾次，有沒有哪一次真的寫進去。要通知的，那一筆待發通知和修改是同一批寫的，有它就是有存好
async function landed(trip, tries) {
  try {
    for (const x of [...tries].reverse()) {
      if (x.notified) {
        const job = await getDocFromServer(at('pushJobs', `change~${trip}~${x.rev}`)).catch((e) => {
          if (e.code === 'permission-denied') return null; // 沒有這一筆時，規則也是拒絕
          throw e;
        });
        if (job?.exists() && job.data().by === email()) return { saved: true, notified: true, rev: x.rev, next: x.next };
      } else {
        const now = await getDocFromServer(at('notices', trip));
        if (now.exists() && now.data().rev >= x.rev && Object.keys(x.diff).every((k) => sameValue(now.data()[k], x.diff[k]))) return { saved: true, notified: false, rev: x.rev, next: x.next };
      }
    }
  } catch {
    throw Object.assign(fail(UPDATE_UNSURE, 'offline'), { unsure: true });
  }
  return { saved: false, notified: false };
}
// 上次修改召集沒收到回覆，後來怎麼了。回傳 { saved, notified, rev, next }，rev、next 是那次存好的版本和內容；沒有不確定的是 null；最多等 wait 毫秒，還是不知道就丟出 unsure
export async function updateResult(trip, { wait = WAIT } = {}) {
  const mine = sentOut.get(trip);
  if (mine?.by !== email() || !mine.settled) return null;
  let timer;
  const over = await Promise.race([mine.settled.then(() => true), new Promise((done) => { timer = setTimeout(() => done(false), wait); })]);
  clearTimeout(timer);
  const r = await landed(trip, mine.tries);
  if (!r.saved && !over) throw Object.assign(fail(UPDATE_UNSURE, 'timeout'), { unsure: true }); // 還可能晚一點才寫進去
  if (sentOut.get(trip) === mine) sentOut.delete(trip);
  return r;
}
const writeUpdate = (trip, next, base, tries) =>
  change(trip, '修改召集', async ({ tx, notice, read, job }) => {
    if (!notice || notice.status === 'draft') throw fail('這次召集還沒有發送，請重新打開這一頁。');
    if (notice.status === 'cancelled') throw fail('這次召集已經取消，不能再改。');
    const main = await firstOf(trip, read);
    const { drill, audience, ...diff } = changedFrom(withShared(notice, main), next, base, tries.map((x) => x.next));
    if (main) delete diff.category;
    if (!Object.keys(diff).length) return { notified: false };
    const wrong = first(noticeErrors({ ...withShared(notice, main), ...diff }));
    if (wrong) throw fail(wrong);
    const rev = notice.rev + 1;
    const notified = ['meetAt', 'meetPlace', 'mapUrl'].some((k) => k in diff) && Object.values(notice.approved).some((n) => n > 0);
    tx.update(at('notices', trip), { ...diff, rev, ...stamp() });
    saveCap(tx, trip, main, diff);
    if (notified) job('change', { rev });
    tries.push({ rev, notified, diff, next });
    return { notified, rev };
  });

export async function cancelCallout(trip, reason) {
  const cancelReason = needReason(reason);
  await change(trip, '取消召集', async ({ tx, notice, job }) => {
    if (!notice || notice.status === 'draft') throw fail('這次召集還沒有發送，不用取消。');
    if (notice.status === 'cancelled') return;
    tx.update(at('notices', trip), { status: 'cancelled', cancelReason, rev: notice.rev + 1, ...stamp() });
    job('cancel');
  });
}
// 結束報名：不通知，已核准的人不受影響，帶隊官還可以個別加人
export async function endCallout(trip) {
  await change(trip, '結束報名', async ({ tx, notice }) => {
    if (!notice || notice.status === 'draft') throw fail('這次召集還沒有發送。');
    if (notice.status === 'cancelled') throw fail('這次召集已經取消了。');
    if (notice.status === 'open') tx.update(at('notices', trip), { status: 'ended', rev: notice.rev + 1, ...stamp() });
  });
}

// 正式召集會通知幾個人（效期內、已連到名冊）。只有幹部查得到，其他人回傳 null
export async function countValid() {
  if (!isStaff()) return null;
  const ms = (v) => (v?.toMillis ? v.toMillis() : v ? Date.parse(v) : 0);
  const list = await listMembers();
  return new Set(list.filter((m) => m.personId && (['admin', 'staff'].includes(m.role) || (m.role === 'member' && ms(m.validUntil) > Date.now()))).map((m) => m.personId)).size;
}

// ---------- 核准、移除、取消 ----------
const isGuest = (pid) => pid.startsWith('guest-');
const CLOSED = '案件已結案，請找幹部處理。';
const signupRef = (trip, pid) => at('cases', caseOf(trip), 'signups', signupId(trip, pid));
const newRevId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
export const WHO_FILLS = '請本人登入 App，到「設定 → 我的保險資料」填完整；還沒有帳號的，先申請綁定。帶隊官不能代填。';

// 'filled' 齊全；'partial' 名冊匯入過一部分，只能本人補；'none' 完全沒有，加入時可以當場填
export async function insuranceState(pid) {
  if (await isInsured(pid)) return 'filled';
  return (await fresh(() => getDocFromServer(ref('insuranceStatus', pid)))).exists() ? 'partial' : 'none';
}

// 在同一批裡改案件的參與者，並留修改歷史
function changePeople(tx, caseId, theCase, { aclPeople, aclNames }) {
  const changes = [{ path: ['aclPeople'], value: aclPeople }, { path: ['aclNames'], value: aclNames }];
  const lastRev = newRevId();
  tx.set(at('cases', caseId, 'history', lastRev), { ...encode(buildRev({ before: theCase, changes, kind: 'access', by: email(), byName: myName() })), at: serverTimestamp() });
  tx.update(at('cases', caseId), { aclPeople, aclNames, lastRev });
}
// 改召集的人數。last 是這次處理的人，規則靠它核對
const seatChange = (tx, trip, notice, pid, delta = {}) =>
  tx.update(at('notices', trip), { ...Object.fromEntries(Object.entries(delta).map(([g, n]) => [`approved.${g}`, increment(n)])), last: pid, rev: notice ? notice.rev + 1 : increment(1), ...stamp() });

// 審過之後，後勤想換組的申請要清掉
const noWant = (s) => (s.wantGroup ? { wantGroup: deleteField() } : {});

// 核准，或核准之後換組、改日期。dates 是最後核准的日期，只能從本人簽過的裡面挑。
// seen：畫面上看到的那筆報名，本人之後改過就不核准，新加的日期才不會默默不見。
// over：這一組核准後超過名額（畫面在送出前先確認，這裡不擋）
export async function approveSignup(trip, pid, { group, dates, seen = null }) {
  const list = [...new Set(dates || [])].sort();
  if (!list.length) throw fail('至少要核准一個日期');
  if (!Object.hasOwn(GROUPS, group ?? '')) throw fail('請選組別');
  if (!navigator.onLine) throw fail('目前離線，沒有送出。連上網路後再按一次。', 'offline');
  if (needsCover(group) && !(await isInsured(pid))) throw fail(`保險資料不完整，還不能核准。${isGuest(pid) ? '請移除後重新加入，當場請本人填。' : WHO_FILLS}`, 'insured');
  const caseId = caseOf(trip);
  return change(trip, '核准報名', async ({ tx, notice, read, job }) => {
    const s = await read('cases', caseId, 'signups', signupId(trip, pid));
    const c = await read('cases', caseId);
    if (!notice || !s || !c) throw fail('找不到這筆報名，請重新打開名單。');
    if (!isActive(s)) throw fail('這筆報名已經取消或移除，沒有核准。');
    if (!['open', 'ended'].includes(notice.status)) throw fail('這次召集已經取消，不能核准。');
    if (list.some((d) => !s.dates.includes(d)) || (seen && (seen.group !== s.group || (seen.wantGroup || null) !== (s.wantGroup || null) || !sameValue(seen.dates, s.dates)))) throw fail('這筆報名剛改過組別或日期，沒有核准。請看過新的內容再審核。', 'clash');
    if (needsCover(group) && list.some((d) => !(s.signedDates || []).includes(d))) throw fail(`${GROUPS[group]}要投保，但 ${s.name} 還沒有為這些日期簽名。請先移除，再重新加入${GROUPS[group]}並當場簽名${s.status === 'pending' && !isGuest(pid) ? '；也可以請本人自己改組別' : s.status === 'approved' && s.kind !== 'guest' && !needsCover(s.group) ? '；也可以請本人在召集頁按「換組別」' : ''}。`, 'unsigned');
    const team = await read('cases', caseId, 'team', pid);
    const served = await read('cases', caseId, 'served', pid);
    const was = s.status === 'approved' ? s.group : null;
    const delta = was === group ? {} : { [group]: 1, ...(was ? { [was]: -1 } : {}) };
    const now = seat(notice, group);
    const over = now.approved + (delta[group] || 0) > now.need;
    if (was === group && !s.wantGroup && sameValue(s.approvedDates, list) && sameValue(s.dates, list)) return { over };
    const inCase = (c.aclPeople || []).includes(pid);
    if (c.closedAtMs != null && !isStaff() && (!was || (!inCase && !isGuest(pid)))) throw fail(CLOSED);

    tx.update(signupRef(trip, pid), { status: 'approved', group, dates: list, approvedDates: list, ...noWant(s), ...stamp() });
    tx.set(at('cases', caseId, 'team', pid), { name: s.name, trips: { ...team?.trips, [trip]: { group, dates: list } }, last: trip });
    if (!served) tx.set(at('cases', caseId, 'served', pid), { name: s.name, actual: {}, ...stamp() }); // 有這一份，記錄人才能記出勤
    seatChange(tx, trip, notice, pid, delta);
    if (!isGuest(pid)) {
      if (!inCase) changePeople(tx, caseId, c, { aclPeople: [...(c.aclPeople || []), pid], aclNames: { ...c.aclNames, [pid]: s.name } });
      job('result', { personId: pid, signSeq: s.signSeq, rev: notice.rev + 1 });
    }
    return { over };
  });
}

// 不同意核准後新增的日期或換組：退回原本核准的，已核准的不受影響
export async function declineDates(trip, pid) {
  await change(trip, '不同意新增的日期或換組', async ({ tx, notice, read, job }) => {
    const s = await read('cases', caseOf(trip), 'signups', signupId(trip, pid));
    if (!notice || !s || !hasRequest(s)) return;
    tx.update(signupRef(trip, pid), { dates: s.approvedDates, ...noWant(s), ...stamp() });
    seatChange(tx, trip, notice, pid);
    if (!isGuest(pid)) job('result', { personId: pid, signSeq: s.signSeq, rev: notice.rev + 1 });
  });
}

// 離開：status 是 'cancelled'（本人取消）或 'removed'（帶隊官移除）
async function leave(trip, pid, status, cancelReason) {
  const self = status === 'cancelled';
  const caseId = caseOf(trip);
  await change(trip, self ? '取消自己的報名' : '移除報名', async ({ tx, notice, read, job }) => {
    const s = await read('cases', caseId, 'signups', signupId(trip, pid));
    if (!s || !(notice || self)) throw fail('找不到這筆報名，請重新打開這一頁。');
    if (!isActive(s)) return;
    if (self && !canSelfCancel(s, todayTW())) throw fail('第一個出勤日已經到了，不能自己取消，請聯絡帶隊官。');
    const seated = s.status === 'approved';
    // 還在別梯的，只拿掉這一梯。沒有別梯時，已經有實際出勤的人保留名單（梯次是空的）與檢視權；帶隊官與記錄人不是靠報名取得權限，不會移出案件
    const team = seated ? await read('cases', caseId, 'team', pid) : null;
    const { [trip]: _, ...others } = team?.trips || {};
    const stays = Object.keys(others).length > 0;
    const goes = seated && !stays && !Object.keys((await read('cases', caseId, 'served', pid))?.actual || {}).length;
    const c = goes && !isGuest(pid) ? await read('cases', caseId) : null;
    const drop = c && (c.aclPeople || []).includes(pid) && ![...(c.aclLeaders || []), ...(c.aclRecorders || [])].includes(pid);
    if (drop && c.closedAtMs != null && !isStaff()) throw fail(CLOSED);

    tx.update(signupRef(trip, pid), { status, cancelReason, ...stamp() });
    if (team && !goes) tx.set(at('cases', caseId, 'team', pid), { name: team.name, trips: others, last: trip });
    if (goes) tx.delete(at('cases', caseId, 'team', pid));
    if (drop) changePeople(tx, caseId, c, { aclPeople: c.aclPeople.filter((p) => p !== pid), aclNames: Object.fromEntries(Object.entries(c.aclNames || {}).filter(([k]) => k !== pid)) });
    if (seated) seatChange(tx, trip, notice, pid, { [s.group]: -1 });
    if (self) job('withdraw', { personId: pid, signSeq: s.signSeq });
    else if (!isGuest(pid)) job('result', { personId: pid, signSeq: s.signSeq, rev: notice.rev + (seated ? 1 : 0) });
  }, { blind: self });
}
export const withdrawSignup = async (trip, pid, reason) => leave(trip, pid, 'removed', needReason(reason));
export async function cancelMySignup(trip, reason) {
  const why = needReason(reason);
  const pid = await myPid();
  if (!pid) throw fail('你的帳號還沒有連到名冊，請先申請綁定。');
  await leave(trip, pid, 'cancelled', why);
}

// ---------- 個別加入 ----------
// 非搜救員的編號。畫面打開時取一次，重送用同一個，才不會變成兩個人
export const newGuestId = () => `guest-${crypto.randomUUID()}`;
// 加入一個人並核准。personId 是 guest- 開頭時，另外帶 name、contact、insurance；保險資料完全沒有的隊員可以帶 insurance。後勤不用 insurance 和 signature。
// 回傳 { status: 'approved', over }；{ status: 'pending', error } 已在名單、還沒核准；{ status: 'queued' } 離線，還在手機上
export async function addPerson(trip, { personId: pid, name = '', group, dates, reason = '', signature = null, contact = null, insurance = null }) {
  const why = line(reason);
  const guest = isGuest(pid);
  if (why.length > REASON_MAX) throw fail(`原因最多 ${REASON_MAX} 字`);
  if (guest && !why) throw fail('非搜救員要填加入的原因');
  if (!guest && insurance && (await insuranceState(pid)) === 'partial') throw fail(`對方的保險資料不完整。${WHO_FILLS}`, 'insured');
  const sent = await submitSignup({ trip, personId: pid, kind: guest ? 'guest' : 'added', group, dates, reason: why, signature, ...(guest ? { name: line(name), contact } : {}), insurance }).catch((e) => {
    // 帶隊官讀不到對方的聯絡資料，只能提醒可能是這個原因
    if (!guest && !isStaff() && e.message.startsWith('雲端沒有接受')) throw fail(`${e.message}也可能是對方還沒填電話與緊急聯絡人，請本人到「我的資料」填好。`, e.code);
    throw e;
  });
  if (sent === 'queued') return { status: 'queued' };
  try {
    return { status: 'approved', ...(await approveSignup(trip, pid, { group, dates })) };
  } catch (e) {
    return { status: 'pending', error: e.message };
  }
}

// ---------- 聯絡資料 ----------
const copyOf = (priv) => Object.fromEntries(['phone', 'emergency', 'expiry', 'validFrom'].filter((k) => priv[k] !== undefined).map((k) => [k, priv[k]]));
const noAccess = (e) => {
  if (e.code === 'permission-denied') return { docs: [] };
  throw e;
};
// 帶隊官加入的隊員沒有聯絡資料（帶隊官依規則讀不到人員檔）。幹部打開審核頁時順便補上
export async function fillContacts(trip, signups, contacts) {
  if (!isStaff() || !navigator.onLine) return;
  const has = new Set(contacts.map((c) => c.id));
  for (const s of signups.filter((x) => x.kind === 'added' && isActive(x) && !has.has(x.id))) {
    const priv = await fresh(() => getDocFromServer(ref('peoplePrivate', s.id)));
    if (priv.exists()) await sendOps([(b) => b.set(at('cases', caseOf(trip), 'contacts', s.id), { ...copyOf(priv.data()), ...tripField(trip) })], '補上報名的聯絡資料');
  }
}

const RECENT = 30 * 86400000; // 結束超過 30 天的召集不用再找
// 自己還有效的報名在哪些案件，一個案件列一梯：看得到的召集，加上手機上有自己的案件
async function myActiveTrips(pid) {
  const all = collection(fs, 'notices');
  const list = isStaff() ? all : query(all, where('audience', 'array-contains-any', ['all', pid]), where('status', 'in', SENT));
  const notices = (await fresh(() => getDocsFromServer(list).catch(noAccess))).docs.map(noticeOf);
  const since = todayTW(Date.now() - RECENT);
  const ids = new Set(notices.filter((n) => SENT.includes(n.status) && n.endDate >= since).map((n) => n.id));
  const readOr = (target) => fresh(() => getDocFromServer(target).catch((e) => noAccess(e) && { exists: () => false }));
  for (const c of await local.all('cases')) {
    if (!(c.aclPeople || []).includes(pid)) continue;
    const team = await readOr(at('cases', c.id, 'team', pid));
    for (const id of [c.id, ...(team.exists() ? Object.keys(team.data().trips) : [])]) ids.add(id);
  }
  const found = await Promise.all([...ids].map(async (id) => {
    const s = await readOr(signupRef(id, pid));
    return s.exists() && isActive(s.data()) ? id : null;
  }));
  return [...new Map(found.filter(Boolean).map((id) => [caseOf(id), id])).values()];
}

const PER_BATCH = 5; // 規則對整批最多讀 20 份文件
// 本人改電話與緊急聯絡人：還有效的報名也一起更新，帶隊官才不會打到舊電話
export async function saveContact(input) {
  const { errors, value } = contactErrors(input);
  if (first(errors)) throw fail(first(errors));
  const pid = await fresh(myPid);
  const trips = pid ? await myActiveTrips(pid) : [];
  if (!trips.length) return saveMyContact(input);
  if (!value.emergency.name) throw fail('你有報名中的召集，緊急聯絡人不能清空。');
  const priv = await fresh(() => getDocFromServer(ref('peoplePrivate', pid)));
  const copy = copyOf({ ...priv.data(), ...value });
  for (let i = 0; i < trips.length; i += PER_BATCH) {
    const ops = trips.slice(i, i + PER_BATCH).map((id) => (b) => b.set(at('cases', caseOf(id), 'contacts', pid), { ...copy, ...tripField(id) }));
    if (!i) ops.unshift((b) => b.update(ref('peoplePrivate', pid), value));
    await sendOps(ops, '修改自己的聯絡資料');
  }
}
