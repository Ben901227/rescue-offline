// 依網址決定連哪個 Firebase 專案、要不要擋非測試人員。純邏輯，測試在 tests/site.test.mjs。
//   正式網址             → 新專案 eastern-rescue
//   舊網址（測試站）     → 舊專案（備份＋測試），只有測試人員能用
//   其他（localhost 等） → 舊專案，不擋，方便本機開發

export const PROD_HOST = 'eastern-rescue.github.io';
export const TEST_HOST = 'ben901227.github.io';
export const PROD_URL = `https://${PROD_HOST}/rescue-offline/`;
// 擋頁「前往新網址」：從教學的導覽按鈕進來的，把那段導覽一起帶過去。只帶認得的格式
export function prodLink(search, hash) {
  const tour = new URLSearchParams(search).get('tour');
  return /^[a-z-]+$/.test(tour || '') && /^#\/[a-z]+$/.test(hash) ? `${PROD_URL}?tour=${tour}${hash}` : PROD_URL;
}
export const PROD_PROJECT = 'eastern-rescue';
export const LEGACY_PROJECT = 'escue-offline-test';

export function siteFor(hostname) {
  return {
    project: hostname === PROD_HOST ? PROD_PROJECT : LEGACY_PROJECT,
    testersOnly: hostname === TEST_HOST,
  };
}

// 測試人員：第一位管理員，或成員名單上標了 tester 的帳號
export const isTester = (mail, member, owner) => mail === owner || member?.tester === true;

// 測試站要顯示什麼：open（進 App）、signed-out、checking（還在確認）、blocked（不是測試人員）
export function gateView({ testersOnly, authKnown, user, tester }) {
  if (!testersOnly) return 'open';
  if (!authKnown) return 'checking';
  if (!user) return 'signed-out';
  if (tester == null) return 'checking';
  return tester ? 'open' : 'blocked';
}

// 這支手機上次連的專案和現在不同時，回傳上次的專案，否則 null。
// saved：上次記下的專案；這個記錄是 v0.0.63 才有的，更早就用過 App 的手機一定是舊專案
export function changedFrom({ saved, usedBefore, project }) {
  const prev = saved || (usedBefore ? LEGACY_PROJECT : project);
  return prev === project ? null : prev;
}
