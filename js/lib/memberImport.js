// 批次加入成員：從貼上的文字或 CSV／文字檔抓出 email（純函式，不碰網路與畫面）。
// 來源可能是試算表欄位（tab）、CSV（逗號、引號）、分號／空白／換行分隔，或夾雜姓名的文字。

// 網域最後一段至少兩個英文字母。前後不能緊貼其他可能屬於 email 的字元：
// 打錯或被截斷的（a@example.com.t）、或 local part 有 ' & / 等字元的（o'brien@example.com），
// 都不可以從中間截出一段當成別人的信箱，寧可整個列為格式不對，讓管理員自己用單筆加入。
// 前面可以是行首、空白、中文字，或分隔符號 , ; | < > ( ) [ ] { } " :；引號 ' 只有不接在英數後面時才算分隔。
const EMAIL_G = /(?<![!#$%&*+\-./=?^_`~\\A-Za-z0-9@])(?<![A-Za-z0-9.]')[A-Za-z0-9_%+-][A-Za-z0-9._%+-]*@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}(?![A-Za-z0-9_%+@\-!#$&*/=?^~\\]|\.[A-Za-z0-9])/g;
// 名字欄位：雙引號包住的整格（裡面可以有逗號），或一段沒有分隔符號的文字
const CELL_G = /"([^"]*)"|([^\t,;|<>()[\]{}"「」：:、]+)/g;
// 不是名字的字：欄位標題、角色、mailto
const NOT_NAME = new Set(['姓名', '名字', '名稱', '信箱', '電子郵件', '電子信箱', '隊員', '管理員', '幹部', '成員', '學員', 'email', 'e-mail', 'mail', 'gmail', 'mailto', 'name', 'member', 'admin', 'staff', 'trainee']);
const MAX_NAME = 30;
// 一次最多加入幾位（協會幾十人；超過多半是選錯檔案）
export const MAX_BATCH = 500;

// 全形英數與符號（＠．，；　等）轉半形；中文字不受影響
const halfWidth = (s) => String(s ?? '').replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');

// 同一行只有一個 email 時，把剩下的文字當名字：取第一格有文字的，去掉純數字（電話、編號）與欄位標題、角色
function nameFrom(rest) {
  for (const m of rest.matchAll(CELL_G)) {
    const words = (m[1] ?? m[2]).split(/\s+/).filter((w) => /\p{L}/u.test(w) && !w.includes('@') && !NOT_NAME.has(w.toLowerCase()));
    const name = words.join(' ');
    if (name && name.length <= MAX_NAME) return name;
  }
  return '';
}

// 檔案位元組轉文字：Excel 另存的 CSV 可能是 UTF-8（有或沒有 BOM）、UTF-16 或 Big5
export function decodeMemberFile(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    try {
      return new TextDecoder('big5').decode(b);
    } catch {
      return new TextDecoder('utf-8').decode(b); // 名字可能變亂碼，但 email 是英數，仍抓得到
    }
  }
}

// 回傳 {
//   entries: [{ email, name }]  有效且已去重複（email 一律小寫）
//   invalid: [原文片段]          有 @ 但格式不對
//   noEmail: [整行原文]          有字但完全沒有 email 的行（標題列、備註、漏打 @）
//   duplicates: 重複被合併的筆數
// }
export function parseMemberText(text) {
  const byEmail = new Map();
  const invalid = [];
  const noEmail = [];
  let duplicates = 0;
  for (const raw of halfWidth(text).replace(/^\uFEFF/, '').split(/\r\n?|\n/)) {
    const found = raw.match(EMAIL_G) || [];
    const rest = raw.replace(EMAIL_G, '\t');
    let bad = false;
    for (const piece of rest.split(/[\s,;|<>()[\]{}"「」、]+/)) {
      const tok = piece.replace(/^'+|'+$/g, '');
      if (!tok.includes('@')) continue;
      bad = true;
      if (!invalid.includes(tok)) invalid.push(tok);
    }
    if (!found.length && !bad && /[\p{L}\p{N}]/u.test(raw)) noEmail.push(raw.trim().replace(/\s+/g, ' ').slice(0, 80));
    const name = found.length === 1 ? nameFrom(rest) : '';
    for (const f of found) {
      const email = f.toLowerCase();
      const had = byEmail.get(email);
      if (had) {
        duplicates++;
        if (!had.name && name) had.name = name;
      } else {
        byEmail.set(email, { email, name });
      }
    }
  }
  return { entries: [...byEmail.values()], invalid, noEmail, duplicates };
}

// 對照現有名單：已在名單內的一律略過（不覆蓋角色與名字）
export function planImport(entries, existingEmails) {
  const have = new Set([...existingEmails].map((e) => String(e).trim().toLowerCase()));
  return {
    add: entries.filter((e) => !have.has(e.email)),
    existing: entries.filter((e) => have.has(e.email)),
  };
}

export const TIMEOUT = '連線逾時';
export const NOT_SENT = '連線中斷，沒有送出';

// 逐筆寫入，單筆失敗不影響其他筆。write(entry) 丟錯或逾時都算失敗。
// 一旦有一筆逾時、或 isOnline() 回報離線，就當作斷線：還沒開始的不再送出，直接記為失敗（NOT_SENT），
// 免得幾十筆各等一次逾時，也免得它們排進離線佇列、之後才悄悄補寫。
export async function writeEach(entries, write, { concurrency = 5, timeoutMs = 15000, onProgress, isOnline } = {}) {
  const ok = [];
  const failed = [];
  let next = 0;
  let down = false;
  const one = async (entry) => {
    let timer;
    try {
      if (down || isOnline?.() === false) {
        down = true;
        throw new Error(NOT_SENT);
      }
      await Promise.race([
        write(entry),
        new Promise((_, rej) => {
          timer = setTimeout(() => {
            down = true;
            rej(new Error(TIMEOUT));
          }, timeoutMs);
        }),
      ]);
      ok.push(entry);
    } catch (err) {
      failed.push({ ...entry, error: err?.code || err?.message || String(err) });
    } finally {
      clearTimeout(timer);
      onProgress?.(ok.length + failed.length, entries.length);
    }
  };
  const worker = async () => {
    while (next < entries.length) await one(entries[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker));
  return { ok, failed };
}

// 批次加入的結果摘要：結果畫面第一行（headline，可含 <b>）和提示訊息（toast）。
// 沒有人加入成功時不寫「成功加入 0 位」，直接講狀況；已在名單內而略過的人數照樣列出。
export function batchSummary({ ok = 0, skipped = 0, notSent = 0, bad = 0, name = '' }) {
  const skip = skipped ? `${skipped} 位已在名單內而略過` : '';
  const rest = [notSent ? `${notSent} 位還沒送出` : '', bad ? `${bad} 位沒有成功` : ''].filter(Boolean);
  if (ok) {
    return {
      headline: `<b>成功加入 ${ok} 位${name}</b>${skip ? `，${skip}` : ''}。`,
      toast: [`成功加入 ${ok} 位${name}`, ...rest].join('、'),
    };
  }
  return {
    headline: `<b>還沒有人加入成功</b>${skip ? `，${skip}` : ''}。`,
    toast: rest.length ? `還沒有人加入成功：${rest.join('、')}` : skip ? `沒有新增：${skip}` : '還沒有人加入成功',
  };
}
