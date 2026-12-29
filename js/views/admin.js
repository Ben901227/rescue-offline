// 管理頁：成員名單、各手機的使用記錄、清空練習資料（只有管理員）；案件備份的匯出與匯入（幹部以上）。
// 真正的權限檢查在 firestore.rules；這裡只是不讓沒有權限的人看到操作介面。
import { esc, toast, copyText, pickFile, sheet, closeSheet, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { state, isAdmin, isStaff, ROLE_LABEL as ROLE, listMembers, setMember, addMembers, listLogs, newerLogs, logText, clearPractice } from '../cloud.js';
import { parseMemberText, planImport, decodeMemberFile, MAX_BATCH, NOT_SENT, batchSummary } from '../lib/memberImport.js';
import { runImport } from './backup.js';
import { fmtStamp } from '../lib/logFormat.js';
import { removeAccount } from '../bind.js';
import { bindAdmin } from './bind.js';
import { rateAdmin } from './attendance.js';
import { pushAdmin } from './push.js';
import { addBlocked, memberMatches, countByRole, logErrors, logScope, loadMoreLogs, logMatches, countLogs, paginate } from '../lib/adminLists.js';

// 名單上的按鈕：按了改成哪個身分。管理員只有第一位，其他原有的管理員可以改成幹部
const NEXT_ROLE = { admin: ['staff', '改成幹部'], staff: ['member', '改成隊員'], member: ['staff', '設為幹部'] };
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// 學員到期日：預設 7 天後；到期日當天 23:59 前都還能用
const defaultExpiry = () => ymd(new Date(Date.now() + 7 * 86400000));
const endOfDay = (s) => new Date(`${s}T23:59:59`);
const expiryText = (m) => {
  const t = m.expiresAt?.toDate?.();
  if (!t) return '不會到期';
  return t < new Date() ? `已到期（${ymd(t)}）` : `到 ${ymd(t)}`;
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 備份與還原：幹部和管理員都有
const BACKUP_SECTIONS = () => `<section class="card">
      <h2>匯出案件備份</h2>
      <p class="muted small">把案件資料完整帶走：每個案件一個 JSON（含路線、航跡、握手範圍、照片），之後可以用下面的「匯入案件 JSON」放回來。單一案件：到案件目錄按案件右邊的「⋯」→「匯出備份檔」。</p>
      <div class="btn-row" style="margin-top:10px"><a class="btn" href="#/backup">${icon('download', { size: 18 })}匯出全部案件</a></div>
    </section>
    <section class="card">
      <h2>匯入案件 JSON</h2>
      <p class="muted small">把案件檔搬進雲端：這裡匯出的備份檔（單一 JSON 或全部案件的 zip），或舊的案件 JSON 都可以。同代號的案件，案件資料與路線會被覆蓋；已經在雲端的航跡、握手範圍、照片不會動，只補上缺的。</p>
      <div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="importBtn">選擇 JSON 或 zip 檔</button></div>
    </section>`;

export async function render(el, app) {
  if (!state.user || !isStaff()) {
    // 剛開啟 App 時角色還在讀取，讀到後 app.js 會重畫這頁
    const checking = state.user && !state.role && state.status !== 'signed-out';
    el.innerHTML = `<div class="card empty"><p>${checking ? '確認權限中…' : '只有幹部和管理員可以使用這一頁。'}</p><a class="btn" href="#/settings">回一般設定</a></div>`;
    return;
  }
  const root = document.createElement('div');
  root.className = 'stack';
  el.replaceChildren(root);
  if (!isAdmin()) {
    root.innerHTML = `<h1 style="font-size:1.3rem">匯出與匯入案件</h1>${BACKUP_SECTIONS()}`;
    root.querySelector('#importBtn').onclick = () => runImport(app);
    return;
  }
  root.innerHTML = `
    <h1 style="font-size:1.3rem">管理</h1>
    <section class="card">
      <h2>成員名單</h2>
      <p class="muted small">只有名單上的 Google 帳號能登入看到案件。移除後，對方的手機下次連線時就讀不到，並會清除手機上的雲端資料。</p>
      <details class="fold add-fold" id="addFold">
        <summary><b>${icon('plus', { size: 18 })}加入成員</b></summary>
        <div class="fold-body">
      <form id="addForm" class="stack">
        <div class="fld"><label for="mEmail">Gmail</label><input type="text" id="mEmail" inputmode="email" autocomplete="off" placeholder="example@gmail.com"></div>
        <div class="fld"><label for="mName">名字（選填）</label><input type="text" id="mName" placeholder="例如：王小明"><small>只用來在這份名單上認出是誰，不影響登入與權限</small></div>
        <div class="seg" role="group" aria-label="角色">
          <button type="button" class="btn small" data-role="member" aria-pressed="true">隊員</button>
          <button type="button" class="btn small" data-role="staff" aria-pressed="false">幹部</button>
          <button type="button" class="btn small" data-role="trainee" aria-pressed="false">學員</button>
        </div>
        <p class="muted small" id="staffHint" hidden>幹部看得到全部案件，也能匯出和還原案件、刪除別人的照片和航跡；不能管理名單、刪除案件或看使用記錄。</p>
        <div class="fld" id="expiryFld" hidden><label for="mExpiry">學員可以用到哪一天</label><input type="date" id="mExpiry" min="${ymd(new Date())}"><small>學員只看得到上課用的練習資料，看不到正式案件。過了這天就不能再用</small></div>
        <button type="submit" class="btn primary">${icon('plus', { size: 18 })}加入成員</button>
      </form>
      <div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="batchBtn">批次加入成員…</button></div>
        </div>
      </details>
      <div class="list-tools">
        <input type="search" id="memSearch" placeholder="搜尋名字或 email" aria-label="搜尋成員">
        <div class="seg" role="group" aria-label="依角色篩選" id="memFilter"></div>
      </div>
      <ul class="member-list" id="members" style="margin-top:4px"><li class="muted">讀取中…</li></ul>
      <nav class="pager" id="memPager" aria-label="成員名單分頁" hidden>
        <button type="button" class="btn small" data-step="-1">上一頁</button>
        <span class="small" aria-live="polite"></span>
        <button type="button" class="btn small" data-step="1">下一頁</button>
      </nav>
    </section>
    <section class="card" id="bindBox"></section>
    <section class="card">
      <h2>名冊、積分與效期</h2>
      <p class="muted small">名冊和上面的成員名單不同：成員名單決定誰能登入，名冊記的是每個人的期別、積分和效期。</p>
      <div class="btn-row" style="margin-top:10px"><a class="btn" href="#/people">人員名單、結算</a><a class="btn" href="#/activity">登記活動</a></div>
    </section>
    <section class="card" id="rateBox"></section>
    <section class="card" id="pushBox" hidden></section>
    <section class="card">
      <h2>練習資料（上課用）</h2>
      <p class="muted small">學員看到和修改的都是另一份練習資料，和正式案件完全分開。想先準備上課用的範例案件，到「案件」頁打開「練習模式」再新增。上完課可以在這裡一次清空。</p>
      <div class="btn-row" style="margin-top:10px"><button type="button" class="btn danger" id="clearPractice">清空練習資料…</button></div>
      <p class="muted small" id="clearMsg" style="margin-top:8px" aria-live="polite"></p>
    </section>
    <section class="card">
      <h2>使用記錄</h2>
      <p class="muted small">每支手機的記錄，連線時自動上傳（最多每 10 分鐘一次）。</p>
      <div class="list-tools">
        <input type="search" id="logSearch" placeholder="搜尋帳號、手機型號或版本" aria-label="搜尋使用記錄">
        <div class="seg" role="group" aria-label="篩選使用記錄" id="logFilter"></div>
      </div>
      <p class="muted small" id="logScope" style="margin-top:8px" aria-live="polite" hidden></p>
      <ul class="member-list" id="logs" style="margin-top:4px"><li class="muted">讀取中…</li></ul>
      <nav class="pager" id="logPager" aria-label="使用記錄分頁" hidden>
        <button type="button" class="btn small" data-step="-1">上一頁</button>
        <span class="small" aria-live="polite"></span>
        <button type="button" class="btn small" data-step="1">下一頁</button>
      </nav>
      <div class="btn-row" id="logMoreRow" style="margin-top:10px" hidden><button type="button" class="btn" id="logMore">載入更多</button></div>
    </section>
${BACKUP_SECTIONS()}`;

  let role = 'member';
  root.querySelectorAll('[data-role]').forEach((b) => {
    b.onclick = () => {
      role = b.dataset.role;
      root.querySelectorAll('[data-role]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      const fld = root.querySelector('#expiryFld');
      fld.hidden = role !== 'trainee';
      root.querySelector('#staffHint').hidden = role !== 'staff';
      if (role === 'trainee' && !root.querySelector('#mExpiry').value) root.querySelector('#mExpiry').value = defaultExpiry();
    };
  });

  // 上一頁／下一頁：只有一頁時整列藏起來
  const drawPager = (nav, { page, pages, total }, unit) => {
    nav.hidden = pages <= 1;
    nav.querySelector('span').textContent = `第 ${page} / ${pages} 頁・共 ${total} ${unit}`;
    const [prev, next] = nav.querySelectorAll('button');
    const focused = nav.contains(document.activeElement);
    prev.disabled = page <= 1;
    next.disabled = page >= pages;
    // 翻到頭尾時按鈕會停用，鍵盤焦點移到另一顆，不要掉回頁面最上面
    if (focused && !nav.hidden && document.activeElement.disabled !== false) (next.disabled ? prev : next).focus({ preventScroll: true });
  };
  // 翻頁後把按鈕留在手指按的位置，可以連續按
  const onPager = (nav, state, redraw) => {
    nav.onclick = (e) => {
      const step = Number(e.target.closest('[data-step]')?.dataset.step);
      if (!step) return;
      const y = nav.getBoundingClientRect().top;
      state.page += step;
      redraw();
      scrollBy({ top: nav.getBoundingClientRect().top - y, behavior: 'instant' });
    };
  };
  // 篩選按鈕會重畫（數字要更新），鍵盤焦點留在剛按的那顆
  const drawFilters = (box, html) => {
    const had = box.contains(document.activeElement);
    box.innerHTML = html;
    if (had) box.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  };

  // 成員名單：讀一次，搜尋、篩選、分頁都在手機上做
  const memState = { list: null, q: '', role: 'all', page: 1, error: '' };
  const MEM_FILTERS = [['all', '全部'], ['admin', '管理員'], ['staff', '幹部'], ['member', '隊員'], ['trainee', '學員']];
  const memberRow = (m) => `<li>
            <div style="flex:1;min-width:0"><b>${esc(m.name || m.googleName || m.email.split('@')[0])}</b>${!m.name && m.googleName ? ' <span class="muted small" style="white-space:nowrap">（Google 名字）</span>' : ''} <span class="chip ${['admin', 'staff'].includes(m.role) ? 'warn' : m.role === 'trainee' ? 'practice' : 'muted'}">${ROLE[m.role] || m.role}</span>${m.tester ? ' <span class="chip">測試人員</span>' : ''}
              <br><span class="muted small mono">${esc(m.email)}</span>${m.role === 'trainee' ? `<br><span class="muted small">${esc(expiryText(m))}</span>` : ''}</div>
            ${m.owner ? '<span class="muted small">第一位管理員</span>' : `${NEXT_ROLE[m.role] && m.email !== state.user.email.toLowerCase() ? `<button type="button" class="btn small" data-act="role" data-email="${esc(m.email)}" data-from="${m.role}" data-next="${NEXT_ROLE[m.role][0]}">${NEXT_ROLE[m.role][1]}</button>` : ''}
              <button type="button" class="btn small danger" data-act="remove" data-email="${esc(m.email)}" aria-label="移除 ${esc(m.email)}">${icon('x')}</button>`}
          </li>`;
  const renderMembers = () => {
    const ul = root.querySelector('#members');
    const nav = root.querySelector('#memPager');
    if (!memState.list && !memState.error) return; // 還在讀取
    const counts = countByRole((memState.list || []).filter((m) => memberMatches(m, { q: memState.q })));
    drawFilters(
      root.querySelector('#memFilter'),
      MEM_FILTERS.map(([k, label]) => `<button type="button" class="btn small" data-mrole="${k}" aria-pressed="${k === memState.role}"><span>${label} <span class="cnt">${counts[k]}</span></span></button>`).join('')
    );
    root.querySelector('#memSearch').closest('.list-tools').hidden = !!memState.error;
    if (memState.error) {
      ul.innerHTML = `<li class="muted">讀不到成員名單：${esc(memState.error)}</li>`;
      nav.hidden = true;
      return;
    }
    const pg = paginate(memState.list.filter((m) => memberMatches(m, memState)), memState.page);
    memState.page = pg.page;
    ul.innerHTML = pg.total
      ? pg.items.map(memberRow).join('')
      : `<li class="muted">${memState.list.length ? '沒有符合的成員' : '名單是空的'}</li>`;
    drawPager(nav, pg, '位');
  };
  const drawMembers = async () => {
    try {
      memState.list = await listMembers();
      memState.error = '';
    } catch (e) {
      memState.error = e.message;
    }
    renderMembers();
  };
  root.querySelector('#memSearch').addEventListener('input', (e) => {
    memState.q = e.target.value;
    memState.page = 1;
    renderMembers();
  });
  root.querySelector('#memFilter').onclick = (e) => {
    const k = e.target.closest('[data-mrole]')?.dataset.mrole;
    if (!k) return;
    memState.role = k;
    memState.page = 1;
    renderMembers();
  };
  onPager(root.querySelector('#memPager'), memState, renderMembers);

  // 使用記錄：先讀最近更新的一批，其餘按「載入更多」；搜尋、篩選（有錯誤、7 天內）、分頁都在已讀的裡面做
  const logState = { logs: null, cursor: null, more: false, cached: false, q: '', filter: 'all', page: 1, error: '' };
  const LOG_FILTERS = [['all', '全部'], ['errors', '有錯誤'], ['week', '7 天內']];
  const renderLogs = () => {
    const ul = root.querySelector('#logs');
    const nav = root.querySelector('#logPager');
    if (!logState.logs && !logState.error) return; // 還在讀取
    const counts = countLogs((logState.logs || []).filter((l) => logMatches(l, { q: logState.q })));
    drawFilters(
      root.querySelector('#logFilter'),
      LOG_FILTERS.map(([k, label]) => `<button type="button" class="btn small" data-lfilter="${k}" aria-pressed="${k === logState.filter}">${label} ${counts[k]}</button>`).join('')
    );
    root.querySelector('#logSearch').closest('.list-tools').hidden = !!logState.error;
    const scope = root.querySelector('#logScope');
    scope.textContent = logState.error ? '' : logScope({ total: logState.logs.length, more: logState.more, cached: logState.cached });
    scope.hidden = !scope.textContent;
    root.querySelector('#logMoreRow').hidden = !!logState.error || !logState.more;
    if (logState.error) {
      ul.innerHTML = `<li class="muted">讀不到使用記錄：${esc(logState.error)}</li>`;
      nav.hidden = true;
      return;
    }
    const pg = paginate(logState.logs.filter((l) => logMatches(l, logState)), logState.page);
    logState.page = pg.page;
    ul.innerHTML = pg.total
      ? pg.items
          .map((l) => {
            const n = logErrors(l);
            return `<li><div style="flex:1;min-width:0"><b>${esc((l.account || '').split('@')[0])}</b> <span class="muted small">${esc(l.device || '')}</span>
                <br><span class="muted small">${esc(l.version || '')}・${l.updatedAt ? fmtStamp(l.updatedAt) : ''}・</span><span class="small nowrap ${n ? 'log-err-count' : 'muted'}">${n} 個錯誤</span></div>
                <button type="button" class="btn small" data-log="${esc(l.id)}">查看</button></li>`;
          })
          .join('')
      : `<li class="muted">${logState.logs.length ? '沒有符合的記錄' : logState.cached ? '沒有存在這支手機的記錄' : '還沒有任何手機上傳記錄'}</li>`;
    drawPager(nav, pg, '筆');
  };
  const drawLogs = async () => {
    try {
      Object.assign(logState, await listLogs());
      logState.error = '';
    } catch (e) {
      logState.error = e.message;
    }
    renderLogs();
  };
  root.querySelector('#logMore').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '載入中…';
    try {
      Object.assign(logState, await loadMoreLogs(logState, { older: listLogs, newer: newerLogs }));
      renderLogs();
    } catch (err) {
      toast(`載入失敗：${navigator.onLine ? err.message : '需要網路'}`, 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = '載入更多';
    }
  };
  root.querySelector('#logs').onclick = async (e) => {
    const id = e.target.closest('[data-log]')?.dataset.log;
    const l = logState.logs?.find((x) => x.id === id);
    if (!l) return;
    const s = sheet(`<h2>${esc(l.account)}</h2><p class="muted small">${esc(l.device)}・${esc(l.version)}</p>
          <div id="logBody"><p class="muted">讀取中…</p></div>`);
    const body = s.querySelector('#logBody');
    try {
      const { text, note } = await logText(l, logState.cached);
      body.innerHTML = `${note ? `<p class="small log-err-count">${esc(note)}</p>` : ''}<pre class="log-text">${esc(text)}</pre>
          <div class="btn-row" style="margin-top:10px"><button class="btn primary" id="cpLog">複製</button></div>`;
      body.querySelector('#cpLog').onclick = () => copyText(text);
    } catch (err) {
      body.innerHTML = `<p class="muted">讀不到記錄內容：${esc(navigator.onLine ? err.message : '需要網路')}</p>`;
    }
  };
  root.querySelector('#logSearch').addEventListener('input', (e) => {
    logState.q = e.target.value;
    logState.page = 1;
    renderLogs();
  });
  root.querySelector('#logFilter').onclick = (e) => {
    const k = e.target.closest('[data-lfilter]')?.dataset.lfilter;
    if (!k) return;
    logState.filter = k;
    logState.page = 1;
    renderLogs();
  };
  onPager(root.querySelector('#logPager'), logState, renderLogs);

  root.querySelector('#addForm').onsubmit = async (e) => {
    e.preventDefault();
    const mail = root.querySelector('#mEmail').value.trim().toLowerCase();
    if (!EMAIL_RE.test(mail)) return toast('請輸入正確的 email');
    const exp = root.querySelector('#mExpiry').value;
    if (role === 'trainee' && exp && endOfDay(exp) < new Date()) return toast('到期日不能是過去的日期');
    const go = e.submitter || e.target.querySelector('[type=submit]');
    if (go) go.disabled = true; // 送出中不能再按，不然會重複加入
    try {
      // 向伺服器要最新名單：讀不到就不加入，不然可能把已在名單上的人降級
      const cur = (await listMembers({ fresh: true })).find((m) => m.email === mail);
      const blocked = addBlocked(cur, role);
      if (blocked) return toast(`${mail} ${blocked}`, 5000);
      await setMember(mail, { role, name: root.querySelector('#mName').value.trim(), expiresAt: role === 'trainee' && exp ? endOfDay(exp) : null }, { from: cur?.role });
      root.querySelector('#mEmail').value = '';
      root.querySelector('#mName').value = '';
      toast(cur ? `已更新 ${mail}` : `已加入 ${mail}`);
      drawMembers();
    } catch (err) {
      toast(`加入失敗：${err.message}`, 5000);
    } finally {
      if (go) go.disabled = false;
    }
  };

  root.querySelector('#members').onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const mail = b.dataset.email;
    const working = () => {
      b.disabled = true;
      b.setAttribute('aria-busy', 'true');
    };
    try {
      if (b.dataset.act === 'remove') {
        if (!(await confirmBox(`把 ${mail} 移出成員名單？對方之後就看不到任何案件。`))) return;
        working();
        const result = await removeAccount(mail);
        if (result === 'ok') toast('已移除');
        else {
          const note = sheet(`<h2>已移出名單，但有一點要留意</h2>
            <p style="overflow-wrap:anywhere"><b>${esc(mail)}</b> 不能自己申請回來。</p>
            <p style="margin-top:8px">名冊上找不到他，或有同名的人，所以沒辦法擋住他改用別的 Gmail 申請。之後在「綁定申請」的「已綁定」看到他，請按「解除」。</p>
            <div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="rmOk">知道了</button></div>`);
          note.querySelector('#rmOk').onclick = closeSheet;
          note.querySelector('#rmOk').focus();
        }
        redrawBinds();
      } else {
        // 降級先問一次；管理員改掉之後，App 裡沒有按鈕可以改回來
        if (b.dataset.from === 'admin' && !(await confirmBox(`把 ${mail} 從管理員改成幹部？對方就不能再管理名單、刪除案件或看使用記錄，在 App 裡也不能再改回管理員。`))) return;
        if (b.dataset.from === 'staff' && !(await confirmBox(`把 ${mail} 從幹部改成隊員？對方就不能再匯出、還原案件，或刪除別人的照片和航跡。`))) return;
        working();
        await setMember(mail, { role: b.dataset.next }, { from: b.dataset.from });
        toast(`已改成${ROLE[b.dataset.next]}`);
      }
      drawMembers();
    } catch (err) {
      b.disabled = false;
      b.removeAttribute('aria-busy');
      toast(`操作失敗：${err.message}`, 5000);
    }
  };

  root.querySelector('#batchBtn').onclick = () => batchSheet(drawMembers);

  root.querySelector('#clearPractice').onclick = async (e) => {
    const btn = e.currentTarget;
    const msg = root.querySelector('#clearMsg');
    if (!(await confirmBox('清空所有練習資料？練習案件連同路線、照片、航跡、握手範圍都會刪除，無法復原。正式案件不受影響。'))) return;
    btn.disabled = true;
    try {
      const n = await clearPractice((i, total) => (msg.textContent = `刪除中… ${i + 1} / ${total}`));
      msg.textContent = n ? `已清空 ${n} 個練習案件` : '目前沒有練習資料';
      toast('已清空練習資料');
    } catch (err) {
      msg.textContent = `清空失敗：${err.message}`;
    } finally {
      btn.disabled = false;
    }
  };

  root.querySelector('#importBtn').onclick = () => runImport(app);

  const redrawBinds = bindAdmin(root.querySelector('#bindBox'), { onChange: drawMembers });
  drawMembers();
  drawLogs();
  rateAdmin(root.querySelector('#rateBox'));
  pushAdmin(root.querySelector('#pushBox'));
}

// 批次加入：貼上文字或選檔 → 預覽（會新增／已在名單／格式不對／沒有 email）→ 確認後逐筆寫入並回報結果
function batchSheet(onDone) {
  const s = sheet(`<h2>批次加入成員</h2>
    <p class="muted small">一行一位，貼上 email 或選一個 CSV／文字檔。可以直接從試算表複製整欄或整列，同一行有名字會一起帶入。已在名單內的人不會被更動。</p>
    <div class="seg" role="group" aria-label="這批要加入成" style="margin-top:10px">
      <button type="button" class="btn small" data-brole="member" aria-pressed="true">隊員</button>
      <button type="button" class="btn small" data-brole="trainee" aria-pressed="false">學員</button>
    </div>
    <div class="fld" id="bExpiryFld" style="margin-top:10px" hidden><label for="bExpiry">這批學員可以用到哪一天</label><input type="date" id="bExpiry" min="${ymd(new Date())}"><small>學員只看得到上課用的練習資料，看不到正式案件。過了這天就不能再用</small></div>
    <div class="fld" style="margin-top:10px"><label for="bText">名冊文字</label><textarea id="bText" rows="6" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="王小明&#9;ming@example.com&#10;hua@example.com, 林小華"></textarea></div>
    <div class="btn-row" style="margin-top:10px"><button type="button" class="btn" id="bFile">選擇 CSV／文字檔</button><button type="button" class="btn primary" id="bPreview">預覽</button></div>
    <div id="bOut" class="stack" style="margin-top:12px" aria-live="polite"></div>`);
  const out = s.querySelector('#bOut');
  const text = s.querySelector('#bText');
  // 這批的角色：隊員或學員（不能批次加幹部或管理員）。換角色後舊的預覽就不準了
  let brole = 'member';
  const exp = s.querySelector('#bExpiry');
  const roleName = () => ROLE[brole];
  s.querySelectorAll('[data-brole]').forEach((b) => {
    b.onclick = () => {
      if (b.disabled) return;
      brole = b.dataset.brole;
      s.querySelectorAll('[data-brole]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      s.querySelector('#bExpiryFld').hidden = brole !== 'trainee';
      if (brole === 'trainee' && !exp.value) exp.value = defaultExpiry();
      seq++;
      if (out.innerHTML) out.innerHTML = '<p class="muted small">角色已更換，請重新按「預覽」。</p>';
    };
  });
  exp.oninput = () => {
    seq++;
    if (out.querySelector('#bGo, #bWait')) out.innerHTML = '<p class="muted small">到期日已修改，請重新按「預覽」。</p>';
  };
  // 學員的到期日：沒填或是過去的日期就擋下，回傳 null
  const expiry = () => {
    if (brole !== 'trainee') return undefined;
    if (!exp.value) return (out.innerHTML = warn('請選這批學員可以用到哪一天。')), null;
    const d = endOfDay(exp.value);
    if (d < new Date()) return (out.innerHTML = warn('到期日不能是過去的日期。')), null;
    return d;
  };
  const li = (m, extra = '') => `<li><div style="flex:1;min-width:0"><span class="mono small" style="overflow-wrap:anywhere">${esc(m.email)}</span>${m.name ? `<br><span class="muted small">${esc(m.name)}</span>` : ''}${extra}</div></li>`;
  const rawLi = (t) => `<li><span class="mono small" style="overflow-wrap:anywhere">${esc(t)}</span></li>`;
  const fold = (title, cls, items, open = false) =>
    items.length ? `<details${open ? ' open' : ''}><summary>${title} <span class="chip ${cls}">${items.length}</span></summary><ul class="member-list">${items.join('')}</ul></details>` : '';
  // 寫入失敗的原因翻成看得懂的話
  const why = (code) =>
    ({
      'permission-denied': '被拒絕：你可能已不是管理員，請重新登入後再試',
      unavailable: '連不上伺服器',
    })[code] || code;
  const lock = (on) => {
    for (const n of [text, s.querySelector('#bPreview'), s.querySelector('#bFile'), exp, ...s.querySelectorAll('[data-brole]')]) n.disabled = on;
  };
  let seq = 0; // 每次預覽或改文字就 +1；比對名單回來時若已不是最新的就丟掉
  const warn = (msg) => `<p class="chip err" style="white-space:normal">${msg}</p>`;
  const offline = () => {
    if (navigator.onLine) return false;
    out.innerHTML = warn('目前離線，批次加入需要網路。連上網路後再按一次。');
    return true;
  };

  // fixed：重試失敗的那幾位時沿用第一次寫入的角色與到期日，之後改了畫面上的選項也不影響
  const write = async (entries, fixed) => {
    seq++;
    if (offline()) return;
    const role = fixed ? fixed.role : brole;
    const expiresAt = fixed ? fixed.expiresAt : expiry();
    if (expiresAt === null) return;
    const name = ROLE[role];
    out.innerHTML = `<p class="muted" id="bProg">寫入中… 0 / ${entries.length}</p><p class="muted small" id="bSlow" hidden>正在等伺服器回應，網路慢的時候可能要等十幾秒，請不要關掉這個畫面。</p>`;
    lock(true);
    // 超過 3 秒進度沒動，就提示正在等伺服器，免得看起來像當掉
    let lastTick = Date.now();
    const slowTimer = setInterval(() => {
      const slow = out.querySelector('#bSlow');
      if (slow) slow.hidden = Date.now() - lastTick < 3000;
    }, 1000);
    let r;
    try {
      r = await addMembers(
        entries,
        (done, total) => {
          lastTick = Date.now();
          const p = out.querySelector('#bProg');
          if (p) p.textContent = `寫入中… ${done} / ${total}`;
        },
        { role, expiresAt }
      );
    } catch (err) {
      out.innerHTML = `${warn(`沒有寫入任何資料：${navigator.onLine ? esc(err.message) : '目前離線，連上網路後再試。'}`)}
        <div class="btn-row"><button type="button" class="btn" id="bRetry">再試一次</button></div>`;
      out.querySelector('#bRetry').onclick = () => write(entries, { role, expiresAt });
      return;
    } finally {
      clearInterval(slowTimer);
      lock(false);
    }
    // 「沒有送出」是連線不穩時刻意暫停的，和真的失敗分開講；重試按鈕放在最上面，名單長也不用捲
    const notSent = r.failed.filter((f) => f.error === NOT_SENT);
    const bad = r.failed.filter((f) => f.error !== NOT_SENT);
    const sum = batchSummary({ ok: r.ok.length, skipped: r.skipped.length, notSent: notSent.length, bad: bad.length, name });
    out.innerHTML = `<p>${sum.headline}</p>
      ${notSent.length ? `<p>有 <b>${notSent.length} 位還沒送出</b>：連線不穩，先暫停了，資料沒有問題，按下面的按鈕就會補送。</p>` : ''}
      ${bad.length ? `<p><b style="color:var(--danger)">${bad.length} 位沒有加入成功</b>，原因列在下面。</p>` : ''}
      ${r.failed.length ? `<div class="btn-row"><button type="button" class="btn primary" id="bRetry">補送剩下的 ${r.failed.length} 位</button></div><p class="muted small">重試不會造成重複，也不會改到已在名單內的人。顯示「連線逾時」的，連線恢復後可能已經自己補寫進去。</p>` : ''}
      ${fold('沒有加入成功', 'err', bad.map((f) => li(f, `<br><span class="small" style="color:var(--danger)">${esc(why(f.error))}</span>`)), bad.length <= 10)}
      ${fold('還沒送出（按上面的按鈕補送）', 'muted', notSent.map((f) => li(f)))}
      <div class="btn-row"><button type="button" class="btn" id="bClose">完成</button></div>`;
    out.querySelector('#bClose').onclick = closeSheet;
    const retry = out.querySelector('#bRetry');
    if (retry) retry.onclick = () => write(r.failed.map(({ email, name: n }) => ({ email, name: n })), { role, expiresAt });
    if (!r.failed.length) text.value = '';
    onDone();
    toast(sum.toast, 4000);
  };

  const preview = async () => {
    const mine = ++seq;
    const parsed = parseMemberText(text.value);
    if (!parsed.entries.length && !parsed.invalid.length && !parsed.noEmail.length) {
      out.innerHTML = '<p class="muted">還沒有內容。請貼上 email 或選一個檔案。</p>';
      return;
    }
    const skipped = `${fold('格式不對（略過）', 'err', parsed.invalid.map(rawLi), true)}
      ${fold('沒有 email 的行（略過）', 'muted', parsed.noEmail.map(rawLi), !parsed.entries.length || parsed.noEmail.length <= 5)}`;
    if (!parsed.entries.length) {
      out.innerHTML = `<p><b>沒有找到可以加入的 email。</b></p>${skipped}`;
      return;
    }
    if (offline()) return;
    const expiresAt = expiry();
    if (expiresAt === null) return;
    out.innerHTML = '<p class="muted" id="bWait">比對現有名單中…</p>';
    let plan;
    try {
      plan = planImport(parsed.entries, (await listMembers({ fresh: true })).map((m) => m.email));
    } catch (err) {
      if (mine !== seq) return;
      out.innerHTML = warn(`讀不到現有名單：${navigator.onLine ? esc(err.message) : '目前離線，連上網路後再試。'}`);
      return;
    }
    if (mine !== seq) return;
    // 加入按鈕放在統計下面、清單上面：清單展開幾百位也不用捲到底
    out.innerHTML = `<p><b>會新增 ${plan.add.length} 位${roleName()}</b>${brole === 'trainee' ? `，可以用到 ${esc(exp.value)}` : ''}${parsed.duplicates ? `（已合併 ${parsed.duplicates} 筆重複）` : ''}</p>
      ${
        plan.add.length > MAX_BATCH
          ? warn(`一次最多加入 ${MAX_BATCH} 位。請確認選的是名冊，或分成幾次貼上。`)
          : plan.add.length
            ? `<div class="btn-row"><button type="button" class="btn primary" id="bGo">加入 ${plan.add.length} 位${roleName()}</button></div>`
            : '<p class="muted">沒有需要新增的帳號。</p>'
      }
      ${fold('會新增', 'ok', plan.add.map((m) => li(m)), plan.add.length <= 8)}
      ${fold(brole === 'trainee' ? '已在名單內（略過，不更動；已經是隊員的不會變成學員）' : '已在名單內（略過，不更動）', 'muted', plan.existing.map((m) => li({ email: m.email })))}
      ${skipped}`;
    const go = out.querySelector('#bGo');
    if (go) go.onclick = () => write(plan.add);
  };
  s.querySelector('#bPreview').onclick = preview;

  s.querySelector('#bFile').onclick = async () => {
    const file = await pickFile('.csv,.tsv,.txt,text/csv,text/plain');
    if (!file) return;
    if (/\.(xlsx?|ods|numbers|docx?|pdf)$/i.test(file.name)) {
      out.innerHTML = warn('這種檔案讀不了。請在試算表另存成 CSV，或直接把那幾欄複製貼上。');
      return;
    }
    if (file.size > 1024 * 1024) {
      out.innerHTML = warn('檔案太大（超過 1 MB），請確認選的是名冊檔。');
      return;
    }
    try {
      text.value = decodeMemberFile(await file.arrayBuffer());
    } catch (err) {
      out.innerHTML = warn(`讀不到檔案：${esc(err.message)}`);
      return;
    }
    preview();
  };
  // 修改文字後舊的預覽就不準了
  text.oninput = () => {
    seq++;
    if (out.querySelector('#bGo, #bWait')) out.innerHTML = '<p class="muted small">內容已修改，請重新按「預覽」。</p>';
  };
}

export function destroy() {
  closeSheet();
}
