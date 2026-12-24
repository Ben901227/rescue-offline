// 報名與簽名的送出（含離線待送）、保險資料的雲端讀寫。寫入格式見 firestore.rules，畫面見 js/views/insurance.js。
// 保險個資與簽名一律走 js/sensitive.js：不進 Firestore 的離線資料庫，錯誤訊息與使用記錄也不能帶出內容。
//
// 待送的報名存在 kv，一個案件的一個人只有一筆，新的蓋掉舊的：
//   { uid, caseId, personId, …報名內容, signature, submitId, replaced, base, at, tries }   還沒送達
//   { uid, caseId, personId, name, kind, at, error }                                      沒有送出，簽名已經刪掉
// 帶身分證字號的（當場代填保險資料）不能存在手機，所以不排隊，一定要連線才能送。
import { auth, state, onChange, beforeSignOut, isStaff } from './cloud.js';
import { kv, db as local } from './db.js';
import * as log from './log.js';
import { HELD } from './config.js';
import { fail } from './people.js';
import { pokeBackend } from './backend.js';
import { todayTW } from './lib/roster.js';
import { GROUPS, signupErrors, needsNewSignature } from './lib/callout.js';
import { CONSENT, normId, last4, insuranceErrors } from './lib/insurance.js';
import { readSensitive, commitSensitive } from './sensitive.js';

const me = () => auth.currentUser?.uid || null;
const myMail = () => auth.currentUser?.email?.toLowerCase() || '';
const first = (errors) => Object.values(errors)[0];

// ---------- 保險資料的三份文件，一定同一批寫 ----------
// value 可以只有一部分（只補受益人）：沒列出的欄位雲端保留原本的，mine 是本人看得到的那份原本的內容
function insuranceWrites(pid, value, { mine = {}, extra = {}, keepConsent = false } = {}) {
  const set = Object.fromEntries(Object.entries({
    idNo: value.idNo && normId(value.idNo), birthday: value.birthday, beneficiary: value.beneficiary?.trim(), beneficiaryId: value.beneficiaryId && normId(value.beneficiaryId),
  }).filter(([, v]) => v));
  const shown = {
    last4: set.idNo ? last4(set.idNo) : mine.last4, birthday: set.birthday || mine.birthday,
    beneficiary: set.beneficiary || mine.beneficiary, beneficiaryLast4: set.beneficiaryId ? last4(set.beneficiaryId) : mine.beneficiaryLast4,
  };
  return [
    { path: `insurance/${pid}`, set: { ...set, ...extra, by: myMail() }, serverTime: ['updatedAt'] },
    { path: `insuranceMine/${pid}`, set: { ...shown, ...(keepConsent ? {} : { consentVersion: CONSENT.version }) }, serverTime: keepConsent ? [] : ['consentAt'] },
    { path: `insuranceStatus/${pid}`, set: { filled: true }, serverTime: ['at'] },
  ];
}

// ---------- 待送的報名 ----------
const BOX = 'signupOutbox:';
const boxKey = (x) => `${BOX}${x.caseId}~${x.personId}`;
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
const mineOnly = (items, uid = me()) => items.filter((x) => uid && x.uid === uid);
const putBox = (item) => kv.set(boxKey(item), item);

// 自己還沒送達的報名：[{ caseId, personId, name, kind, at, error? }]。有 error 的是沒有送出，不會再試。不含簽名。
// 有變動時 window 會收到 'signup-outbox'
export const pendingSignups = async () =>
  mineOnly(await boxItems()).map(({ caseId, personId, name, kind, group, dates, at, error }) => ({ caseId, personId, name, kind, group, dates, at, ...(error ? { error } : {}) }));

// 不送了，或看過「沒有送出」的原因
export async function dropSignup(caseId, personId) {
  return oneAtATime(async () => {
    const item = await kv.get(boxKey({ caseId, personId }));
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

// 組出要整批寫入的內容。先讀雲端最新的報名：submitId 相同就是上次已經送到，回傳 null
async function buildSignup(item) {
  const { uid, caseId, personId: pid, kind } = item;
  const read = (path) => readSensitive(path, { uid });
  const path = `cases/${caseId}/signups/${pid}`;
  const cur = await read(path);
  if (cur?.submitId === item.submitId) return null;
  const known = item.replaced.includes(cur?.submitId); // 是自己前一次送的，只是當時沒收到回覆
  const moved = known ? false
    : item.base !== undefined ? (cur?.submitId ?? null) !== (item.base?.submitId ?? null) || (!!cur && !active(cur) && active(item.base))
      : item.queued && !!cur && Date.parse(cur.updatedAt) > Date.parse(item.at);
  if (moved) throw refuse('這筆報名在別的地方已經改過，沒有送出。請重新打開召集頁確認。');

  const self = kind === 'self';
  if (!self && active(cur)) throw refuse('這個人已經在名單上，請重新打開名單。');
  const priv = self ? await read(`peoplePrivate/${pid}`) : null;
  if (self && state.role && !(isStaff() || (priv?.expiry && todayTW() <= priv.expiry))) throw refuse('效期已過，不能自行報名，請聯絡帶隊官');
  const [notice, person, status] = await Promise.all([
    read(`notices/${caseId}`), kind === 'guest' ? { name: item.name } : read(`people/${pid}`), item.insurance ? { filled: true } : read(`insuranceStatus/${pid}`),
  ]);
  if (!notice) throw refuse('找不到這次召集，請重新打開召集頁。');
  if (!person?.name) throw refuse('名冊上找不到這個人');
  // 帶隊官在召集結束後仍可補加
  const errors = signupErrors(item, !self && notice.status === 'ended' ? { ...notice, status: 'open' } : notice, { valid: true, insured: status?.filled === true, prev: cur });
  if (first(errors)) throw refuse(first(errors));
  if (self && !(priv.phone && priv.emergency?.name && priv.emergency?.phone)) throw refuse('請先到「我的資料」填好電話與緊急聯絡人');

  const { group, dates } = item;
  const by = myMail();
  const again = active(cur); // 還有效的報名，這次是改日期或組別
  if (again && cur.status === 'approved') {
    if (group !== cur.group) throw refuse(`你已核准在${GROUPS[cur.group]}組，要換組請聯絡帶隊官`);
    if (cur.approvedDates.some((d) => !dates.includes(d))) throw refuse('已核准的日期不能自己拿掉。請取消整個報名，或聯絡帶隊官。');
  }
  const sign = !again || needsNewSignature(cur, dates);
  const seq = (cur?.signSeq || 0) + (sign ? 1 : 0);
  const signed = sign ? { signSeq: seq, signedDates: dates } : {};
  const id = `${caseId}_${pid}_${seq}`;
  const writes = [
    again
      ? { path, set: { group, dates, submitId: item.submitId, by, ...signed }, serverTime: ['updatedAt'] }
      : {
          path, serverTime: ['at', 'updatedAt'], create: !cur,
          set: { personId: pid, name: person.name, group, dates, approvedDates: [], ...signed, status: 'pending', submitId: item.submitId, kind, by, ...(cur ? {} : { actual: {} }), ...(!self && item.reason ? { reason: item.reason } : {}) },
          remove: cur ? ['cancelReason', ...(self || !item.reason ? ['reason'] : [])] : [],
        },
  ];
  if (sign) {
    writes.push(
      { path: `signatures/${id}`, create: true, serverTime: ['at'], set: { caseId, personId: pid, dates, consentVersion: item.consentVersion, consentText: item.consentText, onBehalf: !self, by } },
      { path: `signatureImages/${id}`, create: true, set: { caseId, image: item.signature } },
    );
    if (self) writes.push({ path: `pushJobs/signup~${caseId}~${pid}~${seq}`, create: true, serverTime: ['at'], set: { type: 'signup', caseId, personId: pid, status: 'pending', by } });
  }
  if (!again && self) {
    // 要和人員檔完全相同，沒有的欄位不寫。重新報名時拿掉以前抄過、現在沒有的
    const copied = ['phone', 'emergency', 'expiry', 'validFrom'];
    writes.push({ path: `cases/${caseId}/contacts/${pid}`, set: Object.fromEntries(copied.filter((k) => priv[k] !== undefined).map((k) => [k, priv[k]])), remove: copied.filter((k) => priv[k] === undefined) });
  }
  if (kind === 'guest') writes.push({ path: `cases/${caseId}/contacts/${pid}`, set: { phone: item.contact.phone, emergency: item.contact.emergency } });
  if (item.insurance) writes.push(...insuranceWrites(pid, item.insurance, { extra: { caseId } }));
  return writes;
}
const active = (s) => ['pending', 'approved'].includes(s?.status);

// 送一次。回傳 'sent'；連不上或結果不明丟出 SensitiveError；再試也沒用的丟出 refused
async function deliver(item) {
  const { uid, caseId, personId } = item;
  try {
    const writes = await buildSignup(item);
    if (writes) await commitSensitive(writes, { uid });
  } catch (e) {
    if (e.kind === 'unknown' || e.kind === 'exists') {
      // 讀回來確認。確認不了就維持「不確定」，之後補送時會再比對一次
      const cur = await readSensitive(`cases/${caseId}/signups/${personId}`, { uid }).catch(() => null);
      if (cur?.submitId === item.submitId) return 'sent';
    }
    if (e.kind === 'denied' && me() === uid) throw refuse(REFUSED);
    throw e;
  }
  return 'sent';
}

// 送出待送的一筆並更新手機上的紀錄
async function settle(item) {
  const key = boxKey(item);
  try {
    await deliver(item);
    await kv.del(key);
    log.info('報名', '報名已送達');
    if (item.kind === 'self') pokeBackend();
    return 'sent';
  } catch (e) {
    const tries = (item.tries || 0) + (e.kind === 'server' || e.kind === 'exists' ? 1 : 0);
    if (e.code !== 'refused' && tries < MAX_TRIES) {
      await kv.set(key, { ...item, queued: true, tries });
      return e;
    }
    const error = e.code === 'refused' ? e.message : REFUSED;
    await kv.set(key, { uid: item.uid, caseId: item.caseId, personId: item.personId, name: item.name, kind: item.kind, group: item.group, dates: item.dates, at: item.at, error });
    log.warn('報名', '報名沒有送出', e.code === 'refused' ? '不符合條件' : e.message);
    return refuse(error);
  }
}

// 帶身分證字號的不排隊，只在這次開 App 期間記得送過什麼，再按一次時才認得出上次其實有送到
const unsure = new Map();

// 送出報名。回傳 'sent' 已送達、'queued' 還在手機上（連線後自動送）；不符合條件就丟錯，手機上不留。
//   signature  簽名圖（data URL）；只減少日期時不用
//   kind       'self' 本人；'added' 帶隊官加入隊員；'guest' 非搜救員（personId 用 guest- 開頭，另外帶 name、contact、insurance）
//   prev       畫面上看到的這個人目前的報名（沒有就是 null）。有傳的話，排隊期間被別人改過就不會蓋掉
//   insurance  當場代填的保險資料 { idNo, birthday, beneficiary, beneficiaryId }。有帶就一定要連線，不會存在手機
export function submitSignup({ caseId, personId, group, dates, signature = null, kind = 'self', reason = '', name = '', contact = null, insurance = null, prev }) {
  return oneAtATime(async () => {
    const uid = me();
    if (!uid) throw fail('請先登入');
    if (signature && (!IMAGE.test(signature) || signature.length > IMAGE_MAX)) throw fail('簽名沒有存好，請清除後重簽');
    const list = [...new Set(dates || [])].sort();
    if (!list.length) throw fail('請選可以出勤的日期');
    if (!Object.hasOwn(GROUPS, group ?? '')) throw fail('請選組別');
    if (!signature && (prev === null || (prev && needsNewSignature(prev, list)))) throw fail('請簽名');
    if (insurance && first(insuranceErrors(insurance, todayTW()))) throw fail(first(insuranceErrors(insurance, todayTW())));
    if (kind === 'guest' && !insurance) throw fail('請先填保險資料');

    const old = await kv.get(boxKey({ caseId, personId }));
    const before = old?.uid === uid ? old : null;
    const item = {
      uid, caseId, personId, group, dates: list, signature, kind, reason, name, submitId: crypto.randomUUID(), at: new Date().toISOString(),
      consentVersion: CONSENT.version, consentText: CONSENT.insure, replaced: before?.submitId ? [...before.replaced, before.submitId] : [],
      ...(prev === undefined ? {} : { base: prev && { submitId: prev.submitId, status: prev.status } }),
    };

    if (insurance) {
      const key = boxKey(item);
      if (!navigator.onLine) throw fail('這次要送出身分證字號，不能先存在手機。請連上網路後再送。', 'offline');
      item.submitId = unsure.get(key) || item.submitId;
      try {
        const done = await deliver({ ...item, contact, insurance });
        unsure.delete(key);
        log.info('報名', '報名已送達');
        return done;
      } catch (e) {
        if (e.code === 'refused') throw fail(e.message);
        if (e.kind === 'offline') throw fail('這次要送出身分證字號，不能先存在手機。請連上網路後再送。', 'offline');
        if (e.kind !== 'unknown') throw fail(REFUSED);
        unsure.set(key, item.submitId);
        throw fail('訊號不好，不確定有沒有送到。請到訊號好的地方再按一次送出，不會重複。', 'unknown');
      }
    }

    // 只有減少日期、又還不知道雲端現在的狀態時，簽名缺不缺要連線才知道
    if (!signature && prev === undefined && !navigator.onLine) throw fail('請簽名');
    await putBox(item); // 先存起來：送到一半 App 被關掉也不會不見
    const result = navigator.onLine ? await settle(item) : (await kv.set(boxKey(item), { ...item, queued: true }), 'queued');
    if (result === 'sent') return changedBox(), 'sent';
    if (result.code === 'refused') {
      await kv.del(boxKey(item));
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
    for (const item of mineOnly(all)) {
      if (item.error) continue;
      const result = await settle(item);
      if (result === 'sent' || result.code === 'refused') changed = true;
      else if (result.kind === 'offline') break;
    }
    if (changed) changedBox();
  });
}

// 刪掉一個帳號待送的全部
async function clearBox(uid) {
  const items = mineOnly(await boxItems(), uid);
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
