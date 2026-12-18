// 握手範圍的時序：每筆可以有「連線時間」at（手機實際連到這座基地台的時間，不是上傳時間），
// 格式同 <input type="datetime-local">：'YYYY-MM-DDTHH:mm'（台灣時間，不帶時區）。
// 清單依 at 由早到晚；沒填的排最後、依建立時間。編號與顏色跟著這個順序。

const AT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

// 空白 → null；格式不對 → undefined
export function normalizeAt(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const t = s.replace(' ', 'T').slice(0, 16);
  if (!AT_RE.test(t)) return undefined;
  // Date.parse 會把 2/30、24:00 自動進位而不是拒絕：轉回字串比對，不一樣就是不存在的時間
  const ms = Date.parse(`${t}:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 16) === t ? t : undefined;
}

const validAt = (h) => (typeof h.at === 'string' && AT_RE.test(h.at) ? h.at : null);

export function sortHandshakes(list) {
  const key = (h) => String(h.created || '');
  return [...list].sort((a, b) => {
    const x = validAt(a);
    const y = validAt(b);
    if (x && y && x !== y) return x < y ? -1 : 1;
    if (!x !== !y) return x ? -1 : 1;
    return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : String(a.id || '') < String(b.id || '') ? -1 : 1;
  });
}

// '2026-10-21T14:30' → '10/21 14:30'；沒填或格式不對 → ''
export function fmtAt(at) {
  const m = /^\d{4}-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(at || '');
  return m ? `${m[1]}/${m[2]} ${m[3]}` : '';
}

// Okabe–Ito 色盲友善配色，挑在登山地圖（綠、棕底）上分得開的六色；超過六筆循環，靠編號分辨
export const HANDSHAKE_COLORS = ['#D55E00', '#0072B2', '#CC79A7', '#009E73', '#E69F00', '#56B4E9'];
export const UNION_COLOR = '#FF0000';
export const handshakeColor = (i) => HANDSHAKE_COLORS[i % HANDSHAKE_COLORS.length];
export const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
