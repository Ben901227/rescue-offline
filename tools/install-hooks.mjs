// 安裝推送前檢查。npm ci／npm install 會自動執行，也可以手動 npm run hooks。絕不改動已有的 pre-push
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const git = (...args) => execFileSync('git', ['rev-parse', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

function install() {
  let top;
  try { top = realpathSync(git('--show-toplevel')); } catch { return; } // 不是 git 目錄（例如下載 zip），不用裝
  if (top !== root) return; // 放在別的 repo 裡面，不能裝到人家那邊
  const common = realpathSync(resolve(root, git('--git-common-dir')));
  const dir = resolve(root, git('--git-path', 'hooks'));
  if (dir !== join(common, 'hooks') && !dir.startsWith(common + sep) && !(existsSync(dir) && realpathSync(dir).startsWith(common + sep))) {
    console.warn('你設定了 core.hooksPath，推送前的個資檢查沒有安裝，以免影響其他 repo。請在自己的 pre-push 呼叫 tools/hooks/pre-push。');
    return;
  }
  mkdirSync(dir, { recursive: true });
  const script = join(dir, 'rescue-offline-pre-push');
  copyFileSync(new URL('hooks/pre-push', import.meta.url), script);
  chmodSync(script, 0o755);
  copyFileSync(new URL('privacy-check.mjs', import.meta.url), join(dir, 'rescue-offline-privacy-check.mjs'));
  const hook = join(dir, 'pre-push');
  if (!existsSync(hook)) {
    writeFileSync(hook, '#!/bin/sh\nexec sh "$(dirname "$0")/rescue-offline-pre-push" "$@"\n');
    chmodSync(hook, 0o755);
  } else if (!readFileSync(hook, 'utf8').includes('rescue-offline-pre-push')) {
    console.warn(`已有自己的 ${hook}，沒有更動。請在裡面把 stdin 傳給同資料夾的 rescue-offline-pre-push，否則不會檢查個資。`);
  }
}

try {
  install();
} catch (e) {
  // 裝不起來不該讓 npm ci 失敗；CI 仍會檢查
  console.warn(`推送前的個資檢查沒有裝好（${e.code ?? e.message}），請手動執行 npm run hooks。`);
}
