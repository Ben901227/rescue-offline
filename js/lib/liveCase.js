// 哪些案件要即時同步路線、航跡、握手範圍、全隊標記，以及「還沒下載」和「真的沒有」的分辨。純函式，測試在 tests/liveCase.test.mjs。
// 案件清單一律全部同步；其他案件的這四種資料，選定時才開始同步（js/cloud.js 的 listenCase）。
import { caseStatus } from './caseSchema.js';

export const LIVE_DAYS = 30;

// 目前選定的案件不論狀態；其他要「不是結案」而且 30 天內更新過。
// 看不出更新時間的當作近期：多同步一個案件，比漏掉安全
export function isLiveCase(c, { now = Date.now(), currentId = null } = {}) {
  if (!c) return false;
  if (currentId && c.id === currentId) return true;
  if (caseStatus(c) === '結案') return false;
  const at = Date.parse(c.updatedAt || c.meta?.updated || '');
  return Number.isNaN(at) || now - at <= LIVE_DAYS * 86400000;
}

// 本機案件的 _sync.loaded：{ routes, tracks, handshakes, marks }，true 表示向伺服器完整讀過至少一次。
// 沒有記號（v0.0.74 以前留下的）一律當作不確定。只在這支手機的案件算完整，除非是從沒下載完的雲端案件改來的（phoneCopySync）
export const ALL_LOADED = { routes: true, tracks: true, handshakes: true, marks: true };
export function isLoaded(c, part) {
  if (c?._sync?.source !== 'cloud') return c?._sync?.loaded?.[part] !== false;
  return !!c._sync.loaded?.[part];
}

// 寫回本機時的新記號。entry：這次開 App 從雲端讀到的狀態；trust：本機原本的記號能不能沿用（剛換雲端專案、還沒核對時不行）
export function nextLoaded(cur, entry, { trust = true } = {}) {
  const had = (part) => trust && cur?._sync?.source === 'cloud' && isLoaded(cur, part);
  return {
    routes: !!entry.routes || had('routes'),
    tracks: !!entry.tracksOk || had('tracks'),
    marks: !!entry.marksOk || had('marks'),
    handshakes: !!entry.handshakesOk || had('handshakes'),
  };
}

export const sortRoutes = (list) => [...list].sort((a, b) => (a.created || '').localeCompare(b.created || ''));

// 寫回本機時的路線。伺服器確認過的（entry.routes）才取代本機；
// 只讀到手機快取（entry.seen：id → 路線，刪掉的是 null）時可能不完整，只疊上去，不拿掉本機其他的
export function mirrorRoutes(cur, entry) {
  if (entry.routes) return sortRoutes(entry.routes.values());
  const mine = cur?.routes || [];
  if (!entry.seen?.size) return mine;
  const out = new Map(mine.map((r) => [r.id, r]));
  for (const [id, r] of entry.seen) r ? out.set(id, r) : out.delete(id);
  return sortRoutes(out.values());
}

// 雲端案件改成只在這支手機時：確定沒下載完整的，記號要留著，不要變成看起來沒有路線。沒缺就不帶 _sync
export function phoneCopySync(c) {
  const lack = ['routes', 'tracks'].filter((k) => c?._sync?.loaded?.[k] === false);
  return lack.length ? { _sync: { source: 'phone', loaded: Object.fromEntries(lack.map((k) => [k, false])) } } : {};
}

// 手機的版本另存成一個案件時：路線在手機上從沒下載完整過的話，補上雲端的（同一條以手機的為準），副本才不會少路線
export function copyRoutes(phone, cloudRoutes) {
  const mine = phone.routes || [];
  if (isLoaded(phone, 'routes') || !cloudRoutes) return mine;
  return sortRoutes(new Map([...cloudRoutes, ...mine.map((r) => [r.id, r])]).values());
}

// 存檔時：開頁之後雲端路線才下載完（或又更新過）的話，c 裡的是舊清單。以手機目前的為準，只補上 c 多出來的，
// 免得沒列在舊清單裡的被當成「使用者刪掉」。c._sync 沒帶就照原樣
export function freshenRoutes(c, prev) {
  if (!c._sync || c._sync.stamp === prev?._sync?.stamp) return c;
  const now = prev?.routes || [];
  const ids = new Set(now.map((r) => r.id));
  return { ...c, routes: [...now, ...(c.routes || []).filter((r) => !ids.has(r.id))] };
}

const LABEL = { routes: '路線', tracks: '航跡', handshakes: '握手範圍', marks: '全隊標記' };
// 還沒下載時畫面上的說明；已經讀過就回傳空字串。count：手機上目前有幾筆
export function notLoadedText(c, part, { online = true, signedIn = true, count = 0 } = {}) {
  if (isLoaded(c, part)) return '';
  const what = LABEL[part];
  if (c._sync.source !== 'cloud') return `${what}可能不完整：這是手機留下的版本，當時還沒從雲端下載完。請和原本的案件或管理員核對。`;
  const head = count ? `${what}可能還沒下載完` : `${what}還沒下載`;
  if (!signedIn) return `${head}，登入並連上網路後會自動出現。`;
  return online ? `${head}，連上網路後會自動出現。` : `現在離線，${head}（不代表${count ? '只有這些' : `沒有${what}`}），連上網路後會自動出現。`;
}
