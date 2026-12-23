// 摘要頁各區塊的開合狀態，記在這支手機（localStorage），下次打開維持。
// 同一個瀏覽器可能同時開兩份 App：每次都重讀再只改一區，不要把整份舊的寫回去蓋掉另一份。
const FOLD_KEY = 'summaryFolds';

// storage 不能用（私密瀏覽）時，退回只記在記憶體
export function createFoldState(getStorage = () => localStorage) {
  let memory = {};
  const read = () => {
    try {
      const v = JSON.parse(getStorage().getItem(FOLD_KEY));
      if (v && typeof v === 'object' && !Array.isArray(v)) memory = v;
    } catch {
      /* 讀不到或內容壞掉：用記憶體裡的 */
    }
    return memory;
  };
  return {
    load: () => ({ ...read() }),
    set(key, open) {
      memory = { ...read(), [key]: open };
      try {
        getStorage().setItem(FOLD_KEY, JSON.stringify(memory));
      } catch {
        /* 私密瀏覽時不記 */
      }
    },
  };
}
