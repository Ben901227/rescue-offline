// 手動刪除已結案或已刪除案件的簽名圖檔。平常由後端每天刪（gas/推播.js 的 purgeSignatures_），只有後端停擺時才用這個。
// 同意紀錄（signatures）不動。圖檔經過 js/sensitive.js，不會留在手機。
import { fs, isAdmin, isInsurer } from './cloud.js';
import { listSensitive, commitSensitive } from './sensitive.js';
import { doc, getDocFromServer } from '../vendor/firebase/firebase.js';

// 回傳刪了幾個。中途失敗就丟錯，已經刪的不會復原，可以再按一次繼續
export async function purgeSignatures() {
  if (!isAdmin() || !isInsurer()) throw new Error('只有兼任保險承辦人的管理員可以刪除');
  if (!navigator.onLine) throw new Error('要連上網路才能刪除');
  const images = await listSensitive('signatureImages', ['caseId']); // 只讀案件編號，不下載圖檔
  let n = 0;
  for (const { id, data } of images) {
    if (!data.caseId) continue;
    // 每一個刪之前都看伺服器現在的狀態：可能剛被重新開案。已經刪除的案件也要刪
    const now = await getDocFromServer(doc(fs, 'cases', data.caseId));
    if (now.exists() && now.data().closedAtMs == null) continue;
    await commitSensitive([{ path: `signatureImages/${id}`, delete: true }]);
    n++;
  }
  return n;
}
