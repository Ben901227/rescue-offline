// 案件編輯器：用表單填寫案件，存到本機並上傳到雲端。
// 表單由下方 SECTIONS 描述產生，要加欄位只需改這份描述。

import { esc, toast, confirmBox, draftConflictBox } from '../ui.js';
import { icon } from '../icons.js';
import { db, kv } from '../db.js';
import { validateCase, caseStatus, debriefForEdit, debriefForSave, tidySignalPoints } from '../lib/caseSchema.js';
import { restoreDraft, fieldLabels, changedFields } from '../lib/caseDiff.js';
import { DRAFT_KEYS, NEW_DRAFT, draftSlots, draftRevoked } from '../lib/drafts.js';
import { getPath, setPath, tidy } from '../lib/path.js';
import { parseCoordinate, wgs84ToTwd97, nearTaiwan } from '../lib/twd97.js';
import { pickPoint, pickBounds } from '../mapPicker.js';
import { TYPE_LABEL } from '../markers.js';
import { KEY_POINTS } from '../lib/mapLabels.js';
import { saveAndUpload, caps, canCreate, email, isStaff, inPractice, state as cloud } from '../cloud.js';
import { isClosed } from '../lib/caseAccess.js';
import { readOnlyBanner } from './caseaccess.js';
import { todayTW } from '../lib/roster.js';
import { saveBtn, saveNote } from '../saveStatus.js';
import { waitingMark } from './gps.js';
import { copyRate } from '../attendance.js';
import * as log from '../log.js';
import { photoPending, editPhotoSheet, watchPhotos, PARTIAL_TEXT, personLabel, deletePhoto, setSensitive, photoImg, swapHtml, sensLabel, openLightbox, releaseUrls, pickAndUpload } from '../photos.js';

const MARKER_TYPES = ['ipp', 'camp', 'cp', 'poi'];

// type: text | textarea | number | date | select | lines（一行一項）| coord | bbox | repeat
const SECTIONS = [
  {
    key: 'basic',
    title: '基本資料',
    fields: [
      { path: 'meta.name', label: '案件短名', hint: '顯示在頂部，例如：示範山', required: true },
      { path: 'meta.title', label: '完整名稱', hint: '例如：2026.10 示範山失蹤案' },
      { path: 'meta.status', label: '狀態', type: 'select', hint: '填了發現座標會自動變成「已尋獲」', options: [['搜索中', '搜索中'], ['已尋獲', '已尋獲'], ['暫停', '暫停'], ['結案', '結案']] },
      { path: 'meta.missingDate', label: '失蹤日期', type: 'date', hint: '不確定可以不填。找到人後用來算「失蹤後第幾天尋獲」' },
      { path: 'meta.reportDate', label: '通報日期', type: 'date' },
      { path: 'meta.location', label: '案件所在地' },
      { path: 'meta.commandPost', label: '前進指揮所' },
      { path: 'meta.dailyMeeting', label: '每日會議時間地點' },
      { path: 'meta.assembly', label: '集合與出發時間', type: 'lines' },
      { path: 'meta.team', label: '搜救單位' },
      { path: 'meta.notice', label: '頂部提醒文字', type: 'textarea' },
    ],
  },
  { key: 'report', title: '通報事由', fields: [{ path: 'report', label: '哪裡、何時、原因、什麼、如何發生', type: 'textarea' }] },
  {
    key: 'subject',
    title: '失聯者',
    fields: [
      { path: 'subject.name', label: '姓名' },
      { path: 'subject.nickname', label: '暱稱' },
      { path: 'subject.gender', label: '性別', type: 'select', options: [['', '—'], ['男', '男'], ['女', '女'], ['其他', '其他']] },
      { path: 'subject.age', label: '年齡', type: 'number' },
      { path: 'subject.height', label: '身高 (cm)' },
      { path: 'subject.weight', label: '體重 (kg)' },
      { path: 'subject.hair', label: '髮型' },
      { path: 'subject.medical', label: '疾病史', type: 'textarea' },
      { path: 'subject.phone', label: '手機號碼', inputmode: 'tel' },
      { path: 'subject.phoneOS', label: '手機系統／電信', hint: '例如：iOS、中華電信，會用離線地圖' },
      { path: 'subject.mapReading', label: '讀圖能力' },
      { path: 'subject.styles', label: '行路風格', type: 'lines', hint: '一行一項，例如：傳統路、探勘' },
      { path: 'subject.experience', label: '登山經歷', type: 'textarea' },
      { path: 'subject.social', label: '社群帳號', type: 'repeat', add: '新增帳號', fields: [{ path: 'type', label: '類型', hint: 'FB / IG / Line' }, { path: 'value', label: '帳號或網址' }] },
      { path: 'subject.notes', label: '質性分析', type: 'repeat', add: '新增一則', fields: [{ path: 'source', label: '來源（誰說的）' }, { path: 'text', label: '內容', type: 'textarea' }] },
    ],
  },
  {
    key: 'reporter',
    title: '通報人',
    fields: [
      { path: 'reporter.name', label: '姓名' },
      { path: 'reporter.relation', label: '與失聯者關係' },
      { path: 'reporter.phone', label: '手機', inputmode: 'tel' },
      { path: 'reporter.line', label: 'Line' },
    ],
  },
  {
    key: 'clothing',
    title: '穿著與裝備',
    fields: [
      { path: 'clothing', label: '當天穿著', type: 'repeat', add: '新增穿著', fields: [{ path: 'part', label: '部位', hint: '頭／上身／下身／腳' }, { path: 'item', label: '物品' }, { path: 'desc', label: '顏色與品牌' }] },
      { path: 'gear', label: '登山裝備', type: 'repeat', add: '新增裝備', fields: [{ path: 'item', label: '物品' }, { path: 'desc', label: '顏色與品牌' }] },
    ],
  },
  {
    key: 'ipp',
    title: 'IPP、PLS、LKP 與最後目擊',
    fields: [
      { path: 'ipp.lastSeen', label: '最後目擊時間／地點', type: 'textarea' },
      { path: 'ipp.likelyArea', label: '最有可能出現的地點' },
      { path: 'ipp.lastContact', label: '最後可能交談的人' },
      { path: 'ipp', label: 'IPP 初始搜索計畫點', type: 'coord', desc: `${KEY_POINTS.ipp.q}${KEY_POINTS.ipp.desc}` },
      { path: 'ipp.pls', label: 'PLS 最後目擊位置', type: 'coord', desc: `${KEY_POINTS.pls.q}${KEY_POINTS.pls.desc}` },
      { path: 'ipp.pls.note', label: 'PLS 依據', hint: '例如：隊友說在步道岔路口和他分開' },
      { path: 'ipp.lkp', label: 'LKP 最後已知位置', type: 'coord', desc: `${KEY_POINTS.lkp.q}${KEY_POINTS.lkp.desc}` },
      { path: 'ipp.lkp.note', label: 'LKP 依據', hint: '例如：步道旁邊坡撿到他的水壺' },
      { path: 'ipp.contacts', label: '可提供訊息的人', type: 'repeat', add: '新增聯絡人', fields: [{ path: 'name', label: '姓名' }, { path: 'phone', label: '電話', inputmode: 'tel' }, { path: 'note', label: '備註' }] },
    ],
  },
  {
    key: 'itinerary',
    title: '原定行程',
    fields: [
      { path: 'itinerary', label: '每日行程', type: 'repeat', add: '新增一天', fields: [{ path: 'day', label: '天', hint: 'D1' }, { path: 'date', label: '日期', hint: '10/09' }, { path: 'plan', label: '行程', type: 'textarea' }] },
      { path: 'retreatPlan', label: '撤退計畫及隊伍其他資訊', type: 'textarea' },
    ],
  },
  {
    key: 'area',
    title: '案件所在地與地圖',
    fields: [
      { path: 'area.bbox', label: '搜索範圍', type: 'bbox' },
      { path: 'area.markers', label: '地圖標記', type: 'repeat', add: '新增標記', fields: [{ path: 'name', label: '名稱' }, { path: 'type', label: '類型', type: 'select', options: MARKER_TYPES.map((t) => [t, TYPE_LABEL[t]]) }, { path: '', label: '座標', type: 'coord' }, { path: 'note', label: '備註' }] },
      { path: 'area.signal', label: '訊號握手資訊', type: 'textarea' },
      { path: 'area.signalPoints', label: '可通訊／訊號點', type: 'repeat', add: '新增訊號點', hint: '現場哪裡手機有訊號、哪裡無線電打得通，一個地點一筆', fields: [{ path: 'name', label: '地點', hint: '例如：稜線 2K 鞍部' }, { path: 'via', label: '電信或頻道', hint: '例如：中華電信 2 格、145.00 可通指揮所' }, { path: '', label: '座標（選填）', type: 'coord', emptyHint: '可以不填；有填就會標在地圖上' }, { path: 'note', label: '備註' }] },
      { path: 'area.weather', label: '天氣概況', type: 'textarea' },
      { path: 'area.localContacts', label: '當地聯絡人', type: 'repeat', add: '新增聯絡人', fields: [{ path: 'name', label: '頭銜／姓名' }, { path: 'phone', label: '電話', inputmode: 'tel' }, { path: 'note', label: '備註' }] },
    ],
  },
  {
    key: 'teams',
    title: '任務分組與無線電',
    fields: [
      { path: 'radio.public', label: '公頻' },
      { path: 'radio.team', label: '小隊頻' },
      { path: 'teams', label: '分組', type: 'repeat', add: '新增分組', fields: [{ path: 'date', label: '日期', hint: '10/12' }, { path: 'name', label: '隊名' }, { path: 'members', label: '成員' }, { path: 'area', label: '負責區域' }, { path: 'channel', label: '頻道' }, { path: 'note', label: '備註' }] },
    ],
  },
  {
    key: 'log',
    title: '每日搜救紀錄',
    fields: [
      { path: 'log', label: '紀錄', type: 'repeat', add: '新增一天', fields: [{ path: 'date', label: '日期', hint: '10/11' }, { path: 'personnel', label: '出勤人員' }, { path: 'names', label: '協勤人員名單', type: 'lines', hint: '一行一個名字，只寫本隊的人；協勤紀錄最後會列出。沒填就用分組的成員' }, { path: 'entries', label: '搜救紀錄', type: 'lines', hint: '一行一則' }, { path: 'meeting', label: '晚會內容', type: 'textarea' }] },
    ],
  },
  {
    key: 'found',
    title: '發現失聯者',
    found: true,
    fields: [
      { path: 'found.time', label: '發現時間', hint: '例如：2026-10-12 11:36。要寫年月日，才能算出第幾天尋獲' },
      { path: 'found', label: '發現座標', type: 'coord' },
      { path: 'found.distanceFromIpp', label: '距 IPP 直線距離', hint: '留空會依 IPP 與發現座標自動計算' },
      { path: 'found.condition', label: '狀況（意識、傷勢）', type: 'textarea' },
      { path: 'found.narrative', label: '經過', type: 'textarea' },
      { path: 'found.by', label: '紀錄者' },
    ],
  },
  {
    key: 'debrief',
    title: '行後檢討',
    fields: [
      { path: 'debrief.cause', label: '原因', type: 'textarea', hint: '為什麼會失聯、受困或發生事故' },
      { path: 'debrief.lessons', label: '經驗與建議', type: 'lines', hint: '一行一則，例如：出發前把行程交給家人' },
      { path: 'debrief.source', label: '資料來源', hint: '例如：本人自述、行後會議' },
      { path: 'debrief.url', label: '連結', type: 'textarea', hint: '相關貼文或紀錄的網址，一行一個' },
      { path: 'debrief.news', label: '新聞', type: 'textarea', hint: '新聞報導的網址或標題，一行一則' },
    ],
  },
];

// ---- 給修改歷史用的中文名稱（js/views/history.js） ----
const ALL_FIELDS = SECTIONS.flatMap((s) => s.fields.map((f) => ({ ...f, section: s.title })));
const NO_LABEL = { checklist: '裝備清單', 'ipp.rings': '距離圈', schemaVersion: '資料版本', 'meta.updated': '資料更新日期', 'meta.source': '資料來源', 'subject.phoneOS': '手機系統／電信' };
const PART = { lat: '緯度', lng: '經度', note: '依據', group: '分類', items: '項目', text: '', name: '名稱', date: '日期', source: '來源' };
// ['subject', 'hair'] → '失聯者：髮型'；整區（['subject']）→ '失聯者'；coord：path 是座標（['ipp'] → IPP 那個點，不是整區）
export function fieldName(path, coord = false) {
  const p = path.join('.');
  const f = ALL_FIELDS.find((x) => x.path === p);
  if (!coord && path.length === 1 && !(f && f.type === 'repeat') && ALL_FIELDS.some((x) => x.path.startsWith(`${p}.`))) return SECTIONS.find((s) => s.fields.some((x) => x.path.startsWith(`${p}.`))).title;
  if (f) return f.label === f.section || f.path === 'report' ? f.section : `${f.section}：${f.label}`;
  return NO_LABEL[p] || (path.length > 1 ? fieldName(path.slice(0, -1)) : p);
}
// 一個欄位裡面的小欄位叫什麼（每日紀錄的「日期」、整區的「髮型」）。回傳函式給 valueText 用
export function partName(path) {
  const p = path.join('.');
  const own = ALL_FIELDS.find((x) => x.path === p)?.fields || [];
  const inner = ALL_FIELDS.filter((x) => x.path.startsWith(`${p}.`));
  return (k) => {
    const hit = own.find((x) => x.path === k) || inner.find((x) => x.path === `${p}.${k}`) || ALL_FIELDS.find((x) => x.path === k);
    return hit ? hit.label : NO_LABEL[`${p}.${k}`] ?? PART[k] ?? inner.flatMap((x) => x.fields || []).find((x) => x.path === k)?.label ?? k;
  };
}

function blankCase(template) {
  const today = todayTW();
  return { ...structuredClone(template), id: '', meta: { ...template.meta, name: '', reportDate: today, updated: today } };
}

// 案件代號由程式產生：通報日期＋4 碼亂數，例如 2026-10-11-k3x9
async function generateId(reportDate) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(reportDate || '') ? reportDate : todayTW();
  for (;;) {
    const id = `${day}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
    if (!(await db.get('cases', id))) return id;
  }
}

const join = (base, p) => [base, p].filter((x) => x !== '' && x != null).join('.');

const hasCoord = (o) => o?.lat != null && o?.lng != null;
const coordValue = (o) => (hasCoord(o) ? `${o.lat}, ${o.lng}` : '');
// 座標欄位下面的小字：有座標顯示 TWD97，沒有就顯示提示
function coordNote(o, empty) {
  if (!hasCoord(o)) return { text: empty };
  if (!nearTaiwan(o.lat, o.lng)) return { text: '這個座標不在台灣附近，請確認有沒有打錯', warn: true };
  const t = wgs84ToTwd97(o.lat, o.lng);
  return { text: `TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}` };
}

function fieldHtml(f, draft, base = '') {
  const path = join(base, f.path);
  const v = getPath(draft, path);
  const id = `f_${path.replace(/\./g, '_')}`;
  const label = `<label for="${id}">${esc(f.label)}${f.required ? ' <span style="color:var(--accent)">*</span>' : ''}</label>`;
  const hint = f.hint ? `<small>${esc(f.hint)}</small>` : '';
  const common = `id="${id}" data-path="${esc(path)}" data-type="${f.type || 'text'}"`;
  switch (f.type) {
    case 'textarea':
      return `<div class="fld">${label}<textarea ${common} rows="3">${esc(v ?? '')}</textarea>${hint}</div>`;
    case 'lines':
      return `<div class="fld">${label}<textarea ${common} rows="3">${esc((v || []).join('\n'))}</textarea>${hint || '<small>一行一項</small>'}</div>`;
    case 'number':
      return `<div class="fld">${label}<input type="number" inputmode="numeric" ${common} value="${esc(v ?? '')}">${hint}</div>`;
    case 'date':
      return `<div class="fld">${label}<input type="date" ${common} value="${esc(v ?? '')}">${hint}</div>`;
    case 'select':
      return `<div class="fld">${label}<select ${common}>${f.options.map(([val, text]) => `<option value="${esc(val)}" ${String(v ?? '') === val ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>${hint}</div>`;
    case 'coord': {
      const o = getPath(draft, path) || {};
      const empty = f.emptyHint || '未知可留空（之後可在地圖長按補上）';
      const note = coordNote(o, empty);
      return `<div class="fld">${label}${f.desc ? `<small class="fld-desc">${esc(f.desc)}</small>` : ''}
        <div class="cl-row"><input type="text" ${common} value="${coordValue(o)}" placeholder="緯度, 經度 或 TWD97 X Y">
        <button class="btn small" type="button" data-pick="${esc(path)}" aria-label="在地圖上選點">${icon('pin')}</button></div>
        <small data-empty="${esc(empty)}" class="${note.warn ? 'warn' : ''}">${esc(note.text)}</small></div>`;
    }
    case 'bbox':
      return `<div class="fld">${label}<div class="cl-row"><input type="text" readonly value="${v ? esc(v.map((p) => p.join(', ')).join(' → ')) : '未設定'}">
        <button class="btn small" type="button" data-pickbox="${esc(path)}" aria-label="用地圖設定範圍">${icon('frame')}</button></div><small>用地圖框出搜索區域</small></div>`;
    case 'repeat': {
      const rows = Array.isArray(v) ? v : [];
      return `<div class="fld"><label>${esc(f.label)}</label>${f.hint ? `<small class="fld-desc">${esc(f.hint)}</small>` : ''}
        ${rows
          .map(
            (_, i) => `<div class="rep-row">
              <div class="rep-head"><b>#${i + 1}</b>
                <button class="btn small" type="button" data-rep="up" data-path="${esc(path)}" data-i="${i}" ${i ? '' : 'disabled'} aria-label="上移">${icon('up')}</button>
                <button class="btn small danger" type="button" data-rep="del" data-path="${esc(path)}" data-i="${i}" aria-label="刪除">${icon('x')}</button></div>
              ${f.fields.map((sf) => fieldHtml(sf, draft, `${path}.${i}`)).join('')}
            </div>`
          )
          .join('')}
        <button class="btn small" type="button" data-rep="add" data-path="${esc(path)}">${icon('plus', { size: 18 })}${esc(f.add || '新增')}</button></div>`;
    }
    default:
      return `<div class="fld">${label}<input type="text" ${f.inputmode ? `inputmode="${f.inputmode}"` : ''} ${common} value="${esc(v ?? '')}">${hint}</div>`;
  }
}

// 新增一列時的空白物件
function blankRow(path) {
  const spec = SECTIONS.flatMap((s) => s.fields).find((f) => f.type === 'repeat' && path.endsWith(f.path));
  const row = {};
  for (const sf of spec?.fields || []) {
    if (sf.type === 'coord') Object.assign(row, { lat: null, lng: null });
    else setPath(row, sf.path, sf.type === 'lines' ? [] : sf.type === 'select' ? sf.options[0][0] : '');
  }
  return row;
}

// 開啟表單時的整理：null 或舊的純文字行後檢討先轉成物件，表單才填得進去；手改的 JSON 可能不是陣列，新增與選點會出錯
function toForm(rec) {
  const { _sync, _localEdit, _base, ...data } = structuredClone(rec);
  data.debrief = debriefForEdit(data.debrief);
  if (data.area && data.area.signalPoints != null && !Array.isArray(data.area.signalPoints)) data.area.signalPoints = [];
  return data;
}
// 儲存前的整理
function toSave(form) {
  const out = tidy(structuredClone(form));
  out.schemaVersion = 1;
  out.debrief = debriefForSave(out.debrief);
  if (out.area?.signalPoints) out.area.signalPoints = tidySignalPoints(out.area.signalPoints);
  return out;
}
// 沒改過的案件經過表單後的樣子，用來判斷使用者真的改了哪些欄位（狀態會依發現座標自動算，見 draw）
const norm = (rec) => {
  const form = toForm(rec);
  form.meta = { ...form.meta, status: caseStatus(form) };
  return toSave(form);
};
let stopPhotos = null;
let leave = null; // 離開編輯頁時：把還沒讀的座標存進草稿，並拿掉監聽
let renderToken = 0;

export async function render(el, app) {
  const token = ++renderToken;
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const editId = params.get('id');
  const backTo = params.get('from'); // 從摘要頁哪一區的「編輯」進來，存檔後回到那裡
  const template = await fetch('cases/template.json').then((r) => r.json()).catch(() => ({ meta: {}, checklist: [] }));
  const original = editId ? await db.get('cases', editId) : null;
  if (editId && !original) {
    el.innerHTML = `<div class="card empty"><p>找不到案件 ${esc(editId)}</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  const can = original ? caps(original) : null;
  if (can ? !can.edit && !can.debrief : !canCreate()) {
    el.innerHTML = can
      ? `<div class="stack">${readOnlyBanner(original)}<div class="btn-row"><a class="btn" href="#/summary">回案件摘要</a></div></div>`
      : `<div class="card empty"><p>只有幹部能新增案件。需要新案件時請找幹部。</p><a class="btn" href="#/list">回案件目錄</a></div>`;
    return;
  }
  // 結案後只剩行後檢討可以改
  const debriefOnly = !!can && !can.edit;
  // 切換成只有參與的人看得到之後，正式案件的結案改由「參與的人」頁的按鈕處理（要一起記結案時間），選單不再列「結案」；舊值照樣顯示
  const viaButton = !!original && cloud.restricted && original._sync?.source === 'cloud' && (original._sync.root || 'cases') === 'cases';
  const statusField = (f) => {
    if (f.path !== 'meta.status' || !viaButton) return f;
    if (isClosed(original)) return { ...f, hint: '這個案件已結案。要重新開案，請到「參與的人」頁', options: f.options.filter(([v]) => v === '結案') };
    return { ...f, hint: `${f.hint}。要結案請到「參與的人」頁`, options: f.options.filter(([v]) => v !== '結案' || original.meta?.status === '結案') };
  };
  const draftKey = editId || NEW_DRAFT;
  const saved = await Promise.all(DRAFT_KEYS.map(kv.get));
  let draft = toForm(original || blankCase(template));
  draft.meta.status = caseStatus(draft);
  let base = original; // 這份表單是從哪一版開始改的，儲存時只送和它不同的欄位；跟著草稿一起存
  // 從摘要頁的「編輯」按鈕進來時，打開對應的區塊（?sec=subject,clothing），照片則捲到照片區
  const wanted = (params.get('sec') || '').split(',').filter(Boolean);
  const openSections = new Set(debriefOnly ? SECTIONS.map((sec, i) => (sec.key === 'debrief' ? i : -1)).filter((i) => i >= 0) : wanted.length ? SECTIONS.map((sec, i) => (wanted.includes(sec.key) ? i : -1)).filter((i) => i >= 0) : [0]);
  // 草稿最多存兩份（js/lib/drafts.js）：mine 是這次改的，kept 是之前留下、還沒決定要不要還原的（也可能是別的案件的）
  const opened = JSON.stringify(draft);
  const hasEdits = (d) => d.key !== draftKey || !!d.bad?.length || !!d.unread?.length || JSON.stringify(d.data) !== opened;
  let mine = null;
  let kept = saved.filter((d) => d && hasEdits(d)).sort((a, b) => b.at - a.at); // 還原過的會排到前面，照時間排才會先丟掉較舊的
  // 再打字就會被丟掉的那份。別的案件的草稿：案件還在手機上才寫名字，附連結讓人先去處理
  const last = kept.length > 1 && kept[1].key !== draftKey ? kept[1] : null;
  const lastName = last && (last.key === NEW_DRAFT ? '新增案件' : (await db.get('cases', last.key))?.meta?.name);
  let closed = false; // 存完或失去權限後，不再寫草稿

  // 地圖選點的起始位置：搜索範圍中心，否則用已知的任一座標
  const nearPoint = () => {
    const box = draft.area?.bbox;
    if (box) return [(box[0][0] + box[1][0]) / 2, (box[0][1] + box[1][1]) / 2];
    const p = [draft.ipp, draft.found, ...(draft.area?.markers || []), ...(draft.area?.signalPoints || [])].find((x) => x?.lat != null);
    return p ? [p.lat, p.lng] : null;
  };

  // 看不懂的座標：草稿裡的座標物件 → 使用者打的字。用物件當 key，標記上移、刪除後仍對得上
  const badCoords = new WeakMap();
  let notRestored = []; // 還原草稿時沒有套回去的座標，顯示在最上面
  const coordInputs = () => [...root.querySelectorAll('input[data-type="coord"]')];
  const badText = (t) => badCoords.get(getPath(draft, t.dataset.path) || {});
  const showBadCoord = (t) => {
    const fld = t.closest('.fld');
    if (fld.classList.contains('err')) return;
    fld.classList.add('err');
    fld.querySelector('[data-empty]').textContent = ''; // 原本座標的 TWD97，留著會以為已經改好
    t.setAttribute('aria-invalid', 'true');
    t.setAttribute('aria-describedby', `${t.id}_err`);
    fld.insertAdjacentHTML('beforeend', `<span class="err-msg" id="${t.id}_err" role="alert">無法辨識座標，還沒存進去。請改成「25.0308, 121.5355」或「303657 2769789」這樣的格式，或把欄位清空。</span>`);
  };
  const clearErr = (t) => {
    const fld = t.closest('.fld');
    fld.classList.remove('err');
    fld.querySelector('.err-msg')?.remove();
    t.removeAttribute('aria-invalid');
    t.removeAttribute('aria-describedby');
  };
  const setNote = (t, { text, warn = false }) => {
    const note = t.closest('.fld').querySelector('[data-empty]');
    note.textContent = text;
    note.classList.toggle('warn', warn);
  };
  const emptyHint = (t) => t.closest('.fld').querySelector('[data-empty]').dataset.empty;
  // 打字時就檢查格式：看得懂就顯示 TWD97 並拿掉紅字，還沒打完先給範例。紅字等離開欄位才出現，不在打字中途打斷；這裡不改草稿
  const previewCoord = (t) => {
    if (!t.value.trim()) {
      clearErr(t);
      return setNote(t, { text: emptyHint(t) });
    }
    const r = parseCoordinate(t.value);
    if (r) clearErr(t);
    else if (t.value === badText(t)) return showBadCoord(t);
    if (t.closest('.fld').classList.contains('err')) return; // 還沒改好，紅字留著
    setNote(t, r && nearTaiwan(r.lat, r.lng) ? coordNote(r) : { text: '格式例如 25.0308, 121.5355 或 303657 2769789' });
  };
  // 只更新這一欄，不重畫整頁：失焦時重畫會換掉正要按的按鈕，那一下就沒反應
  const refreshCoord = (t) => {
    const o = getPath(draft, t.dataset.path);
    clearErr(t);
    t.value = t.defaultValue = coordValue(o);
    setNote(t, coordNote(o, emptyHint(t)));
    draft.meta.status = caseStatus(draft); // 填了發現座標會變已尋獲
    const status = root.querySelector('[data-path="meta.status"]');
    if (status) status.value = draft.meta.status;
  };
  // 把欄位裡的字讀進草稿。看不懂時草稿不動，記下來擋住儲存，回傳 false
  const readCoord = (t) => {
    const path = t.dataset.path;
    const r = t.value.trim() ? parseCoordinate(t.value) : null;
    const bad = !!t.value.trim() && !r;
    if (!bad || !getPath(draft, path)) {
      setPath(draft, `${path}.lat`, r ? +r.lat.toFixed(6) : null);
      setPath(draft, `${path}.lng`, r ? +r.lng.toFixed(6) : null);
    }
    if (bad) {
      badCoords.set(getPath(draft, path), t.value);
      showBadCoord(t);
    } else {
      badCoords.delete(getPath(draft, path));
      refreshCoord(t);
    }
    return !bad;
  };

  // 看不懂的座標也跟著草稿存，還原時才不會悄悄變回舊座標
  const badList = () => coordInputs().map((t) => ({ path: t.dataset.path, label: t.closest('.fld').querySelector('label').textContent, text: badText(t) })).filter((x) => x.text != null);
  let warned = false;
  const storeDrafts = () => kv.setAll(draftSlots(mine, kept)).catch((e) => {
    log.warn('草稿', '存不進手機', e.message);
    if (!warned) toast('草稿存不進手機，可能是空間不足。離開這頁前請先按最下面的儲存', 6000);
    warned = true;
  });
  const saveDraft = () => {
    if (closed) return;
    mine = { key: draftKey, data: draft, base, bad: badList(), unread: notRestored, at: Date.now(), me: email() || null }; // me：共用手機時，不能把別人的草稿清掉
    storeDrafts();
  };
  // 兩份草稿光看時間分不出來，列出改過哪些欄位
  const draftSummary = (d) => {
    try {
      const paths = changedFields(norm(d.base || original || blankCase(template)), norm(d.data)).filter((c) => c.path.join('.') !== 'meta.updated');
      const names = [...new Set([...fieldLabels(paths), ...(d.bad || []).map((b) => b.label)])];
      return names.length ? `改過：${names.slice(0, 4).join('、')}${names.length > 4 ? '等' : ''}` : '';
    } catch {
      return ''; // 舊版存的草稿格式不同，只列時間
    }
  };
  const offersHtml = () => {
    const offers = kept.filter((d) => d.key === draftKey);
    const oldest = kept[1];
    const which = oldest && oldest === last
      ? `（${lastName ? `<a href="#/edit${last.key === NEW_DRAFT ? '' : `?id=${encodeURIComponent(last.key)}`}">${esc(lastName)}</a>` : '另一個案件'}）` : '';
    if (!offers.length) {
      // 兩份都是別的案件的：這頁沒有東西可以還原，但一打字就會丟掉較舊的，先說一聲
      return oldest && !mine ? `<div class="banner"><div>手機上已經有兩份別的案件沒存完的草稿，最多只能留兩份。在這裡改內容，較舊的一份${which}就不會留下。</div></div>` : '';
    }
    return `<div class="banner"><div style="flex:1;min-width:0">有沒存完的草稿：
      ${offers.map((d) => {
        const when = new Date(d.at).toLocaleString('zh-TW', { hour12: false });
        const i = kept.indexOf(d);
        return `<div class="draft-offer"><b>${when}</b><br>${esc(draftSummary(d))}
          <div class="btn-row" style="margin-top:8px"><button class="btn small primary" data-restore="${i}" aria-label="還原草稿 ${when}">還原草稿</button><button class="btn small" data-discard="${i}" aria-label="捨棄草稿 ${when}">捨棄</button></div></div>`;
      }).join('')}
      ${oldest ? `<p class="small" style="margin-top:8px">手機最多留兩份草稿。${offers.length === 1 && offers[0] === oldest ? '如果不還原就直接改表單，上面這份離開後不會留下。' : `如果都不還原就直接改表單，較舊的一份${which}離開後不會留下。`}</p>` : ''}
    </div></div>`;
  };

  // 監聽器掛在自己的容器上，換頁時隨容器一起丟掉
  const root = document.createElement('div');
  el.append(root);

  const draw = () => {
    // 狀態選單沒有「自動」：每次重畫都把算出來的狀態寫回去（填了發現座標就變已尋獲）
    draft.meta.status = caseStatus(draft);
    const scrollY = window.scrollY;
    root.innerHTML = `
      <div class="stack editor">
        <h1 style="font-size:1.3rem">${original ? `編輯：${esc(original.meta.name)}` : '新增案件'}</h1>
        ${debriefOnly ? readOnlyBanner(original) : ''}
        ${original ? `<p class="muted small">案件代號：<span class="mono">${esc(original.id)}</span></p>` : ''}
        <div id="draftOffers">${offersHtml()}</div>
        ${notRestored.length ? `<div class="banner" role="alert"><div>草稿裡有看不懂的座標，沒有還原。請確認這些欄位的座標：<ul>${notRestored.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><button class="btn small" id="unreadOk">都確認好了</button></div></div>` : ''}
        ${SECTIONS.map(
          (s, si) => debriefOnly && s.key !== 'debrief' ? '' : `<details class="card" data-sec="${si}" ${openSections.has(si) ? 'open' : ''}>
            <summary><h2 style="display:inline">${esc(s.title)}</h2></summary>
            <div style="margin-top:10px">
              ${s.found ? `<label class="check" style="border:0"><input type="checkbox" id="foundToggle" ${draft.found ? 'checked' : ''}><span>已尋獲失聯者</span></label>` : ''}
              ${s.key === 'subject' && original && cloud.user ? `<div class="fld"><label>失蹤者照片</label>
                <ul class="photo-admin" id="subjectPhotoList"><li class="muted small">讀取中…</li></ul>
                <button type="button" class="btn small" data-photo-add="subject" style="margin-top:6px">${icon('camera', { size: 18 })}上傳失蹤者照片</button>
                <small>顯示在摘要「失聯者」區塊最上面。上傳前會自動壓縮。</small></div>` : ''}
              ${s.found && !draft.found ? '' : s.fields.map((f) => fieldHtml(statusField(f), draft)).join('')}
            </div>
          </details>`
        ).join('')}
        ${debriefOnly ? '' : `<section class="card">
          <h2>裝備清單</h2>
          <p class="small">${(draft.checklist || []).map((g) => `${esc(g.group)}（${g.items.length}）`).join('、') || '無'}</p>
          <p class="muted small" style="margin-top:4px">${original ? '<a href="#/case">到「案件設定」編輯裝備清單</a>' : '新案件會套用東搜預設清單，儲存後可到「案件設定」調整。'}</p>
        </section>`}
        ${original && cloud.user && !debriefOnly ? `<section class="card" id="photoCard">
          <h2>現場照片</h2>
          <p class="muted small">顯示在摘要的「現場照片」區塊（失蹤者照片在上方「失聯者」區）。上傳前會自動壓縮，離線時先存在手機，連線後上傳。也可以在地圖上按住某個位置拍照，照片會標在那裡。</p>
          <div class="btn-row" style="margin-top:10px">
            <button type="button" class="btn" data-photo-add="scene">${icon('camera', { size: 18 })}上傳現場照片</button>
          </div>
          <ul class="photo-admin" id="photoList"><li class="muted small">讀取中…</li></ul>
        </section>` : ''}
        <div class="btn-row editor-actions">
          ${saveBtn('saveCase', original)}
        </div>
        ${saveNote('text-align:center', original)}
        <p class="muted small" style="text-align:center">輸入內容會自動保存為草稿，離開頁面也不會遺失。</p>
      </div>`;
    for (const t of coordInputs()) {
      if (badText(t) == null) continue;
      t.value = badText(t);
      showBadCoord(t);
    }
    window.scrollTo(0, scrollY);
    drawPhotos();
  };

  let partial = false;
  let photos = null; // 還沒讀到是 null，畫面留著「讀取中」
  const photoItem = (p) => `<li><button type="button" class="thumb" data-photo-view="${esc(p.id)}" aria-label="放大${sensLabel(p)}">${photoImg(p)}</button>
              <span style="flex:1;min-width:0">${photoPending(p) ? '<span class="chip">待同步</span>' : ''}${p.sensitive ? '<span class="chip warn">敏感</span> ' : ''}${esc(p.caption || '')}
              <br><span class="muted small">${esc((p.created || '').slice(0, 10))}・${esc(personLabel(p))}</span></span>
              ${can?.edit ? `<button type="button" class="btn small" data-photo-edit="${esc(p.id)}">編輯</button>` : ''}
              <button type="button" class="btn small" data-photo-sens="${esc(p.id)}" aria-pressed="${p.sensitive ? 'true' : 'false'}" aria-label="${p.sensitive ? '取消敏感標記' : '標為敏感照片'}" title="${p.sensitive ? '取消敏感標記' : '標為敏感照片'}">${icon('eyeOff')}</button>
              <button type="button" class="btn small danger" data-photo-del="${esc(p.id)}" aria-label="刪除照片">${icon('x')}</button></li>`;

  // 只換照片清單，不動表單：頁面開著時別人上傳或刪除也會呼叫這裡，正在輸入的內容不受影響
  function drawPhotos() {
    if (!photos) return;
    const subj = root.querySelector('#subjectPhotoList');
    if (subj) {
      const list = photos.filter((p) => p.kind === 'subject');
      swapHtml(subj, list.length ? list.map(photoItem).join('') : `<li class="muted small">${partial ? PARTIAL_TEXT : '還沒有失蹤者照片'}</li>`);
    }
    const ul = root.querySelector('#photoList');
    if (!ul) return;
    const scene = photos.filter((p) => p.kind !== 'subject' && p.kind !== 'route');
    swapHtml(ul, scene.length ? scene.map(photoItem).join('') : `<li class="muted small">${partial ? PARTIAL_TEXT : '還沒有現場照片'}</li>`);
  }

  draw();
  // iPhone 點按鈕時，正在打字的欄位不一定會失焦。在任何按鈕、分頁處理點擊之前先把座標讀進草稿，免得重畫或換頁時不見
  if (token === renderToken) {
    const readTyped = (except) => {
      if (closed) return;
      const typed = coordInputs().filter((t) => t !== except && t.value !== (badText(t) ?? t.defaultValue));
      if (!typed.length) return;
      typed.forEach(readCoord);
      saveDraft();
    };
    const onTap = (e) => readTyped(e.target);
    // 失去權限時草稿已經從手機清掉，這頁開著的也不能留、不能再寫回去
    const onRevoked = ({ detail }) => {
      kept = kept.filter((d) => !draftRevoked(d, detail));
      if (!draftRevoked({ key: draftKey, base: base || original }, detail)) {
        root.querySelector('#draftOffers').innerHTML = offersHtml();
        return;
      }
      closed = true;
      mine = null;
      stopPhotos?.();
      stopPhotos = null;
      el.innerHTML = '<div class="card empty"><p>這個帳號不能再看這個案件，手機上的內容和草稿已清除</p><a class="btn" href="#/list">回案件目錄</a></div>';
    };
    leave?.();
    document.addEventListener('click', onTap, true);
    window.addEventListener('drafts-revoked', onRevoked);
    leave = () => {
      readTyped(); // 用返回手勢離開時不會有點擊
      document.removeEventListener('click', onTap, true);
      window.removeEventListener('drafts-revoked', onRevoked);
    };
  }
  if (original && !debriefOnly && token === renderToken) {
    stopPhotos?.();
    stopPhotos = watchPhotos(original.id, (list, notYet) => {
      photos = list;
      partial = notYet;
      drawPhotos();
    });
  }
  if (wanted.length) {
    requestAnimationFrame(() => {
      const target = wanted[0] === 'photos' ? root.querySelector('#photoCard') : root.querySelector(`details[data-sec="${[...openSections][0]}"]`);
      target?.scrollIntoView({ block: 'start' });
    });
  }
  root.addEventListener('click', async (e) => {
    const pb = e.target.closest('[data-photo-add],[data-photo-edit],[data-photo-view],[data-photo-del],[data-photo-sens]');
    if (!pb) return;
    const find = (id) => (photos || []).find((x) => x.id === id);
    if (pb.dataset.photoView) {
      const p = find(pb.dataset.photoView);
      const group = (x) => (x.kind === 'subject' ? 'subject' : x.kind === 'route' ? 'route' : 'scene');
      return p && openLightbox(p, photos.filter((x) => group(x) === group(p)));
    }
    if (pb.dataset.photoEdit) {
      const p = find(pb.dataset.photoEdit);
      return p && can?.edit && editPhotoSheet(original.id, p);
    }
    if (pb.dataset.photoSens) {
      const p = find(pb.dataset.photoSens);
      if (!p) return;
      try {
        await setSensitive(original.id, p.id, !p.sensitive);
        toast(p.sensitive ? '已取消敏感標記' : '已標為敏感照片，全隊看到的都會先遮住');
      } catch (err) {
        return toast(`更新失敗：${err.message}`, 5000);
      }
      return;
    }
    if (pb.dataset.photoDel) {
      const p = find(pb.dataset.photoDel);
      if (!p || !(await confirmBox('刪除這張照片？全隊都會移除。'))) return;
      try {
        await deletePhoto(original.id, p);
      } catch (err) {
        return toast(err.code === 'permission-denied' ? '只能刪除自己上傳的照片（幹部和管理員可刪全部）' : `刪除失敗：${err.message}`, 5000);
      }
      return;
    }
    pb.disabled = true;
    await pickAndUpload(original.id, pb.dataset.photoAdd);
    pb.disabled = false;
  });

  root.addEventListener('toggle', (e) => {
    const si = e.target.dataset?.sec;
    if (si == null) return;
    e.target.open ? openSections.add(+si) : openSections.delete(+si);
  }, true);

  root.addEventListener('input', (e) => {
    const t = e.target;
    const path = t.dataset.path;
    if (!path) return;
    const type = t.dataset.type;
    if (type === 'coord') return previewCoord(t); // 離開欄位時才存進草稿
    let v = t.value;
    if (type === 'number') v = v === '' ? null : Number(v);
    if (type === 'lines') v = v.split('\n');
    setPath(draft, path, v);
    saveDraft();
  });

  root.addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'foundToggle') {
      if (!t.checked && draft.found && Object.values(draft.found).some((x) => x) && !(await confirmBox('取消「已尋獲」會清除發現失聯者的資料，確定？'))) {
        t.checked = true;
        return;
      }
      draft.found = t.checked ? { time: '', lat: null, lng: null, distanceFromIpp: '', condition: '', narrative: '', by: '' } : null;
      if (!t.checked && draft.meta.status === '已尋獲') draft.meta.status = '搜索中';
      saveDraft();
      return draw();
    }
    if (t.dataset.type === 'coord') {
      readCoord(t);
      saveDraft();
    }
  });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;

    if (b.dataset.rep) {
      const path = b.dataset.path;
      const arr = getPath(draft, path) || [];
      const i = +b.dataset.i;
      if (b.dataset.rep === 'add') arr.push(blankRow(path));
      if (b.dataset.rep === 'del') {
        if (!(await confirmBox('刪除這一筆？'))) return;
        arr.splice(i, 1);
      }
      if (b.dataset.rep === 'up') [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      setPath(draft, path, arr);
      saveDraft();
      return draw();
    }

    if (b.dataset.pick != null) {
      const path = b.dataset.pick;
      const cur = getPath(draft, path) || {};
      const p = await pickPoint({ value: cur, near: nearPoint() });
      if (!p) return;
      setPath(draft, `${path}.lat`, p.lat);
      setPath(draft, `${path}.lng`, p.lng);
      badCoords.delete(getPath(draft, path));
      saveDraft();
      return draw();
    }

    if (b.dataset.pickbox != null) {
      const cur = getPath(draft, b.dataset.pickbox);
      const box = await pickBounds({ value: cur, near: nearPoint() });
      if (!box) return;
      setPath(draft, b.dataset.pickbox, box);
      saveDraft();
      return draw();
    }

    if (b.dataset.restore) {
      const picked = kept[+b.dataset.restore];
      const from = { draft: picked.data, base: picked.base, current: original, norm };
      let restored = restoreDraft(from);
      if (restored.conflicts.length) {
        const keep = await draftConflictBox(fieldLabels(restored.conflicts));
        if (!keep || !kept.includes(picked)) return; // 先不還原：兩份都留著
        restored = restoreDraft({ ...from, keepPhone: keep === 'theirs' });
      }
      // 還原前已經打的內容換它留著，之後還能還原回來
      kept = [mine, ...kept].filter((d) => d && d !== picked && hasEdits(d));
      mine = picked;
      storeDrafts();
      if (debriefOnly) {
        // 只能補檢討：草稿裡其他欄位存不進去，不套用，免得整份被擋下
        draft = { ...draft, debrief: debriefForEdit(restored.draft.debrief) };
        base = restored.base && { ...original, debrief: restored.base.debrief };
        return draw();
      }
      const asIs = restored.draft === picked.data;
      draft = asIs ? picked.data : toForm(restored.draft);
      base = restored.base;
      draft.debrief = debriefForEdit(draft.debrief);
      // 看不懂的座標：原樣還原時套回欄位。和手機上的案件合併過就不套用，位置可能不同，也可能蓋住較新的座標，改列出來請使用者確認
      const bad = picked.bad || [];
      notRestored = picked.unread || [];
      if (asIs) for (const { path, text } of bad) badCoords.set(getPath(draft, path) || {}, text);
      else notRestored = notRestored.concat(bad.map(({ path, label, text }) => {
        const row = /\.\d+$/.test(path) ? getPath(picked.data, path) : null;
        return `${row ? `${fieldLabels([{ path: path.split('.') }])[0]}${row.name ? `（${row.name}）` : ''}` : label}：${text}`;
      }));
      return draw();
    }
    if (b.dataset.discard) {
      kept.splice(+b.dataset.discard, 1);
      storeDrafts();
      return draw();
    }
    if (b.id === 'unreadOk') {
      notRestored = [];
      saveDraft();
      return draw();
    }

    if (b.id === 'saveCase') {
      // 先同步檢查表單，有錯就不跳出 Google 登入
      // 手機打完直接按儲存時欄位可能還沒失焦，座標要在這裡再讀一次；沒動過的不重讀，免得小數位數被改掉
      const unread = coordInputs().filter((t) => t.value !== t.defaultValue || badText(t) != null);
      const wrong = unread.filter((t) => !readCoord(t));
      if (unread.length) saveDraft();
      if (wrong.length) {
        wrong[0].closest('details').open = true;
        wrong[0].focus();
        wrong[0].scrollIntoView({ block: 'center' });
        return;
      }
      const out = toSave(draft);
      out.meta.updated = todayTW();
      const errors = validateCase({ ...out, id: original ? out.id : 'pending' });
      if (errors.length) {
        openSections.add(0);
        draw();
        // 錯誤顯示在欄位旁，並把焦點移過去
        const nameField = root.querySelector('[data-path="meta.name"]');
        if (!out.meta?.name && nameField) {
          const fld = nameField.closest('.fld');
          fld.classList.add('err');
          nameField.setAttribute('aria-invalid', 'true');
          fld.insertAdjacentHTML('beforeend', '<span class="err-msg" role="alert">請填寫案件短名</span>');
          nameField.focus();
          return;
        }
        return toast(errors.join('；'), 5000);
      }
      if (!original) out.id = await generateId(out.meta.reportDate);
      b.disabled = true;
      b.textContent = '儲存中…';
      root.inert = true; // 存完會離開並清掉草稿，儲存中先不讓人改，免得剛打的字不見
      const r = await saveAndUpload({ ...out, routes: original?.routes || [], _sync: original?._sync }, undefined, original ? { base, norm } : {}).finally(() => (root.inert = false));
      if (closed) return; // 儲存途中失去權限，這頁已經換成說明
      if (r.blocked) {
        draw(); // 留在這一頁，草稿也還在
        return toast(r.reason, 8000);
      }
      // 幹部開案時把補貼單價抄到案件。失敗不影響開案：出勤頁可以再套用一次
      if (!original && r.uploaded && isStaff() && !inPractice()) copyRate(out.id).catch((e) => log.warn('出勤', '開案時沒有抄到單價', e.code));
      closed = true;
      mine = null;
      await storeDrafts();
      await app.select(out.id);
      toast(r.uploaded ? '已儲存並上傳' : r.reason, r.uploaded ? 2400 : 6000);
      if (backTo) location.hash = `#/summary?at=${encodeURIComponent(backTo)}`;
      else app.go(waitingMark() ? 'gps' : 'summary');
    }
  });

}

export function destroy() {
  renderToken++;
  stopPhotos?.();
  stopPhotos = null;
  leave?.();
  leave = null;
  releaseUrls();
}
