import { esc, sheet, closeSheet, toast } from '../ui.js';
import { nearTaiwan, parseCoordinate } from '../lib/twd97.js';
import { photoGps } from '../lib/exif.js';

export const KIND_LABEL = { subject: '失聯者', scene: '現場', route: '路線圖' };
const coordText = (p) => p?.lat != null && p?.lng != null ? `${p.lat}, ${p.lng}` : '';
export const coordField = ({ id, value, source = '' }) => `
  <label for="${id}">座標</label>
  <input type="text" id="${id}" value="${esc(coordText(value))}" placeholder="緯度, 經度或 TWD97" autocomplete="off">
  <span class="muted small" id="${id}Source">${esc(source)}</span>
  <button class="btn small" type="button" id="${id}Gps" hidden>填入</button>
  <button class="btn small" type="button" id="${id}Here">用目前位置</button>`;

export function readCoord(input) {
  if (!input.value.trim()) return null;
  const p = parseCoordinate(input.value);
  return p && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? { lat: p.lat, lng: p.lng } : undefined;
}

export function bindCoord(s, id, { file, kind, place } = {}) {
  const input = s.querySelector('#' + id);
  const source = s.querySelector('#' + id + 'Source');
  const gps = s.querySelector('#' + id + 'Gps');
  let revision = 0;
  const changed = (label) => {
    revision++;
    const p = readCoord(input);
    source.textContent = [label, p && !nearTaiwan(p.lat, p.lng) ? '位置不在台灣附近，請確認' : ''].filter(Boolean).join('・');
  };
  const fill = (p, label) => {
    input.value = coordText(p);
    changed(label);
  };
  input.oninput = () => changed('');
  s.querySelector('#' + id + 'Here').onclick = () => {
    if (!navigator.geolocation) return toast('這支裝置無法定位');
    const seq = ++revision;
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (revision === seq) fill({ lat: coords.latitude, lng: coords.longitude }, '目前位置');
    }, () => toast('無法取得位置，請確認定位權限'), { enableHighAccuracy: true, timeout: 12000 });
  };
  if (file && !place) photoGps(file).then((p) => {
    if (!p || revision || !s.isConnected) return;
    if (kind === 'scene') return fill(p, '來自照片');
    source.textContent = '照片裡有位置';
    gps.hidden = false;
    gps.onclick = () => { fill(p, '來自照片'); gps.hidden = true; };
  });
  return input;
}

// 點背景、下拉、Esc 或切換頁面都要釋放縮圖。
export function onDismiss(s, fn) {
  const observer = new MutationObserver(() => {
    if (!s.isConnected) {
      observer.disconnect();
      fn();
    }
  });
  observer.observe(document.body, { childList: true });
}

// 一次選多張：每張一列，縮圖＋說明＋敏感勾選。回傳 [{ file, caption, sensitive }]，取消回傳 null
export function uploadForm(files, { kind, caption = '', placeholder = '照片說明', place = null, markId = null }) {
  const canMark = kind !== 'route';
  const thumbs = files.map((f) => URL.createObjectURL(f));
  return new Promise((resolve) => {
    const s = sheet(`
      <h2>上傳 ${files.length} 張${KIND_LABEL[kind] || ''}照片</h2>
      <p class="muted small">每張可以寫自己的說明${canMark ? '；遺體、傷勢等照片請勾「敏感照片」，全隊看到時會先遮住' : ''}。</p>
      <form id="batchForm">
        <div class="fld" ${files.length === 1 ? 'hidden' : ''}><label for="batchAll">全部套用同一個說明（可留空）</label>
          <div class="cl-row"><input type="text" id="batchAll" placeholder="${esc(placeholder)}" autocomplete="off">
          <button type="button" class="btn small" id="batchApply">套用</button></div></div>
        ${files
          .map(
            (f, i) => `<div class="batch-row">
              <img src="${thumbs[i]}" alt="第 ${i + 1} 張">
              <div class="batch-fields">
                <label for="batchCap${i}" class="small muted">第 ${i + 1} 張・${esc(f.name)}</label>
                <input type="text" id="batchCap${i}" data-cap="${i}" value="${esc(caption)}" placeholder="${esc(placeholder)}" autocomplete="off">
                ${canMark ? coordField({ id: 'coord' + i, value: place, source: place ? '地圖位置' : '' }) : ''}
                ${canMark ? `<label class="check batch-sens"><input type="checkbox" data-sens="${i}"><span>敏感照片</span></label>` : ''}
              </div>
            </div>`
          )
          .join('')}
        <div class="btn-row" style="margin-top:12px">
          <button type="submit" class="btn primary">上傳 ${files.length} 張</button>
          <button type="button" class="btn" id="batchCancel">取消</button>
        </div>
      </form>`);
    const inputs = canMark ? files.map((file, i) => bindCoord(s, 'coord' + i, { file, kind, place })) : [];
    onDismiss(s, () => {
      thumbs.forEach((u) => URL.revokeObjectURL(u));
      resolve(null);
    });
    s.querySelector('#batchApply').onclick = () => {
      const v = s.querySelector('#batchAll').value;
      s.querySelectorAll('[data-cap]').forEach((inp) => (inp.value = v));
    };
    s.querySelector('#batchForm').onsubmit = (e) => {
      e.preventDefault();
      const items = [];
      for (const [i, file] of files.entries()) {
        const p = canMark ? readCoord(inputs[i]) : null;
        if (p === undefined) {
          inputs[i].focus();
          return toast(`第 ${i + 1} 張座標看不懂，請重新輸入`);
        }
        if (!p && markId && !window.confirm(`第 ${i + 1} 張沒有座標，將只留在相簿，不連到標記。確定嗎？`)) return;
        items.push({ file, caption: s.querySelector(`[data-cap="${i}"]`).value.trim(),
          sensitive: !!s.querySelector(`[data-sens="${i}"]`)?.checked, lat: p?.lat ?? null, lng: p?.lng ?? null, markId: p ? markId : null });
      }
      resolve(items);
      closeSheet();
    };
    s.querySelector('#batchCancel').onclick = closeSheet;
  });
}
