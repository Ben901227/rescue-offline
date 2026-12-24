// 直接向伺服器確認自己還在不在成員名單（只讀 members/{自己}），不經過 Firestore SDK。
// 同一個瀏覽器開兩個 App 分頁時，SDK 由其中一個分頁代送查詢；那個分頁還沒登入的話，
// 剛登入的分頁也會收到「沒有權限」。這裡用目前分頁自己的登入身分查，不受影響。
import { FIREBASE } from './config.js';
import { accessFrom } from './lib/memberAccess.js';

export async function checkAccess(user, mail, ms = 8000) {
  const stop = new AbortController();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      stop.abort();
      reject(new Error('timeout'));
    }, ms);
  });
  try {
    const token = await Promise.race([user.getIdToken(), late]);
    const url = `https://firestore.googleapis.com/v1/projects/${FIREBASE.projectId}/databases/(default)/documents/members/${encodeURIComponent(mail)}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: stop.signal });
    return accessFrom(res.status, res.ok ? await res.json() : null);
  } catch {
    return null; // 離線、逾時
  } finally {
    clearTimeout(timer);
  }
}
