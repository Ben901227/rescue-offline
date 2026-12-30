// 儲存按鈕的文字、「尚未上傳」提醒。登入狀態變動時就地更新，不重畫整頁，填到一半的內容才不會不見。
import { esc, toast, confirmBox } from './ui.js';
import { icon } from './icons.js';
import { db } from './db.js';
import { state, canCreate, inPractice, saveAndUpload } from './cloud.js';
import { HELD } from './config.js';
import { isLoaded } from './lib/liveCase.js';
import { saveWords, unsentNote } from './lib/statusWords.js';

// local：已經存在這支手機、還沒上過雲端的案件。練習模式、或隊員不能新增案件時，登入了也不會上傳
const words = (local = false) =>
  saveWords({ authKnown: state.authKnown, signedIn: !!state.user, hasRole: !!state.role, staysHere: HELD || (local && (inPractice() || !canCreate())), restricted: state.restricted, practice: inPractice() });
const isLocal = (c) => !!c?.id && c._sync?.source !== 'cloud' && !c._sync?.root;
export const audience = () => words().who;

const label = (local) => {
  const w = words(local);
  return `${w.cloud ? icon('cloud') : ''}${w.button}`;
};
// c：要存的案件；新增案件時不用給
export const saveBtn = (id, c) => `<button class="btn primary" id="${id}" data-save-btn="${isLocal(c) ? 'local' : ''}">${label(isLocal(c))}</button>`;
export const saveNote = (style, c) => `<p class="muted small" data-save-note="${isLocal(c) ? 'local' : ''}" style="${style}">${words(isLocal(c)).note}</p>`;

export function refreshSave(root = document) {
  // 正在儲存的按鈕寫著「儲存中…」，不要動
  root.querySelectorAll('[data-save-btn]:not(:disabled)').forEach((b) => (b.innerHTML = label(b.dataset.saveBtn === 'local')));
  root.querySelectorAll('[data-save-note]').forEach((p) => (p.textContent = words(p.dataset.saveNote === 'local').note));
}

// 只在這支手機的案件上傳到雲端。回傳有沒有上傳
export async function uploadLocal(c) {
  if (!isLoaded(c, 'routes') && !(await confirmBox(`「${c.meta.name}」的路線可能不完整：當時還沒從雲端下載完。上傳後別人會以為這就是全部，確定要上傳？`))) return false;
  const r = await saveAndUpload({ ...(await db.get('cases', c.id)), _sync: undefined });
  toast(r.uploaded ? '已上傳到雲端' : r.reason, 5000);
  return r.uploaded;
}

export function drawUnsent(box, c, app) {
  const n = unsentNote(c, { authKnown: state.authKnown, signedIn: !!state.user, canCreate: canCreate() });
  box.hidden = !n;
  if (!n) return box.replaceChildren();
  box.innerHTML = `${icon('alert')}<div><p><b>${esc(n.title)}</b>。${esc(n.text)}</p>${n.action === 'login' ? '<a class="btn small" href="#/cases">去登入</a>' : n.action === 'upload' ? '<button type="button" class="btn small" data-upload>上傳到雲端</button>' : ''}</div>`;
  box.querySelector('[data-upload]')?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      await uploadLocal(c);
      await app.reload();
    } finally {
      b.disabled = false;
    }
    const now = app.cases.find((x) => x.id === c.id);
    if (box.isConnected && now) drawUnsent(box, now, app);
  });
}
