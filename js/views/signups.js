// 審核報名與個別加入（#/signups?id=…）。帶隊官與幹部用；電話、緊急聯絡人、效期只有他們看得到。
import { esc, sheet, closeSheet, toast, confirmBox } from '../ui.js';
import { icon } from '../icons.js';
import { isStaff, isAdmin } from '../cloud.js';
import { listPeople, getPerson } from '../people.js';
import { pendingSignups, dropSignup } from '../insurance.js';
import * as co from '../callout.js';
import { caseOf, tripName, needsCover, GROUPS, dateRange, seat, signupErrors } from '../lib/callout.js';
import { daysText, teamTexts, reviewGroups, extraDates, hasRequest, isActive } from '../lib/calloutView.js';
import { cohortText, contactErrors, peopleRows, todayTW } from '../lib/roster.js';
import { isClosed, isArchived } from '../lib/caseAccess.js';
import { askSignature, askInsurance } from './insurance.js';
import { errBox, showErrors, fld, card, busy } from './people.js';
import { startPage, destroy, hashId, leads, calloutHref, chip, noticeChips, tripNav, seatText, askReason, groupField, datesField, readPick, groupsOf } from './callout.js';

const H1 = 'class="page-title"';
const timeText = (iso) => (iso ? new Date(Date.parse(iso) + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') : '');
const KIND = { added: '帶隊官加入', guest: '非搜救員' };

export { destroy };
export const render = (el, app) => startPage(el, '審核報名', (p) => open(p, app), app);

function open(p, app) {
  const id = hashId();
  const caseId = caseOf(id);
  const c = app.cases.find((x) => x.id === caseId);
  const back = `<a class="btn" href="${calloutHref(id)}">← 回召集</a>`;
  if (!leads(c)) return p.paint(`<h1 ${H1}>審核報名</h1>${card('<p>只有這個案件的帶隊官和幹部可以審核報名。</p>')}${back}`);
  const d = { notice: undefined, list: null, contacts: [], error: null, roster: [], queue: [], trips: [], team: [], served: [] };
  const closed = isClosed(c) && !isStaff();
  const archived = isArchived(c) && !isAdmin(); // 非搜救員的聯絡資料讀不到了
  const draw = () => p.alive() && p.paint(html());
  const contactOf = (pid) => d.contacts.find((x) => x.id === pid);
  // 這個人核准的別梯：「第一梯：現場・12/26（六）」
  const elsewhere = (pid) => teamTexts(d.team.find((x) => x.id === pid)?.trips, id);
  const cohortOf = (pid) => d.roster.find((x) => x.id === pid)?.cohort;

  function person(s, buttons) {
    const k = contactOf(s.id);
    const last = s.dates.at(-1);
    const phone = (n) => `<a href="tel:${esc(n)}">${esc(n)}</a>`;
    const expiry = s.kind === 'guest' ? '非搜救員，沒有補貼' : !k ? '' : !k.expiry ? '沒有效期，沒有補貼' : `${esc(k.expiry)}${k.expiry < last ? ` ${chip(k.expiry < s.dates[0] ? '效期已過，沒有補貼' : '到期後的日期沒有補貼', 'warn')}` : ''}`;
    const extra = extraDates(s);
    return `<li class="review"><p><b>${esc(s.name)}</b> ${cohortOf(s.id) === undefined ? '' : `<span class="muted small">${esc(cohortText(cohortOf(s.id)))}</span>`} ${KIND[s.kind] ? chip(KIND[s.kind]) : ''}</p>
      <dl class="kv"><dt>${s.status === 'approved' ? '已核准' : '出勤日期'}</dt><dd>${daysText(s.status === 'approved' ? s.approvedDates : s.dates)}</dd>
        ${s.wantGroup && s.status === 'approved' ? `<dt>想換到</dt><dd><b>${GROUPS[s.wantGroup]}</b> ${chip('等待審核', 'warn')}</dd>` : ''}
        ${extra.length ? `<dt>想增加</dt><dd><b>${daysText(extra)}</b> ${chip('等待審核', 'warn')}</dd>` : ''}
        ${elsewhere(s.id).length ? `<dt>別梯已核准</dt><dd>${elsewhere(s.id).map(esc).join('<br>')}</dd>` : ''}
        <dt>報名時間</dt><dd>${timeText(s.at)}</dd>
        ${k ? `<dt>電話</dt><dd>${phone(k.phone)}</dd><dt>緊急聯絡人</dt><dd>${esc(k.emergency?.name || '')}${k.emergency?.relation ? `（${esc(k.emergency.relation)}）` : ''} ${phone(k.emergency?.phone || '')}</dd>` : `<dt>電話</dt><dd class="muted small">${s.kind === 'guest' && archived ? '結案滿 30 天，資料已封存，只有管理員看得到' : !d.contactsRead ? (d.contactsFailed ? '現在讀不到聯絡資料，連上網路後會再讀一次' : '讀取中…') : '還沒有聯絡資料。幹部打開這一頁就會補上'}</dd>`}
        ${expiry ? `<dt>到期日</dt><dd>${expiry}</dd>` : ''}${s.reason ? `<dt>${s.kind === 'guest' ? '加入原因' : '備註'}</dt><dd>${esc(s.reason)}</dd>` : ''}</dl>
      <div class="btn-row">${buttons}</div></li>`;
  }
  const asksFor = (s) => [s.wantGroup && '換組', extraDates(s).length && '新日期'].filter(Boolean).join('和');
  const btn = (act, s, text, cls = '') => `<button type="button" class="btn small ${cls}" id="${act}-${esc(s.id)}" data-act="${act}" data-id="${esc(s.id)}" data-net aria-label="${text}：${esc(s.name)}">${text}</button>`;

  function html() {
    const n = d.notice;
    const head = `<h1 ${H1}>審核報名</h1>`;
    if (d.error) return `${head}${errBox(new Error('現在讀不到報名資料，請到訊號好的地方重新打開這一頁。'))}${back}`;
    if (n === undefined || !d.list) return `${head}<p class="muted" role="status">讀取中…</p>`;
    if (!n || n.status === 'draft') return `${head}${card('<p>召集還沒有發送，還不能報名。</p>')}${back}`;
    const { groups, left } = reviewGroups(d.list, n);
    const live = ['open', 'ended'].includes(n.status);
    return `${head}<p><b>${esc(n.title)}</b> ${noticeChips(n)}</p>${tripNav(d.trips, id, 'signups')}
      ${n.status === 'cancelled' ? '<p class="banner plain">召集已取消，不能再核准或加人。</p>' : ''}
      ${closed ? '<p class="banner note">案件已結案。要核准、加人或移除，請找幹部處理。</p>' : ''}
      <p class="muted small" data-offline hidden>現在離線，連上網路才能審核。加入後勤，或有保險資料的隊員，可以先存在手機，連上網路後自動送出。</p>
      ${d.queue.length ? `<section class="card" role="status"><h2>還在這支手機的加入</h2><ul class="acl-list">${d.queue.map((q) => `<li><span class="acl-name"><b>${esc(q.name || d.roster.find((x) => x.id === q.personId)?.name || '隊員')}</b><br><span class="small">${q.error ? `${esc(q.error)}${/保險/.test(q.error) && !q.personId.startsWith('guest-') ? `。${co.WHO_FILLS}填好後要重新加入、重新簽名。` : ''}` : '尚未送達，連上網路後自動送出。送達後還要核准。'}</span></span><button type="button" class="btn small" data-act="drop" data-id="${esc(q.personId)}">${q.error ? '知道了' : '不送了'}</button></li>`).join('')}</ul></section>` : ''}
      ${groups.map((g) => `<section class="card"><h2>${GROUPS[g.group]}</h2><p class="small">${seatText(n, g.group)}</p>
        ${g.waiting.length ? `<h3 class="review-head">${g.full ? '候補' : '等待審核'}（${g.waiting.length} 人）</h3><ul class="review-list">${g.waiting.map((s) => person(s, `${live && !closed ? btn('approve', s, '核准…', 'primary') : ''}${closed ? '' : btn('remove', s, '不採用', 'danger')}`)).join('')}</ul>` : ''}
        ${g.approved.length ? `<h3 class="review-head">已核准（${g.approved.length} 人）</h3><ul class="review-list">${g.approved.map((s) => person(s, closed ? '' : `${live ? hasRequest(s) ? `${btn('approve', s, `審核${asksFor(s)}…`, 'primary')}${btn('decline', s, `不同意${asksFor(s)}`)}` : btn('approve', s, '改組別或日期…') : ''}${btn('remove', s, '移除', 'danger')}`)).join('')}</ul>` : ''}
        ${g.waiting.length || g.approved.length ? '' : '<p class="muted" style="margin-top:8px">還沒有人報名</p>'}</section>`).join('')}
      <p class="muted small">名單依報名時間排列，只是方便查看，由帶隊官決定要核准誰。</p>
      <div class="form-msg" aria-live="polite"></div>
      ${live && !closed ? `<section class="card"><h2>個別加入</h2><p class="small">替沒辦法自己報名的人加入。現場和空拍要由本人在這支手機上看投保內容並簽名；後勤不用。</p>
        <div class="btn-row" style="margin-top:12px"><button type="button" class="btn" id="addMember" data-act="member">${icon('plus', { size: 18 })}加入隊員</button><button type="button" class="btn" id="addGuest" data-act="guest" data-net>${icon('plus', { size: 18 })}加入非搜救員</button></div></section>` : ''}
      ${left.length ? `<details class="card fold"><summary><h2>已取消、已移除（${left.length} 人）</h2></summary><ul class="acl-list fold-body">${left.map((s) => `<li><span class="acl-name"><b>${esc(s.name)}</b> ${chip(s.status === 'removed' ? '已移除' : '自己取消')}<br><span class="small">${GROUPS[s.group]}・${esc(s.cancelReason || '')}</span></span></li>`).join('')}</ul></details>` : ''}
      ${back}`;
  }

  // ---------- 核准、改組別或日期 ----------
  function review(s) {
    const n = d.notice;
    const wasIn = s.status === 'approved';
    const options = groupsOf(n, s.group);
    const wants = wasIn && options.some((x) => x.g === s.wantGroup) ? s.wantGroup : s.group; // 申請後名額改成 0 的組不列
    const el = sheet(`<h2>${wasIn ? '改' : '核准'} ${esc(s.name)}</h2><form novalidate>
        ${groupField(options, wants)}${datesField(s.dates, s.dates, { label: '核准的日期', hint: '只能從本人報名的日期挑。沒有勾的日期會拿掉' })}
        <p class="banner note" id="rvOver" role="status" hidden></p><div class="form-msg" aria-live="polite"></div>
        <div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary" data-net>${wasIn ? '儲存' : '核准'}</button><button type="button" class="btn" data-back>返回</button></div></form>`);
    const f = el.querySelector('form');
    const warn = () => {
      const { group } = readPick(f);
      const { need, approved } = seat(d.notice, group);
      const after = approved + (wasIn && s.group === group ? 0 : 1);
      const over = after > need;
      const box = el.querySelector('#rvOver');
      box.hidden = !over;
      box.textContent = over ? `${GROUPS[group]}需要 ${need} 人，這樣會有 ${after} 人，超過 ${after - need} 人。確定需要再送出。` : '';
      const ok = f.querySelector('[type=submit]');
      if (ok.dataset.busy !== '1') ok.textContent = wasIn ? '儲存' : over ? '超額也要核准' : '核准';
    };
    warn();
    f.onchange = warn;
    p.refresh();
    el.querySelector('[data-back]').onclick = closeSheet;
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = readPick(f);
      if (showErrors(f, v.dates.length ? {} : { dates: '至少要核准一個日期' })) return;
      try {
        const { over } = await busy(f.querySelector('[type=submit]'), '儲存中…', () => co.approveSignup(id, s.id, { ...v, seen: s }));
        closeSheet();
        toast(`${s.name}${wasIn ? '已更新' : '已核准'}${over ? `，${GROUPS[v.group]}目前超額` : ''}`, 5000);
      } catch (err) {
        // 內容已經變了：關掉舊的，名單上看得到新的組別與日期，再按一次核准
        if (err.code === 'clash' && el.isConnected) closeSheet();
        if (el.isConnected) el.querySelector('.form-msg').innerHTML = errBox(err);
        else toast(err.message, 8000);
      }
    };
  }

  // ---------- 個別加入 ----------
  const inList = (pid) => d.list.some((s) => s.id === pid && isActive(s));
  function pickMember() {
    const el = sheet(`<h2>加入隊員</h2><input type="search" id="amFind" placeholder="搜尋姓名或期別" aria-label="搜尋姓名或期別" autocomplete="off"><div id="amList" class="acl-pick pick-one"></div>
      <div class="btn-row" style="margin-top:12px"><button type="button" class="btn" data-back>返回</button></div>`);
    const list = () => {
      const hit = peopleRows(d.roster.filter((x) => !inList(x.id)), { q: el.querySelector('#amFind').value.trim() });
      el.querySelector('#amList').innerHTML = hit.map((x) => `<button type="button" class="pick-row" data-pid="${esc(x.id)}"><span>${esc(x.name)} <span class="muted small">${esc(cohortText(x.cohort))}</span></span><span aria-hidden="true">›</span></button>`).join('') || `<p class="muted" style="padding:12px 0">${d.roster.length ? '找不到符合的人，或已經在名單上' : '讀不到名冊，請連上網路後重新打開這一頁。'}</p>`;
    };
    list();
    el.querySelector('#amFind').oninput = list;
    el.querySelector('[data-back]').onclick = closeSheet;
    el.querySelector('#amList').onclick = async (e) => {
      const b = e.target.closest('[data-pid]');
      if (!b) return;
      b.disabled = true;
      const who = d.roster.find((x) => x.id === b.dataset.pid);
      // 幹部看得到效期；帶隊官看不到，只能請他一律寫原因
      const priv = isStaff() ? await getPerson(who.id).then((x) => x.priv, () => false) : null; // false：讀不到
      if (el.isConnected) memberForm(who, priv);
    };
  }
  const formHtml = (title, body) => `<h2>${title}</h2><form novalidate autocomplete="off">${body}${groupField(groupsOf(d.notice), groupsOf(d.notice).length === 1 ? groupsOf(d.notice)[0].g : '')}${datesField(dateRange(d.notice.startDate, d.notice.endDate), d.notice.whole ? dateRange(d.notice.startDate, d.notice.endDate) : [], { label: '出勤日期', hint: d.notice.whole ? '這次要全程參加，已經全選。只能去幾天的人，可以拿掉其他日期' : '' })}
    <div class="form-msg" aria-live="polite"></div><div class="btn-row" style="margin-top:14px"><button type="submit" class="btn primary">下一步</button><button type="button" class="btn" data-back>返回</button></div></form>`;
  const pickErrors = (v) => {
    const { group, dates } = signupErrors({ ...v, signature: 'x', kind: 'added' }, { ...d.notice, status: 'open' }, { valid: true, insured: true });
    return Object.fromEntries(Object.entries({ group, dates }).filter(([, x]) => x));
  };
  const reasonFld = (label, hint) => fld('reason', label, '<input type="text" id="f-reason" maxlength="200" autocomplete="off">', hint);

  function memberForm(who, priv) {
    const expired = isStaff() && !(priv?.expiry >= todayTW());
    const el = sheet(formHtml(`加入 ${esc(who.name)}`, `
      ${expired ? `<p class="banner note" role="note"><span><b>${priv?.expiry ? `效期已過（${esc(priv.expiry)}），沒有補貼。` : priv === false ? '現在讀不到對方的效期。' : '沒有效期資料，沒有補貼。'}</b></span></p>` : isStaff() ? `<p class="small">到期日 ${esc(priv.expiry)}</p>` : '<p class="small">你看不到對方的效期。<b>效期已過的人沒有補貼。</b></p>'}
      ${navigator.onLine ? '' : '<p class="banner note" role="note"><span><b>現在離線，還不知道對方的保險資料齊不齊全。</b>現場和空拍需要保險資料，不齊全的話，連上網路後會退回，要由本人補好再重新簽名。</span></p>'}
      ${reasonFld('備註（可不填）', '例如：熟悉這一帶地形')}`));
    const f = el.querySelector('form');
    el.querySelector('[data-back]').onclick = pickMember;
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = { ...readPick(f), reason: f.querySelector('#f-reason').value.trim() };
      if (showErrors(f, pickErrors(v))) return;
      const next = f.querySelector('[type=submit]');
      next.disabled = true;
      let insured = null;
      try {
        insured = navigator.onLine && needsCover(v.group) ? await co.insuranceState(who.id) : 'filled'; // 離線時送出後再由雲端檢查
      } catch (err) {
        next.disabled = false;
        return void (f.querySelector('.form-msg').innerHTML = errBox(err));
      }
      if (!el.isConnected) return;
      next.disabled = false;
      if (insured === 'partial') return void (f.querySelector('.form-msg').innerHTML = errBox(new Error(`${who.name}的保險資料不完整，現在不能加入。${co.WHO_FILLS}`)));
      const insurance = insured === 'none' ? await askInsurance({ name: who.name }) : null;
      if (insured === 'none' && !insurance) return;
      await signAndSend({ personId: who.id, ...v, insurance }, who.name);
    };
  }
  function guestForm() {
    const personId = co.newGuestId();
    const input = (key, type = 'text', max = 60) => `<input type="${type}" id="f-${key}" maxlength="${max}" autocomplete="off">`;
    const el = sheet(formHtml('加入非搜救員', `
      <p class="banner note" role="note"><span><b>沒有補貼、沒有積分，也看不到案情。</b>需要用 App 看案情的人，請管理員先建立人員資料。</span></p>
      ${fld('name', '姓名', input('name'))}${reasonFld('加入的原因', '例如：林管處巡山員，帶路')}
      ${fld('phone', '手機號碼', input('phone', 'tel', 20))}${fld('emergencyName', '緊急聯絡人姓名', input('emergencyName'))}${fld('emergencyPhone', '緊急聯絡人電話', input('emergencyPhone', 'tel', 20))}${fld('emergencyRelation', '和緊急聯絡人的關係（可不填）', input('emergencyRelation'))}`));
    const f = el.querySelector('form');
    const val = (k) => f.querySelector(`#f-${k}`).value.trim();
    el.querySelector('[data-back]').onclick = closeSheet;
    f.onsubmit = async (e) => {
      e.preventDefault();
      const v = { ...readPick(f), name: val('name'), reason: val('reason') };
      const { errors, value: contact } = contactErrors({ phone: val('phone'), emergency: { name: val('emergencyName'), phone: val('emergencyPhone'), relation: val('emergencyRelation') } });
      if (!contact.emergency.name) errors.emergencyName = '請填緊急聯絡人的名字';
      if (!contact.emergency.phone) errors.emergencyPhone = '請填緊急聯絡人的電話';
      if (showErrors(f, { ...(v.name ? {} : { name: '請填姓名' }), ...(v.reason ? {} : { reason: '請填加入的原因' }), ...errors, ...pickErrors(v) })) return;
      const insurance = needsCover(v.group) ? await askInsurance({ name: v.name }) : null;
      if (insurance || !needsCover(v.group)) await signAndSend({ personId, ...v, contact, insurance }, v.name);
    };
  }
  // 簽名、送出、核准。沒成功時內容還在，可以再試，不用重新簽名
  async function signAndSend(x, name) {
    if (!p.alive()) return;
    const cover = needsCover(x.group);
    const signature = cover ? await askSignature({ title: d.notice.title, dates: x.dates, group: x.group, name, onBehalf: true }) : null;
    if ((cover && !signature) || !p.alive()) return;
    const { need, approved } = seat(d.notice, x.group);
    const over = approved + 1 > need;
    const el = sheet(`<h2>${cover ? '請把手機交還帶隊官' : `加入 ${esc(name)}`}</h2><p>${esc(name)}・${GROUPS[x.group]}・${daysText(x.dates)}</p>${cover ? '' : '<p class="small">後勤不用保險資料，也不用簽名。</p>'}
      ${over ? `<p class="banner note" role="note">${GROUPS[x.group]}需要 ${need} 人，加入後會有 ${approved + 1} 人，超過名額。確定需要再加入。</p>` : ''}
      <div class="form-msg" aria-live="polite"></div><div class="btn-row" style="margin-top:14px"><button type="button" class="btn primary" id="amGo">${over ? '超額也要加入並核准' : '加入並核准'}</button><button type="button" class="btn" data-back>不加入</button></div>`);
    el.querySelector('[data-back]').onclick = closeSheet;
    el.querySelector('#amGo').onclick = async (e) => {
      const b = e.currentTarget;
      const quit = el.querySelector('[data-back]');
      quit.disabled = true;
      try {
        const r = await busy(b, '加入中…', () => co.addPerson(id, { ...x, signature }));
        closeSheet();
        toast(r.status === 'approved' ? `${name}已加入並核准` : r.status === 'queued' ? `${name}的加入還在這支手機，連上網路後會自動送出，之後還要核准` : `${name}已在名單上，但還沒核准：${r.error}`, r.status === 'approved' ? 4000 : 9000);
      } catch (err) {
        if (!el.isConnected) return toast(err.message, 8000);
        el.querySelector('.form-msg').innerHTML = errBox(err);
        b.disabled = false;
      }
      quit.disabled = false;
    };
  }

  p.root.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const s = d.list?.find((x) => x.id === b.dataset.id);
    if (act === 'member') return pickMember();
    if (act === 'guest') return guestForm();
    if (act === 'drop') {
      const q = d.queue.find((x) => x.personId === b.dataset.id);
      if (q && !q.error && !(await confirmBox('要放棄這筆還沒送達的加入嗎？放棄後要重新加入。', { ok: '放棄' }))) return;
      return dropSignup(id, b.dataset.id);
    }
    if (!s) return;
    if (act === 'approve') return review(s);
    if (act === 'decline') {
      if (!(await confirmBox(`不同意 ${s.name} ${[s.wantGroup && `換到${GROUPS[s.wantGroup]}`, extraDates(s).length && `增加 ${daysText(extraDates(s))}`].filter(Boolean).join('、')}？原本核准的${GROUPS[s.group]}和日期不受影響。`, { ok: '不同意' }))) return;
      if (await p.run(document.getElementById(b.id), '處理中…', () => co.declineDates(id, s.id))) toast(`已退回，${s.name}維持原本核准的內容`);
      return draw();
    }
    const pending = s.status === 'pending';
    const others = elsewhere(s.id).length > 0;
    const stay = Object.keys(d.served.find((x) => x.id === s.id)?.actual || {}).length > 0;
    const reason = await askReason({
      title: pending ? `不採用 ${s.name} 的報名？` : d.trips.length > 1 ? `把 ${s.name} 移出${tripName(d.notice)}？` : `移除 ${s.name}？`, ok: pending ? '不採用' : '移除',
      hint: s.kind === 'guest' ? '原因只留在這份名單。' : pending ? '會通知本人，原因本人看得到。' : others ? '會通知本人，原因本人看得到。只移出這一梯，別梯還在，所以仍看得到案情。' : stay ? '會通知本人，原因本人看得到。已經有出勤紀錄，所以仍看得到案情，出勤也會保留。' : '會通知本人，原因本人看得到。移除後就看不到案情。',
    });
    if (!reason || !p.alive()) return;
    if (await p.run(document.getElementById(b.id), '處理中…', () => co.withdrawSignup(id, s.id, reason))) {
      const wait = d.list.filter((x) => x.status === 'pending' && x.group === s.group && x.id !== s.id);
      toast(pending ? '已處理' : `${s.name}已移除${wait.length ? `。${GROUPS[s.group]}還有 ${wait.length} 人在等：${wait.map((x) => x.name).join('、')}` : ''}`, wait.length ? 7000 : undefined);
    }
    draw();
  };

  let filling = false;
  const fill = async () => {
    if (filling || !d.list || !d.contactsRead) return;
    filling = true;
    await co.fillContacts(id, d.list, d.contacts).catch(() => {}); // 補不上時畫面會說還沒有聯絡資料
    filling = false;
  };
  const loadQueue = async () => {
    d.queue = (await pendingSignups().catch(() => [])).filter((x) => x.trip === id && x.kind !== 'self');
    draw();
  };
  // 封存之後不能一次讀整份，改成名單到了再一個一個讀隊員的
  let asked = false;
  const readContacts = async () => {
    if (!archived || asked || !d.list) return;
    asked = true;
    try {
      got('contacts')(await co.contactsOf(caseId, d.list.filter((s) => s.kind !== 'guest').map((s) => s.id)), null);
    } catch (e) {
      asked = false;
      got('contacts')(null, e);
    }
  };
  const got = (key) => (v, error) => {
    if (error) {
      if (key !== 'contacts') d.error = error;
      else d.contactsFailed = true;
    } else {
      d[key] = v;
      if (key === 'contacts') d.contactsRead = true;
      if (key === 'list') readContacts();
      fill();
    }
    draw();
  };
  p.keep(co.watchNotice(id, got('notice')));
  p.keep(co.watchSignups(id, got('list')));
  if (!archived) p.keep(co.watchContacts(caseId, got('contacts')));
  // 只用來多顯示一點，讀不到就不顯示
  const extra = (key) => (v) => {
    d[key] = v || [];
    draw();
  };
  p.keep(co.watchTrips(caseId, true, extra('trips')));
  p.keep(co.watchTeam(caseId, extra('team')));
  p.keep(co.watchServed(caseId, extra('served')));
  window.addEventListener('signup-outbox', loadQueue);
  window.addEventListener('online', readContacts);
  p.keep(() => {
    window.removeEventListener('signup-outbox', loadQueue);
    window.removeEventListener('online', readContacts);
  });
  listPeople().then((list) => {
    d.roster = list;
    draw();
  }, () => {});
  loadQueue();
  draw();
}
