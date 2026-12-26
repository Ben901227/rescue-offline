// 檢查忘記改版：App 檔案和 <ref> 不同時，版號也要跟著改，不然手機不會更新
//   node tools/check-version.mjs <ref>             版號要比 <ref> 大（PR 和 main 比）
//   node tools/check-version.mjs <ref> --changed   版號和 <ref> 不同就好（測試站和上次部署的比）
import { appVersion, compareVersions, git } from './bump-version.mjs';
import { shellFiles } from './shell-hashes.mjs';

const [ref, mode] = process.argv.slice(2);
try {
  if (!ref) throw new Error('用法：node tools/check-version.mjs <ref> [--changed]');
  const shellAt = (r) => shellFiles(git('show', `${r}:sw.js`)).filter((f) => f !== './');
  const files = [...new Set(['sw.js', ...shellAt(ref), ...shellAt('HEAD')])];
  const changed = git('diff', '--name-only', ref, 'HEAD', '--', ...files).split('\n').filter(Boolean);
  const [before, now] = [ref, 'HEAD'].map((r) => appVersion(git('show', `${r}:js/version.js`)));
  const diff = compareVersions(now, before);
  if (changed.length && (mode === '--changed' ? diff === 0 : diff <= 0)) {
    throw new Error(`App 檔案有改（${changed.slice(0, 5).join('、')}${changed.length > 5 ? ` 等 ${changed.length} 個` : ''}），但版號 ${now} ${diff ? `比 ${before} 小` : '沒有變'}。請執行 npm run bump 再 commit`);
  }
  console.log(changed.length ? `版號檢查通過：${before} → ${now}` : '沒有改 App 檔案，不用改版');
} catch (e) {
  console.error(`停止：${e.message}`);
  process.exit(1);
}
