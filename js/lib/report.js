// 案件匯出（存檔版）的內容模型：把案件與照片整理成與格式無關的章節，
// PDF（列印頁）與 Word（docx）都從同一份模型輸出，內容才會一致。
// 純函式，不碰 DOM／Firebase，可在 node 下測試。
import { ACCESS_KEYS } from './caseAccess.js';
import { caseStatus, foundDistance, foundDays, debriefForEdit } from './caseSchema.js';
import { wgs84ToTwd97 } from './twd97.js';
import { routeLength } from './route.js';
import { personLabel } from './people.js';

export const NOTICE = '含個資，僅限隊內存檔';
const NO_PHOTOS = '沒有照片';
const PHOTOS_UNAVAILABLE = '照片未讀取（未登入、離線，或案件只在這支手機）';
const PHOTOS_PARTIAL = '離線匯出：只含這支手機看過的照片，可能不完整';
// 新格式的照片讀不到原圖時只有縮圖，文件裡要寫清楚
const missingNote = (photos) => {
  const n = photos.filter((p) => p.imageMissing).length;
  return n ? { type: 'note', text: `有 ${n} 張照片讀不到原圖，先放縮圖，這份文件不完整。請在有網路時重新匯出` } : null;
};
const PHOTO_KINDS = [
  ['subject', '失聯者'],
  ['scene', '現場'],
  ['route', '路線圖'],
];
const MARKER_LABEL = { ipp: 'IPP 初始搜索計畫點', pls: 'PLS 最後目擊位置', lkp: 'LKP 最後已知位置', found: '發現點', mark: '自訂標記', signal: '可通訊／訊號點', camp: '營地', cp: '指揮所', poi: '地點' };

// 模型有用到的欄位；其餘的一律放進附錄，避免漏資料
const KNOWN_TOP = ['id', 'schemaVersion', '_sync', '_localEdit', '_base', 'updatedAt', 'updatedBy', 'meta', 'report', 'subject', 'reporter', 'clothing', 'gear', 'ipp', 'itinerary', 'retreatPlan', 'area', 'teams', 'routes', 'radio', 'checklist', 'log', 'found', 'debrief', ...ACCESS_KEYS];
const KNOWN_SUB = {
  meta: ['name', 'title', 'status', 'team', 'missingDate', 'reportDate', 'location', 'commandPost', 'dailyMeeting', 'assembly', 'updated', 'source', 'notice'],
  subject: ['name', 'nickname', 'gender', 'age', 'height', 'weight', 'hair', 'medical', 'phone', 'phoneOS', 'social', 'mapReading', 'styles', 'experience', 'notes'],
  reporter: ['name', 'relation', 'phone', 'line'],
  ipp: ['lastSeen', 'likelyArea', 'lastContact', 'contacts', 'lat', 'lng', 'rings', 'pls', 'lkp'],
  area: ['signal', 'weather', 'localContacts', 'bbox', 'markers', 'signalPoints'],
  found: ['time', 'lat', 'lng', 'distanceFromIpp', 'condition', 'narrative', 'by'],
  radio: ['public', 'team'],
  debrief: ['cause', 'lessons', 'source', 'url', 'news'],
};
// 陣列裡每一列用到的欄位；多出來的欄位進附錄（例如 teams[0].leader）
const ROW_KEYS = {
  'subject.social': ['type', 'value'],
  'subject.notes': ['source', 'text'],
  clothing: ['part', 'item', 'desc'],
  gear: ['item', 'desc'],
  'ipp.contacts': ['name', 'phone', 'note'],
  itinerary: ['day', 'date', 'plan'],
  'area.markers': ['name', 'type', 'lat', 'lng', 'note'],
  'area.localContacts': ['name', 'phone', 'note'],
  'area.signalPoints': ['name', 'via', 'lat', 'lng', 'note'],
  log: ['date', 'personnel', 'names', 'entries', 'meeting'],
  teams: ['date', 'name', 'members', 'area', 'channel', 'note'],
  routes: ['id', 'name', 'team', 'color', 'points', 'note', 'updated'],
  checklist: ['group', 'items'],
};

const filled = (v) => v != null && v !== '' && !(Array.isArray(v) && v.length === 0) && !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
const str = (v) => (v == null ? '' : String(v));
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
// 文字清單：陣列照用；單一字串（匯入的舊資料）依換行拆開；空值當空清單
const arr = (v) => (Array.isArray(v) ? v.filter((x) => x != null) : v == null || v === '' ? [] : typeof v === 'string' ? v.split('\n') : [v]);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
const dateTime = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function fileBase(name, date, label = '存檔') {
  const safe = str(name).trim().replace(/[\/\\:*?"<>|\s]+/g, '_') || '案件';
  return `${safe}_${label}_${ymd(date)}`;
}

export function coordText(lat, lng) {
  if (lat == null || lng == null || !Number.isFinite(+lat) || !Number.isFinite(+lng)) return '待補';
  const t = wgs84ToTwd97(+lat, +lng);
  return `${lat}, ${lng}（TWD97 ${Math.round(t.x)}, ${Math.round(t.y)}）`;
}

// 區塊產生器：空的就回傳 null，章節組好後再濾掉
const fields = (rows) => {
  const r = rows.filter(([, v]) => filled(v)).map(([k, v]) => [k, str(v)]);
  return r.length ? { type: 'fields', rows: r } : null;
};
const text = (t) => (filled(t) ? { type: 'text', text: str(t) } : null);
const heading = (t) => ({ type: 'heading', text: t });
const list = (items) => {
  const i = arr(items).filter(filled).map(str);
  return i.length ? { type: 'list', items: i } : null;
};
const table = (head, rows) => (rows.length ? { type: 'table', head, rows: rows.map((r) => r.map(str)) } : null);
// 小標題只在後面真的有內容時才放
const titled = (title, block) => (block ? [heading(title), block] : []);

function section(title, blocks) {
  return { title, blocks: blocks.flat(Infinity).filter(Boolean) };
}

function photoSection(photos, partial) {
  if (photos == null) return section('照片', [{ type: 'note', text: PHOTOS_UNAVAILABLE }]);
  const head = partial ? { type: 'note', text: PHOTOS_PARTIAL } : null;
  if (!photos.length) return section('照片', [head, { type: 'note', text: NO_PHOTOS }]);
  const kinds = PHOTO_KINDS.map(([k]) => k);
  const groups = PHOTO_KINDS.map(([kind, label]) => ({ label, items: photos.filter((p) => (kinds.includes(p.kind) ? p.kind : 'scene') === kind) }))
    .filter((g) => g.items.length)
    .map((g) => ({
      label: g.label,
      items: g.items.map((p) => {
        const when = p.created && !Number.isNaN(+new Date(p.created)) ? dateTime(new Date(p.created)) : '';
        const where = p.lat != null && p.lng != null ? coordText(p.lat, p.lng) : '';
        return { photo: p, caption: str(p.caption), info: [when, where, personLabel(p)].filter(Boolean).join('・'), sensitive: !!p.sensitive };
      }),
    }));
  return section('照片', [head, missingNote(photos), { type: 'photos', groups }]);
}

function appendix(c, extra) {
  const rows = [...extra];
  for (const k of Object.keys(c)) if (!KNOWN_TOP.includes(k) && filled(c[k])) rows.push([k, JSON.stringify(c[k])]);
  for (const [obj, keys] of Object.entries(KNOWN_SUB)) {
    const o = c[obj];
    if (!o || typeof o !== 'object') continue;
    for (const k of Object.keys(o)) if (!keys.includes(k) && filled(o[k])) rows.push([`${obj}.${k}`, JSON.stringify(o[k])]);
  }
  return rows.length ? section('附錄', [{ type: 'heading', text: '其他欄位（原始資料）' }, { type: 'fields', rows }]) : null;
}

// PLS、LKP：座標加上依據
const pointText = (p) => (isObj(p) && p.lat != null && p.lng != null ? [coordText(p.lat, p.lng), p.note].filter(Boolean).join('\n') : isObj(p) && p.note ? p.note : '');

// 距 IPP：手動填的照原樣，否則依座標自動算並註明
const distText = (c) => {
  const d = foundDistance(c);
  return d ? (d.auto ? `${d.text}（依座標自動計算）` : d.text) : '';
};

export function buildArchive(c, photos, { exportedAt, exportedBy, version, photosPartial = false, routesPartial = false, marks = [], marksPartial = false }) {
  const m = isObj(c.meta) ? c.meta : {};
  const s = isObj(c.subject) ? c.subject : {};
  const r = isObj(c.reporter) ? c.reporter : {};
  const i = isObj(c.ipp) ? c.ipp : {};
  const a = isObj(c.area) ? c.area : {};
  // 陣列欄位取出每一列；不是物件的列或多出來的欄位記到 extra，最後放進附錄
  const extra = [];
  const rowsOf = (path, v) =>
    arr(v).filter((row, idx) => {
      if (!isObj(row)) {
        extra.push([`${path}[${idx}]`, JSON.stringify(row)]);
        return false;
      }
      for (const k of Object.keys(row)) if (!ROW_KEYS[path].includes(k) && filled(row[k])) extra.push([`${path}[${idx}].${k}`, JSON.stringify(row[k])]);
      return true;
    });
  const f = c.found;

  const sections = [
    section('案件基本資料', [
      fields([
        ['搜救單位', m.team],
        ['失蹤日期', m.missingDate],
        ['通報日期', m.reportDate],
        ['尋獲天數', foundDays(c)],
        ['案件所在地', m.location],
        ['前進指揮所', m.commandPost],
        ['每日會議', m.dailyMeeting],
        ['頂部提醒', m.notice],
        ['資料來源', m.source],
        ['資料更新', m.updated],
      ]),
      titled('集合與出發', list(m.assembly)),
    ]),
    section('通報事由', [
      text(c.report),
      titled(
        '通報人',
        fields([
          ['姓名', r.name],
          ['關係', r.relation],
          ['手機', r.phone],
          ['Line', r.line],
        ])
      ),
    ]),
    section('失聯者', [
      fields([
        ['姓名', s.name],
        ['暱稱', s.nickname],
        ['性別', s.gender],
        ['年齡', s.age],
        ['身高 (cm)', s.height],
        ['體重 (kg)', s.weight],
        ['髮型', s.hair],
        ['疾病史', s.medical],
        ['手機號碼', s.phone],
        ['手機系統／電信', s.phoneOS],
        ['讀圖能力', s.mapReading],
        ['行路風格', arr(s.styles).join('、')],
        ['登山經歷', s.experience],
      ]),
      titled('社群帳號', table(['類型', '帳號或網址'], rowsOf('subject.social', s.social).map((x) => [x.type, x.value]))),
      titled('當天穿著', table(['部位', '物品', '顏色與品牌'], rowsOf('clothing', c.clothing).map((x) => [x.part, x.item, x.desc]))),
      titled('登山裝備', table(['物品', '顏色與品牌'], rowsOf('gear', c.gear).map((x) => [x.item, x.desc]))),
      titled('質性分析', table(['來源', '內容'], rowsOf('subject.notes', s.notes).map((x) => [x.source, x.text]))),
    ]),
    section('IPP、PLS、LKP 與最後目擊', [
      fields([
        ['最後目擊', i.lastSeen],
        ['最可能地點', i.likelyArea],
        ['最後交談', i.lastContact],
        ['IPP 初始搜索計畫點', i.lat != null && i.lng != null ? coordText(i.lat, i.lng) : ''],
        ['PLS 最後目擊位置', pointText(i.pls)],
        ['LKP 最後已知位置', pointText(i.lkp)],
      ]),
      titled('可提供訊息的人', table(['姓名', '電話', '備註'], rowsOf('ipp.contacts', i.contacts).map((x) => [x.name, x.phone, x.note]))),
    ]),
    section('原定行程', [
      table(['天', '日期', '行程'], rowsOf('itinerary', c.itinerary).map((x) => [x.day, x.date, x.plan])),
      titled('撤退計畫及隊伍其他資訊', text(c.retreatPlan)),
    ]),
    section('案件所在地', [
      fields([
        ['訊號握手', a.signal],
        ['天氣', a.weather],
        ['搜索範圍', Array.isArray(a.bbox) ? a.bbox.map((p) => (Array.isArray(p) ? p.join(', ') : str(p))).join(' → ') : str(a.bbox)],
      ]),
      // 座標選填：沒填就留空，不寫「待補」
      titled('可通訊／訊號點', table(['地點', '電信或頻道', '座標', '備註'], rowsOf('area.signalPoints', a.signalPoints).map((x) => [x.name, x.via, x.lat != null && x.lng != null && coordText(x.lat, x.lng) !== '待補' ? coordText(x.lat, x.lng) : '', x.note]).filter((r) => r.some(filled)))),
      marksPartial ? { type: 'note', text: '全隊標記可能不完整，請連線後重新匯出。' } : null,
      titled('地圖標記', table(['名稱', '類型', '座標', '備註'], [...rowsOf('area.markers', a.markers), ...marks].map((x) => [x.name, MARKER_LABEL[x.type] || x.type, coordText(x.lat, x.lng), x.note]))),
      titled('當地聯絡人', table(['頭銜／姓名', '電話', '備註'], rowsOf('area.localContacts', a.localContacts).map((x) => [x.name, x.phone, x.note]))),
    ]),
    section(
      '每日搜救紀錄',
      rowsOf('log', c.log).flatMap((l) => [
        heading(l.date || '（未填日期）'),
        fields([
          ['出勤人員', l.personnel],
          ['協勤人員名單', arr(l.names).filter(filled).join('、')],
        ]),
        list(l.entries),
        l.meeting ? [heading('晚會'), text(l.meeting)] : null,
      ])
    ),
    section('任務分組', [table(['日期', '隊名', '成員', '負責區域', '頻道', '備註'], rowsOf('teams', c.teams).map((x) => [x.date, x.name, x.members, x.area, x.channel, x.note]))]),
    section('無線電與搜救路線', [
      fields([
        ['公頻', c.radio?.public],
        ['小隊頻', c.radio?.team],
      ]),
      routesPartial ? [heading('搜救路線'), { type: 'note', text: '匯出時沒能從雲端讀到最新的路線，下面可能不完整。' }] : null,
      titled(
        routesPartial ? '手機上已有的路線' : '搜救路線',
        table(
          ['名稱', '負責隊伍', '顏色', '長度', '點數', '備註'],
          rowsOf('routes', c.routes).map((x) => [x.name, x.team, x.color, Array.isArray(x.points) ? `${(routeLength(x.points) / 1000).toFixed(1)} km` : '', Array.isArray(x.points) ? x.points.length : '', x.note])
        )
      ),
    ]),
    section(
      '檢查清單',
      rowsOf('checklist', c.checklist).flatMap((g) => titled(g.group || '（未分類）', list(arr(g.items).map((it) => (isObj(it) ? it.text : it)))))
    ),
    section('發現失聯者', [
      // 舊資料可能只寫一段文字，照原樣放，不能漏掉
      !isObj(f)
        ? text(f)
        : fields([
            ['發現時間', f.time],
            ['座標', f.lat != null && f.lng != null ? coordText(f.lat, f.lng) : ''],
            ['距 IPP', distText(c)],
            ['狀況', f.condition],
            ['經過', f.narrative],
            ['紀錄者', f.by],
          ]),
    ]),
    section('行後檢討', [
      // 順序與摘要頁一樣：原因、經驗與建議、來源與連結。手改成清單的舊資料當成經驗與建議
      Array.isArray(c.debrief)
        ? titled('經驗與建議', list(debriefForEdit(c.debrief).lessons))
        : c.debrief && typeof c.debrief === 'object'
          ? [
              fields([['原因', c.debrief.cause]]),
              titled('經驗與建議', list(c.debrief.lessons)),
              fields([
                ['資料來源', c.debrief.source],
                ['連結', arr(c.debrief.url).join('\n')],
                ['新聞', arr(c.debrief.news).join('\n')],
              ]),
            ]
          : text(c.debrief),
    ]),
    photoSection(photos, photosPartial),
    appendix(c, extra),
  ].filter((x) => x && x.blocks.length);

  return {
    kind: 'archive',
    header: '',
    footer: NOTICE,
    subtitle: '',
    title: m.title || m.name || c.id,
    fileBase: fileBase(m.name || c.id, exportedAt),
    notice: NOTICE,
    cover: [
      ['案件名稱', m.name],
      ['完整名稱', m.title],
      ['狀態', caseStatus(c)],
      ['案件代號', c.id],
      ['最後編輯', [c.updatedAt && !Number.isNaN(+new Date(c.updatedAt)) ? dateTime(new Date(c.updatedAt)) : '', c.updatedBy].filter(Boolean).join('・')],
      ['匯出時間', dateTime(exportedAt)],
      ['匯出人', exportedBy],
      ['App 版本', version],
    ]
      .filter(([, v]) => filled(v))
      .map(([k, v]) => [k, str(v)]),
    sections,
  };
}

// ---------------------------------------------------------------------------
// 協勤紀錄（給總會申請民力協勤補助）：以任務經過、尋獲、圖片、協勤人員為主，不含個資。
// 版面照總會範本：兩行大標題、日期地點人數、任務經過內文、編號圖片（圖說每列一行）、最後一行協勤人員名單。
// 是草稿：管理員下載 Word 後再修改文字、刪換照片。

const ASSIST_FOOTER = '協勤紀錄';
// 全形數字（中文輸入法常打出 ０８、１２人）先轉半形
const halfWidth = (s) => s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));

// 「2026-10-13 11:36」或「2026-10-13」→「2026 年 10 月 13 日」
function zhDate(s) {
  const mt = str(s).match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  return mt ? `${mt[1]} 年 ${+mt[2]} 月 ${+mt[3]} 日` : '';
}

// 協勤人員名單：每天搜救紀錄的「協勤人員名單」有填就用它；沒填就從分組「成員」整理。
// 括號裡的說明（領隊、甲分隊）拿掉；「花消 3」「東搜 5 人（阿明等）」這種只寫人數的跳過；重複的只留一次。
export function memberNames(c) {
  const logs = arr(c.log).filter(isObj);
  const listed = logs.flatMap((l) => arr(l.names));
  const raw = listed.some(filled) ? listed : arr(c.teams).filter(isObj).map((t) => t.members);
  const out = [];
  for (const chunk of raw) {
    const parts = str(chunk)
      .replace(/[（(][^）)]*[）)]/g, '')
      .split(/[、,，;；\n／/]+/);
    for (const p of parts) {
      const n = p.trim();
      if (!n || /[\d０-９]|等/.test(n) || out.includes(n)) continue;
      out.push(n);
    }
  }
  return out;
}

// 圖說：同一列說明一樣（或只有一張有寫）就合併成「圖 2、3　說明。」，不一樣就「圖 4　說明。圖 5　說明。」
const period = (t) => (/[。．.！!？?]$/.test(t) ? t : `${t}。`);
function rowCaption(items) {
  const caps = items.map((i) => str(i.photo.caption).trim());
  const written = [...new Set(caps.filter(Boolean))];
  if (written.length <= 1) return [items.map((i) => i.label).join('、').replace(/、圖 /g, '、'), written[0] && period(written[0])].filter(Boolean).join('　');
  return items.map((i, k) => [i.label, caps[k] && period(caps[k])].filter(Boolean).join('　')).join('');
}
const figureRows = (rows) => (rows.length ? { type: 'figures', rows: rows.map((items) => ({ items, caption: rowCaption(items) })) } : null);

export function buildAssistReport(c, photos, { exportedAt, photosPartial = false }) {
  const m = isObj(c.meta) ? c.meta : {};
  const f = isObj(c.found) ? c.found : null;
  const logs = arr(c.log).filter(isObj);
  const names = memberNames(c);

  // 人數：有名單就數名單；沒有就取「出勤人員」寫的人數最多的那一天
  const counts = logs.map((l) => +(halfWidth(str(l.personnel)).match(/(\d+)\s*人/)?.[1] || 0));
  const people = names.length || (counts.length ? Math.max(...counts) : 0);
  const subtitle = [zhDate(f?.time) || zhDate(m.reportDate), m.location, people ? `${people} 人協勤` : ''].filter(Boolean).join('　');

  // 照片編號：路線圖先（放在任務經過後面，一張一列），現場照片接著編（一列兩張）
  const usable = photos == null ? [] : photos.filter((p) => isObj(p) && p.kind !== 'subject' && !p.sensitive);
  let no = 0;
  const label = (p) => ({ photo: p, label: `圖 ${++no}` });
  const routes = usable.filter((p) => p.kind === 'route').map(label);
  const scenes = usable.filter((p) => p.kind !== 'route').map(label);
  const pairs = [];
  for (let k = 0; k < scenes.length; k += 2) pairs.push(scenes.slice(k, k + 2));

  const multiDay = logs.length > 1;
  const story = section('任務經過', [
    logs.map((l) => [
      multiDay ? heading(l.date || '（未填日期）') : null,
      arr(l.entries).filter(filled).map(text),
      l.meeting ? text(`晚會：${str(l.meeting)}`) : null,
    ]),
    figureRows(routes.map((r) => [r])),
  ]);

  const found = section('尋獲位置與現場', [
    f
      ? [
          f.time ? text(`尋獲時間：${str(f.time)}`) : null,
          text(f.narrative),
          text(f.condition),
          f.lat != null && f.lng != null && f.lat !== '' && f.lng !== '' ? text(`尋獲位置：北緯 ${f.lat}、東經 ${f.lng}。`) : null,
        ]
      : null,
  ]);

  let pics;
  if (photos == null) pics = section('現場照片', [{ type: 'note', text: PHOTOS_UNAVAILABLE }]);
  // 離線時就算一張都沒讀到也要留提醒，不能讓圖片章節整段消失、看起來像本來就沒照片
  else pics = section('現場照片', [photosPartial ? { type: 'note', text: PHOTOS_PARTIAL } : null, missingNote(usable), figureRows(pairs)]);

  // 最後一行：協勤人員名單（沒有標題）
  const crew = section('', [names.length ? text(`協勤人員：${names.join('、')}`) : null]);

  const name = m.name || c.id;
  return {
    kind: 'assist',
    header: [m.team, name].filter(Boolean).join('　'),
    footer: ASSIST_FOOTER,
    subtitle,
    org: str(m.team),
    title: `${name}協勤紀錄`,
    fileBase: fileBase(name, exportedAt, '協勤紀錄'),
    notice: '',
    cover: [],
    sections: [story, found, pics, crew].filter((s) => s.blocks.length),
  };
}
