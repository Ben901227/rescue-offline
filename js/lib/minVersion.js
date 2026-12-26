// 版本比較，以及「有新版本」要用什麼方式提示。純邏輯，測試在 tests/minVersion.test.mjs。

// 逐段比數字：小於 0 表示 a 比 b 舊。段數不同時，少的補 0
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => String(v).replace(/^v/, '').split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d;
  }
  return 0;
}

// 從伺服器上的 sw.js 內容讀出最新版本，和還能用的最低版本
export const parseSw = (text) => ({
  latest: text.match(/VERSION\s*=\s*'([^']+)'/)?.[1] || null,
  min: text.match(/MIN_APP\s*=\s*'([^']+)'/)?.[1] || null,
});

// 要顯示什麼：
//   none  不提示
//   bar   上方提示有新版，可以按稍後
//   must  版本太舊，但正在操作或已選擇先用舊版：上方提示，不能按稍後
//   gate  版本太舊：擋住畫面，請對方更新
// touched：這一頁已經動過（可能正在填資料），不能突然擋掉
// skipped：更新失敗後，選擇先用目前版本
// later：按過「稍後」
export function updateView({ current, latest, min, online, touched, skipped, later }) {
  if (!online || !latest || latest === current) return 'none';
  // 最低版本比線上最新版還高是寫錯了，更新了也過不了，不能擋
  const tooOld = min && compareVersions(min, latest) <= 0 && compareVersions(current, min) < 0;
  if (tooOld) return touched || skipped ? 'must' : 'gate';
  return later ? 'none' : 'bar';
}
