// 個資檢查：公開 repo 推上去就收不回來，所以推送前（tools/hooks/pre-push）和 PR 的 CI 都會執行。
//   node tools/privacy-check.mjs --all              檢查目前所有已加入 git 的檔案
//   node tools/privacy-check.mjs --range <起>..<迄>  檢查每個 commit 新增的內容（中途加了又刪掉的也算）
//   node tools/privacy-check.mjs --hook <remote>    pre-push 用，從 stdin 讀要推送的分支
// CI 記錄是公開的：只印位置和種類，絕不印出內容。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ZERO = /^0+$/;
// 案件資料常見的檔案類型。圖片只有 icons/ 和 vendor/ 可以放（照片可能有失聯者，也帶 GPS）
const DATA_FILE = /\.(gpx|kml|kmz|geojson|tiff?|csv|tsv|xls[xmb]?|doc[xm]?|ppt[xm]?|od[stp]|rtf|pdf|zip|7z|rar|tar|t?gz|bz2|xz|mov|mp4|m4[av]|webm|mkv|avi|3gp|mp3|wav|aac|ogg|sqlite|db)$/i;
const IMAGE = /\.(jpe?g|jfif|png|webp|heic|heif|avif|gif|bmp|svg|dng)$/i;
// App 匯出的案件備份是 JSON，所以 JSON 只允許列出的檔案
const OK_JSON = /^(vendor\/.*|package(-lock)?\.json|firebase\.json|cases\/template\.json|gas\/appsscript\.json)$/;
// docs/ 大多是只留在本機的設計文件和名單，要公開的逐一列出
const PRIVATE_DIR = /^(private|test-data|docs)\/(?!backup\.md$)/;
// 第三方套件和授權聲明：裡面的 email 是原作者公開的
const SKIP_CONTENT = /^(vendor\/|package-lock\.json$|THIRD_PARTY_NOTICES\.txt$)/;

// 虛構或本來就公開的，可以出現
const OK_EMAIL = /@(?:[\w-]+\.)*example(?:\.|$)|@x\.com$|@users\.noreply\.github\.com$|^noreply@|^git@github\.com$|^(?:example|ben901227)@gmail\.com$/i;
const OK_PHONE = new Set(['0912345678', '0987654321', ...Array.from({ length: 10 }, (_, i) => `090000000${i}`)]);
const OK_ID = new Set(['A100000001', 'B200000004']); // 測試用，檢查碼正確

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVXYWZIO'; // 身分證字母依序代表 10 到 35
export function isTaiwanId(id) {
  const value = (c) => LETTERS.indexOf(c.toUpperCase()) + 10;
  const n = value(id[0]);
  // 舊式居留證第二碼也是字母，取代表數字的個位數
  const second = /\d/.test(id[1]) ? Number(id[1]) : value(id[1]) % 10;
  const digits = [Math.floor(n / 10), n % 10, second, ...[...id.slice(2)].map(Number)];
  const weights = [1, 9, 8, 7, 6, 5, 4, 3, 2, 1, 1];
  return digits.reduce((sum, d, i) => sum + d * weights[i], 0) % 10 === 0;
}

// 全形轉半形、各種橫線統一，換個寫法也抓得到
const plain = (text) => text.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-');
const ID = /(?<![A-Za-z0-9])[A-Za-z][1289A-Da-d]\d{8}(?![A-Za-z0-9])/g;
// 前後是十六進位字元或小數時不算（檔案雜湊、座標）
const PHONE = /(?<![0-9a-f])(?<!\d\.)(?:\+?886[-. ]{0,2}(?:\(0\)|0)?|\(?0)[-. ]?9[-. ]?\d{2}[-. )]{0,2}(?:\d{3}[-. ]?\d{3}|\d{2}[-. ]?\d{2}[-. ]?\d{2})(?![0-9a-f])/g;
const EMAIL = /[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;

export function checkText(raw, words = []) {
  const found = new Set();
  // 二進位或 UTF-16：看不懂內容就不放行
  if (raw.includes('\0')) found.add('無法檢查的二進位內容');
  const text = plain(raw);
  for (const [id] of text.matchAll(ID)) if (isTaiwanId(id) && !OK_ID.has(id.toUpperCase())) found.add('身分證或居留證號');
  for (const [phone] of text.matchAll(PHONE)) {
    if (!OK_PHONE.has(phone.replace(/\D/g, '').replace(/^(8860?|0)/, '0'))) found.add('手機號碼');
  }
  for (const [email] of text.matchAll(EMAIL)) if (!OK_EMAIL.test(email)) found.add('email');
  if (words.some((w) => text.includes(plain(w)))) found.add('自訂禁止字詞');
  return [...found];
}

export function checkPath(path, words = []) {
  if (PRIVATE_DIR.test(path)) return ['不能公開的資料夾'];
  if (DATA_FILE.test(path)) return ['案件資料類型的檔案'];
  if (IMAGE.test(path) && !/^(icons|vendor)\//.test(path)) return ['圖片（只能放在 icons/ 或 vendor/）'];
  if (/\.json$/i.test(path) && !OK_JSON.test(path)) return ['JSON（可能是案件備份）'];
  return checkText(path, words);
}

// 解析 git log -p -U0 的輸出。依 @@ 的行數讀內容，內容本身像 diff 標頭時才不會看錯
export function addedLines(log) {
  const out = [];
  let path = null, line = 0, removed = 0, added = 0;
  for (const text of log.split('\n')) {
    if (removed > 0 && added > 0 && text[0] === ' ') { removed--; added--; line++; continue; }
    if (removed > 0 && text[0] === '-') { removed--; continue; }
    if (added > 0 && text[0] === '+') { added--; out.push({ path, line: line++, text: text.slice(1) }); continue; }
    if (text.startsWith('+++ ')) path = text.slice(4).replace(/\t$/, '').replace(/^b\//, '');
    const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (m) { removed = Number(m[1] ?? 1); line = Number(m[2]); added = Number(m[3] ?? 1); }
  }
  return out;
}

const git = (...args) => execFileSync('git', ['-c', 'core.quotePath=false', '-c', 'log.showRoot=true', ...args], { encoding: 'utf8', maxBuffer: 1 << 30 });
// 檔名本身含個資時不印出來
const shown = (path, words) => (checkText(path ?? '', words).length ? '（檔名含個資，已隱藏）' : path);

// private/privacy-words.txt（不會進 git）：一行一個不能外流的字詞，例如真實姓名。CI 沒有這份檔案
function privateWords() {
  const file = join(dirname(resolve(git('rev-parse', '--git-common-dir').trim())), 'private', 'privacy-words.txt');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split(/\r?\n/).map((w) => w.trim()).filter((w) => w && !w.startsWith('#'));
}

function checkAll(words) {
  const problems = [];
  for (const path of git('ls-files', '-z').split('\0').filter(Boolean)) {
    const name = shown(path, words);
    for (const kind of checkPath(path, words)) problems.push(`${name}：${kind}`);
    if (SKIP_CONTENT.test(path) || IMAGE.test(path) || !existsSync(path)) continue;
    readFileSync(path, 'utf8').split('\n').forEach((text, i) => {
      for (const kind of checkText(text, words)) problems.push(`${name}:${i + 1}：${kind}`);
    });
  }
  return problems;
}

function checkCommits(revs, words) {
  const problems = [];
  for (const row of git('rev-list', '--parents', ...revs).split('\n').filter(Boolean)) {
    const [sha, ...parents] = row.split(' ');
    const at = sha.slice(0, 7);
    // 合併 commit 只看人工解衝突時多出來的內容，兩邊原本的 commit 會各自檢查；三方以上的合併 git 算不出來，逐一比對
    const merge = parents.length > 2 ? '-m' : '--remerge-diff';
    const show = ['show', merge, '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--format='];
    for (const kind of checkText(git('show', '-s', '--format=%an <%ae>%n%cn <%ce>', sha), words)) problems.push(`${at} commit 作者：${kind}`);
    for (const kind of checkText(git('show', '-s', '--format=%B', sha), words)) problems.push(`${at} commit 訊息：${kind}`);
    for (const path of git(...show, '--name-only', '--diff-filter=d', '-z', sha).split('\0').map((p) => p.trim()).filter(Boolean)) {
      for (const kind of checkPath(path, words)) problems.push(`${at} ${shown(path, words)}：${kind}`);
    }
    const patch = git(...show, '-p', '-U0', '--inter-hunk-context=0', '--text', '--src-prefix=a/', '--dst-prefix=b/', sha);
    for (const { path, line, text } of addedLines(patch)) {
      if (SKIP_CONTENT.test(path) || IMAGE.test(path)) continue;
      for (const kind of checkText(text, words)) problems.push(`${at} ${shown(path, words)}:${line}：${kind}`);
    }
  }
  return [...new Set(problems)];
}

// pre-push 每行是「本機 ref、本機 sha、遠端 ref、遠端 sha」；本機 ref 可能含空白，所以從後面取
export function pushedRefs(input) {
  return input.split('\n').map((l) => l.trim().split(' ')).filter((f) => f.length >= 4)
    .map((f) => ({ sha: f.at(-3), ref: f.at(-2) })).filter(({ sha }) => !ZERO.test(sha));
}

function checkPush(remote, words) {
  const refs = pushedRefs(readFileSync(0, 'utf8'));
  if (!refs.length) return [];
  const problems = [];
  for (const { sha, ref } of refs) {
    for (const kind of checkText(ref, words)) problems.push(`分支或 tag 名稱：${kind}`);
    if (git('cat-file', '-t', sha).trim() === 'tag') {
      for (const kind of checkText(git('cat-file', '-p', sha), words)) problems.push(`tag 訊息：${kind}`);
    }
  }
  // 只略過這個專案公開 repo 已有的 commit；別的 remote 可能是私人的，不能當作已公開
  const known = git('remote').split('\n').filter((r) => r && ['origin', 'upstream', remote].includes(r));
  return [...problems, ...checkCommits([...refs.map((r) => r.sha), '--not', ...known.map((r) => `--remotes=${r}`)], words)];
}

function main([mode, arg]) {
  const words = privateWords();
  let problems;
  if (mode === '--all') problems = checkAll(words);
  else if (mode === '--range' && arg) problems = checkCommits([arg], words);
  else if (mode === '--hook') problems = checkPush(arg, words);
  else {
    console.error('用法：privacy-check.mjs --all | --range <起>..<迄> | --hook <remote>');
    process.exit(2);
  }
  if (!problems.length) return console.log('個資檢查通過');
  console.error(`個資檢查沒過，共 ${problems.length} 處（不顯示內容）：\n${problems.map((p) => `  ${p}`).join('\n')}`);
  console.error('請換成虛構資料。已經 commit 的，要從 origin/main 開新分支重做：只再加一個刪除的 commit，舊內容仍會被推上去。');
  if (problems.some((p) => p.includes('commit 作者'))) console.error('commit 作者請改用 GitHub 的 noreply email（GitHub → Settings → Emails），再用 git config user.email 設定。');
  process.exit(1);
}

// 用 realpath 比對：路徑經過 symlink 時也要執行，否則會什麼都沒查就通過
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    // 不印完整錯誤：裡面可能帶有 git 已讀到的內容
    console.error(`個資檢查無法執行，先擋下（${e.code ?? e.name}${e.status ? `，git 結束碼 ${e.status}` : ''}）`);
    process.exit(1);
  }
}
