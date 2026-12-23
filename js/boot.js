// 進入點：先決定連哪個雲端專案，再載入 App（cloud.js 一載入就會連線，所以要先決定）。
import * as log from './log.js'; // 最先載入，才能接到之後的程式錯誤
import { chooseProject } from './projectSwitch.js';

chooseProject()
  .catch((e) => log.warn('同步', '換雲端專案的處理失敗', e.message))
  .then(() => import('./app.js'))
  .catch((e) => {
    log.error('程式', 'App 載入失敗', e.message);
    document.getElementById('bootFail').hidden = false;
  });
