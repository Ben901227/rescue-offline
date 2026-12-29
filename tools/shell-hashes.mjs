// 算出 sw.js 的 SHELL 每個檔案的雜湊，寫回 sw.js 的 HASHES。改了任何 App 檔案後執行：npm run hashes
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const BLOCK = /\/\/ HASHES 開始[\s\S]*?\/\/ HASHES 結束/;

// 先拿掉 // 註解：被註解掉的檔案手機不會快取，不能算有列入
export const shellFiles = (sw) =>
  [...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].replace(/^\s*\/\/.*$/gm, '').matchAll(/'([^']+)'/g)].map((m) => m[1]);

// edited：還沒寫入檔案的新內容 { 檔名: 內容 }
export function hashedSw(sw = readFileSync(new URL('sw.js', root), 'utf8'), edited = {}) {
  const list = shellFiles(sw);
  const lines = list.map((f) => {
    const body = edited[f] ?? readFileSync(new URL(f === './' ? 'index.html' : f, root));
    return `  '${f}': '${createHash('sha256').update(body).digest('hex').slice(0, 16)}',`;
  });
  return sw.replace(BLOCK, () => `// HASHES 開始（npm run hashes 自動產生，不要手改）\nconst HASHES = {\n${lines.join('\n')}\n};\n// HASHES 結束`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(new URL('sw.js', root), hashedSw());
