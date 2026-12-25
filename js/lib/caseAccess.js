// 某人對某個案件能做什麼。純函式，測試在 tests/caseAccess.test.mjs。
// 真正擋住的是 firestore.rules，這裡只決定畫面要顯示哪些按鈕；兩邊的規定要一致。

// 只由「參與的人」頁與結案按鈕修改的欄位。不算案件內容：一般存檔、整份覆寫、備份都不能動到。lastRev 給修改歷史用
export const ACCESS_KEYS = ['aclLeaders', 'aclRecorders', 'aclPeople', 'aclNames', 'closedAtMs', 'lastRev'];
export const DEBRIEF_MS = 30 * 86400000; // 結案後，行後檢討還可以改多久

const listOf = (c, key) => (Array.isArray(c?.[key]) ? c[key] : []);
const isIn = (c, key, pid) => !!pid && listOf(c, key).includes(pid);
export const isClosed = (c) => c?.closedAtMs != null;
// 結案 30 天後，非搜救員的聯絡與保險資料封存，只有管理員看得到。和 firestore.rules 的 archived 相同
const ARCHIVE_MS = 30 * 86400000;
export const isArchived = (c, now = Date.now()) => isClosed(c) && now - c.closedAtMs >= ARCHIVE_MS;
export const hasPeople = (c) => listOf(c, 'aclPeople').length > 0;

// restricted：已經切換成只有參與的人看得到；practice：練習資料，或還沒上過雲端、只在這支手機的案件
export function caseCaps({ role, pid, restricted, practice }, c, now = Date.now()) {
  const admin = role === 'admin';
  const staff = admin || role === 'staff';
  const all = { read: true, edit: true, debrief: true, manage: false, close: false, reopen: false, restore: false, remove: admin };
  if (practice) return all;
  const leader = isIn(c, 'aclLeaders', pid);
  const recorder = isIn(c, 'aclRecorders', pid);
  // 還沒切換：讀寫和以前一樣。只有幹部能先把舊案件的參與者補好
  if (!restricted) return { ...all, manage: staff, restore: staff || leader || recorder };
  const read = staff || isIn(c, 'aclPeople', pid);
  const closed = isClosed(c);
  const edit = staff || (read && !closed);
  const manage = staff || (leader && !closed);
  return {
    read,
    edit,
    debrief: edit || (read && now - c.closedAtMs < DEBRIEF_MS),
    manage,
    close: manage && !closed,
    reopen: staff && closed,
    restore: staff || ((leader || recorder) && !closed),
    remove: admin,
  };
}

// 確定不在名單裡，手機上還沒刪掉的案件不顯示案情。名冊編號或案件名單還不知道時不算，免得在山上離線時誤擋參與的人
export const isShutOut = (me, c, now = Date.now()) => !!me.pid && hasPeople(c) && !caseCaps(me, c, now).read;

// 整理成要存的名單：參與者一定包含帶隊官與記錄人；names 是 { 人員編號: 姓名 }
export function accessPeople({ leaders = [], recorders = [], people = [] }, names = {}) {
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  const aclLeaders = uniq(leaders);
  const aclRecorders = uniq(recorders);
  const aclPeople = uniq([...aclLeaders, ...aclRecorders, ...people]);
  return { aclLeaders, aclRecorders, aclPeople, aclNames: Object.fromEntries(aclPeople.filter((id) => names[id]).map((id) => [id, names[id]])) };
}

export const omitAccess = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => !ACCESS_KEYS.includes(k)));
export const pickAccess = (c) => Object.fromEntries(Object.entries(c || {}).filter(([k, v]) => ACCESS_KEYS.includes(k) && v !== undefined));
