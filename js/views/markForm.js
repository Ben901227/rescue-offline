import { esc, sheet, closeSheet, toast, confirmBox } from '../ui.js';
import { MARK_TYPES, cleanMark } from '../lib/marks.js';
import { addPoint, TYPE_LABEL } from '../markers.js';
import { mayShare, addMark, updateMark, shareLocalPoint } from '../marks.js';
import { checkContext, writeContext } from '../itemWrite.js';
import { uploadBatch } from '../photos.js';
import { bindCoord, coordField, readCoord, onDismiss, uploadForm } from './photoForm.js';

export async function confirmShare(c, point) {
  if (!mayShare(c) || !point || !(await confirmBox('分享給全隊？能查看這個案件的人都能看到這個點。'))) return false;
  try {
    await shareLocalPoint(c.id, point);
    toast('已分享給全隊');
    return true;
  } catch (err) {
    toast(err.message, 5000);
    return false;
  }
}

export function openMarkForm({ caseData: c, lat, lng, mark }) {
  const context = writeContext();
  const allowed = mayShare(c);
  if (mark && !allowed) return Promise.resolve(null);
  const s = sheet(`<h2>${mark ? '編輯標記' : '新增標記'}</h2>
    <form id="markForm" class="stack">
      <label class="fld">名稱<input type="text" name="name" maxlength="80" placeholder="標記" value="${esc(mark?.name || '')}"></label>
      <label class="fld">類型<select name="type">${MARK_TYPES.map((k) => `<option value="${k}" ${k === mark?.type ? 'selected' : ''}>${TYPE_LABEL[k]}</option>`).join('')}</select></label>
      <div class="fld">${coordField({ id: 'markPlace', value: mark || { lat, lng }, source: !mark && lat != null ? '地圖位置' : '' })}</div>
      <label class="fld">備註<textarea name="note" maxlength="1000" rows="2">${esc(mark?.note || '')}</textarea></label>
      ${mark ? '<p>全隊標記，移動標記不會改變照片座標。</p>' : allowed ? '<label class="fld">誰看得到<select name="scope"><option value="team">分享給全隊</option><option value="private">只存這支手機</option></select></label>' : '<p>只存這支手機。請先登入並選擇有編輯權的雲端案件，才能分享。</p>'}
      <div id="markAttachments"><label class="fld">附加照片（可多張）<input name="images" type="file" accept="image/*" multiple></label></div>
      <div class="btn-row"><button class="btn primary" type="submit">儲存</button><button type="button" class="btn" id="markCancel">取消</button></div>
    </form>`);
  const form = s.querySelector('form');
  const input = bindCoord(s, 'markPlace');
  const scope = form.elements.namedItem('scope');
  const team = () => allowed && scope?.value !== 'private';
  const refresh = () => s.querySelector('#markAttachments').classList.toggle('hidden', !team());
  if (scope) scope.onchange = refresh;
  refresh();
  s.querySelector('#markCancel').onclick = closeSheet;
  return new Promise((resolve) => {
    onDismiss(s, () => resolve(null));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const coord = readCoord(input);
      if (!coord) {
        input.focus();
        return toast('請輸入正確的座標');
      }
      const data = cleanMark({ ...Object.fromEntries(new FormData(form)), ...coord });
      const shared = team();
      const files = shared ? [...form.elements.namedItem('images').files] : [];
      const save = form.querySelector('[type=submit]');
      save.disabled = true;
      let id, status;
      try {
        checkContext(context);
        if (shared) {
          if (!mayShare(c)) throw new Error('目前無法分享，請確認登入與案件權限');
          if (mark) {
            id = mark.id;
            status = await updateMark(c.id, mark.id, data, mark);
          } else ({ id, state: status } = await addMark(c.id, data));
        } else await addPoint({ caseId: c.id, root: c._sync?.root || 'cases', ...data, time: new Date().toISOString() });
      } catch (err) {
        save.disabled = false;
        return toast(err.message, 5000);
      }
      if (!s.isConnected) return;
      resolve(data);
      closeSheet();
      if (!files.length && status !== 'unchanged') toast(!shared ? '已存入這支手機' : status === 'pending' ? '標記待同步' : '全隊標記已同步');
      if (files.length) {
        const items = await uploadForm(files, { kind: 'scene', place: data, markId: id });
        if (items) await uploadBatch(c.id, 'scene', items, context);
        else toast('標記已保留，未上傳照片');
      }
    };
  });
}
