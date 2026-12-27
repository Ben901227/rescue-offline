// 報名與簽名的送出（含離線待送）、保險資料的雲端讀寫。寫入格式見 firestore.rules，畫面見 js/views/insurance.js。
// 保險個資與簽名一律走 js/sensitive.js：不進 Firestore 的離線資料庫，錯誤訊息與使用記錄也不能帶出內容。
//
// 召集與報名每梯一份，trip 是梯次編號（js/lib/callout.js 的 caseOf）。
// 待送的報名存在 kv，一梯的一個人只有一筆，新的蓋掉舊的：
//   { uid, trip, personId, …報名內容, signature, submitId, replaced, base, at, tries }   還沒送達
//   { uid, trip, personId, name, kind, at, error }                                      沒有送出，簽名已經刪掉
// 帶身分證字號的（當場代填保險資料）不能存在手機，所以不排隊，一定要連線才能送。
import { auth, fs, state, onChange, beforeSignOut, isStaff, isAdmin, isInsurer } from './cloud.js';
import { kv, db as local } from './db.js';
import * as log from './log.js';
import { HELD } from './config.js';
import { fail, fresh, iso, myPid, ref, sendOps, audit } from './people.js';
import { unlink } from './bind.js';
import { pokeBackend } from './backend.js';
import { todayTW } from './lib/roster.js';
import { caseOf, signupId, tripField, tripNo, needsCover, GROUPS, signupErrors, needsNewSignature } from './lib/callout.js';
import { CONSENT, normId, last4, insuranceErrors, missingFields } from './lib/insurance.js';
import { exportSheet, exportDetail, exportRows } from './lib/insuredExport.js';
import { buildXlsx } from './lib/xlsx.js';
import { readSensitive, commitSensitive } from './sensitive.js';
import { collection, query, where, getDocFromServer, getDocsFromServer } from '../vendor/firebase/firebase.js';

const me = () => auth.currentUser?.uid || null;
const myMail = () => auth.currentUser?.email?.toLowerCase() || '';
const first = (errors) => Object.values(errors)[0];
const active = (s) => ['pending', 'approved'].includes(s?.status);

// ---------- 保險資料的三份文件，一定同一批寫 ----------
// value 可以只有一部分（只補受益人）：沒列出的欄位雲端保留原本的，mine 是本人看得到的那份原本的內容
function insuranceWrites(pid, value, { mine, extra = {} } = {}) {
  const set = Object.fromEntries(Object.entries({
    idNo: normId(value.idNo), birthday: value.birthday, beneficiary: value.beneficiary?.trim(), beneficiaryId: normId(value.beneficiaryId),
  }).filter(([, v]) => v));
  const shown = {
    last4: set.idNo ? last4(set.idNo) : mine?.last4, birthday: set.birthday || mine?.birthday,
    beneficiary: set.beneficiary || mine?.beneficiary, beneficiaryLast4: set.beneficiaryId ? last4(set.beneficiaryId) : mine?.beneficiaryLast4,
  };
  return [
    { path: `insurance/${pid}`, set: { ...set, ...extra, by: myMail() }, serverTime: ['updatedAt'] },
    { path: `insuranceMine/${pid}`, set: { ...shown, consentVersion: CONSENT.version }, serverTime: ['consentAt'] },
    { path: `insuranceStatus/${pid}`, set: { filled: true }, serverTime: ['at'] },
  ];
}

// ---------- 我的保險資料 ----------
const THREE = ['insurance', 'insuranceMine', 'insuranceStatus'];
// 敏感資料讀寫的錯誤，換成看得懂的說明
function explain(e, denied = '沒有權限。你的身分可能已經改變，請重新打開 App 再試。') {
  if (!e.kind) return e;
  const text = {
    offline: '要連上網路才能查看或修改保險資料。', denied, unknown: '訊號不好，不確定有沒有存好。請重新打開這一頁確認。',
  }[e.kind] || '雲端沒有接受，沒有完成。請稍後再試一次。';
  return fail(text, e.kind);
}
async function myPerson() {
  if (!navigator.onLine) throw fail('要連上網路才能查看或修改保險資料。', 'offline');
  const pid = await myPid();
  if (!pid) throw fail('你的帳號還沒有連到名冊，請先申請綁定。', 'nobody');
  return pid;
}

// 本人看得到的那份：{ last4, birthday, beneficiary, beneficiaryLast4, consentAt, consentVersion }，沒填過是 null。
// 名冊匯入的可能只有 last4 和 birthday。要連線，手機不留
export async function getMyInsurance() {
  const pid = await myPerson();
  return readSensitive(`insuranceMine/${pid}`).catch((e) => { throw explain(e); });
}
export const isInsured = async (pid) => {
  const s = await readSensitive(`insuranceStatus/${pid}`).catch((e) => { throw explain(e); });
  return s?.filled === true;
};

// 填寫的檢查：{ 欄位: 錯誤 }。已經有的號碼可以留空，表示不改；換受益人時號碼一定要重打
export function formErrors(input, mine) {
  const errors = insuranceErrors(input, todayTW());
  if (mine?.last4 && !normId(input.idNo)) delete errors.idNo;
  if (mine?.beneficiaryLast4 && !normId(input.beneficiaryId) && input.beneficiary?.trim() === mine.beneficiary) delete errors.beneficiaryId;
  else if (mine?.beneficiaryLast4 && !normId(input.beneficiaryId)) errors.beneficiaryId = '受益人的姓名改了，請重新填受益人的身分證字號';
  return errors;
}

// 本人儲存保險資料。號碼留空表示不改。consent：看過用途並同意
export async function saveInsurance(pid, input, { consent = false } = {}) {
  if (!consent) throw fail('請先看過個人資料怎麼使用，並按同意');
  if (!navigator.onLine) throw fail('要連上網路才能儲存，沒有存進去。', 'offline');
  const uid = me();
  let mine;
  try {
    mine = await readSensitive(`insuranceMine/${pid}`, { uid });
  } catch (e) {
    throw explain(e);
  }
  const errors = formErrors(input, mine);
  if (first(errors)) throw fail(first(errors));
  const writes = insuranceWrites(pid, input, { mine });
  try {
    await commitSensitive(writes, { uid });
  } catch (e) {
    const want = writes[1].set;
    const now = e.kind === 'unknown' && (await readSensitive(`insuranceMine/${pid}`, { uid }).catch(() => null));
    if (!now || Object.keys(want).some((k) => now[k] !== want[k]) || now.consentAt === mine?.consentAt) throw explain(e, '沒有存進去。請確認受益人不是你自己，再重新打開這一頁試一次。');
  }
  log.info('保險', '保險資料已儲存');
}

// 本人刪除。已經送出的簽名不會刪
export async function deleteMyInsurance() {
  const pid = await myPerson();
  await commitSensitive(THREE.map((c) => ({ path: `${c}/${pid}`, delete: true })), { uid: me() }).catch((e) => { throw explain(e); });
  log.info('保險', '保險資料已刪除');
}

// ---------- 投保名單（保險承辦人） ----------
const needInsurer = () => {
  if (!isInsurer()) throw fail('只有保險承辦人可以看投保名單。');
  if (!navigator.onLine) throw fail('要連上網路才能看投保名單。', 'offline');
};
// 可以選的召集，新的在前：[{ id, title, batch, startDate, endDate, status, drill }]
export async function insuredCases() {
  needInsurer();
  const pid = await myPid();
  const snap = await fresh(() => getDocsFromServer(query(collection(fs, 'notices'), where('audience', 'array-contains-any', ['all', ...(pid ? [pid] : [])]), where('status', 'in', ['open', 'cancelled', 'ended']))));
  return snap.docs.map((d) => ({ id: d.id, title: d.data().title, batch: d.data().batch || '', startDate: d.data().startDate, endDate: d.data().endDate, status: d.data().status, drill: !!d.data().drill }))
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
}

// 記到現場或空拍的日子。出勤一個案件一份，這裡只留這一梯期間內的；不在他報過的任何一梯期間內的，每一梯都列，不要漏掉。
// joined：這個人報過哪幾梯。回傳 [[日期, 組別]…]
async function coveredDays(trip) {
  const caseId = caseOf(trip);
  const [served, later, first] = await Promise.all([
    fresh(() => getDocsFromServer(collection(fs, 'cases', caseId, 'served'))),
    fresh(() => getDocsFromServer(query(collection(fs, 'notices'), where('caseId', '==', caseId), where('status', 'in', ['open', 'cancelled', 'ended'])))),
    fresh(() => getDocFromServer(ref('notices', caseId))),
  ]);
  const notices = [...(first.exists() ? [first] : []), ...later.docs];
  const inside = (n, d) => !!n && n.data().startDate <= d && d <= n.data().endDate;
  const own = notices.find((n) => n.id === trip);
  const by = new Map(served.docs.map((d) => [d.id, d.data().actual || {}]));
  return (pid, joined) => Object.entries(by.get(pid) || {}).filter(([d, g]) => needsCover(g) && (inside(own, d) || !notices.some((n) => joined.has(n.id) && inside(n, d)))).sort(([a], [b]) => a.localeCompare(b));
}
// 一梯要投保的人：八個欄位、出勤日期、簽名。後勤、取消和移除的不列（實際去了現場或空拍的還是要列）；核准的在前。
// 先寫查看紀錄，寫不進去就不讀。內容只交給畫面，不存在手機
export async function insuredList(trip) {
  const caseId = caseOf(trip);
  needInsurer();
  const uid = me();
  await sendOps([audit('insurance.view', trip, {})], '查看投保名單').catch((e) => {
    throw e.code === 'permission-denied' ? fail('沒辦法留下查看紀錄，所以不能顯示名單。請告訴管理員。', e.code) : e;
  });
  const [snap, covered] = await Promise.all([fresh(() => getDocsFromServer(collection(fs, 'cases', caseId, 'signups'))), coveredDays(trip)]);
  const joined = (pid) => new Set(snap.docs.filter((d) => d.data().personId === pid).map((d) => caseId + d.id.slice(pid.length)));
  const daysOf = (pid) => covered(pid, joined(pid));
  const people = snap.docs.filter((d) => d.id === signupId(trip, d.data().personId)).map((d) => ({ ...d.data(), id: d.data().personId })).filter((s) => (active(s) && needsCover(s.group)) || daysOf(s.id).length)
    .sort((a, b) => (b.status === 'approved') - (a.status === 'approved') || a.name.localeCompare(b.name, 'zh-Hant'));
  // 有任何一份讀不到就整份不顯示，不要看起來像沒填
  const read = (path) => readSensitive(path, { uid }).catch((e) => { throw explain(e); });
  const rows = [];
  for (let i = 0; i < people.length; i += 5) {
    rows.push(...(await Promise.all(people.slice(i, i + 5).map(async (s) => {
      const id = `${trip}_${s.id}_${s.signSeq}`;
      // 非搜救員的資料在結案 30 天後封存，只有管理員讀得到
      let archived = false;
      const own = (path) => (s.kind !== 'guest' ? read(path) : readSensitive(path, { uid }).catch((e) => {
        if (e.kind !== 'denied' || isAdmin()) throw explain(e);
        archived = true;
        return null;
      }));
      const [copied, full, signature, image] = await Promise.all([own(`cases/${caseId}/contacts/${s.id}`), own(`insurance/${s.id}`), read(`signatures/${id}`), read(`signatureImages/${id}`)]);
      // 帶隊官加入的隊員，聯絡資料可能還沒抄過來；幹部可以直接看人員檔
      const contact = copied || (s.kind !== 'guest' && isStaff() ? await read(`peoplePrivate/${s.id}`) : null);
      const row = {
        personId: s.id, name: s.name, kind: s.kind, status: s.status, groups: needsCover(s.group) ? [s.group] : [...new Set(daysOf(s.id).map(([, g]) => g))],
        dates: !needsCover(s.group) ? daysOf(s.id).map(([d]) => d) : s.approvedDates?.length ? s.approvedDates : s.dates,
        served: daysOf(s.id), waiting: s.status === 'approved' && needsCover(s.group) ? s.dates.filter((d) => s.approvedDates?.length && !s.approvedDates.includes(d)) : [],
        phone: contact?.phone || '', emergency: contact?.emergency || {}, idNo: full?.idNo || '', birthday: full?.birthday || '', beneficiary: full?.beneficiary || '', beneficiaryId: full?.beneficiaryId || '',
        signedAt: signature?.at || null, image: image?.image || null,
      };
      return { ...row, archived, missing: archived ? [] : missingFields({ ...row, insurance: row }) };
    }))));
  }
  return rows;
}

// 這一梯上次匯出：{ at, by, count, mark }，沒有匯出過是 null
export async function lastExport(trip) {
  needInsurer();
  const snap = await fresh(() => getDocsFromServer(query(collection(fs, 'audit'), where('action', '==', 'insurance.export'), where('target', '==', trip))));
  const list = snap.docs.map((d) => ({ at: iso(d.data().at), by: d.data().by, count: d.data().detail.count, mark: d.data().detail.mark }));
  return list.sort((a, b) => b.at.localeCompare(a.at))[0] || null;
}
// 把 insuredList 的結果做成 Excel（Blob）。先寫匯出紀錄（只有人數和記號，沒有個資），寫不進去就不產生檔案。
// 檔案只交給畫面下載，不存在手機的離線資料
export async function exportInsured(trip, rows) {
  if (!isInsurer()) throw fail('只有保險承辦人可以匯出投保名單。');
  if (!navigator.onLine) throw fail('目前離線，不能匯出：每次匯出都要先在雲端留下紀錄。請連上網路再試。', 'offline');
  if (!exportRows(rows).length) throw fail('還沒有已核准、需要投保的人，沒有東西可以匯出。');
  await sendOps([audit('insurance.export', trip, exportDetail(rows))], '匯出投保名單').catch((e) => {
    const why = {
      'permission-denied': '沒辦法留下匯出紀錄，所以沒有產生檔案。請告訴管理員。',
      timeout: '訊號太弱，沒有產生檔案。請到訊號好的地方再匯出一次。之後可能會多一筆這次的匯出紀錄，不用理會。',
    }[e.code];
    throw why ? fail(why, e.code) : e;
  });
  return buildXlsx([exportSheet(rows)]);
}

// ---------- 離隊（管理員） ----------
// 先解除帳號，本人就不能再填；再刪保險資料。名冊、出勤與積分都留著。中途失敗可以再按一次
export async function leaveTeam(pid) {
  if (!isAdmin()) throw fail('只有管理員可以辦理離隊。');
  const priv = await fresh(() => getDocFromServer(ref('peoplePrivate', pid)));
  const mail = priv.exists() && priv.data().email;
  if (mail) await unlink(mail);
  await sendOps([...THREE.map((c) => (b) => b.delete(ref(c, pid))), audit('person.leave', pid, {})], '辦理離隊');
}

// ---------- 待送的報名 ----------
const BOX = 'signupOutbox:';
const boxKey = (x) => `${BOX}${x.trip}~${x.personId}`;
const MAX_TRIES = 5; // 伺服器明確拒絕幾次就不再試
const KEEP_DAYS = 30; // 別的帳號留下、一直沒有回來送的，最多留幾天
const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const IMAGE_MAX = 300 * 1024; // 和 firestore.rules 相同

const changedBox = () => window.dispatchEvent(new Event('signup-outbox'));
async function boxItems() {
  const items = [];
  for (const k of await local.keys('kv')) if (String(k).startsWith(BOX)) items.push(await kv.get(k));
  return items.filter(Boolean).sort((a, b) => a.at.localeCompare(b.at));
}
const ownItems = (items, uid = me()) => items.filter((x) => uid && x.uid === uid);
const putBox = (item) => kv.set(boxKey(item), item);

// 自己還沒送達的報名：[{ trip, personId, name, kind, at, error? }]。有 error 的是沒有送出，不會再試。不含簽名。
// 有變動時 window 會收到 'signup-outbox'
export const pendingSignups = async () =>
  ownItems(await boxItems()).map(({ trip, personId, name, kind, group, dates, at, error }) => ({ trip, personId, name, kind, group, dates, at, ...(error ? { error } : {}) }));

// 不送了，或看過「沒有送出」的原因
export async function dropSignup(trip, personId) {
  return oneAtATime(async () => {
    const item = await kv.get(boxKey({ trip, personId }));
    if (!item || item.uid !== me()) return;
    await kv.del(boxKey(item));
    changedBox();
  });
}

// 送出和補送排成一列，不會同時送同一筆
let line = Promise.resolve();
function oneAtATime(fn) {
  const run = line.then(fn);
  line = run.catch(() => {});
  return run;
}

// 送不出去、再試也沒用的原因，會顯示給使用者看
const refuse = (message) => fail(message, 'refused');
const REFUSED = '雲端沒有接受這筆報名。可能是召集已結束、效期已過或身分有變動，請重新打開召集頁確認。';

// 結案後只有幹部能再加人，和 firestore.rules 的 mayAddPeople 相同，要改就兩邊一起改
const mayAddPeople = async (caseId, read) => isStaff() || (await read(`cases/${caseId}`))?.closedAtMs == null;

// 組出要整批寫入的內容。先讀雲端最新的報名：submitId 相同就是上次已經送到，回傳 null
// skip：案件刪除後從備份還原時，舊的簽名還在，要跳過幾個用過的號碼
async function buildSignup(item, skip = 0) {
  const { uid, trip, personId: pid, kind } = item;
  const caseId = caseOf(trip);
  const read = (path) => readSensitive(path, { uid });
  const path = `cases/${caseId}/signups/${signupId(trip, pid)}`;
  const cur = await read(path);
  if (cur?.submitId === item.submitId) return null;
  const known = item.replaced.includes(cur?.submitId); // 是自己前一次送的，只是當時沒收到回覆
  const moved = known ? false
    : item.base !== undefined ? (cur?.submitId ?? null) !== (item.base?.submitId ?? null) || (!!cur && !!item.base && ((!active(cur) && active(item.base)) || cur.group !== item.base.group || (cur.wantGroup || null) !== (item.base.wantGroup || null) || String(cur.dates) !== String(item.base.dates)))
      : item.queued && !!cur && Date.parse(cur.updatedAt) > Date.parse(item.at);
  if (moved) throw refuse('這筆報名在別的地方已經改過，沒有送出。請重新打開召集頁確認。');

  const self = kind === 'self';
  if (!self && active(cur)) throw refuse(known ? '上次其實已經送到了，這次改的內容沒有存。要改的話，請先移除這個人再重新加入。' : '這個人已經在名單上，請重新打開名單。');
  if (!self && !(await mayAddPeople(caseId, read))) throw refuse('這個案件已結案，要加人請找幹部。');
  const priv = self || (kind === 'added' && isStaff()) ? await read(`peoplePrivate/${pid}`) : null;
  if (self && state.role && !(isStaff() || (priv?.expiry && todayTW() <= priv.expiry))) throw refuse('效期已過，不能自行報名，請聯絡帶隊官');
  const [notice, person, status] = await Promise.all([
    read(`notices/${trip}`), kind === 'guest' ? { name: item.name } : read(`people/${pid}`), item.insurance ? { filled: true } : read(`insuranceStatus/${pid}`),
  ]);
  if (!notice) throw refuse('找不到這次召集，請重新打開召集頁。');
  if (!person?.name) throw refuse('名冊上找不到這個人');
  // 帶隊官在召集結束後仍可補加
  const errors = signupErrors(item, !self && notice.status === 'ended' ? { ...notice, status: 'open' } : notice, { valid: true, insured: status?.filled === true, prev: cur });
  if (first(errors)) throw refuse(first(errors));
  if (priv && !(priv.phone && priv.emergency?.name && priv.emergency?.phone)) throw refuse(self ? '請先到「我的資料」填好電話與緊急聯絡人' : '這個人還沒有填電話與緊急聯絡人，請他先到「我的資料」填好。');

  const { group, dates } = item;
  const by = myMail();
  const again = active(cur); // 還有效的報名，這次是改日期或組別
  const swap = again && cur.status === 'approved' && group !== cur.group; // 已核准的後勤申請換組：核准前還是後勤
  if (again && cur.status === 'approved') {
    if (swap && needsCover(cur.group)) throw refuse(`你已核准在${GROUPS[cur.group]}組，要換組請聯絡帶隊官`);
    if (cur.approvedDates.some((d) => !dates.includes(d))) throw refuse('已核准的日期不能自己拿掉。請取消整個報名，或聯絡帶隊官。');
  }
  const sign = needsNewSignature(cur, dates, group);
  // 新的報名或增加日期就換號碼，通知才會再送一次。後勤沒有簽名，簽過的日期清空，換到別組時要重新簽
  const renew = sign || !again || dates.some((d) => !cur.dates.includes(d));
  if (skip && cur) throw refuse('這筆報名在別的地方已經改過，沒有送出。請重新打開召集頁確認。');
  const seq = (cur?.signSeq || 0) + (renew ? 1 : 0) + skip;
  const signed = renew ? { signSeq: seq, signedDates: sign ? dates : [] } : {};
  const id = `${trip}_${pid}_${seq}`;
  const writes = [
    again
      ? { path, set: { group: swap ? cur.group : group, ...(swap ? { wantGroup: group } : {}), dates, submitId: item.submitId, by, ...signed }, serverTime: ['updatedAt'], ...(cur.wantGroup && !swap ? { remove: ['wantGroup'] } : {}) }
      : {
          path, serverTime: ['at', 'updatedAt'], create: !cur,
          set: { personId: pid, name: person.name, group, dates, approvedDates: [], ...signed, status: 'pending', submitId: item.submitId, kind, by, ...(!self && item.reason ? { reason: item.reason } : {}) },
          remove: cur ? ['cancelReason', ...(cur.wantGroup ? ['wantGroup'] : []), ...(self || !item.reason ? ['reason'] : [])] : [],
        },
  ];
  if (sign) {
    writes.push(
      { path: `signatures/${id}`, create: true, serverTime: ['at'], set: { caseId, ...tripField(trip), personId: pid, dates, consentVersion: item.consentVersion, consentText: item.consentText, onBehalf: !self, by } },
      { path: `signatureImages/${id}`, create: true, set: { caseId, image: item.signature } },
    );
  }
  if (renew && self) {
    writes.push({ path: `pushJobs/signup~${trip}~${pid}~${seq}`, create: true, serverTime: ['at'], set: { type: 'signup', caseId, ...tripField(trip), personId: pid, status: 'pending', by } });
  }
  if (priv && (!again || cur.kind !== 'self')) {
    // 帶隊官加入的人可能還沒有聯絡資料，本人改日期時補上。要和人員檔完全相同，沒有的欄位不寫。重新報名時拿掉以前抄過、現在沒有的
    const copied = ['phone', 'emergency', 'expiry', 'validFrom'];
    writes.push({ path: `cases/${caseId}/contacts/${pid}`, set: { ...Object.fromEntries(copied.filter((k) => priv[k] !== undefined).map((k) => [k, priv[k]])), ...tripField(trip) }, remove: [...copied.filter((k) => priv[k] === undefined), ...(tripNo(trip) > 1 ? [] : ['trip'])] });
  }
  if (kind === 'guest') writes.push({ path: `cases/${caseId}/contacts/${pid}`, set: { phone: item.contact.phone, emergency: item.contact.emergency, ...tripField(trip) } });
  if (item.insurance) writes.push(...insuranceWrites(pid, item.insurance, { extra: { caseId, ...tripField(trip) } }));
  return writes;
}

// 送一次。回傳 'sent'；連不上或結果不明丟出 SensitiveError；再試也沒用的丟出 refused
async function deliver(item, skip = 0) {
  const { uid, trip, personId } = item;
  try {
    const writes = await buildSignup(item, skip);
    if (writes) await commitSensitive(writes, { uid });
  } catch (e) {
    if (e.kind === 'unknown' || e.kind === 'exists') {
      // 讀回來確認。確認不了就維持「不確定」，之後補送時會再比對一次
      const cur = await readSensitive(`cases/${caseOf(trip)}/signups/${signupId(trip, personId)}`, { uid }).catch(() => null);
      if (cur?.submitId === item.submitId) return 'sent';
      if (e.kind === 'exists' && !cur && skip < 20) return deliver(item, skip + 1);
    }
    if (e.kind === 'denied' && me() === uid) throw refuse(REFUSED);
    throw e;
  }
  return 'sent';
}

// 送出期間可能已經登出（刪掉了）、或另一個分頁換成新的內容：手機上還是同一筆才能改，不要把刪掉的寫回去
async function replaceBox(item, next) {
  const now = await kv.get(boxKey(item));
  if (now?.submitId !== item.submitId || me() !== item.uid) return;
  await (next ? putBox(next) : kv.del(boxKey(item)));
}

// 送出待送的一筆並更新手機上的紀錄
async function settle(item) {
  try {
    await deliver(item);
    await replaceBox(item, null);
    log.info('報名', '報名已送達');
    if (item.kind === 'self') pokeBackend();
    return 'sent';
  } catch (e) {
    const tries = (item.tries || 0) + ((e.kind === 'server' || e.kind === 'exists') && !e.busy ? 1 : 0);
    if (e.code !== 'refused' && tries < MAX_TRIES) {
      await replaceBox(item, { ...item, queued: true, tries });
      return e;
    }
    const error = e.code === 'refused' ? e.message : REFUSED;
    await replaceBox(item, { uid: item.uid, trip: item.trip, personId: item.personId, name: item.name, kind: item.kind, group: item.group, dates: item.dates, at: item.at, error });
    log.warn('報名', '報名沒有送出', e.code === 'refused' ? '不符合條件' : e.message);
    return refuse(error);
  }
}

// 帶身分證字號或非搜救員聯絡資料的不排隊，只在這次開 App 期間記得送過什麼，再按一次時才認得出上次其實有送到
const unsure = new Map(); // boxKey → { submitId, form }，form 用來判斷內容有沒有改

// 送出報名到某一梯（trip）。回傳 'sent' 已送達、'queued' 還在手機上（連線後自動送）；不符合條件就丟錯，手機上不留。
//   signature  簽名圖（data URL）；後勤、只減少日期時不用
//   kind       'self' 本人；'added' 帶隊官加入隊員；'guest' 非搜救員（personId 用 guest- 開頭，另外帶 name、contact，不是後勤還要 insurance）
//   prev       畫面上看到的這個人目前的報名（沒有就是 null）。有傳的話，排隊期間被別人改過就不會蓋掉
//   insurance  當場代填的保險資料 { idNo, birthday, beneficiary, beneficiaryId }。有帶就一定要連線，不會存在手機
export function submitSignup({ trip, personId, group, dates, signature = null, kind = 'self', reason = '', name = '', contact = null, insurance = null, prev }) {
  return oneAtATime(async () => {
    const uid = me();
    if (!uid) throw fail('請先登入');
    if (signature && (!IMAGE.test(signature) || signature.length > IMAGE_MAX)) throw fail('簽名沒有存好，請清除後重簽');
    const list = [...new Set(dates || [])].sort();
    if (!list.length) throw fail('請選可以出勤的日期');
    if (!Object.hasOwn(GROUPS, group ?? '')) throw fail('請選組別');
    const cover = needsCover(group);
    if (!signature && prev !== undefined && needsNewSignature(prev, list, group)) throw fail('請簽名');
    if (insurance && first(insuranceErrors(insurance, todayTW()))) throw fail(first(insuranceErrors(insurance, todayTW())));
    if (kind === 'guest' && cover && !insurance) throw fail('請先填保險資料');

    const old = await kv.get(boxKey({ trip, personId }));
    const before = old?.uid === uid ? old : null;
    const item = {
      uid, trip, personId, group, dates: list, signature, kind, reason, name, submitId: crypto.randomUUID(), at: new Date().toISOString(),
      consentVersion: CONSENT.version, consentText: CONSENT.insure, replaced: before?.submitId ? [...before.replaced, before.submitId] : [],
      ...(prev === undefined ? {} : { base: prev && { submitId: prev.submitId, status: prev.status, group: prev.group, wantGroup: prev.wantGroup || null, dates: prev.dates } }),
    };

    // 身分證字號和非搜救員的聯絡資料不存在手機
    if (insurance || kind === 'guest') {
      const key = boxKey(item);
      const noNet = `這次要送出${insurance ? '身分證字號' : '對方的聯絡資料'}，不能先存在手機。請連上網路後再送。`;
      if (!navigator.onLine) throw fail(noNet, 'offline');
      const form = JSON.stringify([group, list, signature, kind, reason, name, contact, insurance]);
      const last = unsure.get(key);
      if (last?.form === form) item.submitId = last.submitId;
      else if (last) item.replaced = [last.submitId];
      try {
        const done = await deliver({ ...item, contact, insurance });
        unsure.delete(key);
        if (before) {
          await kv.del(key);
          changedBox();
        }
        log.info('報名', '報名已送達');
        return done;
      } catch (e) {
        if (e.code === 'refused') {
          unsure.delete(key);
          throw fail(e.message);
        }
        if (e.kind === 'offline') throw fail(noNet, 'offline');
        if (e.kind !== 'unknown') throw fail(e.busy ? '雲端忙線中，沒有送出。請等一下再按一次。' : REFUSED);
        unsure.set(key, { submitId: item.submitId, form });
        throw fail('訊號不好，不確定有沒有送到。請到訊號好的地方再按一次送出，不會重複。', 'unknown');
      }
    }

    // 只有減少日期、又還不知道雲端現在的狀態時，簽名缺不缺要連線才知道
    if (cover && !signature && prev === undefined && !navigator.onLine) throw fail('請簽名');
    await putBox({ ...item, queued: true }); // 先存起來：送到一半 App 被關掉也不會不見
    const result = navigator.onLine ? await settle(item) : 'queued';
    if (result === 'sent') return changedBox(), 'sent';
    if (result.code === 'refused') {
      // 新的沒有送出：原本還在等的那筆放回去，沒有就清掉
      if (me() === uid) await (before && !before.error ? putBox(before) : kv.del(boxKey(item)));
      changedBox();
      throw fail(result.message);
    }
    changedBox();
    return 'queued';
  });
}

// 補送自己待送的報名。沒有網路、還沒確認身分時不做事
export function flushSignups() {
  return oneAtATime(async () => {
    const all = await boxItems();
    const old = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
    for (const x of all) if (x.uid !== me() && x.at < old) await kv.del(boxKey(x));
    if (!navigator.onLine || !state.role) return;
    let changed = false;
    for (const { trip, personId } of ownItems(all)) {
      const item = await kv.get(boxKey({ trip, personId })); // 前一筆送出期間可能已經登出或改過
      if (!item || item.error || item.uid !== me()) continue;
      const result = await settle(item);
      if (result === 'sent' || result.code === 'refused') changed = true;
      else if (result.kind === 'offline') break;
    }
    if (changed) changedBox();
  });
}

// 刪掉一個帳號待送的全部
async function clearBox(uid) {
  const items = ownItems(await boxItems(), uid);
  for (const x of items) await kv.del(boxKey(x));
  if (items.length) changedBox();
}
// 使用者自己登出：待送的一起刪（畫面會先說明，js/views/settings.js）。選錯帳號而登出（wipe 是 false）時留著
beforeSignOut.add(async (wipe) => {
  unsure.clear();
  if (wipe) await clearBox(me());
});
// 被移出成員名單：簽名不能留在手機
onChange((s) => {
  if (s.status === 'denied' && !HELD) clearBox(me()).catch(() => {});
});
