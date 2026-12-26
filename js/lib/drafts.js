// 編輯頁沒存完的草稿，手機上最多保留兩份：最近改的，和還沒決定要不要還原的那一份。
// 純邏輯，畫面與存取在 js/views/editor.js，測試在 tests/drafts.test.mjs。

export const DRAFT_KEYS = ['editorDraft', 'editorDraftOld']; // 新的在前

export const NEW_DRAFT = '__new'; // 新增案件的草稿用這個當代號

// mine：這次正在改的（還沒改是 null）；kept：之前留下的，新的在前。回傳要寫進手機的 [[key, 草稿或 undefined]]，undefined 是清掉
export const draftSlots = (mine, kept) => {
  const list = [mine, ...kept].filter(Boolean);
  return DRAFT_KEYS.map((k, i) => [k, list[i]]);
};

// 失去權限時這份草稿要不要清掉。ids：不能再看的案件；root：只清哪一份雲端資料，沒給就都清。自己新增、沒上過雲端的不動。
// 舊版的草稿沒有記 base，看不出是不是雲端案件：案件已經不在手機上（known：手機上有的案件）就清掉，留著也打不開
export function draftRevoked(draft, { ids, root, known }) {
  if (!draft) return false;
  if (!draft.base && draft.key !== NEW_DRAFT && !root && known && !known.includes(draft.key)) return true;
  const sync = draft.base?._sync;
  const from = sync?.source === 'cloud' && (sync.root || 'cases');
  return ids.includes(draft.key) || (!!from && (!root || from === root));
}
