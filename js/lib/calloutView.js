// 召集畫面的判斷與文字。純函式，測試在 tests/calloutView.test.mjs。規則見 firestore.rules，共用的判斷在 callout.js
import { GROUPS, needsCover, seat, shownStatus, dayText, caseOf, tripNo, tripId, tripName, dayIndex, dateRange } from './callout.js';

export { dayText };

const squash = (s) => String(s ?? '').replace(/\s/g, '');
export const daysText = (list) => (list || []).map(dayText).join('、');
export const meetText = (n) => (n.meetAt ? `${dayText(n.meetAt.slice(0, 10))} ${n.meetAt.slice(11)}` : '');

const PHONE = /(?<![\d.])\(?(?:\+?886[-\s]?|0)[2-9]\)?(?:[-\s]?\d){7,8}(?!\d)/; // 手機、市話、+886
const COORD = /\d{2,3}\.\d{4,}|\d{2,3}\s*°\s*\d{1,2}|(?<!\d)\d{6}(?:\.\d+)?[,，、/\s]+\d{7}(?!\d)/; // 經緯度、度分秒、TWD97
// 欄位裡可能寫了好幾個人，或附上年紀、綽號：拆開來一個一個比對
const namesIn = (subject) => [subject].flat().flatMap((x) => String(x ?? '').normalize('NFKC').replace(/\d+\s*歲/g, '').split(/[、,;/()\n]+/)).map(squash).filter((x) => x.length > 1);
// 召集會推播給全隊，也會貼到 LINE：不能有失蹤者姓名、電話、精確座標。回傳 { 欄位: 說明 }。subject 是姓名，或 [姓名, 綽號]
export function leakErrors(notice, subject = '') {
  const names = namesIn(subject);
  const errors = {};
  const look = (key, input) => {
    const value = String(input ?? '').normalize('NFKC');
    if (names.some((x) => squash(value).includes(x))) errors[key] = '不能寫失蹤者的姓名，請刪掉';
    else if (PHONE.test(value)) errors[key] = '不能寫電話號碼，請刪掉';
    else if (COORD.test(value)) errors[key] = key === 'meetPlace' ? '這一格寫地名、停車場或路標，座標請改貼到下面的 Google 地圖網址' : '不能寫精確座標，請改用地名、停車場或路標';
  };
  look('title', notice.title);
  look('area', notice.area);
  look('meetPlace', notice.meetPlace);
  look('batch', notice.batch);
  look('info', notice.info);
  for (const g of Object.keys(GROUPS)) if (!errors.groups) look('groups', notice.groups?.[g]?.note);
  return errors;
}

export const subjectNames = (c) => [c?.subject?.name, c?.subject?.nickname];
export const leaderNames = (c) => (c?.aclLeaders || []).map((id) => c.aclNames?.[id]).filter(Boolean);
// 「給大家的說明」先帶入的內容，帶隊官可以改或刪掉。會貼到 LINE，不能有真實案件的內容
export const DEFAULT_INFO = '請自備個人裝備、頭燈、糧食和飲水。\n山區可能沒有訊號，出發前請先下載離線地圖。\n有問題請聯絡帶隊官。';
// 「第幾梯」空白時照順序帶入，帶隊官可以改。已經發送的不補，不然會被當成有修改；案名已經寫了就不再寫一次
export function withBatch(n) {
  const name = tripName({ id: n.id });
  return (n.status && n.status !== 'draft') || squash(n.batch) || squash(n.title).includes(name) ? n : { ...n, batch: name };
}
// 還沒有召集時，表單先帶入的內容
export function newNotice(c, today) {
  const name = c?.meta?.name || '';
  const title = leakErrors({ title: name }, subjectNames(c)).title ? '' : name.slice(0, 60);
  return {
    title, batch: withBatch({ id: c?.id || '', title }).batch || '', info: DEFAULT_INFO, area: '', meetAt: '', meetPlace: '', startDate: today, endDate: today, category: '', capDays: null,
    groups: Object.fromEntries(Object.keys(GROUPS).map((g) => [g, { need: 0, note: '' }])),
    leaderNames: leaderNames(c), audience: ['all'], drill: false, whole: true,
  };
}

// 下一梯的編號：接在最後一梯（含草稿、已取消）後面
export const nextTrip = (caseId, trips) => tripId(caseId, Math.max(0, ...trips.map((n) => tripNo(n.id))) + 1);
// 再開一梯時先帶入的內容：照上一梯，日期接在上一梯結束的隔天（已經過了就從今天），天數相同，集合時間照樣是出發當天或前一天
export function followNotice(prev, trip, today) {
  const ymd = (i) => new Date(i * 86400000).toISOString().slice(0, 10);
  const { title, area, meetPlace, mapUrl, category, capDays, groups, info, drill, audience, whole } = prev;
  const from = Math.max(dayIndex(prev.endDate) + 1, dayIndex(today));
  const meet = from + dayIndex(prev.meetAt.slice(0, 10)) - dayIndex(prev.startDate);
  return {
    title, area, meetPlace, mapUrl: mapUrl || '', category, capDays, groups, info: info || '', drill, audience, whole: !!whole, leaderNames: prev.leaderNames,
    batch: tripName({ id: trip }), startDate: ymd(from), endDate: ymd(from + dateRange(prev.startDate, prev.endDate).length - 1), meetAt: `${ymd(meet)}${prev.meetAt.slice(10)}`,
  };
}
// 名單上一個人的每一梯：「現場・12/26（六）」；不只一梯時前面加「第一梯」。skip：不列的那一梯
export const teamTexts = (trips, skip = '') => Object.entries(trips || {}).filter(([t]) => t !== skip).sort(([a], [b]) => tripNo(a) - tripNo(b))
  .map(([t, x], _, all) => `${all.length > 1 || skip || tripNo(t) > 1 ? `${tripName({ id: t })}：` : ''}${GROUPS[x.group] || ''}・${daysText(x.dates)}`);

// 案件目錄要列哪些召集：過了結束日的不列；結束報名的只留給有報名的人看集合資訊；已結案的都不列。mine：編號 → 自己的報名
export const boardNotices = (list, { today, closed = new Set(), mine = new Map() }) => (list || [])
  .filter((n) => n.endDate >= today && !closed.has(caseOf(n.id)) && (n.status !== 'ended' || isActive(mine.get(n.id))))
  .sort((a, b) => (b.status === 'open') - (a.status === 'open'));

// 核准之後本人又增加、還沒審的日期
export const extraDates = (s) => (s.status === 'approved' ? s.dates.filter((d) => !s.approvedDates.includes(d)) : []);
// 已核准的人另外提出、還沒審的：新日期，或後勤想換組
export const hasRequest = (s) => s.status === 'approved' && (!!s.wantGroup || extraDates(s).length > 0);
// 能不能申請換組：已核准的後勤，而且這次有需要現場或空拍；已經申請的，名額改成 0 了也要能改回後勤
export const canSwap = (s, notice) => s?.status === 'approved' && !needsCover(s.group) && (!!s.wantGroup || Object.keys(GROUPS).some((g) => needsCover(g) && seat(notice, g).need > 0));
export const isActive = (s) => ['pending', 'approved'].includes(s?.status);

// 審核頁的分區。等待的依報名時間（只是排列，不代表要先核准誰）；核准的裡面，有新日期或換組要審的在前
export function reviewGroups(signups, notice) {
  const byTime = (a, b) => (a.at || '').localeCompare(b.at || '');
  const groups = Object.keys(GROUPS).map((group) => {
    const mine = signups.filter((s) => s.group === group);
    return {
      group, ...seat(notice, group),
      waiting: mine.filter((s) => s.status === 'pending').sort(byTime),
      approved: mine.filter((s) => s.status === 'approved').sort((a, b) => hasRequest(b) - hasRequest(a) || a.name.localeCompare(b.name, 'zh-Hant')),
    };
  });
  return {
    groups: groups.filter((g) => g.need || g.waiting.length || g.approved.length),
    left: signups.filter((s) => !isActive(s)).sort((a, b) => byTime(b, a)),
  };
}

// 本人現在不能報名的原因：{ text, href?, link? }，可以報名是 null。insured 是 null 表示離線、還不知道；priv 是 false 表示讀不到。
// 後勤不用保險資料，所以有需要後勤時不在這裡擋，選了別組才請他去填
export function joinBlock({ notice, closed, pid, staff, priv, insured, today }) {
  const go = (text, href, link) => ({ text, href, link });
  if (notice.status === 'cancelled') return { text: '這次召集已取消，不能報名。' };
  if (notice.status !== 'open') return { text: '這次召集已結束報名。要加入請聯絡帶隊官。' };
  if (closed) return { text: '這個案件已結案，不能報名。' };
  if (notice.whole && notice.startDate < today) return { text: '這次要全程參加，行程已經開始，不能自己報名或修改。請聯絡帶隊官。' };
  if (!pid) return go('你的帳號還沒有連到名冊，連好之後才能報名。', '#/bind', '申請綁定');
  if (notice.drill && !notice.audience.includes(pid)) return { text: '這是演練，你不在這次的名單裡。' };
  if (priv === false) return { text: '現在讀不到你的資料，還不能報名。請到訊號好的地方重新打開這一頁。' };
  if (!staff && !(priv?.expiry && today <= priv.expiry)) return { text: '你的效期已過，不能自己報名。要參加請聯絡帶隊官，由帶隊官把你加入。' };
  if (!(priv?.phone && priv.emergency?.name && priv.emergency?.phone)) return go('要先填好電話與緊急聯絡人，才能報名。', '#/person', '去填電話與緊急聯絡人');
  if (insured === false && !notice.groups.support?.need) return go('要先填好保險資料，才能報名。填完會回到這裡。', '#/insurance', '去填保險資料');
  return null;
}

// 本人的報名狀態：{ label, tone, text }，還沒報名是 null。notice 是 null 表示看不到召集（效期已過、不在演練名單）。queued 是還在手機上的那一筆（js/insurance.js 的 pendingSignups）
export function signupState(s, notice, queued = null) {
  if (queued) {
    return queued.error
      ? { label: '沒有送出', tone: 'err', text: queued.error }
      : { label: '尚未送達', tone: 'warn', text: `${s?.status === 'approved' ? '這次的修改還在這支手機，原本核准的不變' : '報名還在這支手機，還不算報名成功'}。連上網路後打開 App 會自動送出。` };
  }
  if (!s) return null;
  if (notice?.status === 'cancelled' && isActive(s)) return { label: '召集已取消', tone: 'muted', text: '不用前往集合。' };
  const label = shownStatus(s, notice || { groups: { [s.group]: { need: 1 } } });
  const why = s.cancelReason ? `原因：${s.cancelReason}` : '';
  const more = extraDates(s);
  if (label === '已核准') return { label, tone: 'ok', text: `可以出勤：${daysText(s.approvedDates)}${more.length ? `。${daysText(more)} 還在等待審核` : ''}${s.wantGroup ? `。你想換到${GROUPS[s.wantGroup]}，等帶隊官審核，核准前仍是${GROUPS[s.group]}` : ''}` };
  if (label === '候補') return { label, tone: 'warn', text: '這一組目前額滿，有人取消時由帶隊官決定遞補。核准前請不要前往集合。' };
  if (label === '等待審核') return { label, tone: 'warn', text: '已送到，等帶隊官審核。核准前請不要前往集合。' };
  return { label, tone: 'muted', text: why };
}

// 手機上還沒有案件時，打開 App 要不要留在網址指定的頁面。召集連結會傳到 LINE，收到的人多半沒有這個案件；手機通知也會打開設定、管理頁
export const staysWithoutCase = (hash) => /^#\/(cases|list)/.test(hash) || /^#\/(gps|callout|notice|signups|settings|admin)(\?|$)/.test(hash);
