// 在登入之前就區分測試站。教學頁只有分頁圖示，沒有主畫面捷徑。
import { TEST_HOST } from './lib/site.js';

export function applySiteIdentity(doc, host) {
  if (host !== TEST_HOST) return;
  doc.title = '【測試】' + doc.title;
  doc.querySelector('link[rel="icon"]').href = 'icons/test-192.png';
  const manifest = doc.querySelector('link[rel="manifest"]');
  if (!manifest) return;
  manifest.href = 'manifest-test.webmanifest';
  doc.querySelector('link[rel="apple-touch-icon"]').href = 'icons/test-180.png';
  doc.querySelector('meta[name="apple-mobile-web-app-title"]').content = '測試搜救';
}

if (typeof document !== 'undefined') applySiteIdentity(document, location.hostname);
