// Gmail 綁定：把登入的帳號連到名冊上的人。規則見 firestore.rules，比對見 js/lib/bindMatch.js，後端見 gas/後端.js。
//   bindRequests/{email}  申請內容與結果，本人讀得到，所以不能寫原因；手機與生日處理完就刪
//   members.personId ＋ peoplePrivate.email  綁定的結果，兩邊一定要一起寫，後端靠人員檔的 Gmail 知道已經有人綁了
import { fs, state, email, onChange, recheckAccess } from './cloud.js';
import { col, ref, iso, fail, fresh, send, sendOps, audit } from './people.js';
import { pokeBackend } from './backend.js';
import { HELD, OWNER_EMAIL } from './config.js';
import { validUntilOf, todayTW } from './lib/roster.js';
import { formErrors, bindRows, approveBlocked, needsHelp } from './lib/bindView.js';
import * as log from './log.js';
import {
  onSnapshot, query, where, getDocFromServer, getDocsFromServer, setDoc, updateDoc, deleteField, serverTimestamp,
} from '../vendor/firebase/firebase.js';

const lower = (s) => String(s ?? '').trim().toLowerCase();
const dataOf = (snap) => (snap.exists() ? snap.data() : null);

// ---------- 申請人 ----------
// 監看自己的申請。有畫面在看，或帳號不在名單內（等綁定成功）時才連線
const watchers = new Set();
let sub = null; // { who, store, stop, request, error }；request：undefined 還沒讀到、null 沒有申請
let restarted = false; // 這次綁定成功已經重新連線過

const view = () => ({ request: sub?.request, error: sub?.error || null });
const tell = () => watchers.forEach((cb) => cb(view()));

function refresh() {
  const who = email();
  const want = who && !HELD && (watchers.size || state.status === 'denied');
  // 清掉離線快取後 fs 會換新的，舊的監聽已經停了
  if (sub && (!want || sub.who !== who || sub.store !== fs)) {
    sub.stop();
    sub = null;
  }
  if (want && !sub) {
    const mine = (sub = { who, store: fs, stop: () => {}, request: undefined, error: null });
    mine.stop = onSnapshot(
      ref('bindRequests', who),
      { includeMetadataChanges: true }, // 離線時會先說「沒有」，要等伺服器確認才算
      (snap) => {
        if (sub !== mine) return;
        if (!snap.exists() && snap.metadata.fromCache) return;
        mine.request = dataOf(snap);
        mine.error = null;
        tell();
        startSync();
      },
      (e) => {
        if (sub !== mine) return;
        mine.error = e;
        log.warn('綁定', '讀不到綁定申請', e.code || e.message);
        tell();
      }
    );
  }
  startSync();
}

// 名單外的帳號綁定成功：重新確認權限並開始同步。只試一次：之後又被移出名單的，不能一直重連
function startSync() {
  if (sub?.request && sub.request.status !== 'linked') restarted = false;
  if (state.status !== 'denied' || sub?.request?.status !== 'linked' || restarted) return;
  restarted = true;
  log.info('綁定', '綁定完成，開始同步');
  recheckAccess();
}
onChange(refresh);
window.addEventListener('cloud-data', refresh); // 手機資料清完時會通知

// cb({ request, error })：request 是 undefined 代表還沒讀到，null 是沒有申請過。回傳停止監看的函式
export function watchBind(cb) {
  watchers.add(cb);
  refresh();
  cb(view());
  return () => {
    watchers.delete(cb);
    refresh();
  };
}

const CANT_SEND = {
  pending: '已經送出過了，正在核對中，不能重複送出。',
  linked: '這個帳號已經綁定了。',
  manual: '已經轉給管理員處理，不能再送一次。',
  rejected: '這個帳號不能再申請，請聯絡管理員。',
};
export async function submitBind(input) {
  const { errors, value } = formErrors(input, todayTW());
  const [wrong] = Object.values(errors);
  if (wrong) throw fail(wrong);
  const me = ref('bindRequests', email());
  const cur = dataOf(await fresh(() => getDocFromServer(me)));
  if (cur && cur.status !== 'mismatch') throw fail(CANT_SEND[cur.status] || CANT_SEND.rejected);
  const body = { ...value, status: 'pending', at: serverTimestamp() };
  // 重送只能改這幾欄：整份覆寫會洗掉錯誤次數，規則不允許
  await send(() => (cur ? updateDoc(me, body) : setDoc(me, body)), '送出綁定申請');
  pokeBackend();
}

// ---------- 管理員 ----------
// 名單、名冊與所有申請，分好組。附上後端留下的原因（reason）和可能的人（near）
export async function loadBinds() {
  const [reqs, members, people, privs, access, backend] = await fresh(() =>
    Promise.all([...['bindRequests', 'members', 'people', 'peoplePrivate'].map((c) => getDocsFromServer(col(c))), getDocFromServer(ref('settings', 'access')), getDocFromServer(ref('settings', 'backend'))])
  );
  const rows = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  const requests = rows(reqs).map((r) => ({ ...r, email: r.id, at: iso(r.at) }));
  const open = requests.filter((r) => ['manual', 'mismatch'].includes(r.status));
  await fresh(() =>
    Promise.all(open.map(async (r) => {
      const logs = rows(await getDocsFromServer(query(col('audit'), where('target', '==', r.email)))).filter((x) => x.action === 'bind.auto');
      const last = logs.sort((a, b) => String(iso(b.at)).localeCompare(String(iso(a.at))))[0];
      Object.assign(r, { reason: last?.detail?.reason, near: last?.detail?.near || [] });
    }))
  );
  const data = { requests, members: rows(members).map((m) => ({ ...m, email: m.id })), people: rows(people), privs: rows(privs) };
  const b = dataOf(backend);
  return {
    ...bindRows({ ...data, reasons: Object.fromEntries(requests.map((r) => [r.email, r.reason])) }),
    members: data.members,
    people: data.people,
    privs: data.privs,
    restricted: dataOf(access)?.cases === 'restricted',
    backend: b && { lastRunAt: iso(b.lastRunAt), failed: b.failed || 0 },
  };
}
export { needsHelp };

// 名冊上的生日。只有保險承辦人讀得到，讀不到回傳 undefined，沒有資料回傳 null
export async function birthdayOf(pid) {
  try {
    return dataOf(await getDocFromServer(ref('insurance', pid)))?.birthday ?? null;
  } catch {
    return undefined;
  }
}

const doneWith = { phone: deleteField(), birthday: deleteField() }; // 處理完就刪掉個資

// 核准：把申請的帳號綁到這個人。名單、人員檔、申請、操作紀錄同一批寫入。
// openOk：案件還沒改成「只有參與的人看得到」時，新帳號會看到全部案件，管理員確認過才帶 true
export async function approveBind(mail, personId, { openOk = false } = {}) {
  const who = lower(mail);
  if (!personId) throw fail('請先選名冊上的人');
  const [req, member, person, priv, access, holders, bound] = await fresh(() =>
    Promise.all([
      getDocFromServer(ref('bindRequests', who)),
      getDocFromServer(ref('members', who)),
      getDocFromServer(ref('people', personId)),
      getDocFromServer(ref('peoplePrivate', personId)),
      getDocFromServer(ref('settings', 'access')),
      getDocsFromServer(query(col('members'), where('personId', '==', personId))),
      getDocsFromServer(query(col('peoplePrivate'), where('email', '==', who))),
    ])
  );
  if (!req.exists()) throw fail('找不到這筆申請，請重新整理。');
  if (!person.exists() || !priv.exists()) throw fail('名冊上找不到這個人，或缺少效期資料。');
  const m = dataOf(member);
  const blocked = approveBlocked({
    email: who, owner: who === OWNER_EMAIL, role: m?.role, accountPid: m?.personId, personId,
    holders: [priv.data().email, ...holders.docs.map((d) => d.id)], boundPids: bound.docs.map((d) => d.id),
  });
  if (blocked) throw fail(blocked);
  if (!m && !openOk && dataOf(access)?.cases !== 'restricted') throw fail('現在加進名單的人會看到全部案件。請先勾選確認，再按核准。', 'open');

  const { expiry } = priv.data();
  const link = { personId, validUntil: expiry ? validUntilOf(expiry) : deleteField() };
  await sendOps([
    m
      ? (b) => b.update(ref('members', who), { ...link, ...(m.via === 'batch' ? { via: deleteField() } : {}) }) // 批次加入的標記還在的話，規則不讓改
      : (b) => b.set(ref('members', who), { role: 'member', name: person.data().name, via: 'bind', addedBy: email(), addedAt: new Date().toISOString(), personId, ...(expiry ? { validUntil: link.validUntil } : {}) }),
    (b) => b.update(ref('peoplePrivate', personId), { email: who, bindFails: deleteField() }),
    (b) => b.update(ref('bindRequests', who), { status: 'linked', personId, ...doneWith }),
    audit('bind.approve', who, { personId }),
  ], '核准綁定');
}

export async function rejectBind(mail) {
  const who = lower(mail);
  const req = dataOf(await fresh(() => getDocFromServer(ref('bindRequests', who))));
  if (!req) throw fail('找不到這筆申請，請重新整理。');
  if (req.status === 'linked') throw fail('這個帳號已經綁定了，請改用「解除」。');
  await sendOps([(b) => b.update(ref('bindRequests', who), { status: 'rejected', ...doneWith }), audit('bind.reject', who, {})], '拒絕綁定申請');
}

// 解除後只剩「因為綁定才加進名單」這個身分的隊員，會一起移出名單；管理員自己加的人留在名單
export const leavesList = (m) => m?.via === 'bind' && m.role === 'member';

// 解除綁定。申請改成沒通過，同一個帳號不能自己再申請；要重新綁定由管理員核准
export async function unlink(mail) {
  const who = lower(mail);
  if (who === OWNER_EMAIL) throw fail('第一位管理員的帳號不能在這裡解除。');
  const [member, req, bound] = await fresh(() =>
    Promise.all([getDocFromServer(ref('members', who)), getDocFromServer(ref('bindRequests', who)), getDocsFromServer(query(col('peoplePrivate'), where('email', '==', who)))])
  );
  const m = dataOf(member);
  const pids = bound.docs.map((d) => d.id);
  const personId = m?.personId || pids[0];
  if (!personId) throw fail('這個帳號沒有綁定任何人，請重新整理。');
  const removed = leavesList(m);
  await sendOps([
    ...(removed ? [(b) => b.delete(ref('members', who))] : m ? [(b) => b.update(ref('members', who), { personId: deleteField(), validUntil: deleteField(), ...(m.via === 'batch' ? { via: deleteField() } : {}) })] : []),
    ...pids.map((pid) => (b) => b.update(ref('peoplePrivate', pid), { email: deleteField() })),
    ...(req.exists() ? [(b) => b.update(ref('bindRequests', who), { status: 'rejected', ...doneWith })] : []),
    audit('bind.unlink', who, { personId, removed }),
  ], '解除綁定');
}

// 移出成員名單之後留下記號：不然從沒綁定過的人，四項填對就會自動加回來。
// 學員不留：上完課移出後，正式入隊時會用同一個帳號申請
export async function blockRebind(mail, role) {
  if (role === 'trainee') return;
  await send(() => setDoc(ref('bindRequests', lower(mail)), { status: 'rejected', at: serverTimestamp(), ...doneWith }, { merge: true }), '停止移出的帳號自行申請');
}
