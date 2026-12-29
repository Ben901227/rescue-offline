// 把 LINE 整理好的一天紀錄存進案件的每日搜救紀錄（log）。儲存、權限、衝突都用 cloud.js 的 saveAndUpload。
import { db } from './db.js';
import { saveAndUpload, caps } from './cloud.js';
import { sameValue } from './lib/caseDiff.js';
import { addToLog } from './lib/lineRecord.js';
import { applyFields } from './lib/lineCase.js';

// 只有幹部以上和這個案件的帶隊官能用，和「參與的人」頁能不能改名單是同一個判斷
export const canUseLine = (c) => !!c && caps(c).manage;

const no = (reason) => ({ uploaded: false, blocked: true, reason });

const ONLINE = '要連上網路才能存，請到訊號好的地方再按一次。草稿還在這一頁';

// 把預覽時勾選的欄位存進案件。base 是畫面上比對用的那份案件：隊友這段期間也改了同一欄，會先問要留哪一個。ask：測試用
export async function saveFields(id, fields, base, { ask } = {}) {
  if (!navigator.onLine) return no(ONLINE);
  if (!canUseLine(await db.get('cases', id))) return no('找不到這個案件，或你不能修改它，這次沒有存進去');
  return saveAndUpload(applyFields(base, fields), undefined, { base, mustRead: ONLINE, together: ['reporter'], ask });
}

// 只往後加，不會蓋掉別人寫的：隊友同時改了每日紀錄時，先收下他的版本再加一次。
// 每日紀錄是整欄一起送的，沒讀到雲端最新內容就存會蓋掉隊友的，所以一定要連線
export async function saveDay(id, date, entries) {
  if (!navigator.onLine) return no(ONLINE);
  for (let n = 0; n < 3; n++) {
    const base = await db.get('cases', id);
    if (!canUseLine(base)) return no('找不到這個案件，或你不能修改它，這次沒有存進去');
    let clash = false;
    const unsent = base._localEdit && !sameValue(base.log, base._base?.log);
    const r = await saveAndUpload({ ...base, log: addToLog(base.log, date, entries) }, undefined, {
      base,
      mustRead: ONLINE,
      ask: async () => {
        clash = true;
        if (unsent) return null; // 收下隊友的版本會丟掉自己還沒上傳的，交給使用者決定
        return 'theirs';
      },
    });
    if (clash && unsent) return no('手機上有還沒上傳的每日紀錄，和隊友改的不同。請先到「編輯案件資料」儲存一次，再回來存');
    if (!clash || r.blocked) return r;
  }
  return no('有人正在改每日紀錄，這次沒有存進去，請再按一次');
}
