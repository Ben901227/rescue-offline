// 案件設定：只跟「目前這個案件」有關的設定（裝備清單、捷徑到無線電與分組、案件資料）。
// 一般設定（帳號、外觀、版本）在 settings.js。
import { esc, toast, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { db } from '../db.js';
import { validateCase } from '../lib/caseSchema.js';
import { saveAndUpload, caps } from '../cloud.js';
import { saveBtn, saveNote } from '../saveStatus.js';
import { showAccess, accessHref, readOnlyBanner } from './caseaccess.js';
import { showAttendance, attendanceHref } from './attendance.js';
import { canUseLine, linechatHref } from './linechat.js';
import { familyCard, showFamilyCount } from './familyform.js';
import { hasHistory, historyHref } from './history.js';
import { ringsOf, parseRings } from '../lib/mapLabels.js';

const newId = () => `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// 把案件的清單轉成可編輯的形式；保留既有 id，讓已勾選的項目在編輯後仍維持勾選
function editable(checklist = []) {
  return checklist.map((g, gi) => ({
    group: g.group || '',
    items: (g.items || []).map((it, ii) => (typeof it === 'string' ? { id: `${gi}-${ii}`, text: it } : { id: it.id || `${gi}-${ii}`, text: it.text || '' })),
  }));
}

const clean = (groups) =>
  groups
    .map((g) => ({ group: g.group.trim(), items: g.items.filter((it) => it.text.trim()).map((it) => ({ id: it.id, text: it.text.trim() })) }))
    .filter((g) => g.group || g.items.length);

// 和開頁時比對有沒有改清單時，兩邊用同樣的格式
const norm = (x) => ({ ...x, checklist: clean(editable(x.checklist || [])) });

export async function render(el, app) {
  // 從案件列表進來時可以指定案件（#/case?id=…）
  const wantId = new URLSearchParams(location.hash.split('?')[1] || '').get('id');
  if (wantId && wantId !== app.current?.id && app.cases.some((x) => x.id === wantId)) await app.select(wantId);
  const c = app.current;
  if (!c) {
    el.innerHTML = `<div class="card empty"><p>尚未選擇案件</p><a class="btn primary" href="#/list">選擇案件</a></div>`;
    return;
  }
  const can = caps(c);
  const attend = showAttendance(c)
    ? `<section class="card"><h2>出勤</h2><div class="link-list"><a href="${attendanceHref(c.id)}">確認誰實際到了哪幾天<span aria-hidden="true">›</span></a></div></section>`
    : '';
  const people = showAccess(c)
    ? `<section class="card"><h2>參與的人</h2><div class="link-list"><a href="${accessHref(c)}">帶隊官、記錄人、參與的人${can.close ? '，以及結案' : can.reopen ? '，以及重新開案' : ''}<span aria-hidden="true">›</span></a></div></section>`
    : '';
  const history = hasHistory(c)
    ? `<section class="card"><h2>修改歷史</h2><div class="link-list"><a href="${historyHref(c)}">誰在什麼時候改了什麼${can.restore ? '，也可以還原' : ''}<span aria-hidden="true">›</span></a></div></section>`
    : '';
  const line = canUseLine(c)
    ? `<section class="card"><h2>LINE 整理</h2><div class="link-list"><a href="${linechatHref(c)}">選群組的聊天記錄，整理成案件欄位<span aria-hidden="true">›</span></a></div></section>`
    : '';
  const family = familyCard(c);
  if (!can.edit) {
    el.innerHTML = `<div class="stack">
      <h1 style="font-size:1.3rem">案件設定</h1>
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      ${readOnlyBanner(c)}
      ${people}
      ${attend}
      ${family}
      ${can.read ? history : ''}
      <div class="btn-row">${can.debrief ? `<a class="btn" href="#/edit?id=${encodeURIComponent(c.id)}&sec=debrief">補寫行後檢討</a>` : ''}<a class="btn" href="#/summary">回案件摘要</a><a class="btn" href="#/list">切換案件</a></div>
    </div>`;
    showFamilyCount(el, c);
    return;
  }
  const editHref = (sec) => `#/edit?id=${encodeURIComponent(c.id)}${sec ? `&sec=${sec}` : ''}`;
  el.innerHTML = `
    <div class="stack">
      <h1 style="font-size:1.3rem">案件設定</h1>
      <p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      <section class="card">
        <h2>案件資料</h2>
        <div class="link-list">
          <a href="${editHref('basic')}">基本資料、狀態、指揮所<span aria-hidden="true">›</span></a>
          <a href="${editHref('teams')}">無線電頻道與任務分組<span aria-hidden="true">›</span></a>
          <a href="${editHref('subject,clothing')}">失聯者、穿著與照片<span aria-hidden="true">›</span></a>
          <a href="${editHref('area')}">搜索範圍與地圖標記<span aria-hidden="true">›</span></a>
          <a href="${editHref('')}">全部欄位<span aria-hidden="true">›</span></a>
        </div>
      </section>
      ${people}
      ${attend}
      ${line}
      ${family}
      ${history}
      <section class="card" id="ringCard">
        <h2>IPP 距離圈</h2>
        <p class="muted small">搜索中、暫停的案件，地圖上會以 IPP 為圓心畫這些圈。填半徑（公里），用逗號隔開；留空就不畫。</p>
        <div class="cl-row" style="margin-top:10px">
          <input type="text" id="ringIn" value="${esc(ringsOf(c).join(', '))}" placeholder="例如：1.6, 3" aria-label="距離圈半徑（公里）">
          <span class="muted">km</span>
        </div>
        <div class="btn-row" style="margin-top:10px">${saveBtn('saveRings', c)}</div>
        ${saveNote('margin-top:6px', c)}
      </section>
      <section class="card" id="clCard"></section>
      <div class="btn-row"><a class="btn" href="#/list">切換案件</a><a class="btn" href="#/settings">${icon('settings')}一般設定</a></div>
    </div>`;

  showFamilyCount(el, c);
  let ringBase = await db.get('cases', c.id); // 開頁時的版本，儲存時用來判斷隊友有沒有也改
  const ringBtn = el.querySelector('#saveRings');
  ringBtn.onclick = async () => {
    const p = parseRings(el.querySelector('#ringIn').value);
    if (p.error) return toast(p.error, 4000);
    const b = ringBtn;
    b.disabled = true;
    if (!ringBase) {
      b.disabled = false;
      return toast('找不到這個案件，請點頂部案件名稱重新選擇。');
    }
    const ringCard = el.querySelector('#ringCard');
    ringCard.inert = true; // 存完會換成存好的值，儲存中先不讓人改
    const r = await saveAndUpload({ ...ringBase, ipp: { ...ringBase.ipp, rings: p.rings } }, undefined, { base: ringBase }).finally(() => {
      ringCard.inert = false;
      b.disabled = false;
    });
    if (r.blocked) return toast(r.reason, 6000);
    ringBase = (await db.get('cases', c.id)) || ringBase;
    await app.reload();
    el.querySelector('#ringIn').value = ringsOf(ringBase).join(', ');
    toast(r.uploaded ? '已儲存並上傳，地圖已更新' : r.reason, r.uploaded ? 2400 : 6000);
  };

  const card = el.querySelector('#clCard');
  if (!c) {
    card.innerHTML = '<h2>裝備清單</h2><p class="muted">請先匯入或選擇案件。</p>';
    return;
  }

  let raw = await db.get('cases', c.id);
  if (!raw) {
    card.innerHTML = '<h2>裝備清單</h2><p class="muted">找不到這個案件，請點頂部案件名稱重新選擇。</p>';
    return;
  }
  let groups = editable(raw.checklist);
  const others = app.cases.filter((x) => x.id !== c.id && x.checklist.length);

  const draw = () => {
    card.innerHTML = `
      <h2>裝備清單：${esc(c.meta.name)}</h2>
      <p class="muted small">依案件調整裝備清單。</p>
      <div class="btn-row" style="margin-top:10px">
        <select id="copyFrom" style="flex:1">
          <option value="">從範本或其他案件複製…</option>
          <option value="__template">東搜預設清單</option>
          ${others.map((o) => `<option value="${esc(o.id)}">${esc(o.meta.name)}</option>`).join('')}
        </select>
      </div>
      <div id="groups">
        ${groups
          .map(
            (g, gi) => `
          <div class="cl-group" data-g="${gi}">
            <div class="cl-row">
              <input type="text" class="cl-title" data-g="${gi}" value="${esc(g.group)}" placeholder="分類名稱，例如：公裝">
              <button class="btn small" data-act="gup" data-g="${gi}" aria-label="分類上移" ${gi === 0 ? 'disabled' : ''}>${icon('up')}</button>
              <button class="btn small danger" data-act="gdel" data-g="${gi}" aria-label="刪除分類">${icon('x')}</button>
            </div>
            ${g.items
              .map(
                (it, ii) => `
              <div class="cl-row cl-item">
                <input type="text" data-g="${gi}" data-i="${ii}" value="${esc(it.text)}" placeholder="裝備項目">
                <button class="btn small" data-act="up" data-g="${gi}" data-i="${ii}" aria-label="上移" ${ii === 0 ? 'disabled' : ''}>${icon('up')}</button>
                <button class="btn small danger" data-act="del" data-g="${gi}" data-i="${ii}" aria-label="刪除">${icon('x')}</button>
              </div>`
              )
              .join('')}
            <button class="btn small" data-act="add" data-g="${gi}" style="margin:6px 0 0 14px">${icon('plus', { size: 18 })}新增項目</button>
          </div>`
          )
          .join('')}
      </div>
      <button class="btn" data-act="gadd" style="width:100%;margin-top:12px">${icon('plus', { size: 18 })}新增分類</button>
      <div class="btn-row" style="margin-top:14px">
        ${saveBtn('saveCl', c)}
      </div>
      ${saveNote('margin-top:6px', c)}`;
  };
  draw();

  const focusLast = (gi) => {
    const inputs = card.querySelectorAll(`.cl-item input[data-g="${gi}"]`);
    inputs[inputs.length - 1]?.focus();
  };

  card.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.g == null) return;
    const g = groups[+t.dataset.g];
    if (t.classList.contains('cl-title')) g.group = t.value;
    else if (t.dataset.i != null) g.items[+t.dataset.i].text = t.value;
  });

  card.addEventListener('keydown', (e) => {
    // 在項目上按 Enter 直接新增下一項
    if (e.key === 'Enter' && e.target.dataset.i != null) {
      e.preventDefault();
      const gi = +e.target.dataset.g;
      groups[gi].items.splice(+e.target.dataset.i + 1, 0, { id: newId(), text: '' });
      draw();
      card.querySelectorAll(`.cl-item input[data-g="${gi}"]`)[+e.target.dataset.i + 1]?.focus();
    }
  });

  card.addEventListener('change', async (e) => {
    if (e.target.id !== 'copyFrom' || !e.target.value) return;
    let src;
    if (e.target.value === '__template') {
      try {
        src = (await fetch('cases/template.json').then((r) => r.json())).checklist;
      } catch {
        return toast('無法載入預設清單');
      }
    } else {
      src = (await db.get('cases', e.target.value)).checklist;
    }
    if (groups.some((g) => g.items.length) && !(await confirmBox('用選取的清單取代目前內容？'))) return draw();
    groups = editable(src).map((g) => ({ ...g, items: g.items.map((it) => ({ ...it, id: newId() })) }));
    draw();
  });

  card.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const gi = b.dataset.g != null ? +b.dataset.g : null;
    const ii = b.dataset.i != null ? +b.dataset.i : null;
    switch (b.dataset.act) {
      case 'add':
        groups[gi].items.push({ id: newId(), text: '' });
        draw();
        focusLast(gi);
        return;
      case 'del':
        groups[gi].items.splice(ii, 1);
        return draw();
      case 'up':
        [groups[gi].items[ii - 1], groups[gi].items[ii]] = [groups[gi].items[ii], groups[gi].items[ii - 1]];
        return draw();
      case 'gadd':
        groups.push({ group: '', items: [{ id: newId(), text: '' }] });
        draw();
        card.querySelectorAll('.cl-title')[groups.length - 1]?.focus();
        return;
      case 'gdel':
        if (groups[gi].items.some((it) => it.text.trim()) && !(await confirmBox(`刪除「${groups[gi].group || '未命名'}」整個分類？`))) return;
        groups.splice(gi, 1);
        return draw();
      case 'gup':
        [groups[gi - 1], groups[gi]] = [groups[gi], groups[gi - 1]];
        return draw();
    }

    if (b.id !== 'saveCl') return;
    const out = { ...raw, checklist: clean(groups) };
    const errors = validateCase(out);
    if (errors.length) return toast(errors.join('；'), 4000);
    b.disabled = true;
    card.inert = true; // 存完會換成存好的版本，儲存中先不讓人改，免得剛打的字不見
    const r = await saveAndUpload(out, undefined, { base: raw, norm }).finally(() => {
      card.inert = false;
      b.disabled = false;
    });
    if (r.blocked) return toast(r.reason, 6000);
    raw = (await db.get('cases', c.id)) || raw;
    // 畫面換成存好的版本（可能包含隊友的修改），下次才不會把舊的清單當成自己改的
    groups = editable(raw.checklist);
    draw();
    await app.reload();
    toast(r.uploaded ? '已儲存並上傳，任務頁已更新' : r.reason, r.uploaded ? 2400 : 6000);
  });
}
