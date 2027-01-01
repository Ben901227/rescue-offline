// 召集畫面的判斷與文字（js/lib/calloutView.js）。人物與案件都是虛構的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardNotices, daysText, leakErrors, newNotice, extraDates, reviewGroups, joinBlock, signupState, hasRequest, canSwap } from '../js/lib/calloutView.js';

const D = ['2030-01-05', '2030-01-06', '2030-01-07'];
const notice = { title: '示範山', status: 'open', drill: false, startDate: D[0], endDate: D[2], groups: { field: { need: 1, note: '' }, support: { need: 1, note: '準備餐點' }, drone: { need: 0, note: '' } }, approved: { field: 1, support: 0, drone: 0 } };
const s = (id, x = {}) => ({ id, personId: id, name: `虛構${id}`, group: 'field', dates: D, approvedDates: [], signedDates: D, status: 'pending', at: '2030-01-01T00:00:00Z', ...x });

test('日期寫成月/日加星期', () => assert.equal(daysText(D.slice(0, 2)), '1/5（六）、1/6（日）'));

test('召集資訊放了失蹤者姓名、電話、精確座標就指出是哪一欄', () => {
  const bad = (x, subject = '王大明') => Object.keys(leakErrors({ ...notice, area: '虛構山區', meetPlace: '虛構停車場', ...x }, subject));
  assert.deepEqual(bad({}), []);
  assert.deepEqual(bad({ title: '搜尋王 大明' }), ['title']);
  assert.deepEqual(bad({ area: '24.12345, 121.54321' }), ['area']);
  assert.deepEqual(bad({ area: '24°07\'24.4"N 121°32\'35.5"E' }), ['area']);
  assert.deepEqual(bad({ meetPlace: '到了打 0912-345-678' }), ['meetPlace']);
  assert.deepEqual(bad({ groups: { ...notice.groups, support: { need: 1, note: '王大明家屬接待' } } }), ['groups']);
  assert.deepEqual(bad({ meetPlace: '停車場 24.12345, 121.54321' }), ['meetPlace']);
  for (const meetPlace of ['03-8123456', '(03) 812-3456', '+886 912 345 678', '０９１２３４５６７８', '02-27208889']) assert.deepEqual(bad({ meetPlace }), ['meetPlace'], meetPlace);
  assert.deepEqual(bad({ area: 'TWD97 305123, 2654321' }), ['area']);
  assert.deepEqual(bad({ meetPlace: '台8線 105.5K 停車場，2030-01-01 0800 集合' }), []);
  // 欄位裡寫了好幾個人、年紀或綽號，也要比對得到
  for (const who of ['王大明、李小華', '王大明 (72歲)', '李小華 72歲/王大明', ['李小華', '王大明']]) assert.deepEqual(bad({ title: '搜尋王大明' }, who), ['title'], String(who));
  assert.deepEqual(bad({ title: '72歲長者走失' }, '王大明 (72歲)'), []);
  assert.deepEqual(bad({ title: '林口示範' }, '林'), []); // 只有一個字的姓名不比對
});

test('新召集先帶入案名與帶隊官；案名有失蹤者姓名就留空', () => {
  const c = { meta: { name: '示範山' }, subject: { name: '王大明' }, aclLeaders: ['p2', 'p1'], aclNames: { p1: '甲', p2: '乙' } };
  const n = newNotice(c, D[0]);
  assert.deepEqual([n.title, n.leaderNames, n.startDate, n.audience, n.drill, n.capDays], ['示範山', ['乙', '甲'], D[0], ['all'], false, null]);
  assert.equal(newNotice({ ...c, meta: { name: '王大明失聯' } }, D[0]).title, '');
});

test('核准後增加的日期另外列出', () => {
  assert.deepEqual(extraDates(s('p1', { status: 'approved', approvedDates: [D[0]] })), [D[1], D[2]]);
  assert.deepEqual(extraDates(s('p1')), []);
});

test('審核名單依組別分開，不需要的組別有人才列；等待的依報名時間', () => {
  const list = [
    s('p1', { at: '2030-01-02T00:00:00Z' }), s('p2'), s('p3', { status: 'approved', approvedDates: D }), s('p4', { status: 'approved', approvedDates: [D[0]] }),
    s('p5', { status: 'removed', cancelReason: '調整' }), s('p6', { group: 'support' }),
  ];
  const { groups, left } = reviewGroups(list, notice);
  assert.deepEqual(groups.map((g) => g.group), ['field', 'support']);
  assert.deepEqual(groups[0].waiting.map((x) => x.id), ['p2', 'p1']);
  assert.deepEqual(groups[0].approved.map((x) => x.id), ['p4', 'p3']); // 有新日期要審的在前
  assert.deepEqual(left.map((x) => x.id), ['p5']);
  assert.deepEqual(reviewGroups([s('p7', { group: 'drone' })], notice).groups.map((g) => g.group), ['field', 'support', 'drone']);
});

test('不能報名時說明原因與下一步', () => {
  const ok = { notice, closed: false, pid: 'p1', staff: false, priv: { expiry: D[2], phone: '0900000000', emergency: { name: '親友', phone: '0900000001' } }, insured: true, today: D[0] };
  const why = (x) => joinBlock({ ...ok, ...x });
  assert.equal(why({}), null);
  assert.match(why({ notice: { ...notice, status: 'cancelled' } }).text, /取消/);
  assert.match(why({ notice: { ...notice, status: 'ended' } }).text, /結束/);
  assert.match(why({ closed: true }).text, /結案/);
  assert.equal(why({ pid: null }).href, '#/bind');
  assert.match(why({ priv: { ...ok.priv, expiry: '2029-12-31' } }).text, /效期已過.*帶隊官/);
  assert.equal(why({ priv: { ...ok.priv, expiry: '2029-12-31' }, staff: true }), null);
  assert.equal(why({ priv: { ...ok.priv, phone: '' } }).href, '#/person');
  assert.equal(why({ insured: null }), null); // 離線時不知道，先讓他送，之後再檢查
  assert.match(why({ notice: { ...notice, drill: true, audience: ['p9'] } }).text, /演練/);
});

test('報名狀態：還在手機上的優先說明', () => {
  assert.deepEqual(signupState(null, notice, null), null);
  assert.equal(signupState(null, notice, { at: 'x' }).label, '尚未送達');
  assert.equal(signupState(s('p1'), notice, { at: 'x', error: '效期已過' }).label, '沒有送出');
  assert.equal(signupState(s('p1'), notice).label, '候補');
  assert.equal(signupState(s('p1', { group: 'support' }), notice).label, '等待審核');
  assert.equal(signupState(s('p1', { status: 'approved', approvedDates: [D[0]] }), notice).label, '已核准');
  assert.match(signupState(s('p1', { status: 'approved', approvedDates: [D[0]] }), notice).text, /1\/6.*等待/);
  assert.match(signupState(s('p1', { status: 'removed', cancelReason: '人數調整' }), notice).text, /人數調整/);
});

test('手機上沒有案件時，從定位或召集連結進來要留在那一頁；其他頁照舊回目錄', async () => {
  const { staysWithoutCase } = await import('../js/lib/calloutView.js');
  for (const h of ['#/gps', '#/callout?id=c1', '#/signups?id=c1', '#/notice?id=c1', '#/cases', '#/list', '#/settings', '#/admin']) assert.equal(staysWithoutCase(h), true, h);
  for (const h of ['', '#/', '#/map', '#/summary', '#/calloutx']) assert.equal(staysWithoutCase(h), false, h);
});

test('讀不到本人的資料時照實說，不能說成效期已過或沒填資料', () => {
  const at = { notice, closed: false, pid: 'p1', priv: false, insured: true, today: D[0] };
  for (const staff of [false, true]) assert.match(joinBlock({ ...at, staff }).text, /讀不到你的資料/);
});

test('召集取消後，報名狀態不能再說可以出勤或等審核', () => {
  const off = { ...notice, status: 'cancelled' };
  for (const x of [{}, { status: 'approved', approvedDates: D }]) {
    const st = signupState(s('p1', x), off);
    assert.equal(st.label, '召集已取消');
    assert.doesNotMatch(st.text, /可以出勤|審核/);
  }
  assert.equal(signupState(s('p1', { status: 'cancelled', cancelReason: '有事' }), off).label, '已取消');
});

test('效期過了看不到召集時，仍說得出自己的報名狀態，不會誤報候補', () => {
  assert.equal(signupState(s('p1'), null).label, '等待審核');
  assert.match(signupState(s('p1', { status: 'approved', approvedDates: D }), null).text, /可以出勤/);
});

test('案件目錄的召集：召集中的在前；結束報名的只留給有報名的人；已結案、過期的不列', () => {
  const n = (id, x = {}) => ({ id, status: 'open', endDate: D[2], ...x });
  const list = [n('end', { status: 'ended' }), n('mine', { status: 'ended' }), n('off', { status: 'cancelled' }), n('open'), n('closed'), n('old', { endDate: '2029-12-31' })];
  const mine = new Map([['mine', s('p1', { status: 'approved' })], ['end', s('p1', { status: 'cancelled' })], ['closed', s('p1', { status: 'approved' })]]);
  assert.deepEqual(boardNotices(list, { today: D[0], closed: new Set(['closed']), mine }).map((x) => x.id), ['open', 'mine', 'off']);
  assert.deepEqual(boardNotices(null, { today: D[0] }), []);
});

test('leakErrors：第幾梯和給大家的說明也不能寫失蹤者姓名、電話、座標', () => {
  for (const info of ['協尋王大明', '有問題打 0912-345-678', '23.12345, 121.12345']) assert.ok(leakErrors({ info }, '王大明').info, info);
  assert.ok(leakErrors({ batch: '王大明第二梯' }, '王大明').batch);
  assert.deepEqual(leakErrors({ batch: '第二梯', info: '請帶兩天溪谷裝備\n7:30 集合' }, '王大明'), {});
});

test('新召集先帶入給大家的說明，內容本身合格', () => {
  const { info, whole } = newNotice({ meta: { name: '示範山' } }, '2030-01-01');
  assert.equal(whole, true); // 預設要全程參加
  assert.match(info, /離線地圖/);
  assert.deepEqual(leakErrors({ info }), {});
  assert.ok(info.length <= 300);
});

test('沒有保險資料：有需要後勤就先讓他選組別，沒有才擋', () => {
  const at = { closed: false, pid: 'p1', staff: false, priv: { expiry: D[2], phone: '0900000000', emergency: { name: '親友', phone: '0900000001' } }, insured: false, today: D[0] };
  const need = (n) => ({ ...notice, groups: { ...notice.groups, support: { need: n, note: '' } } });
  assert.equal(joinBlock({ ...at, notice: need(1) }), null);
  assert.equal(joinBlock({ ...at, notice: need(0) }).href, '#/insurance');
});

test('再開一梯：帶入上一梯，日期接在後面、天數相同；過了就從今天', async () => {
  const { nextTrip, followNotice, teamTexts } = await import('../js/lib/calloutView.js');
  assert.equal(nextTrip('c1', [{ id: 'c1' }, { id: 'c1.3' }, { id: 'c1.2' }]), 'c1.4');
  const prev = { id: 'c1', title: '示範山', area: '虛構山區', meetPlace: '停車場', category: 'mission', capDays: 3, groups: {}, leaderNames: ['虛構'], audience: ['all'], drill: false, whole: true, startDate: '2030-01-30', endDate: '2030-02-01', meetAt: '2030-01-29T20:00', status: 'open', approved: { field: 2 }, rev: 5, batch: '第一梯' };
  const n = followNotice(prev, 'c1.2', '2030-01-20');
  assert.deepEqual([n.startDate, n.endDate, n.meetAt, n.batch, n.whole], ['2030-02-02', '2030-02-04', '2030-02-01T20:00', '第二梯', true]);
  assert.ok(!('approved' in n) && !('rev' in n) && !('status' in n) && !('id' in n));
  assert.equal(followNotice(prev, 'c1.2', '2030-03-01').startDate, '2030-03-01');
  assert.deepEqual(teamTexts({ c1: { group: 'field', dates: ['2030-01-30'] } }), ['現場・1/30（三）']);
  const two = { 'c1.2': { group: 'support', dates: ['2030-02-02'] }, c1: { group: 'field', dates: ['2030-01-30'] } };
  assert.deepEqual(teamTexts(two), ['第一梯：現場・1/30（三）', '第二梯：後勤・2/2（六）']);
  assert.deepEqual(teamTexts(two, 'c1.2'), ['第一梯：現場・1/30（三）']);
});

test('已核准的後勤申請換組：狀態仍是已核准的後勤，說明還在等；審核名單排在前面', () => {
  const swap = { group: 'support', status: 'approved', approvedDates: D, wantGroup: 'field' };
  const st = signupState(s('p1', swap), notice);
  assert.equal(st.label, '已核准');
  assert.match(st.text, /可以出勤.*想換到現場.*核准前仍是後勤/);
  assert.equal(hasRequest(s('p1', swap)), true);
  assert.equal(hasRequest(s('p1', { ...swap, wantGroup: undefined })), false);
  assert.equal(hasRequest(s('p1', { status: 'approved', approvedDates: [D[0]] })), true);
  const list = [s('p1', { group: 'support', status: 'approved', approvedDates: D, name: '一' }), s('p2', { ...swap, name: '二' })];
  assert.deepEqual(reviewGroups(list, notice).groups.find((g) => g.group === 'support').approved.map((x) => x.id), ['p2', 'p1']);
});

test('能不能申請換組：只有已核准的後勤，而且這次有需要現場或空拍', () => {
  const sup = s('p1', { group: 'support', status: 'approved', approvedDates: D });
  assert.equal(canSwap(sup, notice), true);
  assert.equal(canSwap(sup, { ...notice, groups: { support: { need: 1 } } }), false);
  assert.equal(canSwap(s('p1', { status: 'approved', approvedDates: D }), notice), false);
  assert.equal(canSwap(s('p1', { group: 'support' }), notice), false);
});

test('已核准的人，修改還在手機時要說原本的核准不受影響', () => {
  assert.match(signupState(s('p1', { status: 'approved', approvedDates: D }), notice, { at: 'x' }).text, /原本核准的不變/);
});

test('第幾梯自動帶入：新召集和空白的草稿帶入順序；填過的、已發送的不動', async () => {
  const { withBatch } = await import('../js/lib/calloutView.js');
  const c = { id: 'c1', meta: { name: '示範山' } };
  assert.equal(newNotice(c, D[0]).batch, '第一梯');
  assert.deepEqual(['c1', 'c1.2', 'c1.3'].map((id) => withBatch({ id, status: 'draft', batch: ' ' }).batch), ['第一梯', '第二梯', '第三梯']);
  assert.equal(withBatch({ id: 'c1', status: 'draft', batch: '先遣' }).batch, '先遣');
  for (const status of ['open', 'ended']) assert.equal(withBatch({ id: 'c1', status, batch: '' }).batch, ''); // 補了會被當成有修改
  // 案名已經寫了第一梯，就不再帶一次，通知才不會重複
  assert.equal(newNotice({ ...c, meta: { name: '示範山第一梯' } }, D[0]).batch, '');
});

test('申請換組後名額被改成 0：仍然可以改回後勤', () => {
  const n = { groups: { field: { need: 0 }, support: { need: 1 }, drone: { need: 0 } }, approved: {} };
  assert.equal(canSwap({ status: 'approved', group: 'support', wantGroup: 'field' }, n), true);
  assert.equal(canSwap({ status: 'approved', group: 'support' }, n), false);
});
