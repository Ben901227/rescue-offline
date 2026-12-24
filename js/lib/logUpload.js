// 使用記錄的上傳格式（純函式，方便測試）。
//   新格式：logs/{key} 只放清單要用的欄位，完整文字放 logTexts/{key}，管理員按「查看」才讀。
//   舊格式：logs/{key} 裡直接有 text。v0.0.72 以前的手機，或雲端規則還沒更新時使用。
import { logErrorCount } from './adminLists.js';

export const TEXT_MAX = 300 * 1024; // 和 firestore.rules 的上限相同
export const RETRY_MS = 24 * 60 * 60 * 1000; // 新格式被拒絕後，隔多久再試一次

export function splitLog({ account, device, version, text, updatedAt }) {
  return {
    entry: { account, device, version, updatedAt, errorCount: logErrorCount(text), split: true },
    body: { account, text },
  };
}

// 先送新格式；被規則拒絕（雲端規則還沒更新）就改送舊格式，並記下時間，RETRY_MS 內直接送舊格式。
// 兩種都被拒絕代表是帳號沒有權限，不是規則太舊：不記時間，把錯誤丟出去。
//   sendSplit({ entry, body })、sendLegacy(log)：實際寫入；getRefused、setRefused：存取被拒絕的時間
export async function sendLog(log, { sendSplit, sendLegacy, getRefused, setRefused, now = Date.now() }) {
  const at = await getRefused();
  const wait = typeof at === 'number' && at <= now && now - at < RETRY_MS;
  if (!wait) {
    try {
      await sendSplit(splitLog(log));
      return 'split';
    } catch (e) {
      if (e?.code !== 'permission-denied') throw e;
    }
  }
  await sendLegacy(log);
  if (!wait) await setRefused(now);
  return 'legacy';
}
