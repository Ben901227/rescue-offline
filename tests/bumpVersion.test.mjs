import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareVersions, nextVersion } from '../tools/bump-version.mjs';

test('compareVersions：比數字大小，四段的舊版號也能比', () => {
  assert.ok(compareVersions('v0.0.100', 'v0.0.99') > 0);
  assert.ok(compareVersions('v0.0.86.7', 'v0.0.86') > 0);
  assert.ok(compareVersions('v0.0.87', 'v0.0.86.7') > 0);
  assert.ok(compareVersions('v0.1.0', 'v0.0.91') > 0);
  assert.equal(compareVersions('v0.0.91', 'v0.0.91'), 0);
  assert.throws(() => compareVersions('0.0.91', 'v0.0.91'), /版號格式/);
});

test('nextVersion：同一個中版號裡，跳過所有分支用過的號碼', () => {
  const used = ['v0.0.86.7', 'v0.0.90', 'v0.0.89', 'v0.1.0'];
  assert.equal(nextVersion(used, 'v0.0.86.7'), 'v0.0.91');
  assert.equal(nextVersion(used, 'v0.1.0'), 'v0.1.1');
  assert.equal(nextVersion(used, 'v0.0.86.7', 'minor'), 'v0.2.0');
  assert.equal(nextVersion([], 'v0.0.5'), 'v0.0.6');
  assert.throws(() => nextVersion(used, 'v0.0.5', 'big'), /minor/);
});

// 在 git hook 裡跑測試時會有 GIT_DIR，不拿掉的話下面的指令會改到真正的專案
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

// 用暫時的 git 專案實際執行兩個指令
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bump-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a], { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' });
  const write = (f, s) => writeFileSync(join(dir, f), s);
  const read = (f) => readFileSync(join(dir, f), 'utf8');
  const setVersion = (v) => {
    write('js/version.js', `export const APP_VERSION = '${v}';\nexport const APP_DATE = '2020-01-01';\n`);
    write('sw.js', `const VERSION = '${v}';\nconst SHELL = [\n  'js/version.js',\n  'js/a.js',\n];\n// HASHES 開始\n// HASHES 結束\n`);
  };
  const commit = (m) => { git('add', '-A'); git('commit', '-qm', m); };
  const run = (tool, ...a) => spawnSync(process.execPath, [join(dir, 'tools', tool), ...a], { cwd: dir, env, encoding: 'utf8' });
  mkdirSync(join(dir, 'js'));
  cpSync(fileURLToPath(new URL('../tools', import.meta.url)), join(dir, 'tools'), { recursive: true });
  write('package.json', '{"type":"module"}');
  write('README.md', 'x');
  write('js/a.js', '1');
  setVersion('v0.0.5');
  git('init', '-q', '-b', 'main');
  commit('base');
  return { dir, git, write, read, setVersion, commit, run };
}

test('bump：避開其他分支和其他 worktree 還沒 commit 的版號，並改好兩個檔案、日期和雜湊', (t) => {
  const r = repo(t);
  r.git('checkout', '-qb', 'other');
  r.setVersion('v0.0.7');
  r.commit('other');
  r.git('checkout', '-q', 'main');
  assert.equal(r.run('bump-version.mjs').status, 0);
  assert.match(r.read('js/version.js'), /APP_VERSION = 'v0\.0\.8'/);
  assert.doesNotMatch(r.read('js/version.js'), /2020-01-01/);
  assert.match(r.read('sw.js'), /VERSION = 'v0\.0\.8'/);
  assert.match(r.read('sw.js'), /'js\/version\.js': '[0-9a-f]{16}'/);

  // main 的 v0.0.8 還沒 commit，另一個 worktree 要拿到 v0.0.9
  const wt = join(r.dir, 'wt');
  r.git('worktree', 'add', '-q', wt, 'other');
  const out = spawnSync(process.execPath, [join(wt, 'tools/bump-version.mjs')], { cwd: wt, env, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stderr);
  assert.match(readFileSync(join(wt, 'js/version.js'), 'utf8'), /v0\.0\.9'/);
});

test('bump：找得到只出現在 merge commit 的版號', (t) => {
  const r = repo(t);
  r.git('checkout', '-qb', 'side');
  r.write('js/a.js', '2');
  r.commit('side');
  r.git('checkout', '-q', 'main');
  r.write('README.md', 'y');
  r.commit('main');
  r.git('merge', '-q', '--no-commit', '--no-ff', 'side');
  r.setVersion('v0.0.20');
  r.commit('merge');
  r.setVersion('v0.0.6');
  r.commit('back');
  r.run('bump-version.mjs');
  assert.match(r.read('js/version.js'), /v0\.0\.21'/);
});

test('bump：參數打錯或檔案有合併衝突時不改任何檔案', (t) => {
  const r = repo(t);
  assert.notEqual(r.run('bump-version.mjs', 'mnior').status, 0);
  assert.match(r.read('js/version.js'), /v0\.0\.5'/);
  const conflicted = `<<<<<<< HEAD\n${r.read('sw.js')}=======\n>>>>>>> x\n`;
  r.write('sw.js', conflicted);
  const out = r.run('bump-version.mjs');
  assert.notEqual(out.status, 0);
  assert.match(out.stderr, /衝突/);
  assert.equal(r.read('sw.js'), conflicted);
  assert.match(r.read('js/version.js'), /v0\.0\.5'/);
});

test('bump：SHELL 裡有檔案不存在時，兩個檔案都不改', (t) => {
  const r = repo(t);
  rmSync(join(r.dir, 'js/a.js'));
  const sw = r.read('sw.js');
  assert.notEqual(r.run('bump-version.mjs').status, 0);
  assert.match(r.read('js/version.js'), /v0\.0\.5'/);
  assert.equal(r.read('sw.js'), sw);
});

test('check-version：App 檔案有改就要換版號', (t) => {
  const r = repo(t);
  const base = r.git('rev-parse', 'HEAD').trim();
  r.write('README.md', 'z');
  r.commit('docs');
  assert.equal(r.run('check-version.mjs', base).status, 0, '只改文件不用改版');

  r.write('js/a.js', '2');
  r.commit('app');
  const bad = r.run('check-version.mjs', base);
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /npm run bump/);

  r.setVersion('v0.0.4');
  r.commit('lower');
  assert.equal(r.run('check-version.mjs', base).status, 1, 'PR 的版號要比 main 大');
  assert.equal(r.run('check-version.mjs', base, '--changed').status, 0, '測試站只要不同就會更新');

  r.setVersion('v0.0.6');
  r.commit('bump');
  assert.equal(r.run('check-version.mjs', base).status, 0);
  assert.notEqual(r.run('check-version.mjs', 'no-such-ref').status, 0, '查不到比較對象不能當成通過');
});

test('check-version：從 SHELL 拿掉或刪除檔案也算改了 App', (t) => {
  const r = repo(t);
  const base = r.git('rev-parse', 'HEAD').trim();
  rmSync(join(r.dir, 'js/a.js'));
  r.commit('delete');
  assert.equal(r.run('check-version.mjs', base).status, 1);
});
