// 家屬表單（#/family?id=案件）：產生給家屬的連結，並把家屬填的和案件現有的並排，逐欄選要採用哪些。
// 只有這個案件的帶隊官和幹部以上能用，權限以 firestore.rules 為準。家屬填的一律當純文字，用 esc 顯示，不變成連結。
import { esc, toast, confirmBox, copyText } from '../ui.js';
import { isStaff, isAdmin } from '../cloud.js';
import { db } from '../db.js';
import * as log from '../log.js';
import { isClosed, isArchived } from '../lib/caseAccess.js';
import { familyLink } from '../lib/familyForm.js';
import { familyRows } from '../lib/familyReview.js';
import * as ff from '../familyForm.js';
import { startPage, destroy, hashId, showCallout, chip } from './callout.js';
import { card, errBox } from './people.js';

const H1 = '<h1 class="page-title">家屬表單</h1>';
const timeText = (at) => (at ? new Date(Date.parse(at) + 8 * 3600000).toISOString().slice(5, 16).replace('T', ' ').replace('-', '/') : '剛剛');
// 還沒切換權限前，結案只記在狀態
const ended = (c) => isClosed(c) || c?.meta?.status === '結案';

export const familyHref = (id) => `#/family?id=${encodeURIComponent(id)}`;
// 能用的條件和召集一樣：雲端上的正式案件，帶隊官或幹部以上
export const showFamily = showCallout;

// 案件設定的入口
export const familyCard = (c) => (showFamily(c)
  ? `<section class="card"><h2>家屬表單 <span data-family-count></span></h2><div class="link-list"><a href="${familyHref(c.id)}">給家屬的連結，以及家屬填的資料<span aria-hidden="true">›</span></a></div></section>`
  : '');
export async function showFamilyCount(el, c) {
  const box = el.querySelector('[data-family-count]');
  if (!box) return;
  try {
    const n = await ff.countPending(c.id);
    if (n && box.isConnected) box.innerHTML = chip(`${n} 份待審`, 'warn');
  } catch (e) {
    log.warn('家屬表單', '讀不到待審數', e.code || e.name); // 點進去會說明
  }
}

export { destroy };
export const render = (el, app) => startPage(el, '家屬表單', (p) => open(p, app), app);

async function open(p, app) {
  const id = hashId();
  const back = `<a class="btn" href="#/case?id=${encodeURIComponent(id)}">← 回案件設定</a>`;
  let c = await db.get('cases', id); // 比對與存檔用同一份，才知道隊友有沒有也改
  if (!p.alive()) return;
  if (!showFamily(c)) return p.paint(`${H1}${card('<p>只有這個案件的帶隊官和幹部可以看家屬表單。</p>')}<a class="btn" href="#/list">回案件目錄</a>`);
  if (isArchived(c) && !isAdmin()) return p.paint(`${H1}${card('<p>案件結案超過 30 天，家屬填的資料只有管理員看得到。</p>')}${back}`);

  const d = { template: undefined, codes: null, list: null, templateError: null, linkFailed: null, codesError: null, error: null };
  const failed = new Map(); // 待審編號 → 沒存成功的原因。存在這裡，重畫才不會不見
  const picked = new Map(); // 待審編號 → 勾選的欄位
  const opened = new Map(); // 展開或收起
  const picksOf = (x) => picked.get(x.id) || new Set();
  const mayReview = () => isStaff() || !isClosed(c);
  const draw = () => p.alive() && p.paint(html());

  function linkHtml() {
    const head = '<h2>給家屬的連結';
    if (d.templateError || d.codesError) return `${head}</h2>${errBox(new Error('現在讀不到連結，請到訊號好的地方重新打開這一頁。'))}`;
    if (d.template === undefined || !d.codes) return `${head}</h2><p class="muted" role="status">讀取中…</p>`;
    const now = d.codes.find((x) => x.active);
    const msg = `<div class="form-msg">${d.linkFailed ? errBox(d.linkFailed) : !d.codes.every((x) => x.sent || x.active) ? errBox(new Error('停用還沒送到雲端，舊的連結可能還能用。請到訊號好的地方等一下。')) : ''}</div>`;
    const stop = now ? '<button type="button" class="btn danger" id="famStop" data-net>停用連結</button>' : '';
    if (ended(c)) return `${head}</h2><p>案件已結案，不再收家屬填的資料。</p>${stop ? `<div class="btn-row">${stop}</div>` : ''}${msg}`;
    const url = now && familyLink(d.template, now.code);
    if (!d.template || (now && !url)) return `${head}</h2><p>表單還沒設定好，請聯絡管理員。</p>${stop ? `<div class="btn-row">${stop}</div>` : ''}${msg}`;
    if (!now) return `${head}</h2><p>產生連結後，傳給家屬填寫。</p><div class="btn-row"><button type="button" class="btn primary" id="famNew" data-net>產生連結</button></div>${msg}`;
    if (!now.sent) return `${head} ${chip('還沒送出', 'warn')}</h2><p>連結還沒送到雲端，先不要傳給家屬。</p>${msg}`;
    return `${head} ${chip('使用中', 'ok')}</h2>
      <p class="fam-url small">${esc(url)}</p>
      <div class="btn-row"><button type="button" class="btn primary" id="famCopy">複製連結</button><button type="button" class="btn" id="famNew" data-net>重新產生</button>${stop}</div>
      <p class="muted small">家屬送出後，大約 5 分鐘會出現在下面。</p>${msg}`;
  }

  function rowHtml(x, r, can) {
    if (r.same) return `<li class="same"><div class="fam-head">${esc(r.label)} ${chip(r.append ? '案件已經有' : '相同')}</div><span class="fam-val">${esc(r.family)}</span></li>`;
    const tag = !r.current ? chip('案件還沒填') : r.append ? chip('會加在現有的後面') : chip('和案件不同', 'warn');
    const box = can ? `<input type="checkbox" id="pick-${esc(x.id)}-${r.key}" data-key="${r.key}" ${picksOf(x).has(r.key) ? 'checked' : ''}>` : '';
    const tagName = can ? 'label' : 'div';
    return `<li><${tagName}><span class="fam-head">${box}<span>${esc(r.label)}</span> ${tag}</span>
      <span class="fam-two"><span><small>家屬填的</small><span class="fam-val">${esc(r.family)}</span></span><span><small>案件現有的</small><span class="fam-val">${r.current ? esc(r.current) : '（沒有填）'}</span></span></span></${tagName}></li>`;
  }

  // 主要按鈕：勾了就採用；全部都已經在案件裡就只要標記
  function mainButton(x, rows) {
    const n = rows.filter((r) => !r.same && picksOf(x).has(r.key)).length;
    if (n) return { act: 'adopt', text: `採用勾選的 ${n} 項` };
    if (rows.length && rows.every((r) => r.same) && x.status !== 'adopted') return { act: 'settle', text: '不用再改，標成已採用' };
    return { act: 'adopt', text: '先勾選要採用的項目', off: true };
  }

  function itemHtml(x, first) {
    const rows = familyRows(x.answers, c);
    const can = mayReview();
    const diff = rows.filter((r) => !r.same);
    const blank = diff.filter((r) => !r.current && !picksOf(x).has(r.key));
    const who = x.answers?.fillerName ? `${x.answers.fillerName}${x.answers.fillerRelation ? `（${x.answers.fillerRelation}）` : ''}` : '沒有寫姓名';
    const main = mainButton(x, rows);
    const state = { adopted: chip('已採用', 'ok'), rejected: chip('不採用') }[x.status] || '';
    const show = opened.has(x.id) ? opened.get(x.id) : first;
    return `<details class="fold fam ${x.status === 'pending' ? 'card' : ''}" data-item="${esc(x.id)}" ${show ? 'open' : ''}>
      <summary><span class="hist-head">${esc(who)} ${state}<span class="hist-what muted small">${timeText(x.submittedAt || x.at)} 送出</span></span></summary>
      <ul class="fam-list">${rows.map((r) => rowHtml(x, r, can)).join('')}</ul>
      ${can ? `${blank.length > 1 ? `<button type="button" class="btn" style="width:100%;margin-bottom:8px" id="blank-${esc(x.id)}" data-act="blank">勾選案件還沒填的 ${blank.length} 項</button>` : ''}
      <div class="btn-row"><button type="button" class="btn primary" id="main-${esc(x.id)}" data-act="${main.act}" ${main.off ? 'disabled' : 'data-net'}>${main.text}</button>
        ${x.status === 'pending' ? `<button type="button" class="btn danger" id="no-${esc(x.id)}" data-act="reject" data-net>不採用這份</button>` : ''}</div><div class="form-msg">${failed.has(x.id) ? errBox(failed.get(x.id)) : ''}</div>` : ''}
    </details>`;
  }

  function html() {
    const waiting = (d.list || []).filter((x) => x.status === 'pending');
    const done = (d.list || []).filter((x) => x.status !== 'pending');
    const list = d.error ? errBox(new Error('現在讀不到家屬填的資料，請到訊號好的地方重新打開這一頁。'))
      : !d.list ? '<p class="muted" role="status">讀取中…</p>'
        : `${!mayReview() ? '<p class="banner note">案件已結案，只能看。要採用請找幹部。</p>' : ''}${waiting.length ? waiting.map((x, i) => itemHtml(x, i === 0)).join('') : card('<p>沒有待審的資料。</p>')}
        ${done.length ? `<details class="fold card fam" data-item="done" ${opened.get('done') ? 'open' : ''}><summary><h2>處理過的 ${chip(`${done.length} 份`)}</h2></summary>${done.map((x) => itemHtml(x, false)).join('')}</details>` : ''}`;
    return `${H1}<p class="muted">${esc(c.meta.title || c.meta.name)}</p>
      <p class="banner" role="status" data-offline hidden>目前離線，只能看，不能採用或修改連結。</p>
      <section class="card fam-link">${linkHtml()}</section>
      <section><h2>待審${waiting.length ? ` ${chip(`${waiting.length} 份`, 'warn')}` : ''}</h2>${list}</section>${back}`;
  }

  const reloadCase = async () => {
    const latest = await db.get('cases', id);
    if (!p.alive() || !latest) return;
    c = latest;
    draw();
  };

  // 收起、展開也會跟著重畫，所以要記下來
  p.root.addEventListener('toggle', (e) => p.alive() && e.target.dataset?.item && opened.set(e.target.dataset.item, e.target.open), true);
  p.root.addEventListener('change', (e) => {
    const key = p.alive() && e.target.dataset.key;
    if (!key) return;
    const item = e.target.closest('[data-item]').dataset.item;
    const set = new Set(picked.get(item));
    e.target.checked ? set.add(key) : set.delete(key);
    picked.set(item, set);
    draw();
  });
  p.root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b || !p.alive() || p.working) return;
    const codes = (d.codes || []).filter((x) => x.active).map((x) => x.code);
    if (b.id === 'famCopy') return copyText(familyLink(d.template, codes[0]));
    if (b.id === 'famNew') {
      if (codes.length && !(await confirmBox('重新產生連結？舊的連結會馬上停用，剛填好、這裡還沒看到的也不會進來。要把新的傳給家屬。', { ok: '重新產生' }))) return;
      if (await sendLink(b, '產生中…', () => ff.renewCode(id, codes))) toast('已產生，按「複製連結」傳給家屬', 4000);
      return draw();
    }
    if (b.id === 'famStop') {
      if (!(await confirmBox('停用這個連結？家屬之後用它填的，還有剛填好、這裡還沒看到的，都不會進來。已經收到的不受影響。', { ok: '停用' }))) return;
      if (await sendLink(b, '停用中…', () => ff.stopCodes(codes))) toast('連結已停用');
      return draw();
    }
    const x = d.list?.find((i) => i.id === b.closest('[data-item]')?.dataset.item);
    if (x && b.dataset.act) await act(b, b.dataset.act, x);
  });

  // 失敗的原因存起來，重畫後還看得到
  const attempt = (b, text, fn, keep) => p.run(b, text, async () => {
    keep(null);
    try {
      return await fn();
    } catch (e) {
      keep(e);
      throw e;
    }
  });
  const send = (b, text, x, fn) => attempt(b, text, fn, (e) => (e ? failed.set(x.id, e) : failed.delete(x.id)));
  const sendLink = (b, text, fn) => attempt(b, text, fn, (e) => { d.linkFailed = e; });

  async function act(b, what, x) {
    const base = c;
    const rows = familyRows(x.answers, base);
    const chosen = rows.filter((r) => !r.same && picksOf(x).has(r.key));
    if (what === 'blank') {
      picked.set(x.id, new Set([...picksOf(x), ...rows.filter((r) => !r.same && !r.current).map((r) => r.key)]));
      return draw();
    }
    if (what === 'reject') {
      if (!(await confirmBox('不採用這份資料？案件不會改變，之後仍可以在「處理過的」找到。', { ok: '不採用' }))) return;
      if (await send(b, '處理中…', x, () => ff.rejectIntake(id, x))) toast('已標成不採用');
    } else if (what === 'settle') {
      if (await send(b, '處理中…', x, () => ff.settleIntake(id, x, rows.filter((r) => r.same).map((r) => r.key)))) toast('已標成已採用');
    } else {
      const over = chosen.filter((r) => r.current && !r.append).map((r) => r.label);
      if (!(await confirmBox(over.length ? `會換掉案件現有的：${over.join('、')}。確定採用這 ${chosen.length} 項？` : `把這 ${chosen.length} 項存進案件？`, { ok: '採用' }))) return;
      let saved = [];
      const ok = await send(b, '儲存中…', x, async () => {
        saved = await ff.adoptIntake(id, x, chosen.map((r) => r.key), base);
      });
      await app.reload();
      if (ok) {
        picked.delete(x.id);
        toast(!saved.length ? '保留案件原本的內容，這份還在待審' : saved.length < chosen.length ? `已採用 ${saved.length} 項，其他保留案件原本的內容` : `已採用 ${saved.length} 項，案件已更新`, 5000);
      }
      return reloadCase();
    }
    draw();
  }

  // 隊友改了案件，並排的內容要跟著換
  window.addEventListener('cloud-data', reloadCase);
  p.keep(() => window.removeEventListener('cloud-data', reloadCase));
  draw();
  const seen = (key, errorKey) => (value, e) => {
    if (e) log.warn('家屬表單', '讀取失敗', e.code || e.name);
    d[key] = value;
    d[errorKey] = e;
    draw();
  };
  p.keep(ff.watchTemplate(seen('template', 'templateError')));
  p.keep(ff.watchCodes(id, seen('codes', 'codesError')));
  p.keep(ff.watchIntake(id, seen('list', 'error')));
}
