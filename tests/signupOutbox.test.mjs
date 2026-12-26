// 報名送出與離線待送：跑真正的 js/insurance.js，雲端與手機資料庫是記憶體版。人物與案件都是虛構的
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { remote, signInAs } from './fixtures/fakeFirebase.mjs';
import './fixtures/peopleFirebase.mjs';
import { rest, resetRest } from './fixtures/restFirestore.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';

const cloud = await import('../js/cloud.js');
const { todayTW } = await import('../js/lib/roster.js');
const { CONSENT } = await import('../js/lib/insurance.js');
const ins = await import('../js/insurance.js');
cloud.start({ current: null, reload: async () => {} });

const ME = 'ming@example.com';
const OTHER = 'hua@example.com';
const LEAD = 'lead@example.com';
const day = (n) => todayTW(Date.now() + n * 86400000);
const D = [day(1), day(2), day(3)];
const IMG = 'data:image/png;base64,SIGNATURE';
const contact = { phone: '0900000000', emergency: { name: '虛構親友', phone: '0900000001', relation: '' } };
const FORM = { trip: 'c1', personId: 'p1', group: 'field', dates: [D[1], D[0]], signature: IMG, kind: 'self' };
const SIGNUP = 'cases/c1/signups/p1';

const signIn = async (mail) => {
  cloud.auth.currentUser = mail ? { uid: `uid-${mail}`, email: mail, getIdToken: async () => 'T' } : null;
  await signInAs(mail);
  await settle();
};
const offline = () => { navigator.onLine = false; };
const online = () => { navigator.onLine = true; };
// 手機資料庫裡（報名待送、使用記錄…）全部的內容
const onPhone = async () => JSON.stringify([await db.all('kv'), await db.keys('kv'), await db.all('logs')]);

beforeEach(async () => {
  online();
  resetRest();
  await signIn(null);
  remote.reset();
  resetDb();
  remote.set(`members/${ME}`, { role: 'member', personId: 'p1' });
  remote.set(`members/${OTHER}`, { role: 'member', personId: 'p2' });
  remote.set(`members/${LEAD}`, { role: 'staff', personId: 'p9' });
  for (const [pid, name] of [['p1', '王小明'], ['p2', '林小華'], ['p9', '陳阿山']]) {
    remote.set(`people/${pid}`, { name });
    remote.set(`peoplePrivate/${pid}`, { ...contact, email: '', start: '2025-01-01', expiry: day(300), validFrom: '2025-01-01' });
    remote.set(`insuranceStatus/${pid}`, { filled: true });
  }
  remote.set('notices/c1', { title: '示範山', startDate: D[0], endDate: D[2], status: 'open', groups: { field: { need: 2 }, support: { need: 1 }, drone: { need: 0 } }, approved: {}, audience: ['all'] });
  await signIn(ME);
});

test('連線時直接送達：五份同一批，手機上不留簽名', async () => {
  assert.equal(await ins.submitSignup(FORM), 'sent');
  assert.equal(rest.commits.length, 1);
  const { at, updatedAt, submitId, ...rest1 } = remote.get(SIGNUP);
  assert.ok(at && updatedAt && submitId);
  assert.deepEqual(rest1, { personId: 'p1', name: '王小明', group: 'field', dates: [D[0], D[1]], approvedDates: [], signedDates: [D[0], D[1]], status: 'pending', signSeq: 1, kind: 'self', by: ME });
  assert.deepEqual({ ...remote.get('signatures/c1_p1_1'), at: 0 }, { caseId: 'c1', personId: 'p1', dates: [D[0], D[1]], consentVersion: CONSENT.version, consentText: CONSENT.insure, onBehalf: false, by: ME, at: 0 });
  assert.deepEqual(remote.get('signatureImages/c1_p1_1'), { caseId: 'c1', image: IMG });
  assert.deepEqual(remote.get('cases/c1/contacts/p1'), { ...contact, expiry: day(300), validFrom: '2025-01-01' });
  assert.equal(remote.get('pushJobs/signup~c1~p1~1').type, 'signup');
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
});

test('離線送出先排隊；連線後送達，簽名馬上刪掉', async () => {
  offline();
  assert.equal(await ins.submitSignup(FORM), 'queued');
  const [p] = await ins.pendingSignups();
  assert.equal(p.trip, 'c1');
  assert.ok(p.at);
  assert.equal(p.error, undefined);
  assert.doesNotMatch(JSON.stringify(p), /SIGNATURE/); // 畫面用的清單不帶簽名
  await ins.flushSignups();
  assert.equal(rest.commits.length, 0);
  online();
  await ins.flushSignups();
  assert.equal(remote.get(SIGNUP).status, 'pending');
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
});

test('連不上網路（但手機以為有網路）也排隊', async () => {
  rest.mode = 'offline';
  assert.equal(await ins.submitSignup(FORM), 'queued');
  rest.mode = null;
  await ins.flushSignups();
  assert.ok(remote.get(SIGNUP));
});

test('已經送到但沒收到回覆：先比對 submitId，不重送', async () => {
  rest.mode = 'lost';
  assert.equal(await ins.submitSignup(FORM), 'sent');
  assert.equal(rest.commits.length, 1);
  assert.deepEqual(await ins.pendingSignups(), []);
});

test('已經送到、回覆和確認都失敗：下次確認到同一個 submitId 就算完成', async () => {
  rest.mode = 'lost';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => { // 送出之後就斷線，連確認都讀不到
    if (!o.body && rest.commits.length) throw new TypeError('Failed to fetch');
    return realFetch(url, o);
  };
  assert.equal(await ins.submitSignup(FORM), 'queued');
  globalThis.fetch = realFetch;
  rest.mode = null;
  await ins.flushSignups();
  assert.equal(rest.commits.length, 1);
  assert.deepEqual(await ins.pendingSignups(), []);
});

test('沒寫進去也沒收到回覆：留著，下次用同一個 submitId 送', async () => {
  rest.mode = 'dropped';
  assert.equal(await ins.submitSignup(FORM), 'queued');
  rest.mode = null;
  await ins.flushSignups();
  assert.equal(rest.commits.length, 2);
  assert.ok(remote.get(SIGNUP));
});

test('換了別的帳號：不送出、不顯示別人的簽名，本人回來才送', async () => {
  offline();
  await ins.submitSignup(FORM);
  await cloud.signOut({ wipe: false }); // 選錯帳號時會這樣登出，手機資料都留著
  online();
  await signIn(OTHER);
  await ins.flushSignups();
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.equal(rest.commits.length, 0);
  await signIn(ME);
  await ins.flushSignups();
  assert.equal(remote.get(SIGNUP).by, ME);
});

test('確認登出就刪掉自己待送的；別人的留著', async () => {
  offline();
  await ins.submitSignup(FORM);
  await cloud.signOut({ wipe: false });
  await signIn(OTHER);
  await ins.submitSignup({ ...FORM, personId: 'p2' });
  assert.equal((await ins.pendingSignups()).length, 1);
  await cloud.signOut();
  await signIn(OTHER);
  assert.deepEqual(await ins.pendingSignups(), []);
  await signIn(ME);
  assert.equal((await ins.pendingSignups()).length, 1);
});

test('送達前召集取消或資格過期：保留原因、刪掉簽名，不再送', async () => {
  for (const [change, why] of [
    [() => remote.set('notices/c1', { ...remote.get('notices/c1'), status: 'cancelled' }), /不能報名/],
    [() => remote.set('peoplePrivate/p1', { ...remote.get('peoplePrivate/p1'), expiry: day(-1) }), /效期/],
    [() => remote.set('insuranceStatus/p1', { filled: false }), /保險/],
    [() => { rest.deny = (p) => p === SIGNUP && rest.reads.includes('people/p1'); }, /沒有接受/],
  ]) {
    const saved = ['notices/c1', 'peoplePrivate/p1', 'insuranceStatus/p1'].map((p) => [p, remote.get(p)]);
    resetRest();
    offline();
    await ins.submitSignup(FORM);
    online();
    change();
    await ins.flushSignups();
    const [p] = await ins.pendingSignups();
    assert.match(p.error, why);
    assert.doesNotMatch(await onPhone(), /SIGNATURE/);
    assert.equal(remote.get(SIGNUP), undefined);
    const n = rest.commits.length;
    await ins.flushSignups();
    assert.equal(rest.commits.length, n);
    await ins.dropSignup('c1', 'p1');
    assert.deepEqual(await ins.pendingSignups(), []);
    for (const [path, d] of saved) remote.set(path, d);
  }
});

test('連線時就不符合：直接說明原因，手機上不留', async () => {
  remote.set('notices/c1', { ...remote.get('notices/c1'), status: 'ended' });
  await assert.rejects(ins.submitSignup(FORM), /不能報名/);
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
});

test('第一次一定要有簽名；圖太大或不是圖片不收', async () => {
  await assert.rejects(ins.submitSignup({ ...FORM, signature: undefined }), /簽名/);
  await assert.rejects(ins.submitSignup({ ...FORM, signature: 'data:text/html;base64,AAAA' }), /簽名/);
  await assert.rejects(ins.submitSignup({ ...FORM, signature: `data:image/png;base64,${'A'.repeat(300 * 1024)}` }), /簽名/);
  offline();
  await assert.rejects(ins.submitSignup({ ...FORM, signature: undefined }), /簽名/); // 離線也先擋，不要等到連線才發現
  assert.deepEqual(await ins.pendingSignups(), []);
});

const existing = (x = {}) => {
  remote.set(SIGNUP, { personId: 'p1', name: '王小明', group: 'field', dates: [D[0]], approvedDates: [], signedDates: [D[0]], status: 'pending', signSeq: 1, submitId: 'old', kind: 'self', at: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', by: ME, ...x });
  return remote.get(SIGNUP);
};

test('增加日期要新簽名，次數加一；已核准的維持核准', async () => {
  existing({ status: 'approved', approvedDates: [D[0]] });
  await assert.rejects(ins.submitSignup({ ...FORM, signature: undefined }), /簽名/);
  assert.equal(await ins.submitSignup(FORM), 'sent');
  const s = remote.get(SIGNUP);
  assert.deepEqual([s.status, s.approvedDates, s.dates, s.signSeq, s.at], ['approved', [D[0]], [D[0], D[1]], 2, '2026-01-01T00:00:00.000Z']);
  assert.ok(remote.get('signatures/c1_p1_2'));
  assert.ok(remote.get('pushJobs/signup~c1~p1~2'));
});

test('只減少日期：不用簽名，簽名的次數和日期不變', async () => {
  existing({ dates: [D[0], D[1]], signedDates: [D[0], D[1]] });
  assert.equal(await ins.submitSignup({ ...FORM, dates: [D[1]], signature: undefined }), 'sent');
  const s = remote.get(SIGNUP);
  assert.deepEqual([s.dates, s.signedDates, s.signSeq], [[D[1]], [D[0], D[1]], 1]);
  assert.deepEqual(rest.commits[0].map((w) => w.update.name.split('/documents/')[1]), [SIGNUP]);
});

test('核准過的日期和組別自己不能拿掉', async () => {
  existing({ status: 'approved', approvedDates: [D[0]] });
  await assert.rejects(ins.submitSignup({ ...FORM, dates: [D[1]] }), /已核准的日期/);
  await assert.rejects(ins.submitSignup({ ...FORM, group: 'support' }), /已核准/);
});

test('取消後重新報名：回到等待審核', async () => {
  existing({ status: 'cancelled', cancelReason: '臨時有事', reason: '舊的原因' });
  assert.equal(await ins.submitSignup(FORM), 'sent');
  const s = remote.get(SIGNUP);
  assert.deepEqual([s.status, s.approvedDates, s.signSeq, s.cancelReason, s.reason], ['pending', [], 2, undefined, undefined]);
  assert.notEqual(s.at, '2026-01-01T00:00:00.000Z');
});

test('排隊期間報名在別處改過：不蓋掉，說明原因', async () => {
  const seen = existing();
  offline();
  await ins.submitSignup({ ...FORM, prev: seen });
  online();
  existing({ status: 'removed', cancelReason: '人數調整' });
  await ins.flushSignups();
  assert.match((await ins.pendingSignups())[0].error, /已經改過/);
  assert.equal(remote.get(SIGNUP).status, 'removed');
  // 沒有給 prev 時，用排隊的時間判斷
  await ins.dropSignup('c1', 'p1');
  remote.delete(SIGNUP);
  offline();
  await ins.submitSignup(FORM);
  online();
  existing({ submitId: 'other-phone', updatedAt: new Date(Date.now() + 60000).toISOString() });
  await ins.flushSignups();
  assert.match((await ins.pendingSignups())[0].error, /已經改過/);
});

test('排隊期間被核准不算改過，加的日期照樣送出', async () => {
  const seen = existing();
  offline();
  await ins.submitSignup({ ...FORM, prev: seen });
  online();
  existing({ status: 'approved', approvedDates: [D[0]], updatedAt: new Date(Date.now() + 60000).toISOString() });
  await ins.flushSignups();
  assert.deepEqual(remote.get(SIGNUP).dates, [D[0], D[1]]);
  assert.deepEqual(await ins.pendingSignups(), []);
});

test('排隊時再改一次：只送最後的內容；前一次其實送到了也不算被別人改過', async () => {
  const realFetch = globalThis.fetch;
  rest.mode = 'lost';
  globalThis.fetch = async (url, o) => {
    if (!o.body && rest.commits.length) throw new TypeError('Failed to fetch');
    return realFetch(url, o);
  };
  await ins.submitSignup({ ...FORM, prev: null });
  globalThis.fetch = realFetch;
  offline();
  await ins.submitSignup({ ...FORM, dates: D, prev: null });
  assert.equal((await ins.pendingSignups()).length, 1);
  online();
  rest.mode = null;
  await ins.flushSignups();
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.deepEqual(remote.get(SIGNUP).dates, D);
  assert.equal(remote.get(SIGNUP).signSeq, 2);
});

test('同時觸發兩次只送一次', async () => {
  offline();
  await ins.submitSignup(FORM);
  online();
  await Promise.all([ins.flushSignups(), ins.flushSignups()]);
  assert.equal(rest.commits.length, 1);
});

test('伺服器一直不接受：試五次後說明，不會永遠顯示尚未送達', async () => {
  rest.mode = 'server';
  assert.equal(await ins.submitSignup(FORM), 'queued');
  for (let i = 0; i < 4; i++) await ins.flushSignups();
  assert.match((await ins.pendingSignups())[0].error, /沒有接受/);
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
});

const GUEST = { trip: 'c1', personId: 'guest-1', name: '虛構志工', group: 'support', dates: [D[0]], signature: IMG, kind: 'guest', reason: '協助後勤', contact, insurance: { idNo: 'a100000001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryId: 'B200000004' } };

test('帶隊官加入隊員：代簽、寫原因；聯絡資料不由帶隊官抄', async () => {
  await signIn(LEAD);
  assert.equal(await ins.submitSignup({ ...FORM, kind: 'added', reason: '效期已過' }), 'sent');
  const s = remote.get(SIGNUP);
  assert.deepEqual([s.kind, s.reason, s.name, s.by], ['added', '效期已過', '王小明', LEAD]);
  assert.equal(remote.get('signatures/c1_p1_1').onBehalf, true);
  assert.equal(remote.get('pushJobs/signup~c1~p1~1'), undefined);
  await assert.rejects(ins.submitSignup({ ...FORM, kind: 'added', reason: 'x' }), /已經在名單上/);
});

test('加入非搜救員：聯絡資料與三份保險資料同一批', async () => {
  await signIn(LEAD);
  assert.equal(await ins.submitSignup(GUEST), 'sent');
  assert.equal(rest.commits.length, 1);
  assert.deepEqual(remote.get('cases/c1/contacts/guest-1'), contact);
  assert.equal(remote.get('insurance/guest-1').idNo, 'A100000001');
  assert.equal(remote.get('insurance/guest-1').caseId, 'c1');
  assert.deepEqual({ ...remote.get('insuranceMine/guest-1'), consentAt: 0 }, { last4: '0001', birthday: '1990-01-01', beneficiary: '虛構受益人', beneficiaryLast4: '0004', consentAt: 0, consentVersion: CONSENT.version });
  assert.equal(remote.get('insuranceStatus/guest-1').filled, true);
});

test('帶身分證字號的不能排隊：離線直接說明，手機上什麼都不留', async () => {
  await signIn(LEAD);
  offline();
  await assert.rejects(ins.submitSignup(GUEST), /連上網路/);
  online();
  rest.mode = 'dropped';
  await assert.rejects(ins.submitSignup(GUEST), /不確定/);
  assert.deepEqual(await ins.pendingSignups(), []);
  assert.doesNotMatch(await onPhone(), /A100000001|a100000001|B200000004|SIGNATURE|1990-01-01|虛構受益人/);
  // 其實有送到的，再按一次就會認出來
  rest.mode = 'lost';
  const realFetch = globalThis.fetch;
  const n = rest.commits.length;
  globalThis.fetch = async (url, o) => {
    if (!o.body && rest.commits.length > n) throw new TypeError('Failed to fetch');
    return realFetch(url, o);
  };
  await assert.rejects(ins.submitSignup(GUEST), /不確定/);
  globalThis.fetch = realFetch;
  rest.mode = null;
  assert.equal(await ins.submitSignup(GUEST), 'sent');
  assert.equal(rest.commits.length, n + 1);
});

test('被移出成員名單：待送的簽名一起清掉', async () => {
  offline();
  await ins.submitSignup(FORM);
  online();
  remote.delete(`members/${ME}`);
  await settle();
  await settle();
  assert.equal(cloud.state.status, 'denied');
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
});

test('待送有變動會通知畫面；使用記錄沒有簽名、姓名、案件', async () => {
  let n = 0;
  const count = () => n++;
  globalThis.addEventListener('signup-outbox', count);
  offline();
  await ins.submitSignup(FORM);
  assert.equal(n, 1);
  online();
  await ins.flushSignups();
  assert.equal(n, 2);
  globalThis.removeEventListener('signup-outbox', count);
  await settle();
  assert.doesNotMatch(JSON.stringify((await db.all('logs')).filter((l) => l.cat === '報名')), /SIGNATURE|王小明|c1|p1/);
  assert.ok((await db.all('logs')).some((l) => l.cat === '報名'));
});

// ---------- 審查後補的 ----------
// 讓下一次送出停在半路，回傳放行的函式
const holdNext = () => {
  const realFetch = globalThis.fetch;
  let go;
  const gate = new Promise((r) => { go = r; });
  globalThis.fetch = async (url, o) => { await gate; return realFetch(url, o); };
  return () => { globalThis.fetch = realFetch; go(); };
};

test('補送到一半登出：已經刪掉的不會寫回手機，下次登入也不會送', async () => {
  offline();
  await ins.submitSignup(FORM);
  await ins.submitSignup({ ...FORM, trip: 'c2' });
  online();
  const go = holdNext();
  const run = ins.flushSignups();
  await settle();
  const out = cloud.signOut();
  await settle();
  cloud.auth.currentUser = null;
  go();
  await Promise.all([run, out]);
  assert.doesNotMatch(await onPhone(), /SIGNATURE/);
  await signIn(ME);
  await ins.flushSignups();
  assert.equal(remote.get(SIGNUP), undefined);
});

test('雲端忙線或額度用完：不算次數，簽名留著繼續試', async () => {
  rest.mode = 'busy';
  assert.equal(await ins.submitSignup(FORM), 'queued');
  for (let i = 0; i < 8; i++) await ins.flushSignups();
  assert.equal((await ins.pendingSignups())[0].error, undefined);
  rest.mode = null;
  await ins.flushSignups();
  assert.ok(remote.get(SIGNUP));
});

test('排隊期間帶隊官改了日期：不蓋掉', async () => {
  const seen = existing({ dates: [D[0], D[1]], signedDates: [D[0], D[1]] });
  offline();
  await ins.submitSignup({ ...FORM, dates: D, prev: seen });
  online();
  existing({ dates: [D[0]], signedDates: [D[0], D[1]] });
  await ins.flushSignups();
  assert.match((await ins.pendingSignups())[0].error, /已經改過/);
  assert.deepEqual(remote.get(SIGNUP).dates, [D[0]]);
});

test('送到一半 App 被關掉：重開後補送一樣會檢查有沒有被改過', async () => {
  const go = holdNext();
  const run = ins.submitSignup(FORM);
  await settle();
  const left = (await db.all('kv')).find((x) => x?.signature);
  assert.equal(left.queued, true);
  go();
  await run;
});

test('新的報名被拒絕：原本還沒送出的那筆留著', async () => {
  offline();
  await ins.submitSignup({ ...FORM, prev: null });
  online();
  await assert.rejects(ins.submitSignup({ ...FORM, group: 'drone', prev: null }), /空拍/);
  assert.deepEqual((await ins.pendingSignups()).map((x) => x.group), ['field']);
});

test('代填不確定有沒有送到，改了內容再按：說清楚修改沒有存', async () => {
  await signIn(LEAD);
  const realFetch = globalThis.fetch;
  rest.mode = 'lost';
  globalThis.fetch = async (url, o) => {
    if (!o.body && rest.commits.length) throw new TypeError('Failed to fetch');
    return realFetch(url, o);
  };
  await assert.rejects(ins.submitSignup(GUEST), /不確定/);
  globalThis.fetch = realFetch;
  rest.mode = null;
  await assert.rejects(ins.submitSignup({ ...GUEST, dates: [D[1]] }), /上次其實已經送到/);
  assert.deepEqual(remote.get('cases/c1/signups/guest-1').dates, [D[0]]);
});

test('補上保險資料後送達：之前沒有送出的紀錄一起清掉', async () => {
  await signIn(LEAD);
  remote.delete('insuranceStatus/p1');
  offline();
  await ins.submitSignup({ ...FORM, kind: 'added', reason: '協助' });
  online();
  await ins.flushSignups();
  assert.match((await ins.pendingSignups())[0].error, /保險/);
  await ins.submitSignup({ ...FORM, kind: 'added', reason: '協助', insurance: GUEST.insurance });
  assert.deepEqual(await ins.pendingSignups(), []);
});

test('幹部加入隊員時抄聯絡資料；被加入的人自己改日期也會補上', async () => {
  await signIn(LEAD); // 這個帳號是幹部
  await ins.submitSignup({ ...FORM, kind: 'added', reason: '' });
  assert.equal(remote.get('cases/c1/contacts/p1').phone, '0900000000');
  remote.delete('cases/c1/contacts/p1');
  await signIn(ME);
  await ins.submitSignup({ ...FORM, dates: [D[0]], signature: null });
  assert.equal(remote.get('cases/c1/contacts/p1').phone, '0900000000');
});

test('結案後加人：帶隊官送出前就說明要找幹部；幹部可以', async () => {
  remote.set('cases/c1', { ...remote.get('cases/c1'), closedAtMs: 1000 });
  const role = cloud.state.role;
  await signIn(LEAD);
  cloud.state.role = 'member';
  for (const x of [GUEST, { ...FORM, kind: 'added', reason: '協助' }]) await assert.rejects(ins.submitSignup(x), /已結案.*幹部/);
  assert.deepEqual(await ins.pendingSignups(), []);
  cloud.state.role = 'staff';
  assert.equal(await ins.submitSignup(GUEST), 'sent');
  cloud.state.role = role;
});

test('後勤：沒有保險資料也能報名，不留簽名；加日期會再通知；換到現場要簽名', async () => {
  remote.set('insuranceStatus/p1', { filled: false });
  const sup = { ...FORM, group: 'support', signature: null, dates: [D[0]] };
  assert.equal(await ins.submitSignup(sup), 'sent');
  const s = () => remote.get(SIGNUP);
  assert.deepEqual([s().group, s().signSeq, s().signedDates], ['support', 1, []]);
  assert.deepEqual(remote.ids('signatures'), []);
  assert.ok(remote.get('pushJobs/signup~c1~p1~1'));
  assert.equal(await ins.submitSignup({ ...sup, dates: [D[0], D[1]] }), 'sent');
  assert.deepEqual([s().signSeq, s().signedDates], [2, []]);
  assert.ok(remote.get('pushJobs/signup~c1~p1~2'));
  await assert.rejects(ins.submitSignup({ ...FORM, dates: [D[0], D[1]] }), /保險/);
  remote.set('insuranceStatus/p1', { filled: true });
  await assert.rejects(ins.submitSignup({ ...FORM, dates: [D[0], D[1]], signature: null, prev: s() }), /簽名/);
  assert.equal(await ins.submitSignup({ ...FORM, dates: [D[0], D[1]] }), 'sent');
  assert.deepEqual([s().group, s().signSeq, s().signedDates], ['field', 3, [D[0], D[1]]]);
  assert.ok(remote.get('signatures/c1_p1_3'));
  // 換回後勤、日期沒增加：簽過的留著，再換回來不用重簽
  assert.equal(await ins.submitSignup({ ...sup, dates: [D[0], D[1]] }), 'sent');
  assert.equal(await ins.submitSignup({ ...FORM, dates: [D[0]], signature: null }), 'sent');
  assert.deepEqual([s().group, s().signSeq, s().signedDates], ['field', 3, [D[0], D[1]]]);
});

test('後勤離線報名也會排隊；非搜救員做後勤不用保險，但聯絡資料不留在手機', async () => {
  offline();
  assert.equal(await ins.submitSignup({ ...FORM, group: 'support', signature: null, prev: null }), 'queued');
  online();
  await ins.flushSignups();
  assert.equal(remote.get(SIGNUP).group, 'support');
  await signIn(LEAD);
  const guest = { trip: 'c1', personId: 'guest-1', group: 'support', dates: [D[0]], kind: 'guest', name: '虛構志工', reason: '協助煮食', contact };
  offline();
  await assert.rejects(ins.submitSignup(guest), /聯絡資料/);
  assert.doesNotMatch(await onPhone(), /虛構親友/);
  online();
  assert.equal(await ins.submitSignup(guest), 'sent');
  assert.deepEqual(remote.get('cases/c1/contacts/guest-1'), contact);
  assert.equal(remote.get('insurance/guest-1'), undefined);
  await assert.rejects(ins.submitSignup({ ...guest, personId: 'guest-2', group: 'field', signature: IMG }), /保險/);
});

test('已核准的後勤申請換到現場：要保險資料和新簽名，核准前仍是後勤，會通知帶隊官；可以收回', async () => {
  const approved = { personId: 'p1', name: '王小明', group: 'support', dates: [D[0], D[1]], approvedDates: [D[0], D[1]], signedDates: [], status: 'approved', signSeq: 1, submitId: 's0', kind: 'self', at: '2030-01-01', updatedAt: '2030-01-01', by: ME };
  remote.set(SIGNUP, approved);
  const s = () => remote.get(SIGNUP);
  const go = (x = {}) => ins.submitSignup({ ...FORM, prev: s(), ...x });
  remote.set('insuranceStatus/p1', { filled: false });
  await assert.rejects(go(), /保險/);
  remote.set('insuranceStatus/p1', { filled: true });
  await assert.rejects(go({ signature: null }), /簽名/);
  assert.equal(await go(), 'sent');
  assert.deepEqual([s().status, s().group, s().wantGroup, s().approvedDates, s().signSeq, s().signedDates], ['approved', 'support', 'field', [D[0], D[1]], 2, [D[0], D[1]]]);
  assert.ok(remote.get('signatures/c1_p1_2'));
  assert.ok(remote.get('pushJobs/signup~c1~p1~2'));
  assert.equal(await go({ group: 'support', signature: null }), 'sent');
  assert.deepEqual([s().group, 'wantGroup' in s(), s().signSeq], ['support', false, 2]);
  await assert.rejects(go({ signature: null }), /簽名/); // 收回之後再申請，要重新簽
});

test('換組的申請排隊時帶隊官已經處理過，不會蓋掉', async () => {
  const approved = { personId: 'p1', name: '王小明', group: 'support', dates: [D[0], D[1]], approvedDates: [D[0], D[1]], signedDates: [D[0], D[1]], status: 'approved', signSeq: 2, submitId: 's0', kind: 'self', wantGroup: 'field', at: '2030-01-01', updatedAt: '2030-01-01', by: ME };
  const { wantGroup, ...declined } = approved;
  remote.set(SIGNUP, declined);
  await assert.rejects(ins.submitSignup({ ...FORM, group: 'drone', prev: approved }), /已經改過/);
});

test('取消後再報名：不留舊的換組申請', async () => {
  remote.set(SIGNUP, { personId: 'p1', name: '王小明', group: 'support', dates: [D[0]], approvedDates: [D[0]], signedDates: [D[0]], status: 'cancelled', cancelReason: '有事', signSeq: 2, submitId: 's0', kind: 'self', wantGroup: 'field', at: '2030-01-01', updatedAt: '2030-01-01', by: ME });
  assert.equal(await ins.submitSignup(FORM), 'sent');
  assert.deepEqual([remote.get(SIGNUP).status, 'wantGroup' in remote.get(SIGNUP)], ['pending', false]);
});
