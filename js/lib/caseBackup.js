// 案件備份檔（可還原的 JSON）的組裝與解析，純函式。
//
// 一個案件一個 JSON：最外層就是案件本身（欄位見 cases/schema.md，含 routes 路線），
// 所以舊的「匯入案件 JSON」格式與這份備份是同一種檔，差別只在多了一個 `_backup`：
//   _backup.format / version / exportedAt / exportedBy / appVersion
//   _backup.contents  路線與每一種附帶資料的狀態與筆數（included 完整、partial 可能不完整、
//                     omitted 匯出時選擇不放、failed 讀取失敗、local 案件沒上過雲端所以沒有）
//   _backup.tracks     匯入的航跡 [{ id, name, data, pointCount, added, by, color, team, date }]
//   _backup.handshakes 握手範圍   [{ id, name, source, station, params, grid, mask(base64), by, created }]
//   _backup.photos     照片       [{ id, kind, caption, lat, lng, sensitive, w, h, image(base64), thumb(base64), by, created }]
// 沒有 `_backup` 的舊檔照樣能匯入（只有案件與路線）。

import { cleanMark, MARK_TYPES } from './marks.js';
import { validateCase } from './caseSchema.js';
import { encode } from './fsCodec.js';
import { slimTracks, pointCount } from './gpx.js';
import { cleanTeam, cleanDate } from './trackTags.js';
import { ACCESS_KEYS } from './caseAccess.js';

export const BACKUP_FORMAT = 'rescue-case-backup';
export const BACKUP_VERSION = 1;
export const PARTS = ['tracks', 'marks', 'handshakes', 'photos'];
export const PART_LABEL = { routes: '路線', tracks: '航跡', marks: '全隊標記', handshakes: '握手範圍', photos: '照片' };
// 和存檔版同一句提醒（js/views/report.js）
export const PRIVACY_NOTICE = '內容含失聯者與通報人個資、敏感照片，只在隊內存檔，不要外傳。';
// 備份檔一律不含的東西，介面與 zip 裡的說明檔都列出來
export const NEVER_INCLUDED = [
  '各手機自己的資料：只存在手機上的私人點、檢查清單的勾選、自己補的標記座標、只存在別支手機沒分享的航跡',
  '成員名單與使用記錄',
  '案件參與者名單與結案時間（還原成新案件後要重新設定）',
  '修改歷史',
  '召集、報名、聯絡資料與補貼',
  '家屬表單的連結與待審資料',
  '離線地圖圖磚、計算握手範圍用的 DEM／TIFF 原始檔',
];

// 參與者名單、結案時間不放進備份：還原時沿用雲端現在的，還原成新案件就重新設定
const LOCAL_KEYS = ['_sync', '_pendingUpload', '_localEdit', '_base', '_backup', ...ACCESS_KEYS];
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// 去掉只屬於這支手機的欄位，剩下的就是案件本身
export function stripLocal(c) {
  const out = { ...c };
  for (const k of LOCAL_KEYS) delete out[k];
  return out;
}

function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

const countPoints = (data) => (Array.isArray(data?.tracks) ? data.tracks.reduce((n, t) => n + (Array.isArray(t?.points) ? t.points.length : 0), 0) : 0);

// 航跡：雲端那份用雲端文件 id；只在這支手機的給一個由內容算出的固定 id，重複匯入時不會變成兩份
export function trackToJson(t) {
  const pointCount = Number.isInteger(t.pointCount) ? t.pointCount : countPoints(t.data);
  // 內容整份算進去：同名、同點數的兩條不同航跡不會撞成同一個 id
  const id = typeof t.cloudId === 'string' && t.cloudId ? t.cloudId : typeof t.id === 'string' && t.id ? t.id : `l${hash(`${t.name}|${t.added || ''}|${JSON.stringify(t.data ?? null)}`)}`;
  return clean({ id, name: t.name, data: t.data, pointCount, added: t.added, by: t.by, color: t.color, team: cleanTeam(t.team) || undefined, date: cleanDate(t.date) || undefined });
}

const b64 = (v) => (typeof v === 'string' ? v : v?.toBase64 ? v.toBase64() : null);

// 握手範圍／照片：Firestore 的 Bytes 轉成 base64 字串
export function handshakeToJson(h) {
  return clean({ ...h, mask: b64(h.mask) });
}
// 照片在備份檔裡一律是一筆（含原圖），不管雲端是哪一種格式（js/lib/photoStore.js）
export function photoToJson({ split, imageMissing, ...p }) {
  return clean({ ...p, image: b64(p.image), thumb: b64(p.thumb) });
}

const str = (v) => typeof v === 'string' && v.length > 0;
const okRoute = (r) => isObj(r) && str(r.id) && Array.isArray(r.points) && r.points.length >= 2 && r.points.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

// 一筆附帶資料夠不夠完整、能不能還原（缺圖的舊照片之類會被剔除，不讓一筆壞資料擋住整個案件）
export function validItem(kind, x) {
  if (!isObj(x) || !str(x.id) || x.id.includes('/')) return false;
  if (kind === 'marks') return x.id.length <= 40 && str(x.name) && MARK_TYPES.includes(x.type)
    && Number.isFinite(x.lat) && Math.abs(x.lat) <= 90 && Number.isFinite(x.lng) && Math.abs(x.lng) <= 180
    && str(x.created) && Number.isFinite(Date.parse(x.created));
  if (kind === 'tracks') return str(x.name) && isObj(x.data) && Array.isArray(x.data.tracks);
  if (kind === 'handshakes') return typeof x.name === 'string' && str(x.mask);
  return str(x.image) && str(x.thumb);
}

// 同一個 id 只留第一筆
function uniqueValid(kind, list) {
  const seen = new Set();
  return list.filter((x) => validItem(kind, x) && !seen.has(x.id) && seen.add(x.id));
}

// 組出備份物件。
//   parts: { tracks|handshakes|photos: { status, list } }，list 已經是 JSON（用上面三個函式轉過）
//          routes: { status, list }（選填）：直接從雲端讀到的路線；沒給就用案件裡的 routes
//   info : { exportedAt: Date, exportedBy, appVersion }
// 壞掉或重複的項目會被剔除，該類改標 partial 並記下 dropped 筆數。
export function buildCaseBackup(c, parts = {}, info = {}) {
  const contents = {};
  const data = {};
  const body = stripLocal(c);
  const r = parts.routes || { status: 'included' };
  const allRoutes = Array.isArray(r.list) ? r.list : Array.isArray(body.routes) ? body.routes : [];
  const routes = allRoutes.filter(okRoute);
  const routesDropped = allRoutes.length - routes.length;
  contents.routes = { status: routesDropped || r.status !== 'included' ? 'partial' : 'included', count: routes.length, ...(routesDropped ? { dropped: routesDropped } : {}) };
  for (const k of PARTS) {
    if (k === 'marks' && !parts[k]) continue;
    const p = parts[k] || { status: 'omitted' };
    const wants = p.status === 'included' || p.status === 'partial';
    if (wants && Array.isArray(p.list)) {
      const list = uniqueValid(k, p.list);
      const dropped = p.list.length - list.length;
      contents[k] = { status: dropped ? 'partial' : p.status, count: list.length, ...(dropped ? { dropped } : {}) };
      data[k] = list;
    } else contents[k] = { status: wants ? 'failed' : p.status || 'omitted' };
  }
  return {
    ...body,
    routes,
    _backup: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: (info.exportedAt || new Date()).toISOString(),
      exportedBy: info.exportedBy || '',
      appVersion: info.appVersion || '',
      contents,
      ...data,
    },
  };
}

// 把備份物件轉成 JSON，分成好幾段字串（接起來就是完整的 JSON）：照片一張一段。
// 照片很多時整份一次 JSON.stringify 會超過瀏覽器的字串長度上限，也比較吃記憶體。
export function backupJsonParts(backup) {
  const b = backup._backup;
  if (!isObj(b) || !Array.isArray(b.photos) || !b.photos.length) return [JSON.stringify(backup)];
  const { _backup, ...body } = backup;
  const { photos, ...rest } = b;
  // photos 放在最後一個欄位，所以開頭那段一定以 `[]}}` 結尾
  const head = JSON.stringify({ ...body, _backup: { ...rest, photos: [] } });
  return [head.slice(0, -3), ...photos.map((p, i) => (i ? ',' : '') + JSON.stringify(p)), ']}}'];
}

// 檢查一份要匯入的 JSON（舊格式或備份檔）。回傳錯誤訊息陣列，空的表示可以匯入。
// 附帶資料裡個別壞掉的項目不算錯，parseBackup 會略過並回報筆數。
export function validateBackup(data) {
  const errors = validateCase(data);
  if (!isObj(data) || data._backup == null) return errors;
  const b = data._backup;
  if (!isObj(b) || b.format !== BACKUP_FORMAT) return [...errors, '_backup 格式不明，無法還原附帶資料'];
  if (!Number.isInteger(b.version) || b.version < 1) return [...errors, '_backup.version 格式錯誤'];
  if (b.version > BACKUP_VERSION) return [...errors, '這份備份是較新版 App 匯出的，請先更新 App 再匯入'];
  for (const k of PARTS) if (b[k] != null && !Array.isArray(b[k])) errors.push(`_backup.${k} 必須是陣列`);
  return errors;
}

// 把要匯入的 JSON 拆成案件本身與附帶資料。
// skipped：每一類因為資料不完整或 id 重複而略過的筆數；routesComplete：檔案裡的路線是不是完整的一份
export function parseBackup(data) {
  const b = isObj(data._backup) ? data._backup : null;
  const out = { caseData: stripLocal(data), skipped: {} };
  for (const k of PARTS) {
    const raw = b && Array.isArray(b[k]) ? b[k] : [];
    out[k] = uniqueValid(k, raw);
    if (raw.length !== out[k].length) out.skipped[k] = raw.length - out[k].length;
  }
  out.routesComplete = !b || !b.contents?.routes || b.contents.routes.status === 'included';
  out.info = b ? { exportedAt: b.exportedAt || '', exportedBy: b.exportedBy || '', appVersion: b.appVersion || '', contents: b.contents || {} } : null;
  return out;
}

// ---- 還原：把備份裡的一筆轉回要寫進 Firestore 的文件 ----
// 規則要求上傳者（by）是自己；原本是別人上傳的，另外記在 origBy。
const owner = (item, me) => {
  const origBy = item.origBy || (item.by && item.by !== me ? item.by : undefined);
  return { by: me, ...(origBy ? { origBy } : {}) };
};

// 隊伍與日期：清理過、空的就不寫（和分享航跡時一樣，也符合 firestore.rules 的格式檢查）
const tags = (t) => {
  const team = cleanTeam(t.team);
  const date = cleanDate(t.date);
  return { ...(team ? { team } : {}), ...(date ? { date } : {}) };
};

export function markDoc(m, me) {
  return { ...cleanMark(m), created: new Date(m.created).toISOString(), ...owner(m, me),
    ...(m.by === me && m.byName ? { byName: m.byName } : {}) };
}

// 航跡：和「分享給全隊」一樣先精簡到 1 萬點內，內層陣列包裝後寫入
export function trackDoc(t, me) {
  const data = slimTracks(t.data);
  const body = encode({ name: t.name, data, pointCount: pointCount(data), added: t.added || new Date().toISOString(), ...(t.color ? { color: t.color } : {}), ...tags(t), ...owner(t, me) });
  if (JSON.stringify(body).length > 900 * 1024) throw new Error(`航跡「${t.name}」太大`);
  return body;
}
// toBytes：base64 字串 → Firestore Bytes
export function handshakeDoc({ id, mask, ...rest }, me, toBytes) {
  return { ...rest, mask: toBytes(mask), ...owner(rest, me) };
}
// 上傳者換成自己時，照片上原本的名字（byName）也拿掉，免得名字和上傳者對不起來
export function photoDoc({ id, image, thumb, byName, split, imageMissing, ...rest }, me, toBytes) {
  const keep = byName && (!rest.by || rest.by === me) ? { byName } : {};
  return { ...rest, ...keep, image: toBytes(image), thumb: toBytes(thumb), ...owner(rest, me) };
}

const STATUS_TEXT = {
  partial: '可能不完整（沒能從雲端讀到最新的，或有幾筆資料壞掉放不進去）',
  omitted: '沒有放進這份備份',
  failed: '讀取失敗，沒有放進這份備份',
  local: '沒有（案件只在這支手機，沒上過雲端）',
};

// 一份備份「有什麼、缺什麼」的白話說明，給匯出結果與匯入確認畫面用
export function contentsLines(backup) {
  const b = backup._backup;
  const routes = `案件資料與路線 ${(backup.routes || []).length} 條`;
  if (!b) return [routes, '舊格式：沒有航跡、握手範圍、照片'];
  const lines = [b.contents?.routes?.status === 'partial' ? `${routes}，路線${STATUS_TEXT.partial}` : routes];
  for (const k of PARTS) {
    if (k === 'marks' && !b.contents?.marks && !b.marks) continue;
    const c = b.contents?.[k] || (Array.isArray(b[k]) ? { status: 'included', count: b[k].length } : { status: 'omitted' });
    const n = Array.isArray(b[k]) ? b[k].length : c.count;
    if (c.status === 'included') lines.push(`${PART_LABEL[k]} ${n} 筆`);
    else if (c.status === 'partial') lines.push(`${PART_LABEL[k]} ${n} 筆，${STATUS_TEXT.partial}${c.dropped ? `；有 ${c.dropped} 筆${k === 'photos' ? '讀不到原圖或' : ''}資料壞掉，沒有放進去` : ''}`);
    else lines.push(`${PART_LABEL[k]}：${STATUS_TEXT[c.status] || STATUS_TEXT.omitted}`);
  }
  return lines;
}

// 這份備份缺了哪幾種（不含「案件沒上過雲端所以本來就沒有」）
export function missingParts(backup) {
  const c = backup._backup?.contents || {};
  return ['routes', ...PARTS].filter((k) => ['partial', 'omitted', 'failed'].includes(c[k]?.status));
}

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
// 檔名不能有的字元換成底線
const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 60);

export const backupFileName = (c, date = new Date()) => `案件備份_${safe(c.meta?.name || c.id) || 'case'}_${stamp(date)}.json`;
export const allBackupFileName = (date = new Date()) => `全部案件備份_${stamp(date)}.zip`;

// zip 裡每個案件的檔名：用案件代號，重複時加編號
export function zipEntryName(id, used = new Set()) {
  const base = safe(id) || 'case';
  let name = `${base}.json`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.json`;
  used.add(name.toLowerCase());
  return name;
}

// zip 裡的說明檔。items: [{ file, name, lines: [...] }]，failed: [{ name, reason }]
export function readmeText({ exportedAt = new Date(), exportedBy = '', appVersion = '', items = [], failed = [] } = {}) {
  return [
    '東搜搜救資訊 App 案件備份',
    '',
    `匯出時間：${exportedAt.toISOString()}`,
    `匯出帳號：${exportedBy}`,
    `App 版本：${appVersion}`,
    '',
    `注意：${PRIVACY_NOTICE}`,
    '',
    '每個 .json 是一個案件，格式說明見 App 的 cases/schema.md；附帶的航跡、全隊標記、握手範圍、照片放在 _backup 欄位。',
    '還原：幹部或管理員到 App 的「設定」，按「匯出與匯入案件」（管理員是「管理成員與使用記錄」），在「匯入案件 JSON」選這個 zip（一次匯入全部）或單一個 .json。',
    '',
    `這份備份有 ${items.length} 個案件：`,
    ...items.flatMap((it) => [`- ${it.file}　${it.name}`, ...it.lines.map((l) => `    ${l}`)]),
    ...(failed.length ? ['', '沒有匯出成功的案件：', ...failed.map((f) => `- ${f.name}：${f.reason}`)] : []),
    '',
    '所有備份檔都不含：',
    ...NEVER_INCLUDED.map((l) => `- ${l}`),
    '',
  ].join('\r\n');
}
