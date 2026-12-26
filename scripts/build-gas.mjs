// 把 App 和後端共用的純函式，加上 gas/ 的後端程式，合成一份可以貼到 Apps Script 的檔案。
// 執行：node scripts/build-gas.mjs，輸出在 gas/dist/（不進 git）。改了下面任何一個檔案都要重新合成、重新部署。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const SOURCES = ['js/lib/points.js', 'js/lib/bindMatch.js', 'js/lib/callout.js', 'js/lib/restValue.js', 'js/lib/familyForm.js', 'gas/後端.js', 'gas/推播.js', 'gas/家屬表單.js'];

// Apps Script 沒有 import／export：拿掉宣告前面的 export；其他寫法無法直接合成，停下來
export function toScript(source) {
  const out = source.replace(/^export (?=(?:const|let|function|async function|class)\b)/gm, '');
  const bad = /^\s*(?:import|export)\b.*/m.exec(out);
  if (bad) throw new Error(`無法合成這一行：${bad[0]}`);
  return out;
}

export const buildGas = () => SOURCES
  .map((f) => `// ===== ${f}（由 scripts/build-gas.mjs 合成，不要直接改） =====\n${toScript(readFileSync(new URL(f, root), 'utf8'))}`)
  .join('\n');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = new URL('gas/dist/', root);
  mkdirSync(dist, { recursive: true });
  writeFileSync(new URL('後端.gs', dist), buildGas());
  writeFileSync(new URL('appsscript.json', dist), readFileSync(new URL('gas/appsscript.json', root)));
  console.log(`已輸出到 ${fileURLToPath(dist)}`);
}
