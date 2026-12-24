// 沒有權限（permission-denied）時，判斷帳號是不是真的不能用。純函式，測試在 tests/memberAccess.test.mjs。

// 直接讀 members/{自己} 的結果（Firestore REST）。回傳 false＝確定不能用；true＝名單上還在；null＝看不出來（不能當成被移出）
export function accessFrom(status, body, now = Date.now()) {
  if (status === 404) return false; // 規則允許讀自己那筆，讀得到「沒有這筆」才是真的不在名單
  if (status !== 200) return null; // 403 也可能是專案或額度的問題
  const role = body?.fields?.role?.stringValue;
  if (!role) return false;
  const until = Date.parse(body.fields.expiresAt?.timestampValue || '');
  return !(role === 'trainee' && until <= now);
}

// 誤判或查不到時，隔多久重新連線（毫秒）。另一個分頁要幾秒才會跟著登入
export const RETRY_MS = [1500, 4000, 10000, 20000];
