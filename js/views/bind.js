// Gmail 綁定：申請頁（#/bind）、同步頁上的入口卡片、管理頁的「綁定申請」。
// 表單自成一頁：同步頁會跟著雲端資料重畫，正在填的內容會不見。
import { esc, toast, sheet, closeSheet, fmtTime } from '../ui.js';
import { icon } from '../icons.js';
import { state as cloud, email, isTrainee, isInsurer, onChange, ROLE_LABEL } from '../cloud.js';
import { HELD, OWNER_EMAIL } from '../config.js';
import { myPid } from '../people.js';
import { watchBind, submitBind, loadBinds, approveBind, rejectBind, unlink, birthdayOf, leavesList } from '../bind.js';
import { MIN_COHORT, MAX_COHORT, REASONS, formErrors, requestView, compareFields, approveBlocked, backendNote } from '../lib/bindView.js';
import { cohortText, peopleRows, todayTW } from '../lib/roster.js';
import { page, leave, busy, errBox, showErrors, fld, card } from './people.js';

const outside = () => cloud.status === 'denied';

// ---------- 申請頁 ----------
let stop = () => {};
export function destroy() {
  stop();
  stop = () => {};
  leave();
}

export async function render(el) {
  destroy();
  const { root, alive, refresh } = page(el);
  root.innerHTML = `<p><a class="back-link" href="#/cases">← 回同步與登入</a></p><h1 style="font-size:1.3rem">申請綁定</h1><div class="stack" id="bindBody"></div>`;
  const body = root.querySelector('#bindBody');
  let bind = {};
  let pid; // undefined 還沒讀到、null 沒有綁定
  let drawn = '';

  const draw = () => {
    if (!alive()) return;
    const { request, error } = bind;
    let key;
    let html;
    if (!cloud.user) [key, html] = ['login', card('<p>登入後才能申請綁定。</p><a class="btn" href="#/cases">去登入</a>')];
    else if (HELD) [key, html] = ['held', card('<p>雲端已更換，請先切換並重新登入。</p><a class="btn" href="#/cases">回同步與登入</a>')];
    else if (!outside() && isTrainee()) [key, html] = ['trainee', card('<p>學員帳號不用綁定。</p>')];
    else if (!outside() && !cloud.role) [key, html] = ['role', card('<p>確認權限中…</p>')];
    else if ((!outside() && pid) || request?.status === 'linked') [key, html] = ['done', doneHtml()];
    else if (error && request === undefined) [key, html] = ['error', card('<p>現在不能申請綁定。請把你的 Gmail 告訴管理員。</p>')];
    else if (request === undefined || (!outside() && pid === undefined)) [key, html] = [`load${navigator.onLine}`, card(`<p>${navigator.onLine ? '讀取中…' : '目前離線，連上網路後才能申請。'}</p>`)];
    else [key, html] = [`${request?.status}|${request?.attempts}`, null];
    if (key === drawn) return; // 內容沒變就不重畫，正在填的不會不見
    const first = !drawn;
    drawn = key;
    if (html) body.innerHTML = html;
    else drawRequest(request);
    refresh();
    if (!first) body.querySelector('[data-result]')?.focus({ preventScroll: true });
  };

  const doneHtml = () => `<section class="card" data-result tabindex="-1" role="status"><h2>${icon('checkCircle')}已綁定</h2>
    ${outside()
      ? '<p>正在確認權限。如果一直停在這裡，表示這個帳號已經被移出成員名單，請聯絡管理員。</p>'
      : `<p>你的帳號已經連到名冊，案件會自動同步。</p><div class="btn-row" style="margin-top:10px"><a class="btn primary" href="#/person">看我的資料</a><a class="btn" href="#/list">看案件</a></div>`}</section>`;

  const drawRequest = (request) => {
    const v = requestView(request);
    const note = v.title ? `<section class="card${request.status === 'pending' ? '' : ' accent'}" data-result tabindex="-1" role="status"><h2>${esc(v.title)}</h2><p>${esc(v.text)}</p></section>` : '';
    if (!v.form) {
      body.innerHTML = note;
      return;
    }
    const cohorts = Array.from({ length: MAX_COHORT - MIN_COHORT + 1 }, (_, k) => k + MIN_COHORT).map((i) => `<option value="${i}" ${request?.cohort === i ? 'selected' : ''}>${cohortText(i)}</option>`).join('');
    body.innerHTML = `${note}<p class="banner" role="status" data-offline hidden>目前離線，連上網路後才能送出。</p>
      <form class="card" id="bindForm" novalidate>
        <p>把 <b style="overflow-wrap:anywhere">${esc(email())}</b> 連到名冊上的你。四項都要和名冊相同。</p>
        <div style="margin-top:14px">
        ${fld('name', '姓名', `<input type="text" id="f-name" autocomplete="name" maxlength="60" value="${esc(request?.name || '')}">`, '中文全名，和入隊時填的一樣')}
        ${fld('cohort', '期別', `<select id="f-cohort"><option value="">請選擇</option>${cohorts}</select>`)}
        ${fld('phone', '手機號碼', '<input type="text" id="f-phone" inputmode="tel" autocomplete="tel-national" placeholder="0912-345-678">', '入隊時留的號碼')}
        ${fld('birthday', '出生年月日', `<input type="date" id="f-birthday" autocomplete="bday" min="1900-01-01" max="${todayTW()}">`, '西元年')}
        </div>
        <p class="muted small" style="margin-top:12px">手機和生日只用來核對，處理完就會從申請裡刪掉。</p>
        <div class="form-msg" id="bindMsg" aria-live="polite"></div>
        <div class="btn-row" style="margin-top:12px"><button type="submit" class="btn primary" id="bindGo" data-net>送出申請</button></div>
      </form>`;
    const f = body.querySelector('#bindForm');
    f.onsubmit = async (e) => {
      e.preventDefault();
      const input = Object.fromEntries(['name', 'cohort', 'phone', 'birthday'].map((k) => [k, f.querySelector(`#f-${k}`).value]));
      const msg = f.querySelector('#bindMsg');
      msg.innerHTML = '';
      if (showErrors(f, formErrors(input, todayTW()).errors)) return;
      try {
        await busy(f.querySelector('#bindGo'), '送出中…', () => submitBind(input));
      } catch (err) {
        if (alive() && msg.isConnected) msg.innerHTML = errBox(err);
        else toast(`申請沒有送出：${err.message}`, 8000);
      }
    };
  };

  const readPid = async () => {
    pid = outside() || !cloud.role ? null : await myPid().catch(() => null);
    draw();
  };
  const offs = [
    watchBind((x) => {
      bind = x;
      if (x.request?.status === 'linked' && !pid) readPid();
      draw();
    }),
    onChange(readPid),
  ];
  window.addEventListener('online', draw);
  window.addEventListener('offline', draw);
  stop = () => {
    offs.forEach((off) => off());
    window.removeEventListener('online', draw);
    window.removeEventListener('offline', draw);
  };
  await readPid();
}

// ---------- 同步頁上的入口 ----------
// 名單外的帳號一定顯示；名單內、還沒連到名冊的也顯示。回傳停止監看的函式
export function bindCard(box) {
  const need = cloud.user && !HELD && (outside() || (cloud.role && !isTrainee()));
  if (!need) return () => {};
  let pid;
  let bind = {};
  const draw = () => {
    if (!box.isConnected) return;
    const { request, error } = bind;
    // 名單內的人不靠綁定也能用，讀不到就不打擾；已經綁好的不用再提
    if (outside() ? error && request === undefined : pid !== null || request === undefined || request?.status === 'linked') return void (box.hidden = true);
    const v = requestView(request);
    const text = request?.status === 'linked'
      ? '這個帳號綁定過，但已經不在成員名單內，請聯絡管理員。'
      : v.title ? v.text
        : outside() ? '你是隊員的話，填姓名、期別、手機和生日就能申請，四項都要和名冊相同。' : '把帳號連到名冊，就能看自己的效期、積分和人員名單。';
    box.innerHTML = `<h2>${v.title && request.status !== 'linked' ? `綁定申請：${esc(v.title)}` : '申請綁定'}</h2><p class="small">${esc(text)}</p>
      ${v.form ? `<div class="btn-row" style="margin-top:10px"><a class="btn ${outside() ? 'primary' : ''}" href="#/bind">${request ? '重新填寫' : '申請綁定'}</a></div>` : ''}`;
    box.hidden = false;
  };
  if (!outside()) myPid().catch(() => undefined).then((p) => {
    pid = p;
    draw();
  });
  return watchBind((x) => {
    bind = x;
    draw();
  });
}

// ---------- 管理頁：綁定申請 ----------
const RESULT = { same: ['ok', '相同'], diff: ['err', '不同'], none: ['warn', '名冊沒有資料'], gone: ['muted', '申請的資料已刪除'], hidden: ['muted', '只有保險承辦人看得到'] };
const when = (iso) => (iso ? fmtTime(new Date(iso)) : '');

// 回傳重新讀取的函式
export function bindAdmin(box, { onChange: changed = () => {} } = {}) {
  let data = null;
  let q = '';
  let run = 0;
  const open = new Set(); // 重畫後保留展開的區塊

  const row = (r, label) => `<li><div style="flex:1;min-width:0"><b>${esc(r.name || '沒有填姓名')}</b> <span class="muted small">${esc(Number.isInteger(r.cohort) ? cohortText(r.cohort) : '')}</span> ${r.status === 'pending' ? '<span class="chip muted">核對中</span>' : ''}
      <br><span class="muted small mono">${esc(r.email)}</span><br><span class="muted small">${esc([when(r.at), r.reason && REASONS[r.reason]].filter(Boolean).join('・'))}</span></div>
      <button type="button" class="btn small" data-bind="${esc(r.email)}" aria-label="${label} ${esc(r.email)}">${label}</button></li>`;
  const fold = (id, title, n, html) => (n ? `<details class="fold" data-fold="${id}" ${open.has(id) ? 'open' : ''}><summary><span><b>${title}</b> <span class="chip muted">${n}</span></span></summary><div class="fold-body">${html}</div></details>` : '');
  const linkedRows = () => {
    const key = q.trim().toLowerCase();
    const names = new Set(peopleRows(data.linked.map((x) => ({ id: x.email, name: x.name, cohort: x.cohort })), { q }).map((x) => x.id));
    const hit = data.linked.filter((x) => !key || x.email.includes(key) || names.has(x.email));
    return hit.length
      ? hit.map((x) => `<li><div style="flex:1;min-width:0"><b>${esc(x.name || '名冊上找不到')}</b> <span class="muted small">${esc(cohortText(x.cohort))}</span>${x.inList ? '' : ' <span class="chip warn">已不在成員名單</span>'}<br><span class="muted small mono">${esc(x.email)}</span></div>
          ${x.email === OWNER_EMAIL ? '' : `<button type="button" class="btn small" data-unlink="${esc(x.email)}" aria-label="解除 ${esc(x.email)}">解除</button>`}</li>`).join('')
      : '<li class="muted">沒有符合的人</li>';
  };

  const draw = () => {
    const note = backendNote(data.backend);
    box.innerHTML = `<h2>綁定申請</h2>
      <p class="muted small">隊員登入後填資料申請，把 Gmail 連到名冊上的人。</p>
      ${note ? `<p class="banner" role="status" style="margin-top:10px">${esc(note.text)}</p>` : ''}
      <h3 style="margin-top:12px">待處理（${data.todo.length}）</h3>
      ${data.todo.length ? `<ul class="member-list">${data.todo.map((r) => row(r, '處理')).join('')}</ul>` : '<p class="muted small" style="margin-top:6px">沒有要處理的申請。</p>'}
      <div class="stack" style="margin-top:12px">
      ${fold('help', '重填也不會過，需要幫忙', data.help.length, `<ul class="member-list">${data.help.map((r) => row(r, '處理')).join('')}</ul>`)}
      ${fold('linked', '已綁定', data.linked.length, `<div class="list-tools" style="margin-top:0"><input type="search" data-q placeholder="搜尋姓名、期別或 Gmail" aria-label="搜尋已綁定的人" value="${esc(q)}"></div><ul class="member-list" data-linked>${linkedRows()}</ul>`)}
      ${fold('rejected', '沒有通過、解除或移出的帳號', data.rejected.length, `<p class="muted small">這些帳號不能自己再申請。要讓他使用，按「重新處理」再核准。</p><ul class="member-list">${data.rejected.map((r) => row(r, '重新處理')).join('')}</ul>`)}
      </div>
      <div class="btn-row" style="margin-top:12px"><button type="button" class="btn small" data-reload>重新整理</button></div>`;
    box.querySelectorAll('[data-fold]').forEach((d) => (d.ontoggle = () => open[d.open ? 'add' : 'delete'](d.dataset.fold)));
    const search = box.querySelector('[data-q]');
    if (search) search.oninput = () => {
      q = search.value;
      box.querySelector('[data-linked]').innerHTML = linkedRows();
    };
  };
  const load = async () => {
    const mine = ++run;
    try {
      const next = await loadBinds();
      if (mine !== run || !box.isConnected) return;
      data = next;
      draw();
    } catch (e) {
      if (mine !== run || !box.isConnected) return;
      box.innerHTML = `<h2>綁定申請</h2><p class="muted">讀不到綁定申請：${esc(e.message)}</p><div class="btn-row" style="margin-top:10px"><button type="button" class="btn small" data-reload>再試一次</button></div>`;
    }
  };
  const done = (text) => {
    closeSheet();
    toast(text, 5000);
    load();
    changed();
  };
  box.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('reload' in b.dataset) {
      b.disabled = true;
      b.textContent = '讀取中…';
      load();
    } else if (b.dataset.bind) reviewSheet(data, [...data.todo, ...data.help, ...data.rejected].find((r) => r.email === b.dataset.bind), done);
    else if (b.dataset.unlink) unlinkSheet(data, data.linked.find((x) => x.email === b.dataset.unlink), done);
  };
  box.innerHTML = '<h2>綁定申請</h2><p class="muted">讀取中…</p>';
  load();
  return load;
}

// 一筆申請：選名冊上的人、看比對結果，再核准或拒絕
function reviewSheet(data, req, done) {
  const member = data.members.find((m) => m.email === req.email);
  const privOf = new Map(data.privs.map((p) => [p.id, p]));
  const score = (p) => compareFields(req, { ...p, phone: privOf.get(p.id)?.phone, birthday: null }).filter((x) => x.result === 'same' && x.key !== 'cohort').length;
  const near = new Set([...(req.near || []), ...data.people.filter((p) => score(p)).map((p) => p.id)]);
  const opt = (p) => `<option value="${esc(p.id)}">${esc(p.name)}（${esc(cohortText(p.cohort))}）</option>`;
  const sorted = [...data.people].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'));
  const likely = sorted.filter((p) => near.has(p.id)).sort((a, b) => score(b) - score(a));
  const s = sheet(`<h2>處理綁定申請</h2>
    <p class="mono" style="overflow-wrap:anywhere">${esc(req.email)}</p>
    <p class="muted small">${esc(member ? `已在成員名單（${ROLE_LABEL[member.role] || member.role}），核准後身分不變` : '不在成員名單，核准後會加入成為隊員')}${req.reason ? `<br>沒有自動綁定的原因：${esc(REASONS[req.reason] || req.reason)}` : ''}</p>
    <div class="fld"><label for="bindPid">名冊上的人</label><select id="bindPid"><option value="">請選擇</option>
      ${likely.length ? `<optgroup label="可能是">${likely.map(opt).join('')}</optgroup>` : ''}<optgroup label="${likely.length ? '其他人' : '全部'}">${sorted.filter((p) => !near.has(p.id)).map(opt).join('')}</optgroup></select></div>
    <div id="bindCmp" style="margin-top:12px" aria-live="polite"></div>
    ${!member && !data.restricted ? `<label class="check" style="margin-top:8px"><input type="checkbox" id="bindOpen"><span><b>我知道這個人會看到全部案件</b><br><span class="muted small">案件還沒改成「只有參與的人看得到」，現在加進名單的人都看得到。</span></span></label>` : ''}
    <div id="bindErr" aria-live="polite"></div>
    <div class="btn-row" style="margin-top:12px"><button type="button" class="btn primary" id="bindOk" data-net>核准</button>${req.status === 'rejected' ? '' : '<button type="button" class="btn danger" id="bindNo" data-net>拒絕</button>'}<button type="button" class="btn" id="bindClose">關閉</button></div>`);
  const $ = (x) => s.querySelector(x);
  const pid = $('#bindPid');
  const openOk = $('#bindOpen');
  let turn = 0;
  const check = async () => {
    const mine = ++turn;
    const p = data.people.find((x) => x.id === pid.value);
    const box = $('#bindCmp');
    $('#bindErr').innerHTML = '';
    if (!p) return void (box.innerHTML = '');
    const priv = privOf.get(p.id);
    const show = (birthday) => {
      const rows = compareFields(req, { ...p, phone: priv?.phone, birthday });
      const blocked = blockedWhy();
      box.innerHTML = `<ul class="member-list">${rows.map((x) => `<li><div style="flex:1;min-width:0"><span class="muted small">${x.label}</span><br>申請 ${esc(value(x.key, x.given))}<br>名冊 ${x.result === 'hidden' ? '—' : esc(value(x.key, x.roster))}</div><span class="chip ${RESULT[x.result][0]}">${RESULT[x.result][1]}</span></li>`).join('')}</ul>
        ${blocked ? `<p class="banner err" role="alert">${esc(blocked)}</p>` : rows.some((x) => x.result !== 'same') ? `<p class="small" style="margin-top:8px"><b>${rows.some((x) => x.result === 'diff') ? '有資料不同。' : '有資料沒辦法核對。'}</b>請先用別的方式確認是本人，再核准。</p>` : ''}`;
    };
    show(isInsurer() ? null : undefined);
    if (!isInsurer() || !req.birthday) return;
    const birthday = await birthdayOf(p.id);
    if (mine === turn && s.isConnected) show(birthday);
  };
  const value = (key, v) => (v === undefined || v === null || v === '' ? '—' : key === 'cohort' ? cohortText(v) : v);
  const blockedWhy = () => approveBlocked({
    email: req.email, owner: req.email === OWNER_EMAIL, role: member?.role, accountPid: member?.personId, personId: pid.value,
    holders: [privOf.get(pid.value)?.email, ...data.members.filter((m) => m.personId === pid.value).map((m) => m.email)],
    boundPids: data.privs.filter((p) => String(p.email || '').toLowerCase() === req.email).map((p) => p.id),
  });
  pid.onchange = check;
  if (likely.length === 1) {
    pid.value = likely[0].id;
    check();
  }
  $('#bindClose').onclick = closeSheet;
  const act = (btn, text, fn, ok, ready = () => true) => btn && (btn.onclick = async () => {
    const err = $('#bindErr');
    err.innerHTML = '';
    if (!ready(err)) return;
    const others = [...s.querySelectorAll('button, select, input')].filter((x) => x !== btn && x.id !== 'bindClose');
    others.forEach((x) => (x.disabled = true));
    try {
      await busy(btn, text, fn);
      done(ok);
    } catch (e) {
      [btn, ...others].forEach((x) => (x.disabled = false));
      if (s.isConnected) err.innerHTML = errBox(e);
      else toast(e.message, 8000);
    }
  });
  act($('#bindOk'), '核准中…', () => approveBind(req.email, pid.value, { openOk: !!openOk?.checked }), '已核准綁定', (err) => {
    const why = blockedWhy();
    const box = why ? pid : openOk && !openOk.checked ? openOk : null;
    if (!box) return true;
    err.innerHTML = errBox({ message: why || '請先勾選「我知道這個人會看到全部案件」' });
    box.focus();
    return false;
  });
  act($('#bindNo'), '處理中…', () => rejectBind(req.email), '已拒絕，對方不能自己再申請');
}

function unlinkSheet(data, x, done) {
  const m = data.members.find((y) => y.email === x.email);
  const s = sheet(`<h2>解除「${esc(x.name || x.email)}」的綁定？</h2>
    <p class="mono small" style="overflow-wrap:anywhere">${esc(x.email)}</p>
    <p style="margin-top:8px">${!m ? '這個 Gmail 已經不在成員名單。' : leavesList(m) ? '這個帳號是綁定時加進名單的，會<b>一起移出成員名單</b>，之後看不到案件。' : `這個帳號會留在成員名單（${esc(ROLE_LABEL[m.role] || m.role)}），但看不到人員名單、積分和自己的效期。`}</p>
    <p class="muted small" style="margin-top:6px">積分和效期紀錄都還在。解除後，這個人可以用別的 Gmail 申請；${m && !leavesList(m) ? '要用同一個 Gmail 時，由管理員重新核准。' : '這個 Gmail 不能自己再申請。'}</p>
    <div id="unErr" aria-live="polite"></div>
    <div class="btn-row" style="margin-top:14px"><button type="button" class="btn danger-fill" id="unOk" data-net>解除綁定</button><button type="button" class="btn" id="unNo">取消</button></div>`);
  s.querySelector('#unNo').onclick = closeSheet;
  s.querySelector('#unNo').focus();
  s.querySelector('#unOk').onclick = async (e) => {
    s.querySelector('#unErr').innerHTML = '';
    try {
      await busy(e.currentTarget, '解除中…', () => unlink(x.email));
      done('已解除綁定');
    } catch (err) {
      if (s.isConnected) s.querySelector('#unErr').innerHTML = errBox(err);
      else toast(err.message, 8000);
    }
  };
}
