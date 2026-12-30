// 匯入 GPX／KML 航跡：地圖頁與任務頁共用同一套（解析 → 存本機 → 能分享就分享給全隊）。
import { pickFiles } from './ui.js';
import { db } from './db.js';
import { parseTrackFile, trackStartTime } from './lib/gpx.js';
import { dateOfTime, cleanTeam, cleanDate } from './lib/trackTags.js';
import { HELD } from './config.js';
import { shareTrack, state as cloud, caps } from './cloud.js';
import * as log from './log.js';

// 雲端案件、已登入時，匯入的航跡會分享給全隊（離線沿用舊雲端專案時先只存手機；結案後只能看的案件不分享）
export const canShareTracks = (c) => !!cloud.user && !HELD && c?._sync?.source === 'cloud' && caps(c).edit;

export const pickTrackFiles = () => pickFiles('.gpx,.kml,application/gpx+xml,application/vnd.google-earth.kml+xml');

// 每個檔案各存一份航跡。team：要標上的隊伍；date：指定日期（任務頁附在某個分組底下時用分組的日期），
// 沒指定就取航跡本身第一個時間點，再沒有就留空
export async function importTrackFiles(c, files, { team = '', date = '' } = {}) {
  const share = canShareTracks(c);
  const res = { files: files.length, ok: [], added: [], failed: [], notShared: [], share };
  for (const file of files) {
    try {
      const text = await file.text();
      const data = parseTrackFile(text);
      if (!data.tracks.length && !data.waypoints.length) throw new Error('檔案中沒有航跡或航點');
      const t = {
        caseId: c.id,
        name: file.name.replace(/\.(gpx|kml)$/i, ''),
        data,
        added: new Date().toISOString(),
        team: cleanTeam(team),
        date: cleanDate(date) || dateOfTime(trackStartTime(text)),
      };
      t.id = await db.put('tracks', t);
      res.ok.push(file.name);
      res.added.push(t);
      const r = share ? await shareTrack(t) : null;
      if (r && !r.uploaded) res.notShared.push(r.reason);
    } catch (e) {
      log.warn('航跡匯入', `${file.name} 匯入失敗`, e.message);
      res.failed.push(`${file.name}：${e.message}`);
    }
  }
  return res;
}

// 匯入結果的提示文字與顯示時間
export function importMessage(res) {
  const head = res.files === 1 ? `已匯入 ${res.ok[0] || ''}` : `已匯入 ${res.ok.length} 個檔案`;
  const parts = [];
  if (res.ok.length) parts.push(res.share && !res.notShared.length ? `${head}，並分享給全隊` : head);
  if (res.notShared.length) parts.push(res.notShared[0]);
  if (res.failed.length) parts.push(res.files === 1 ? `匯入失敗：${res.failed[0].split('：').slice(1).join('：')}` : `${res.failed.length} 個失敗（${res.failed.join('；')}）`);
  return { text: parts.join('；'), ms: res.failed.length || res.notShared.length ? 5000 : 2500 };
}

export function trackColorMode() {
  try { return localStorage.getItem('trackColorMode') === 'file' ? 'file' : 'day'; }
  catch { return 'day'; }
}
