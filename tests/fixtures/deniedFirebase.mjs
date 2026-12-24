// 假 Firestore 加上「監聽被拒」：denied.paths 裡的路徑會收到 permission-denied。
// 不改 fakeFirebase.mjs，用到的測試才 import 這個檔（要在載入 js/cloud.js 之前）
import { registerHooks } from 'node:module';
import * as fake from './fakeFirebase.mjs';
export * from './fakeFirebase.mjs';

export const denied = { paths: [] };
export function onSnapshot(ref, ...args) {
  if (!denied.paths.includes(ref.path)) return fake.onSnapshot(ref, ...args);
  const [, onError] = args.filter((a) => typeof a === 'function');
  let on = true;
  setTimeout(() => on && onError(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })), 0);
  return () => (on = false);
}

registerHooks({
  resolve(spec, ctx, next) {
    return /\/vendor\/firebase\/firebase\.js$/.test(spec) ? { url: import.meta.url, format: 'module', shortCircuit: true } : next(spec, ctx);
  },
});
