// 自動產生下一個版號：npm run bump（修正、小功能）或 npm run bump -- minor（大功能）
// 會避開所有分支用過的版號，並一起改好 js/version.js、sw.js 的版號、日期和雜湊
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashedSw } from './shell-hashes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const APP_RE = /(APP_VERSION\s*=\s*')([^']+)(')/;
const DATE_RE = /(APP_DATE\s*=\s*')([^']+)(')/;
const SW_RE = /(const VERSION\s*=\s*')([^']+)(')/;

export const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
export const appVersion = (src) => src.match(APP_RE)?.[2];

// 以前有四段的版號（v0.0.86.7），要能比較，但不再產生
function parse(v) {
  if (!/^v\d+\.\d+\.\d+(\.\d+)?$/.test(v)) throw new Error(`版號格式不對：${v}`);
  const n = v.slice(1).split('.').map(Number);
  return n.length === 4 ? n : [...n, 0];
}

export function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  const i = x.findIndex((n, k) => n !== y[k]);
  return i < 0 ? 0 : x[i] - y[i];
}

export function nextVersion(used, base, kind = 'patch') {
  if (!['patch', 'minor'].includes(kind)) throw new Error(`不認得「${kind}」，只能用 npm run bump 或 npm run bump -- minor`);
  const [major, minor] = parse(base);
  const same = [...used, base].map(parse).filter((v) => v[0] === major);
  if (kind === 'minor') return `v${major}.${Math.max(...same.map((v) => v[1])) + 1}.0`;
  return `v${major}.${minor}.${Math.max(...same.filter((v) => v[1] === minor).map((v) => v[2])) + 1}`;
}

// 所有分支的歷史，加上每個 worktree 還沒 commit 的版號
function usedVersions() {
  // -m：版號可能是在 merge commit 裡才改的
  const log = git('log', '--all', '-m', '-p', '--format=', '--', 'js/version.js');
  const found = log.split('\n').filter((l) => l.startsWith('+')).map(appVersion);
  for (const [, dir] of git('worktree', 'list', '--porcelain').matchAll(/^worktree (.+)$/gm)) {
    try {
      found.push(appVersion(readFileSync(join(dir, 'js/version.js'), 'utf8')));
    } catch { /* 資料夾已經刪掉的 worktree */ }
  }
  return found.filter((v) => v && /^v\d+\.\d+\.\d+(\.\d+)?$/.test(v));
}

function main(kind) {
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const app = read('js/version.js'), sw = read('sw.js');
  if (/^(<{7}|={7}|>{7})/m.test(app + '\n' + sw)) throw new Error('js/version.js 或 sw.js 還有合併衝突：版號和雜湊先選任一邊，存檔後再執行一次');
  if (!APP_RE.test(app) || !DATE_RE.test(app) || !SW_RE.test(sw)) throw new Error('js/version.js 或 sw.js 裡找不到版號');
  try {
    git('fetch', '--quiet', 'origin');
  } catch {
    console.warn('注意：連不到 GitHub，只用這台電腦上已有的紀錄判斷，可能和別人剛推的版號重複');
  }
  let base = appVersion(app);
  try {
    const onMain = appVersion(git('show', 'origin/main:js/version.js'));
    if (compareVersions(onMain, base) > 0) base = onMain;
  } catch { /* 沒有 origin/main，就以目前的版號為準 */ }
  const next = nextVersion(usedVersions(), base, kind);
  const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
  const set = (v) => (_, a, _old, b) => a + v + b;
  // 兩份內容都算好才寫入：算雜湊時若有檔案讀不到，就都不改
  const newApp = app.replace(APP_RE, set(next)).replace(DATE_RE, set(today));
  const newSw = hashedSw(sw.replace(SW_RE, set(next)), { 'js/version.js': newApp });
  writeFileSync(join(root, 'js/version.js'), newApp);
  writeFileSync(join(root, 'sw.js'), newSw);
  console.log(`${appVersion(app)} → ${next}（${today}）`);
}

// realpath：路徑裡有符號連結時也要認得，不然會什麼都沒做又不報錯
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (e) {
    console.error(`停止：${e.message}`);
    process.exit(1);
  }
}
