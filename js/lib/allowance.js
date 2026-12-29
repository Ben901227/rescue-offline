// 出勤補貼的計算。純函式，測試在 tests/allowance.test.mjs。
// repo 是公開的：這裡不能有真實單價，也沒有預設值。單價由呼叫的人從該案的 finance/rate 讀來。
import { isValid } from './points.js';
import { dayIndex } from './callout.js';
import { servedDays } from './attendance.js';

const isAmount = (n) => Number.isInteger(n) && n >= 0;

// 回傳 { days: 補貼幾天, dates: 哪幾天（由早到晚）, paid: { 日期: 組別 }, amount: 金額 }，四個都要寫進補貼，規則會逐日核對效期；沒有單價是 null，畫面顯示「尚未設定單價」。
//   actual：{ 日期: 組別 }，只有現場和空拍有補貼；capDays：該案最多補幾天
//   expiry：到期日，當天仍有補貼；過期很久或非搜救員是 null
//   validFrom：選填。過期後由管理員恢復資格的人，從哪天起恢復。
//     不能傳 peoplePrivate 的 start 或 base.start：那是「從哪天起算積分」，提前展延的人會是未來的日期，會被算成沒有補貼
export function calcAllowance({ actual, capDays, rate, expiry, validFrom = null }) {
  if (!isAmount(rate?.first) || !isAmount(rate?.next)) return null;
  if (!isAmount(capDays)) throw new Error('補貼天數上限不正確');
  if (validFrom && dayIndex(validFrom) === null) throw new Error('日期不正確');
  const paid = servedDays(actual).filter(([d, group]) => group !== 'support' && isValid(expiry, d) && (!validFrom || d >= validFrom));
  const counted = paid.slice(0, capDays);
  const dates = counted.map(([d]) => d);
  const days = dates.length;
  return { days, dates, paid: Object.fromEntries(counted), amount: days ? rate.first + (days - 1) * rate.next : 0 };
}
