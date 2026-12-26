// 召集與報名的判斷、通知文字。純函式，App 和後端共用，測試在 tests/callout.test.mjs。
// 日期是 YYYY-MM-DD、集合時間是 YYYY-MM-DDTHH:mm 的台灣時間字串，不轉成手機的時區。
// 會和後端程式合成同一份，所以不 import 其他檔案，頂層名稱也不能和 points.js、bindMatch.js 重複。

export const GROUPS = { field: '現場', support: '後勤', drone: '空拍' };

// 一個案件可以召集好幾梯，每梯各自一份召集和報名。第一梯的編號就是案件編號，之後是「案件.2」「案件.3」；
// 報名的編號同樣是「人員」「人員.2」。寫進簽名、待發通知時另外記案件編號。和 firestore.rules 的 caseOf、signupIn 相同
export const caseOf = (trip) => trip.split('.')[0];
export const tripNo = (trip) => Number(trip.split('.')[1] || 1);
export const tripId = (caseId, no) => (no > 1 ? `${caseId}.${no}` : caseId);
// 網址帶來的編號能不能用，格式和 firestore.rules 新增召集時相同。空的或有斜線會變成別的路徑，不能拿去讀雲端
export const isTripId = (id) => typeof id === 'string' && /^[^./]+([.]([2-9]|[1-9][0-9]+))?$/.test(id);
export const signupId = (trip, personId) => personId + trip.slice(caseOf(trip).length);
export const tripField = (trip) => (tripNo(trip) > 1 ? { trip } : {});

const CALLOUT_DAYS = 30; // 召集期間最多幾天
const TEXT_LIMITS = { title: 60, area: 60, meetPlace: 100 };
const NOTE_LIMIT = 200;
const BATCH_LIMIT = 20;
const INFO_LIMIT = 300;

const isCount = (n) => Number.isInteger(n) && n >= 0;
// 去掉換行與多餘空白；不是文字就當成空的
const oneLine = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
const cutText = (s, max) => [...oneLine(s)].slice(0, max).join('');

// 日期轉成從 1970 起算的天數；格式不對或沒有這一天是 null
export function dayIndex(ymd) {
  const m = typeof ymd === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const t = m && new Date(Date.UTC(m[1], m[2] - 1, m[3]));
  return t && t.toISOString().slice(0, 10) === ymd ? t.getTime() / 86400000 : null;
}

// 從開始到結束的每一天，含頭尾。日期不對、順序相反、超過 30 天都丟錯
export function dateRange(startDate, endDate) {
  const from = dayIndex(startDate);
  const to = dayIndex(endDate);
  if (from === null || to === null) throw new Error('日期不正確');
  if (to < from) throw new Error('結束日期不能早於開始日期');
  if (to - from >= CALLOUT_DAYS) throw new Error(`召集期間最多 ${CALLOUT_DAYS} 天`);
  return Array.from({ length: to - from + 1 }, (_, i) => new Date((from + i) * 86400000).toISOString().slice(0, 10));
}

export const dayText = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}（${'日一二三四五六'[new Date(`${d}T00:00:00Z`).getUTCDay()]}）`;
// 梯次的名稱：帶隊官填的「第幾梯」，沒填就照順序
export const tripName = (n) => oneLine(n.batch) || `第${zhNumber(tripNo(n.id))}梯`;
const zhNumber = (n) => zhCount(n).replace('兩', '二');
const zhCount = (n) => (n === 2 ? '兩' : `${n < 10 ? '' : n < 20 ? '十' : `${'二三'[Math.floor(n / 10) - 2]}十`}${['', ...'一二三四五六七八九'][n % 10]}`);
// 幾天幾夜：「三天兩夜」，只有一天是「當天來回」
export const tripText = (days) => (days === 1 ? '當天來回' : `${zhCount(days)}天${zhCount(days - 1)}夜`);
// 「12/26（六）～12/28（一），三天兩夜」。日期不對是空的
export function periodText(n) {
  const from = dayIndex(n?.startDate);
  const to = dayIndex(n?.endDate);
  if (from === null || to === null || to < from || to - from >= CALLOUT_DAYS) return '';
  return `${from === to ? dayText(n.startDate) : `${dayText(n.startDate)}～${dayText(n.endDate)}`}，${tripText(to - from + 1)}`;
}

// 集合地點的 Google 地圖網址，可以不填。從手機「分享」貼上的內容會連地名一起帶進來，只留網址
export const mapUrlOf = (s) => (typeof s === 'string' ? /https?:\/\/\S+/.exec(s)?.[0] ?? s.trim() : '');
// 和 firestore.rules 的 okMap 相同：連結會給全隊點，只收 Google 地圖
const MAP_URL = /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.com(\.tw)?|(www\.)?google\.com(\.tw)?\/maps)([/?#]\S*)?$/;
const MAP_LIMIT = 500;
export const isMapUrl = (s) => typeof s === 'string' && s.length <= MAP_LIMIT && MAP_URL.test(s);

// 給大家的說明：保留換行，去掉每行多餘的空白和空行
export const infoOf = (s) => (typeof s === 'string' ? s.split(/\r?\n/).map(oneLine).filter(Boolean).join('\n') : '');

function groupsError(groups) {
  const list = Object.entries(groups || {});
  if (list.some(([g, v]) => !Object.hasOwn(GROUPS, g) || !isCount(v?.need))) return '名額要填 0 以上的整數';
  if (list.some(([, v]) => v.need > 999)) return '名額最多 999 人';
  if (list.some(([, v]) => oneLine(v.note).length > NOTE_LIMIT)) return `工作說明最多 ${NOTE_LIMIT} 字`;
  return list.some(([, v]) => v.need > 0) ? '' : '至少一組要有名額';
}

// 發送前的檢查：{ 欄位: 錯誤 }，空物件就是可以發送
export function noticeErrors(notice) {
  const n = notice || {};
  const errors = {};
  const label = { title: '案名', area: '大概地區', meetPlace: '集合地點' };
  for (const [k, max] of Object.entries(TEXT_LIMITS)) {
    const s = oneLine(n[k]);
    if (!s) errors[k] = `請填${label[k]}`;
    else if (s.length > max) errors[k] = `${label[k]}最多 ${max} 字`;
  }
  if (oneLine(n.batch).length > BATCH_LIMIT) errors.batch = `第幾梯最多 ${BATCH_LIMIT} 字`;
  if (infoOf(n.info).length > INFO_LIMIT) errors.info = `說明最多 ${INFO_LIMIT} 字`;
  if (n.mapUrl && !isMapUrl(n.mapUrl)) errors.mapUrl = n.mapUrl.length > MAP_LIMIT ? '網址太長，請在 Google 地圖按「分享」再複製' : '只能貼 Google 地圖的網址';
  if (dayIndex(n.startDate) === null) errors.startDate = '請選開始日期';
  if (dayIndex(n.endDate) === null) errors.endDate = '請選結束日期';
  if (!errors.startDate && !errors.endDate) {
    try {
      dateRange(n.startDate, n.endDate);
    } catch (e) {
      errors.endDate = e.message;
    }
  }
  const [, meetDay] = /^(.{10})T(?:[01]\d|2[0-3]):[0-5]\d$/.exec(n.meetAt) || [];
  if (dayIndex(meetDay) === null) errors.meetAt = '請填集合時間';
  else if (!errors.endDate && meetDay > n.endDate) errors.meetAt = '集合時間不能晚於結束日期';
  else if (!errors.startDate && dayIndex(meetDay) < dayIndex(n.startDate) - 1) errors.meetAt = '集合時間最早是開始日期的前一天';
  if (!['mission', 'official'].includes(n.category)) errors.category = '請選搜救任務或公務協勤';
  const groups = groupsError(n.groups);
  if (groups) errors.groups = groups;
  if (!isCount(n.capDays)) errors.capDays = '請填補貼天數上限（0 以上的整數）';
  if (!Array.isArray(n.leaderNames) || !n.leaderNames.some(oneLine)) errors.leaderNames = '至少要有一位帶隊官';
  const to = Array.isArray(n.audience) ? n.audience : [];
  if (n.drill ? !to.length || to.includes('all') : to.length !== 1 || to[0] !== 'all') errors.audience = n.drill ? '演練要指定收到的人' : '正式召集要通知全隊';
  return errors;
}

// 這一組要不要投保。後勤不上山，不用保險資料也不用簽名；和 firestore.rules 的 covered 相同，要改就兩邊一起改
export const needsCover = (group) => group !== 'support';
// 已核准的後勤可以申請換到要投保的組：wantGroup 是想換去的組，帶隊官核准前 group 還是後勤，名單和名額都不變
export const wantedGroup = (s) => s.wantGroup || s.group;

// 要不要重新簽名：第一次報名、取消或移除後再報、增加了現在報名沒有的日期、從後勤換到要投保的組。後勤不用簽。
// 已核准的後勤申請換組時，不管以前簽過沒有都要重簽。
// 簽過但後來拿掉的日期，再加回來也要重簽，和 firestore.rules 的 selfEdit 相同
export function needsNewSignature(prev, dates, group) {
  if (!needsCover(group)) return false;
  if (!prev || !['pending', 'approved'].includes(prev.status)) return true;
  if (prev.status === 'approved' && !needsCover(wantedGroup(prev))) return true;
  const signed = (prev.signedDates || []).filter((d) => !prev.dates || prev.dates.includes(d));
  return dates.some((d) => !signed.includes(d));
}

// 報名送出前的檢查：{ 欄位: 錯誤 }，空物件就是可以送出。
//   valid：效期內；insured：保險的八個欄位都齊全（insurance.js 的 missingFields 是空的），不齊全時畫面帶到 #/insurance；prev：上次的報名，修改報名時傳入，減少日期就不用再簽
// 要全程參加的召集（whole），本人報名要選全部日期；帶隊官加入的人（kind 是 added、guest）可以只去幾天
export function signupErrors({ group, dates, signature, kind = 'self' }, notice, { valid, insured, prev = null } = {}) {
  const errors = {};
  let open = [];
  try {
    open = dateRange(notice.startDate, notice.endDate);
  } catch {
    errors.notice = '這次召集的日期不完整，請聯絡帶隊官';
  }
  if (notice.status !== 'open') errors.notice = '這次召集目前不能報名';
  if (!valid) errors.valid = '效期已過，不能自行報名，請聯絡帶隊官';
  if (!insured && needsCover(group)) errors.insured = '先填保險資料';
  if (!Object.hasOwn(GROUPS, group ?? '')) errors.group = '請選組別';
  else if (!seat(notice, group).need) errors.group = `這次不需要${GROUPS[group]}組`;
  const list = Array.isArray(dates) ? dates : [];
  if (!list.length) errors.dates = '請選可以出勤的日期';
  else if (list.some((d) => !open.includes(d)) || new Set(list).size !== list.length) errors.dates = '日期不在這次召集的期間內';
  else if (notice.whole && kind === 'self' && list.length !== open.length) errors.dates = '這次要全程參加。不能全程的話，請聯絡帶隊官';
  if (!signature && needsNewSignature(prev, list, group)) errors.signature = '請簽名';
  return errors;
}

// 某一組的名額。full：再核准就會超額；over：已經超額
export function seat(notice, group) {
  const need = notice?.groups?.[group]?.need || 0;
  const approved = notice?.approved?.[group] || 0;
  return { need, approved, full: approved >= need, over: approved > need };
}

const STATUS_TEXT = { pending: '等待審核', approved: '已核准', cancelled: '已取消', removed: '已移除' };
// 畫面上的報名狀態。候補不另外存：還在等、而該組已滿，就是候補。已有核准日期的人本來就占著名額，不算候補
export function shownStatus(signup, notice) {
  if (!Object.hasOwn(STATUS_TEXT, signup.status)) throw new Error('報名狀態不正確');
  return signup.status === 'pending' && !signup.approvedDates?.length && seat(notice, signup.group).full ? '候補' : STATUS_TEXT[signup.status];
}

// 本人能不能自己取消：還沒核准隨時可以；核准後只到第一個核准日的前一天
export function canSelfCancel(signup, today) {
  if (dayIndex(today) === null) throw new Error('日期不正確');
  if (!['pending', 'approved'].includes(signup.status)) return false;
  const approved = signup.approvedDates || [];
  if (!approved.length) return signup.status === 'pending';
  return approved.every((d) => today < d);
}

// ---- 通知文字 ----
// 只取用下面寫明的欄位，不展開整個物件：召集資訊以外的內容（失蹤者、電話、金額）不能帶出去

const drillMark = (n) => (n.drill ? '【演練】' : '');
const meetText = (n) => oneLine(n.meetAt).replace('T', ' ');

// 貼到 LINE 的通知。照群組平常的寫法：第一句講哪裡、去幾天、請大家報名，細節列在下面。url 是報名連結的完整網址
export function lineText(notice, url) {
  const needs = Object.keys(GROUPS)
    .filter((g) => seat(notice, g).need > 0)
    .map((g) => {
      const note = oneLine(notice.groups[g].note);
      return `・${GROUPS[g]} ${notice.groups[g].need} 人${note ? `：${note}` : ''}`;
    });
  const [day, time] = meetText(notice).split(' ');
  const meetDay = dayIndex(day) === null ? '' : `${dayText(day)} ${time}`; // 和期間同一種寫法
  const period = periodText(notice);
  const several = !!period && notice.startDate !== notice.endDate;
  const trip = period.split('，')[1];
  const rows = [
    ['地區', oneLine(notice.area)],
    ['集合', [meetDay, oneLine(notice.meetPlace)].filter(Boolean).join(' ')],
    ['地圖', isMapUrl(notice.mapUrl) ? notice.mapUrl : ''],
    ['期間', [period, !several ? '' : notice.whole ? '要全程參加' : '只去其中幾天也可以'].filter(Boolean).join('，')],
    ['帶隊官', (notice.leaderNames || []).map(oneLine).filter(Boolean).join('、')],
  ];
  return [
    `${drillMark(notice)}【任務召集】${[[oneLine(notice.title), oneLine(notice.batch)].filter(Boolean).join(' '), trip && `預計${trip}`, '可以出勤的夥伴請報名！'].filter(Boolean).join('，')}`,
    ...rows.filter(([, v]) => v).map(([k, v]) => `${k}：${v}`),
    ...(needs.length ? ['需要：', ...needs] : []),
    ...(infoOf(notice.info) ? ['說明：', infoOf(notice.info)] : []),
    `點這裡報名：${url}`,
    '還沒看到「已核准」，請先不要前往集合。',
  ].join('\n');
}

// 手機推播。notice 要帶 id（案件編號）；bind、extend、expiring 和召集無關，傳 null。
// url 是 App 內的位置，由 sw.js 接在網站網址後面
export function pushText(type, notice) {
  const n = notice || {};
  const about = [cutText(n.title, 60) || '任務', cutText(n.batch, BATCH_LIMIT)].filter(Boolean).join(' ');
  const meet = ['集合', cutText(meetText(n), 20), cutText(n.meetPlace, 60)].filter(Boolean).join(' ');
  const place = [cutText(n.area, 60), meet].filter(Boolean).join('，');
  const messages = {
    call: ['任務召集', place],
    change: ['集合時間或地點有變更', meet],
    cancel: ['任務召集已取消', '這次召集已取消，請不要前往集合'],
    result: ['報名結果有更新', '打開 App 查看你的報名結果'],
    signup: ['有人報名', '打開 App 審核報名'],
    withdraw: ['有人取消報名', '打開 App 查看名單與候補'],
  };
  const personal = {
    bind: ['帳號綁定有新進度', '打開 App 查看綁定申請', '#/admin'],
    extend: ['效期已展延', '打開 App 查看新的效期', '#/settings'],
    expiring: ['效期快到了', '積分還不夠展延，打開 App 查看', '#/settings'],
  };
  if (Object.hasOwn(personal, type)) {
    const [title, body, url] = personal[type];
    return { title, body, url };
  }
  if (!Object.hasOwn(messages, type)) throw new Error('沒有這種通知');
  const [title, body] = messages[type];
  return { title: `${drillMark(n)}${title}：${about}`, body, url: `#/callout?id=${encodeURIComponent(oneLine(n.id))}` };
}
