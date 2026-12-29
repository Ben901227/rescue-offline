// 請後端（gas/後端.js）馬上處理剛寫進雲端的申請或積分。不帶任何內容，後端自己去資料庫讀。
// 沒設定網址、離線或失敗都不影響使用者：後端每 5 分鐘會自己執行一次。
import { BACKEND_URL } from './config.js';

export function pokeBackend() {
  if (!BACKEND_URL || !navigator.onLine) return;
  fetch(BACKEND_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {});
}
