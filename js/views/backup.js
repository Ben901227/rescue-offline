// 案件備份（幹部以上）：#/backup?id=… 匯出單一案件的備份 JSON；#/backup 匯出全部案件的 zip。
// 備份檔可以用 #/admin 的「匯入案件 JSON」原樣還原（runImport 也在這裡）。
// 和 Word／PDF 的「存檔版」不同：那是給人看的文件，這是給 App 或其他系統讀回去的資料。
import * as log from '../log.js';
import { esc, toast, downloadFile, pickFile, sheet, closeSheet } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { isStaff, inPractice, state as cloud } from '../cloud.js';
import { exportCase, exportAll, openBackupFile, importBackup, MAX_CASE_BYTES } from '../caseBackup.js';
import { validateBackup, parseBackup, contentsLines, missingParts, PART_LABEL, PRIVACY_NOTICE, NEVER_INCLUDED } from '../lib/caseBackup.js';

let renderToken = 0;
const li = (lines) => lines.map((l) => `<li>${esc(l)}</li>`).join('');
const TOO_BIG = '這個案件的備份超過 400 MB，App 沒辦法再讀回來。資料都在檔案裡，但要用 App 還原的話，請取消「包含照片」另外再匯出一份。';
const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export async function render(el) {
  const token = ++renderToken;
  if (!isStaff()) {
    // 剛開啟 App 時角色還在讀取，讀到後 app.js 會重畫這頁
    const checking = cloud.user && !cloud.role && cloud.status !== 'signed-out';
    el.innerHTML = `<div class="card empty"><p>${checking ? '確認權限中…' : '只有幹部和管理員可以匯出案件'}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const id = new URLSearchParams(location.hash.split('?')[1] || '').get('id');
  const all = !id;
  const raw = id ? await db.get('cases', id) : null;
  const list = all ? await db.all('cases') : [];
  if (token !== renderToken) return;
  if (id && !raw) {
    el.innerHTML = `<div class="card empty"><p>找不到這個案件</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const localOnly = all ? list.filter((c) => c._sync?.source !== 'cloud').length : raw._sync?.source !== 'cloud' ? 1 : 0;
  if (all && !list.length) {
    el.innerHTML = `<div class="card empty"><p>這支手機上還沒有案件</p><a class="btn" href="#/admin">回管理頁</a></div>`;
    return;
  }
  const stale = !navigator.onLine || cloud.status !== 'synced';

  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);
  root.innerHTML = `
    <h1 style="font-size:1.3rem">${all ? `匯出全部案件備份（${list.length} 個）` : `匯出備份檔：${esc(raw.meta?.name || id)}`}</h1>
    <section class="card stack">
      <p><b style="color:var(--danger)">${esc(PRIVACY_NOTICE)}</b></p>
      <p class="small">備份檔是給 App 讀回去的資料（JSON），不是給人看的文件；要給人看請用「匯出（協勤紀錄／存檔）」。${all ? '全部案件會包成一個 zip，裡面每個案件一個 JSON，另有一份「說明.txt」。' : ''}哪天要換系統或還原，幹部或管理員到 ⚙︎ 設定，按「匯出與匯入案件」（管理員是「管理成員與使用記錄」），在「匯入案件 JSON」選這個檔，就能放回雲端。</p>
      ${stale ? `<p class="small" style="color:var(--danger)">${navigator.onLine ? '雲端還沒同步完成' : '目前離線'}：只能匯出手機上已有的資料，可能不是最新、也可能不完整。建議連上網路、同步完成後再匯出。</p>` : ''}
      ${localOnly ? `<p class="small muted">${all ? `其中 ${localOnly} 個案件只在這支手機（沒上傳雲端），` : '這個案件只在這支手機（沒上傳雲端），'}沒有全隊標記、握手範圍與照片，只會匯出案件資料、路線與這支手機上的航跡。</p>` : ''}
    </section>
    <section class="card">
      <h2>備份包含</h2>
      <ul class="small" style="margin:6px 0 0 1.2em">
        <li>案件全部欄位（失聯者、通報人、行程、分組、搜救紀錄、發現經過等）與搜救路線</li>
        <li>全隊標記（不含手機私人點）</li>
        <li>分享給全隊的航跡，以及這支手機上還沒分享的航跡</li>
        <li>握手範圍（算好的範圍，不含原始地形檔）</li>
        <li>照片原圖與縮圖（下面可以選擇不放）</li>
      </ul>
      <h2 style="margin-top:12px">備份不包含</h2>
      <ul class="small" style="margin:6px 0 0 1.2em">${li(NEVER_INCLUDED)}</ul>
      <p class="small muted" style="margin-top:10px">照片多的話檔案很大（一張約 0.5 MB），整理時也會把照片下載到這台裝置的離線空間。請用電腦做；手機空間不夠時可能中途停掉。</p>
      <label class="check" style="margin-top:8px"><input type="checkbox" id="bkPhotos" checked><span>包含照片<br><span class="muted small">不勾檔案會小很多，但<b>還原後沒有照片</b>，這樣的檔不是完整備份。</span></span></label>
      <div class="btn-row" style="margin-top:10px">
        <button type="button" class="btn primary" id="bkGo">${icon('download', { size: 18 })}${all ? '下載全部案件（zip）' : '下載備份檔（JSON）'}</button>
        <a class="btn" href="${all ? '#/admin' : '#/list'}">返回</a>
      </div>
      <p class="small muted" id="bkProgress" aria-live="polite" style="margin-top:8px"></p>
    </section>
    <section class="card hidden" id="bkResult"></section>`;

  const btn = root.querySelector('#bkGo');
  const progress = root.querySelector('#bkProgress');
  const result = root.querySelector('#bkResult');
  btn.onclick = async () => {
    const withPhotos = root.querySelector('#bkPhotos').checked;
    btn.disabled = true;
    result.classList.add('hidden');
    try {
      let html;
      if (all) {
        const r = await exportAll({ withPhotos }, (i, n, name) => {
          progress.textContent = `整理中… ${i}／${n}「${name}」`;
        });
        if (token !== renderToken) return;
        if (!r.items.length) throw new Error('沒有任何案件匯出成功');
        downloadFile(r.name, r.blob, 'application/zip');
        const lacking = r.items.filter((it) => it.missing.length);
        html = `<h2>已下載 ${esc(r.name)}（${size(r.blob.size)}）</h2>
          <p class="small">${r.items.length} 個案件${r.failed.length ? `，<b style="color:var(--danger)">${r.failed.length} 個失敗</b>` : ''}。</p>
          ${r.failed.length ? `<ul class="small" style="margin:6px 0 0 1.2em;color:var(--danger)">${li(r.failed.map((f) => `${f.name}：${f.reason}`))}</ul>` : ''}
          ${lacking.length ? `<p class="small" style="margin-top:8px;color:var(--danger)"><b>下面這些案件的備份不完整：</b></p><ul class="small" style="margin:6px 0 0 1.2em">${li(lacking.map((it) => `${it.name}：${it.missing.map((k) => PART_LABEL[k]).join('、')}不完整或沒放`))}</ul>` : '<p class="small">沒有發現缺漏。</p>'}
          ${r.items.some((it) => it.tooBig) ? `<p class="small" style="margin-top:8px;color:var(--danger)"><b>${esc(r.items.filter((it) => it.tooBig).map((it) => it.name).join('、'))}：${TOO_BIG}</b></p>` : ''}
          <p class="small muted" style="margin-top:8px">每個案件各有什麼，寫在 zip 裡的「說明.txt」。</p>`;
      } else {
        progress.textContent = '整理中…';
        const r = await exportCase(id, { withPhotos });
        if (token !== renderToken) return;
        downloadFile(r.name, r.blob, 'application/json');
        const missing = r.missing;
        html = `<h2>已下載 ${esc(r.name)}（${size(r.blob.size)}）</h2>
          <ul class="small" style="margin:6px 0 0 1.2em">${li(r.lines)}</ul>
          ${r.blob.size > MAX_CASE_BYTES ? `<p class="small" style="margin-top:8px;color:var(--danger)"><b>${TOO_BIG}</b></p>` : ''}
          ${missing.length ? `<p class="small" style="margin-top:8px;color:var(--danger)"><b>這份不是完整備份</b>：${missing.map((k) => PART_LABEL[k]).join('、')}不完整或沒放。</p>` : ''}`;
      }
      result.innerHTML = `${html}<p class="small" style="margin-top:8px"><b>${esc(PRIVACY_NOTICE)}</b></p>`;
      result.classList.remove('hidden');
      result.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      progress.textContent = '';
      toast('已下載備份檔');
    } catch (e) {
      log.warn('匯出', '備份失敗', e.message);
      progress.textContent = '';
      toast(`備份失敗：${e.message}`, 6000);
    } finally {
      btn.disabled = false;
    }
  };
}

export function destroy() {
  renderToken++;
  closeSheet();
}

// 底部面板：標題、內文、確定／取消。回傳 true／false
function confirmSheet(title, bodyHtml, ok) {
  return new Promise((resolve) => {
    const s = sheet(`<h2>${esc(title)}</h2>${bodyHtml}
      <div class="btn-row" style="margin-top:14px">
        <button type="button" class="btn primary" id="imOk">${esc(ok)}</button>
        <button type="button" class="btn" id="imCancel">取消</button>
      </div>`);
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      closeSheet();
      resolve(v);
    };
    s.querySelector('#imOk').onclick = () => finish(true);
    s.querySelector('#imCancel').onclick = () => finish(false);
    document.querySelector('.sheet-backdrop')?.addEventListener('click', () => finish(false));
  });
}

// 檔案裡資料不完整或重複、會被略過的筆數
function skippedText(p) {
  const bits = Object.entries(p.skipped).map(([k, n]) => `${PART_LABEL[k]} ${n} 筆`);
  return bits.length ? `；有 ${bits.join('、')}資料不完整，會略過` : '';
}

// 多個案件一起匯入時，每個案件一行的簡短內容
function brief(data) {
  const p = parseBackup(data);
  const missing = missingParts(data);
  return `路線 ${(p.caseData.routes || []).length}・航跡 ${p.tracks.length}・握手範圍 ${p.handshakes.length}・全隊標記 ${p.marks.length}${p.marks.length ? '（新還原的標記由還原者取得刪除權，原作者僅供記錄）' : ''}・照片 ${p.photos.length}${missing.length ? `；備份時${missing.map((k) => PART_LABEL[k]).join('、')}不完整或沒放` : ''}${skippedText(p)}`;
}

// 「匯入案件 JSON」：舊格式的案件 JSON、單一案件備份、全部案件備份 zip 都能選。
// 大檔不能整包放在記憶體：先一個一個讀出來看內容（只留摘要），確認後再一個一個讀出來匯入。
export async function runImport(app) {
  // 備份檔多半是正式案件（含個資），練習模式下匯入會變成學員看得到的練習資料
  if (cloud.user && inPractice()) return toast('練習模式下不能匯入案件備份。請先到「案件」頁關掉練習模式', 6000);
  const file = await pickFile('.json,.zip,application/json,application/zip');
  if (!file) return;
  let entries;
  try {
    entries = await openBackupFile(file);
  } catch (e) {
    return toast(e.message, 6000);
  }
  const existing = new Set((await db.keys('cases')).map(String));
  const seenIds = new Set();
  const good = [];
  const bad = [];
  for (const [i, entry] of entries.entries()) {
    if (entries.length > 1) toast(`檢查檔案內容… ${i + 1}／${entries.length}`, 30000);
    try {
      const data = await entry.load();
      const errors = validateBackup(data);
      if (errors.length) throw new Error(errors.join('；'));
      // 同一個 zip 裡代號重複的，只匯入第一個
      if (seenIds.has(data.id)) throw new Error(`案件代號「${data.id}」和前面的檔重複`);
      seenIds.add(data.id);
      const skipped = skippedText(parseBackup(data));
      good.push({ entry, id: data.id, name: data.meta.name, lines: contentsLines(data), brief: brief(data), skipped, overwrite: existing.has(data.id) });
    } catch (e) {
      bad.push({ file: entry.file, error: e.message });
    }
  }
  if (!good.length) return toast(entries.length === 1 ? bad[0].error : `沒有可以匯入的案件：${bad[0].error}`, 6000);

  const overwrite = good.filter((it) => it.overwrite);
  const one = good.length === 1 ? good[0] : null;
  const body = `
    ${one ? `<ul class="small" style="margin:6px 0 0 1.2em">${li(one.lines)}</ul>${one.skipped ? `<p class="small" style="margin-top:6px;color:var(--danger)">${esc(one.skipped.slice(1))}</p>` : ''}` : `<ul class="small" style="margin:6px 0 0 1.2em">${li(good.map((it) => `${it.name}（${it.brief}）`))}</ul>`}
    ${overwrite.length ? `<p class="small" style="margin-top:8px;color:var(--danger)"><b>會覆蓋現有的案件</b>：${esc(overwrite.map((it) => it.name).join('、'))}。案件資料與路線換成檔案裡的；已經在雲端的航跡、全隊標記、握手範圍、照片不會動，只補上缺的。</p>` : ''}
    ${bad.length ? `<p class="small" style="margin-top:8px;color:var(--danger)">有 ${bad.length} 個檔有問題，會略過：</p><ul class="small" style="margin:6px 0 0 1.2em">${li(bad.map((it) => `${it.file}：${it.error}`))}</ul>` : ''}
    <p class="small muted" style="margin-top:8px">匯入後全隊同步都會看到。還原的航跡、全隊標記、握手範圍、照片，上傳者會記成你的帳號；原本只在手機上、沒分享的航跡，還原後會變成全隊都看得到。${good.length > 1 ? '案件會一個一個匯入，中途請不要關掉這一頁；萬一中斷，再匯入同一個檔就會接著補完。' : ''}</p>`;
  if (!(await confirmSheet(one ? `匯入「${one.name}」到雲端？` : `匯入 ${good.length} 個案件到雲端？`, body, '匯入'))) return;

  const results = [];
  for (const [i, it] of good.entries()) {
    try {
      const data = await it.entry.load();
      results.push(await importBackup(data, (text) => toast(good.length > 1 ? `（${i + 1}／${good.length}）${text}` : text, 30000)));
    } catch (e) {
      log.warn('匯入', `「${it.name}」匯入失敗`, e.message);
      results.push({ name: it.name, uploaded: false, reason: e.message, parts: null });
    }
  }
  await app.reload();
  const line = (r) => {
    if (!r.uploaded) return `${r.name}：沒有完成。${r.reason || ''}`;
    if (!r.parts) return `${r.name}：已匯入`;
    const bits = Object.entries(r.parts)
      .filter(([, p]) => p.added + p.skipped + p.pending + p.failed > 0)
      .map(([k, p]) => `${PART_LABEL[k]}新增 ${p.added}${p.skipped ? `、已存在略過 ${p.skipped}` : ''}${p.pending ? `、還在上傳 ${p.pending}（網路慢，連線穩定後會自己完成）` : ''}${p.failed ? `、失敗 ${p.failed}（${p.errors.join('；')}）` : ''}`);
    return `${r.name}：已匯入。${bits.join('；')}`;
  };
  const trouble = results.some((r) => !r.uploaded || (r.parts && Object.values(r.parts).some((p) => p.failed)));
  if (results.length === 1 && !results[0].parts) return toast(results[0].uploaded ? `已匯入「${results[0].name}」` : results[0].reason, 5000);
  toast(trouble ? '匯入結束，有些沒有完成' : '匯入完成');
  sheet(`<h2>${trouble ? '匯入結束，有些沒有完成' : '匯入完成'}</h2><ul class="small" style="margin:6px 0 0 1.2em">${li(results.map(line))}</ul>
    <div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="imDone">好</button></div>`).querySelector('#imDone').onclick = closeSheet;
}
