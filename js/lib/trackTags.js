// 航跡的「隊伍」與「日期」標示：預設值、篩選、和任務分組配對。純邏輯，瀏覽器與 Node 測試都能跑。
// 航跡上存 team（任務分組的隊名，沒有就空字串）與 date（YYYY-MM-DD，沒有就空字串）；兩者都沒有的舊航跡照常運作。

export const TRACK_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#9333ea', '#ea580c', '#0891b2'];
// 沒有自己挑顏色的航跡，照清單順序輪流用預設色
export const trackColorAt = (t, i) => t.color || TRACK_COLORS[i % TRACK_COLORS.length];

export const MAX_TEAM_LENGTH = 60;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');
const validDay = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

export const cleanTeam = (v) => String(v ?? '').trim().slice(0, MAX_TEAM_LENGTH);
export const cleanDate = (v) => {
  const s = String(v ?? '').trim();
  return ISO_DATE.test(s) && validDay(+s.slice(0, 4), +s.slice(5, 7), +s.slice(8, 10)) ? s : '';
};

// 航跡第一個時間點（GPX 是 UTC）換成台灣時間的日期；沒有時間或看不懂就回空字串
export function dateOfTime(time) {
  const ms = Date.parse(time || '');
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// 分組的日期是手打的文字（10/12、10月12日、2026-10-12…）：拆出月、日，有寫年就一起拆
export function parseTeamDate(text) {
  const s = String(text ?? '').trim();
  let m = s.match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/);
  if (m) return validDay(+m[1], +m[2], +m[3]) ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  m = s.match(/^(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?$/);
  // 沒寫年：用閏年檢查，2/29 也算合理
  if (m) return validDay(2024, +m[1], +m[2]) ? { y: null, m: +m[1], d: +m[2] } : null;
  return null;
}

// 分組日期換成 YYYY-MM-DD；沒寫年的取離今天最近的那一年。看不懂就回空字串
export function teamDateToIso(text, today = new Date()) {
  const p = parseTeamDate(text);
  if (!p) return '';
  if (p.y) return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  const base = today.getFullYear();
  const y = [base - 1, base, base + 1]
    .filter((yy) => validDay(yy, p.m, p.d))
    .sort((a, b) => Math.abs(Date.UTC(a, p.m - 1, p.d) - today.getTime()) - Math.abs(Date.UTC(b, p.m - 1, p.d) - today.getTime()))[0];
  return y ? `${y}-${pad(p.m)}-${pad(p.d)}` : '';
}

// 清單上顯示用：2026-10-12 → 10/12
export const shortDate = (iso) => (ISO_DATE.test(iso || '') ? `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}` : '');

// 航跡的日期和分組的日期對不對得上；其中一邊沒有日期（或看不懂）就當對得上
function dateFits(track, team) {
  const td = parseTeamDate(team.date);
  const d = cleanDate(track.date);
  if (!td || !d) return true;
  return td.m === +d.slice(5, 7) && td.d === +d.slice(8, 10) && (!td.y || td.y === +d.slice(0, 4));
}

// 這條航跡要不要列在這個分組底下：隊名要一樣；同名的隊伍每天各一組時，列在日期對得上的那一組。
// 日期跟哪一組都對不上（例如前一晚就開始錄）時，同名的每一組都列，免得標了隊伍卻哪裡都找不到。
export function trackInTeam(track, team, teams = []) {
  const name = cleanTeam(team?.name);
  if (!name || cleanTeam(track?.team) !== name) return false;
  if (dateFits(track, team)) return true;
  return !teams.some((t) => cleanTeam(t?.name) === name && dateFits(track, t));
}

// 篩選值：'' 全部、NONE 沒標的、其他是指定的日期／隊名
export const NONE = '~none~';
export function filterTracks(tracks, { date = '', team = '' } = {}) {
  const hit = (value, want) => !want || (want === NONE ? !value : value === want);
  return tracks.filter((t) => hit(cleanDate(t.date), date) && hit(cleanTeam(t.team), team));
}

// 篩選選單的選項：航跡上出現過的日期（新到舊）與隊名（照任務分組的順序，其他的排後面）
export function tagOptions(tracks, teams = []) {
  const dates = [...new Set(tracks.map((t) => cleanDate(t.date)).filter(Boolean))].sort().reverse();
  const used = new Set(tracks.map((t) => cleanTeam(t.team)).filter(Boolean));
  const known = [...new Set(teams.map((t) => cleanTeam(t.name)).filter(Boolean))];
  return {
    dates,
    teams: [...known.filter((n) => used.has(n)), ...[...used].filter((n) => !known.includes(n))],
    untaggedDate: tracks.some((t) => !cleanDate(t.date)),
    untaggedTeam: tracks.some((t) => !cleanTeam(t.team)),
  };
}

// 合併航跡時：原本幾份標的都一樣才沿用，不一樣就留空
export function commonTags(tracks) {
  const same = (pick) => (tracks.length && tracks.every((t) => pick(t) === pick(tracks[0])) ? pick(tracks[0]) : '');
  return { team: same((t) => cleanTeam(t.team)), date: same((t) => cleanDate(t.date)) };
}

// 切換練習模式會先移除手機上的雲端航跡再重新下載。移除前記下哪些是隱藏的（雲端 id），下載回來才能照舊隱藏。
// kept：之前記的；tracks：這次要移除的。這次有的以現在的設定為準，沒有的沿用之前記的
export function keepHidden(kept, tracks) {
  const out = new Set(kept || []);
  for (const t of tracks) {
    if (!t.cloudId) continue;
    if (t.hidden) out.add(t.cloudId);
    else out.delete(t.cloudId);
  }
  return [...out];
}

export const TRACK_PALETTE = [...TRACK_COLORS, '#facc15', '#ec4899', '#84cc16', '#ffffff'];
export const NO_DATE_COLOR = '#64748b';

// 用全案日期排色，隱藏、篩選或手動改色都不會讓其他日期跳色。
export function trackColors(tracks, mode = 'day') {
  if (mode === 'file') return new Map(tracks.map((t, i) => [t.id, trackColorAt(t, i)]));
  const days = [...new Set(tracks.map((t) => cleanDate(t.date)).filter(Boolean))].sort();
  const colors = new Map(days.map((day, i) => [day, TRACK_PALETTE[i % TRACK_PALETTE.length]]));
  return new Map(tracks.map((t) => [t.id, t.color || colors.get(cleanDate(t.date)) || NO_DATE_COLOR]));
}

export const cleanTrackName = (value) => Array.from(String(value ?? '').trim()).slice(0, 120).join('');

export function searchTracks(tracks, query) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return tracks;
  return tracks.filter((t) => {
    const text = [t.name, t.team, (t.by || '').split('@')[0]].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
