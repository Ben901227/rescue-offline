// 手動刪除已結案案件的簽名圖檔。平常由後端每天刪（gas/推播.js 的 purgeSignatures_），只有後端停擺時才用這個。
// 同意紀錄（signatures）不動。圖檔經過 js/sensitive.js，不會留在手機。
import { fs, isAdmin, isInsurer } from './cloud.js';
import { readSensitive, commitSensitive } from './sensitive.js';
import { collection, doc, getDocsFromServer, getDocFromServer } from '../vendor/firebase/firebase.js';

// 回傳刪了幾個。中途失敗就丟錯，已經刪的不會復原，可以再按一次繼續
export async function purgeSignatures() {
  if (!isAdmin() || !isInsurer()) throw new Error('只有兼任保險承辦人的管理員可以刪除');
  if (!navigator.onLine) throw new Error('要連上網路才能刪除');
  const cases = (await getDocsFromServer(collection(fs, 'cases'))).docs.filter((d) => d.data().closedAtMs != null).map((d) => d.id);
  let n = 0;
  for (const id of cases) {
    const signups = (await getDocsFromServer(collection(fs, 'cases', id, 'signups'))).docs;
    for (const s of signups) {
      for (let seq = 1; seq <= (s.data().signSeq || 0); seq++) {
        const path = `signatureImages/${id}_${s.id}_${seq}`;
        if (!(await readSensitive(path))) continue;
        // 刪之前再看一次：可能剛被重新開案
        if ((await getDocFromServer(doc(fs, 'cases', id))).data()?.closedAtMs == null) break;
        await commitSensitive([{ path, delete: true }]);
        n++;
      }
    }
  }
  return n;
}
