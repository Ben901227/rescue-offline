// 雲端設定。這些值不是機密：能讀寫什麼，完全由 firestore.rules 與成員名單決定。
// 隊員端不需要也不能修改。連哪個專案看網址，規則在 js/lib/site.js。
import { siteFor, PROD_PROJECT, LEGACY_PROJECT } from './lib/site.js';

// clientId：Google 登入用的 OAuth 用戶端 ID（只要求 email 與基本資料）
// firebase：網頁應用程式設定（Firebase 主控台 → 專案設定 → 你的應用程式）
// vapid：手機通知的公開金鑰（Firebase 主控台 → 專案設定 → 雲端通訊 → 網頁推播憑證）。不是機密。留空時整個通知功能不顯示
// lineAi：LINE 整理的 AI 轉接程式（ai-worker/）部署後的網址，結尾不要有 /。留空時整個 AI 整理不顯示
// backend：後端（gas/後端.js）部署後的網址，用來請它馬上處理。留空就不呼叫，後端仍會定時執行
const PROJECTS = {
  // 正式資料
  [PROD_PROJECT]: {
    clientId: '457847199728-f7o49d49kkrh1h9cpclamjbg0gnposbd.apps.googleusercontent.com',
    backend: '',
    vapid: '',
    lineAi: '',
    firebase: {
      apiKey: 'AIzaSyDq3CZ7DfU1gykLfEWCEvJu31eMiv-Qm6Q',
      authDomain: 'eastern-rescue.firebaseapp.com',
      projectId: 'eastern-rescue',
      storageBucket: 'eastern-rescue.firebasestorage.app',
      messagingSenderId: '457847199728',
      appId: '1:457847199728:web:49f8acd57f320d4662af35',
    },
  },
  // 舊專案：備份＋測試站
  [LEGACY_PROJECT]: {
    clientId: '654601285785-9fop2ge46r1uisumpa2grbupsu2d30is.apps.googleusercontent.com',
    backend: '',
    vapid: '',
    lineAi: 'https://rescue-line-ai.eastern-rescue.workers.dev',
    firebase: {
      apiKey: 'AIzaSyBGXLZgs5dZ7BKYkF1dGrBDcToD50TGi5k',
      authDomain: 'escue-offline-test.firebaseapp.com',
      projectId: 'escue-offline-test',
      storageBucket: 'escue-offline-test.firebasestorage.app',
      messagingSenderId: '654601285785',
      appId: '1:654601285785:web:d45faa958bb4e2fa0e8808',
    },
  },
};

export const settingsFor = (hostname) => PROJECTS[siteFor(hostname).project];

const host = globalThis.location?.hostname;
export let GOOGLE_CLIENT_ID = settingsFor(host).clientId;
export let FIREBASE = settingsFor(host).firebase;
export let BACKEND_URL = settingsFor(host).backend;
export let VAPID_KEY = settingsFor(host).vapid;
export let LINE_AI_URL = settingsFor(host).lineAi;
// 專案已更換、使用者還沒按「切換」，這次先沿用上一個專案（js/projectSwitch.js）
export let HELD = false;
export function useProject(project, held) {
  GOOGLE_CLIENT_ID = PROJECTS[project].clientId;
  FIREBASE = PROJECTS[project].firebase;
  BACKEND_URL = PROJECTS[project].backend;
  VAPID_KEY = PROJECTS[project].vapid;
  LINE_AI_URL = PROJECTS[project].lineAi;
  HELD = held;
}
// 照片用哪一種格式寫入（兩種格式見 js/lib/photoStore.js）。讀取一律兩種都支援。
// 要等 firestore.rules 部署、全隊都更新到含有 js/lib/photoStore.js 的版本，才能改成 true：舊版讀不到新格式的原圖。
// 門檻是這個檔案真正上線的那一版，不能只看 v0.0.72：版號較大但先合併的版本可能沒有這個檔案
export const SPLIT_PHOTOS = false;
// 舊網址只給測試人員用
export const TESTERS_ONLY = siteFor(host).testersOnly;

// 第一位管理員（與 firestore.rules 的 OWNER 相同）
export const OWNER_EMAIL = 'ben901227@gmail.com';
