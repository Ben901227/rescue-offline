// 召集與報名的判斷。人名、案件、電話都是虛構的
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toScript } from '../scripts/build-gas.mjs';
import { GROUPS, mapUrlOf, isMapUrl, dateRange, noticeErrors, signupErrors, needsNewSignature, seat, shownStatus, canSelfCancel, periodText, tripText, lineText, pushText } from '../js/lib/callout.js';

const notice = (x = {}) => ({
  id: 'c1', title: '甲案', area: '虛構山區', meetAt: '2030-01-01T08:30', meetPlace: '虛構停車場', startDate: '2030-01-01', endDate: '2030-01-03',
  category: 'mission', groups: { field: { need: 2, note: '' }, support: { need: 1, note: '準備餐點' }, drone: { need: 0, note: '' } },
  capDays: 3, leaderNames: ['王小明'], audience: ['all'], drill: false, status: 'open', approved: { field: 0, support: 0, drone: 0 }, ...x,
});
const okSignup = { group: 'field', dates: ['2030-01-01'], signature: 'data:image/png;base64,AA' };
const ready = { valid: true, insured: true };

test('dateRange：含頭尾，跨月、跨年、閏年', () => {
  assert.deepEqual(dateRange('2030-01-01', '2030-01-01'), ['2030-01-01']);
  assert.deepEqual(dateRange('2027-12-30', '2028-01-02'), ['2027-12-30', '2027-12-31', '2028-01-01', '2028-01-02']);
  assert.deepEqual(dateRange('2028-02-28', '2028-03-01'), ['2028-02-28', '2028-02-29', '2028-03-01']);
});

test('dateRange：最多 30 天；順序相反、沒有這一天都丟錯', () => {
  assert.equal(dateRange('2030-01-01', '2030-01-30').length, 30);
  assert.throws(() => dateRange('2030-01-01', '2030-01-31'), /30 天/);
  assert.throws(() => dateRange('2030-01-02', '2030-01-01'), /早於/);
  for (const bad of ['2030-02-30', '2030-1-1', '', null, undefined]) assert.throws(() => dateRange(bad, '2030-01-01'));
});

test('日期不受手機時區影響', () => {
  const old = process.env.TZ;
  try {
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York']) {
      process.env.TZ = tz;
      assert.deepEqual(dateRange('2030-03-09', '2030-03-11'), ['2030-03-09', '2030-03-10', '2030-03-11'], tz);
    }
  } finally {
    if (old === undefined) delete process.env.TZ;
    else process.env.TZ = old;
  }
});

test('noticeErrors：填好就可以發送，缺的欄位逐一列出', () => {
  assert.deepEqual(noticeErrors(notice()), {});
  assert.deepEqual(Object.keys(noticeErrors({})).sort(), ['area', 'audience', 'capDays', 'category', 'endDate', 'groups', 'leaderNames', 'meetAt', 'meetPlace', 'startDate', 'title']);
});

test('noticeErrors：每一種填錯只標出那一欄', () => {
  const cases = [
    ['title', { title: '  ' }], ['title', { title: '長'.repeat(61) }],
    ['meetAt', { meetAt: '2030-01-01 08:30' }], ['meetAt', { meetAt: '2030-01-01T24:00' }], ['meetAt', { meetAt: '2030-02-30T08:00' }],
    ['meetAt', { meetAt: '2030-01-04T08:00' }], ['meetAt', { meetAt: '2029-12-30T08:00' }], ['meetAt', { meetAt: '2029-01-01T08:00' }],
    ['endDate', { endDate: '2029-12-31', meetAt: '2029-12-31T08:00' }], ['endDate', { endDate: '2030-02-15' }],
    ['category', { category: 'coach' }], ['category', { category: 'toString' }],
    ['capDays', { capDays: '3' }], ['capDays', { capDays: -1 }], ['capDays', { capDays: 1.5 }],
    ['groups', { groups: { field: { need: 0 } } }], ['groups', { groups: { field: { need: -1 }, support: { need: 1 } } }], ['groups', { groups: { field: { need: 1 }, other: { need: 1 } } }],
    ['groups', { groups: { field: { need: 1, note: '長'.repeat(201) } } }],
    ['leaderNames', { leaderNames: [] }],
    ['audience', { audience: [] }], ['audience', { audience: ['p1'] }], ['audience', { drill: true }], ['audience', { drill: true, audience: ['p1', 'all'] }],
  ];
  for (const [field, x] of cases) assert.deepEqual(Object.keys(noticeErrors(notice(x))), [field], JSON.stringify(x));
  assert.deepEqual(noticeErrors(notice({ drill: true, audience: ['p1', 'p2'] })), {});
  assert.deepEqual(noticeErrors(notice({ meetAt: '2029-12-31T20:00' })), {}, '前一晚集合');
  assert.deepEqual(noticeErrors(notice({ meetAt: '2030-01-03T23:59' })), {}, '最後一天集合');
});

test('signupErrors：都齊全才能報名', () => {
  assert.deepEqual(signupErrors(okSignup, notice(), ready), {});
  assert.deepEqual(Object.keys(signupErrors({}, notice({ status: 'cancelled' }), {})).sort(), ['dates', 'group', 'insured', 'notice', 'signature', 'valid']);
  assert.equal(signupErrors(okSignup, notice(), { valid: true, insured: false }).insured, '先填保險資料');
  for (const status of ['draft', 'cancelled', 'ended', undefined]) assert.deepEqual(Object.keys(signupErrors(okSignup, notice({ status }), ready)), ['notice']);
});

test('signupErrors：召集的日期不完整時回傳錯誤，不會丟例外', () => {
  assert.ok('notice' in signupErrors(okSignup, notice({ startDate: '' }), ready));
});

test('signupErrors：組別要有需求，日期要在召集期間內而且不重複', () => {
  const e = (x) => Object.keys(signupErrors({ ...okSignup, ...x }, notice(), ready));
  assert.deepEqual(e({ group: 'drone' }), ['group']);
  assert.deepEqual(e({ group: 'constructor' }), ['group']);
  for (const dates of [[], ['2029-12-31'], ['2030-01-04'], ['2030-01-01', '2030-01-01'], '2030-01-01', [null]]) assert.deepEqual(e({ dates }), ['dates'], JSON.stringify(dates));
});

test('signupErrors：額滿仍可報名；減少日期不用再簽，增加就要', () => {
  assert.deepEqual(signupErrors(okSignup, notice({ approved: { field: 2 } }), ready), {});
  const prev = { status: 'approved', signedDates: ['2030-01-01', '2030-01-02'] };
  assert.deepEqual(signupErrors({ ...okSignup, signature: null }, notice(), { ...ready, prev }), {});
  assert.deepEqual(Object.keys(signupErrors({ ...okSignup, signature: null, dates: ['2030-01-03'] }, notice(), { ...ready, prev })), ['signature']);
});

test('只有增加日期才要重簽；沒報過、取消或被移除後都要重簽', () => {
  const prev = { status: 'pending', signedDates: ['2030-01-01', '2030-01-02'] };
  assert.equal(needsNewSignature(prev, ['2030-01-01']), false);
  assert.equal(needsNewSignature(prev, ['2030-01-02', '2030-01-03']), true);
  assert.equal(needsNewSignature({ ...prev, status: 'cancelled' }, ['2030-01-01']), true);
  assert.equal(needsNewSignature({ ...prev, status: 'removed' }, ['2030-01-01']), true);
  assert.equal(needsNewSignature(null, ['2030-01-01']), true);
  assert.equal(needsNewSignature({ status: 'pending' }, ['2030-01-01']), true);
  // 簽過但後來拿掉的日期，再加回來也要重簽（firestore.rules 的 selfEdit 只看現在的日期）
  assert.equal(needsNewSignature({ ...prev, dates: ['2030-01-01'] }, ['2030-01-01', '2030-01-02']), true);
});

test('seat：剛好額滿不算超額，再多一位才算', () => {
  const at = (field) => seat(notice({ approved: { field } }), 'field');
  assert.deepEqual(at(1), { need: 2, approved: 1, full: false, over: false });
  assert.deepEqual(at(2), { need: 2, approved: 2, full: true, over: false });
  assert.deepEqual(at(3), { need: 2, approved: 3, full: true, over: true });
  assert.deepEqual(seat({}, 'field'), { need: 0, approved: 0, full: true, over: false });
});

test('shownStatus：額滿時還在等的顯示候補，已核准的不受影響', () => {
  const full = notice({ approved: { field: 2, support: 0 } });
  assert.equal(shownStatus({ status: 'pending', group: 'field' }, notice()), '等待審核');
  assert.equal(shownStatus({ status: 'pending', group: 'field' }, full), '候補');
  assert.equal(shownStatus({ status: 'pending', group: 'support' }, full), '等待審核');
  assert.equal(shownStatus({ status: 'approved', group: 'field' }, full), '已核准');
  assert.equal(shownStatus({ status: 'cancelled', group: 'field' }, full), '已取消');
  assert.equal(shownStatus({ status: 'removed', group: 'field' }, full), '已移除');
  assert.equal(shownStatus({ status: 'pending', group: 'field', approvedDates: ['2030-01-01'] }, full), '等待審核', '名額裡已經有他，不是候補');
  assert.throws(() => shownStatus({ status: 'toString', group: 'field' }, full));
});

test('canSelfCancel：第一個核准日的前一天可以，當天不行', () => {
  const s = { status: 'approved', dates: ['2030-01-01', '2030-01-03'], approvedDates: ['2030-01-03', '2030-01-02'] };
  assert.equal(canSelfCancel(s, '2030-01-01'), true);
  assert.equal(canSelfCancel(s, '2030-01-02'), false);
  assert.equal(canSelfCancel(s, '2030-01-05'), false);
  assert.equal(canSelfCancel({ status: 'pending', dates: ['2030-01-01'], approvedDates: [] }, '2030-01-01'), true);
  assert.equal(canSelfCancel({ status: 'approved', approvedDates: [] }, '2030-01-01'), false);
  for (const status of ['cancelled', 'removed']) assert.equal(canSelfCancel({ ...s, status }, '2029-12-01'), false);
  assert.throws(() => canSelfCancel(s, '2030/01/01'));
});

// 誤把整份案件或補貼傳進來，也不能帶出去
const leaky = notice({
  missing: '失蹤者甲', phone: '0900000000', capAmount: 98765, lat: 23.123456, by: 'a@example.com',
  groups: { field: { need: 2, note: '帶繩索', phone: '0900000000' }, support: { need: 1, note: '' }, drone: { need: 0 }, secret: { need: 5, note: '失蹤者甲' } },
});
const SECRET = /失蹤者甲|0900000000|98765|23\.123456|example\.com/;

test('lineText：有集合資訊、需求與連結，沒有其他欄位', () => {
  const s = lineText(leaky, 'https://example.org/#/callout?id=c1');
  for (const part of ['甲案', '虛構山區', '集合：1/1（二） 08:30 虛構停車場', '期間：1/1（二）～1/3（四），三天兩夜，只去其中幾天也可以', '【任務召集】甲案，預計三天兩夜，可以出勤的夥伴請報名！', '現場 2 人', '帶繩索', '後勤 1 人', '王小明', 'https://example.org/#/callout?id=c1']) assert.ok(s.includes(part), part);
  assert.doesNotMatch(s, SECRET);
  assert.doesNotMatch(s, /空拍|演練|undefined|null/);
  assert.match(lineText(notice({ drill: true }), 'u'), /^【演練】/);
  assert.doesNotMatch(lineText({}, 'u'), /undefined|null|NaN/);
});

test('pushText：每一種通知都有文字和連結，沒有其他欄位', () => {
  for (const type of ['call', 'change', 'cancel', 'result', 'signup', 'withdraw']) {
    const p = pushText(type, leaky);
    assert.deepEqual(Object.keys(p), ['title', 'body', 'url'], type);
    assert.ok(p.title && p.body, type);
    assert.equal(p.url, '#/callout?id=c1', type);
    assert.doesNotMatch(JSON.stringify(p), SECRET, type);
    assert.doesNotMatch(JSON.stringify(pushText(type, {})), /undefined|null|NaN/, type);
    assert.match(pushText(type, notice({ drill: true })).title, /^【演練】/, type);
  }
  for (const type of ['bind', 'extend', 'expiring']) assert.match(pushText(type, null).url, /^#\/\w+$/, type);
  assert.throws(() => pushText('other', notice()));
  assert.throws(() => pushText('constructor', notice()));
});

test('pushText：太長的欄位會截短，推播才不會超過大小上限', () => {
  const p = pushText('call', notice({ title: '長'.repeat(5000), area: '長'.repeat(5000), meetPlace: '長'.repeat(5000) }));
  assert.ok(Buffer.byteLength(JSON.stringify(p)) < 1500);
});

test('合成後端時，共用檔案的頂層名稱不會互相覆蓋', () => {
  const files = ['js/lib/points.js', 'js/lib/bindMatch.js', 'js/lib/callout.js', 'js/lib/restValue.js', 'gas/後端.js', 'gas/推播.js'];
  const names = files.flatMap((f) => [...toScript(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).matchAll(/^(?:const|let|function|async function|class) (\w+)/gm)].map((m) => m[1]));
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});

test('GROUPS：三組', () => assert.deepEqual(GROUPS, { field: '現場', support: '後勤', drone: '空拍' }));

test('地圖網址：只收 Google 地圖，可以不填；分享時連地名一起貼上只留網址；放進 LINE 通知，不放進推播', () => {
  const url = 'https://maps.app.goo.gl/AbC123';
  for (const ok of [url, 'https://goo.gl/maps/abc', 'https://www.google.com/maps/place/x', 'https://www.google.com.tw/maps?q=1', 'https://maps.google.com/?q=1']) assert.equal(isMapUrl(ok), true, ok);
  for (const bad of ['', null, 'http://maps.app.goo.gl/a', 'https://maps.app.goo.gl.example.com/a', 'https://example.com/https://maps.app.goo.gl/a', 'https://www.google.com/search?q=a', 'javascript:alert(1)', `${url} x`, `${url}${'a'.repeat(500)}`]) assert.equal(isMapUrl(bad), false, String(bad));
  assert.equal(mapUrlOf(`虛構停車場\n${url}`), url);
  assert.equal(mapUrlOf('  虛構停車場 '), '虛構停車場');
  assert.equal(noticeErrors(notice()).mapUrl, undefined);
  assert.equal(noticeErrors(notice({ mapUrl: url })).mapUrl, undefined);
  assert.match(noticeErrors(notice({ mapUrl: 'https://example.com' })).mapUrl, /Google 地圖/);
  assert.match(noticeErrors(notice({ mapUrl: url + 'a'.repeat(500) })).mapUrl, /太長/);
  assert.match(lineText(notice({ mapUrl: url }), 'u'), new RegExp(`^地圖：${url}$`, 'm'));
  assert.doesNotMatch(lineText(notice({ mapUrl: 'https://example.com' }), 'u'), /地圖/);
  for (const type of ['call', 'change']) assert.doesNotMatch(JSON.stringify(pushText(type, notice({ mapUrl: url }))), /goo/);
});

test('tripText、periodText：幾天幾夜', () => {
  assert.deepEqual([1, 2, 3, 5, 10, 11, 12, 20, 21, 30].map(tripText), ['當天來回', '兩天一夜', '三天兩夜', '五天四夜', '十天九夜', '十一天十夜', '十二天十一夜', '二十天十九夜', '二十一天二十夜', '三十天二十九夜']);
  assert.equal(periodText(notice({ endDate: '2030-01-01' })), '1/1（二），當天來回');
  for (const x of [{}, null, { startDate: '2030-01-02', endDate: '2030-01-01' }, { startDate: '2030-01-01', endDate: '2031-01-01' }]) assert.equal(periodText(x), '');
});

test('要全程參加：本人要報全部日期，帶隊官加入的人可以只去幾天', () => {
  const whole = notice({ whole: true });
  const all = ['2030-01-01', '2030-01-02', '2030-01-03'];
  assert.match(signupErrors(okSignup, whole, ready).dates, /全程/);
  assert.match(signupErrors({ ...okSignup, kind: 'self' }, whole, ready).dates, /全程/);
  assert.deepEqual(signupErrors({ ...okSignup, dates: all }, whole, ready), {});
  for (const kind of ['added', 'guest']) assert.deepEqual(signupErrors({ ...okSignup, kind }, whole, ready), {});
  assert.match(lineText(whole, 'u'), /^期間：.*三天兩夜，要全程參加$/m);
  assert.doesNotMatch(lineText(notice(), 'u'), /全程/);
  assert.doesNotMatch(lineText(notice({ endDate: '2030-01-01' }), 'u'), /全程|其中幾天/); // 只有一天不用講
});

test('第幾梯、給大家的說明：可以不填，會寫進通知，太長會說明', () => {
  const n = notice({ batch: ' 第二梯 ', info: ' 山區沒有訊號 \n\n請帶兩天溪谷裝備\n' });
  assert.deepEqual(noticeErrors(n), noticeErrors(notice()));
  const s = lineText(n, 'u');
  assert.match(s, /^【任務召集】甲案 第二梯，預計三天兩夜，/);
  assert.match(s, /\n說明：\n山區沒有訊號\n請帶兩天溪谷裝備\n點這裡報名：u\n/);
  assert.doesNotMatch(lineText(notice(), 'u'), /說明/);
  assert.equal(pushText('call', n).title, '任務召集：甲案 第二梯');
  assert.doesNotMatch(JSON.stringify(pushText('call', n)), /裝備/);
  assert.match(noticeErrors(notice({ batch: '梯'.repeat(21) })).batch, /20/);
  assert.match(noticeErrors(notice({ info: '說'.repeat(301) })).info, /300/);
});

test('後勤不用保險資料也不用簽名；換到別組時，沒簽過的日期要簽', () => {
  const sup = { ...okSignup, group: 'support', signature: null };
  const n = notice({ groups: { ...notice().groups, support: { need: 1, note: '' } } });
  assert.deepEqual(signupErrors(sup, n, { ...ready, insured: false }), {});
  assert.deepEqual(Object.keys(signupErrors({ ...sup, group: 'field' }, n, { ...ready, insured: false })).sort(), ['insured', 'signature']);
  const prev = { status: 'pending', group: 'support', dates: ['2030-01-01'], signedDates: [] };
  assert.equal(needsNewSignature(prev, ['2030-01-01'], 'field'), true);
  assert.equal(needsNewSignature(prev, ['2030-01-01', '2030-01-02'], 'support'), false);
  assert.equal(needsNewSignature({ ...prev, signedDates: ['2030-01-01'] }, ['2030-01-01'], 'field'), false); // 換去後勤前簽過的還能用
});

test('梯次編號：第一梯就是案件編號，報名的編號跟著梯次', async () => {
  const { caseOf, tripNo, tripId, signupId, tripField, tripName } = await import('../js/lib/callout.js');
  assert.deepEqual([tripId('c1', 1), tripId('c1', 3), caseOf('c1.3'), tripNo('c1'), tripNo('c1.12')], ['c1', 'c1.3', 'c1', 1, 12]);
  assert.deepEqual([signupId('c1', 'p4'), signupId('c1.3', 'p4'), tripField('c1'), tripField('c1.3')], ['p4', 'p4.3', {}, { trip: 'c1.3' }]);
  assert.deepEqual(['c1', 'c1.2', 'c1.3', 'c1.12', 'c1.22'].map((id) => tripName({ id })), ['第一梯', '第二梯', '第三梯', '第十二梯', '第二十二梯']);
  assert.equal(tripName({ id: 'c1.2', batch: ' 支援梯 ' }), '支援梯');
});

test('已核准的後勤要換到現場或空拍，一定要重新簽名；申請中只改組別就不用再簽', () => {
  const D1 = ['2030-01-01'];
  const prev = { status: 'approved', group: 'support', dates: D1, approvedDates: D1, signedDates: D1 };
  assert.equal(needsNewSignature(prev, D1, 'field'), true);
  assert.equal(needsNewSignature(prev, D1, 'support'), false);
  assert.equal(needsNewSignature({ ...prev, wantGroup: 'field' }, D1, 'drone'), false);
  assert.equal(needsNewSignature({ ...prev, wantGroup: 'field', signedDates: [] }, D1, 'field'), true);
});
