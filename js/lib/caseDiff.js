// 儲存案件時只送有改的欄位，並找出隊友也改了的欄位。純邏輯，測試在 tests/caseDiff.test.mjs。
// 物件一層一層比（meta.name、ipp.pls.note…），陣列整欄比（每日紀錄、分組、裝備清單沒有可靠的 id，不逐筆合併）。

import { ACCESS_KEYS } from './caseAccess.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const blank = (v) => v == null || v === '';
// 這些由儲存時另外處理，不算使用者改的欄位（參與者名單、結案時間只由各自的按鈕改）
const SKIP = new Set(['id', 'routes', 'updatedAt', 'updatedBy', '_sync', '_localEdit', '_pendingUpload', '_base', ...ACCESS_KEYS]);

// 欄位順序不同、或「沒有這一欄」和「空白」都算一樣
export function sameValue(a, b) {
  if (blank(a) || blank(b)) return blank(a) && blank(b);
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (isObj(a) && isObj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => sameValue(a[k], b[k]));
  return a === b;
}

const at = (obj, path) => path.reduce((o, k) => (isObj(o) ? o[k] : undefined), obj);

// next 和 base 不同的欄位：[{ path, value }]；value 是 undefined 代表刪掉這一欄
export function changedFields(base, next, path = []) {
  const out = [];
  for (const k of new Set([...Object.keys(base), ...Object.keys(next)])) {
    if (!path.length && SKIP.has(k)) continue;
    const [a, b] = [base[k], next[k]];
    if (sameValue(a, b)) continue;
    if (isObj(a) && isObj(b)) out.push(...changedFields(a, b, [...path, k]));
    else out.push({ path: [...path, k], value: b });
  }
  // 座標的緯度、經度一起送，不要變成一半是自己的、一半是隊友的
  const [lat, lng] = ['lat', 'lng'].map((k) => out.some((c) => c.path.length === path.length + 1 && c.path.at(-1) === k));
  if (lat !== lng) out.push({ path: [...path, lat ? 'lng' : 'lat'], value: next[lat ? 'lng' : 'lat'] });
  return out;
}

// 只留在手機的修改，要和「改之前的雲端版本」（_base）比，才不會漏送；不知道的話回傳 null
export const baseOf = (rec) => (rec?._localEdit ? rec._base || null : rec);

// 這次儲存要送哪些欄位。
//   base：開頁時的版本（null：不知道）；next：表單的內容；current：目前的版本（雲端或手機上的）
//   norm：表單開啟時對內容做的整理（例如舊格式轉新格式）。base、current 也照樣整理再比，才不會把整理當成修改
//   together：這些最上層欄位當成一組（例如通報人），裡面一欄衝突就整組一起算，不會混成兩個人的資料
// 回傳 { changes, conflicts, seen }：conflicts 是 changes 裡隊友這段期間也改過、而且改得不一樣的；
//   seen 是衝突欄位目前的內容，用來判斷詢問期間對方有沒有再改
export function planSave({ base, next, current, norm = (x) => x, together = [] }) {
  const now = norm(current);
  const was = base && norm(base);
  // 不知道開頁時的版本：和目前的比，不同的都列為要確認；目前有、表單沒有的不刪
  let changes = was ? changedFields(was, next) : changedFields(now, next).filter((c) => c.value !== undefined);
  // 上一層已經被隊友清掉（例如取消「已尋獲」）：只補一小欄會變成殘缺的資料，改成整個上一層一起送
  const lifted = new Map();
  for (const c of changes) {
    let path = c.path;
    for (let i = 1; i < c.path.length; i++) {
      if (!isObj(at(current, c.path.slice(0, i)))) {
        path = c.path.slice(0, i);
        break;
      }
    }
    lifted.set(path.join('\n'), path === c.path ? c : { path, value: at(next, path) });
  }
  changes = [...lifted.values()].filter((c) => !sameValue(at(current, c.path), c.value));
  // meta.updated 是自動填的日期：沒有別的修改就不用送
  const auto = (c) => c.path.join('.') === 'meta.updated';
  if (changes.every(auto)) changes = [];
  const clash = changes.filter((c) => {
    if (auto(c)) return false;
    const theirs = at(now, c.path);
    return !sameValue(theirs, was ? at(was, c.path) : undefined) && !sameValue(theirs, c.value);
  });
  // 座標的緯度、經度算同一欄，才不會保留對方的經度、卻用自己的緯度
  const isCoord = (c) => ['lat', 'lng'].includes(c.path.at(-1));
  const group = (c) => (together.includes(c.path[0]) ? c.path[0] : (isCoord(c) ? c.path.slice(0, -1) : c.path).join('\n') + (isCoord(c) ? '\n@' : ''));
  const groups = new Set(clash.map(group));
  const conflicts = changes.filter((c) => groups.has(group(c)));
  return { changes, conflicts, seen: JSON.stringify(conflicts.map((c) => [c.path, at(now, c.path)])) };
}

// 把要送的欄位套到 current 上，回傳新的物件（存回手機用）
export function applyChanges(current, changes) {
  const out = structuredClone(current);
  for (const { path, value } of changes) {
    let o = out;
    for (const k of path.slice(0, -1)) o = isObj(o[k]) ? o[k] : (o[k] = {});
    if (value === undefined) delete o[path.at(-1)];
    else o[path.at(-1)] = structuredClone(value);
  }
  return out;
}

// 還原草稿時表單要放的內容，和之後儲存用來比對的版本（舊版存的草稿沒有記，給 null：儲存時不同的欄位都會先問）。
// 打草稿時還是雲端案件、現在改成只在這支手機的：草稿是舊內容，只把改過的欄位套到手機目前的版本，不蓋掉手機上寫的。
// 只在這支手機的案件，存草稿之後又存過別的內容時也一樣。
// 這時存檔不會再問，所以兩邊改到同一欄（conflicts）要在還原時就問；keepPhone：這些欄位留手機上的
export function restoreDraft({ draft, base, current, keepPhone = false, norm = (x) => x }) {
  const same = () => !changedFields(norm(base), norm(current)).length;
  if (!current || !base || current._sync?.source === 'cloud' || (base._sync?.source !== 'cloud' && same())) return { draft, base: base ?? null, conflicts: [] };
  const { changes, conflicts } = planSave({ base, next: norm(draft), current, norm });
  return { draft: applyChanges(current, keepPhone ? changes.filter((c) => !conflicts.includes(c)) : changes), base: current, conflicts };
}

const LABELS = {
  'meta.name': '案件短名', 'meta.title': '完整名稱', 'meta.status': '狀態', 'meta.notice': '頂部提醒文字', meta: '基本資料',
  report: '通報事由', subject: '失聯者', reporter: '通報人', clothing: '當天穿著', gear: '登山裝備',
  'ipp.rings': 'IPP 距離圈', ipp: 'IPP、PLS、LKP 與最後目擊', itinerary: '原定行程', retreatPlan: '撤退計畫',
  'area.markers': '地圖標記', 'area.signalPoints': '可通訊／訊號點', 'area.localContacts': '當地聯絡人', 'area.bbox': '搜索範圍', area: '案件所在地與地圖',
  radio: '無線電', teams: '任務分組', checklist: '裝備清單', log: '每日搜救紀錄', found: '發現失聯者', debrief: '行後檢討',
};
// 給使用者看的欄位名稱，重複的只列一次
export const fieldLabels = (changes) => [...new Set(changes.map(({ path }) => LABELS[path.slice(0, 2).join('.')] || LABELS[path[0]] || path[0]))];
