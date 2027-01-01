// 改了任何 App 檔案就執行 npm run bump（自動加版號、更新雜湊）。手機下次連線時會更新快取。
const VERSION = 'v0.2.2';
// 還能用的最低版本：比它舊的手機連上網路時會被擋住，要先更新（v0.1.1 起的 App 才看得懂）。
// 平常不用動。只有舊版會弄壞資料、或讀不懂新格式時才調高，而且不能高於 VERSION。
const MIN_APP = 'v0.1.0';
const SHELL_CACHE = `shell-${VERSION}`;
const TILE_CACHE = 'tiles-v1';
const TILE_HOSTS = ['tile.happyman.idv.tw', 'wmts.nlsc.gov.tw'];

const SHELL = [
  './',
  'index.html',
  'guide.html',
  'manifest.webmanifest',
  'manifest-test.webmanifest',
  'js/siteIdentity.js',
  'icons/test-180.png',
  'icons/test-192.png',
  'icons/test-512.png',
  'css/app.css',
  'js/boot.js',
  'js/app.js',
  'js/db.js',
  'js/memberCheck.js',
  'js/lib/memberAccess.js',
  'js/ui.js',
  'js/geo.js',
  'js/markers.js',
  'js/marks.js',
  'js/lib/marks.js',
  'js/views/markForm.js',
  'js/tiles.js',
  'js/version.js',
  'js/update.js',
  'js/updateUi.js',
  'js/lib/minVersion.js',
  'js/log.js',
  'js/lib/logFormat.js',
  'js/lib/adminLists.js',
  'js/lib/logUpload.js',
  'js/lib/foldState.js',
  'js/people.js',
  'js/bind.js',
  'js/backend.js',
  'js/lib/people.js',
  'js/lib/points.js',
  'js/lib/bindMatch.js',
  'js/lib/callout.js',
  'js/lib/attendance.js',
  'js/lib/allowance.js',
  'js/lib/insurance.js',
  'js/lib/insuredExport.js',
  'js/lib/calloutView.js',
  'js/lib/restValue.js',
  'js/sensitive.js',
  'js/insurance.js',
  'js/callout.js',
  'js/push.js',
  'js/lib/pushView.js',
  'js/views/push.js',
  'js/signatureCleanup.js',
  'vendor/firebase/messaging.js',
  'js/signaturePad.js',
  'js/views/insurance.js',
  'js/views/callout.js',
  'js/views/signups.js',
  'js/attendance.js',
  'js/servedOutbox.js',
  'js/views/attendance.js',
  'js/linechat.js',
  'js/lineAi.js',
  'js/lib/lineAi.js',
  'js/lib/lineCase.js',
  'js/lib/lineChat.js',
  'js/lib/lineMask.js',
  'js/lib/lineRecord.js',
  'js/views/linechat.js',
  'js/familyForm.js',
  'js/lib/familyForm.js',
  'js/lib/familyReview.js',
  'js/views/familyform.js',
  'js/lib/bindView.js',
  'js/lib/roster.js',
  'js/lib/xlsx.js',
  'js/icons.js',
  'js/mapPicker.js',
  'js/lib/path.js',
  'js/lib/route.js',
  'js/lib/liveCase.js',
  'js/config.js',
  'js/lib/site.js',
  'js/lib/statusWords.js',
  'js/saveStatus.js',
  'js/projectSwitch.js',
  'js/carry.js',
  'js/lib/carry.js',
  'js/lib/caseAccess.js',
  'js/lib/caseDiff.js',
  'js/lib/caseHistory.js',
  'js/lib/historyText.js',
  'js/lib/drafts.js',
  'js/gate.js',
  'js/cloud.js',
  'js/photos.js',
  'js/lib/exif.js',
  'js/itemWrite.js',
  'js/views/photoForm.js',
  'js/lib/photoStore.js',
  'js/handshakes.js',
  'js/handshakeWorker.js',
  'js/handshakeLayer.js',
  'js/handshakeTileWorker.js',
  'js/lib/handshakeOrder.js',
  'js/lib/handshakeTile.js',
  'js/tour.js',
  'js/lib/tours.js',
  'js/lib/viewshed.js',
  'js/lib/terrarium.js',
  'js/lib/mask.js',
  'vendor/geotiff/geotiff.js',
  'js/lib/fsCodec.js',
  'js/views/admin.js',
  'js/lib/memberImport.js',
  'vendor/firebase/firebase.js',
  'js/lib/twd97.js',
  'js/lib/mapLabels.js',
  'js/lib/gpx.js',
  'js/lib/trackTags.js',
  'js/lib/trackDraw.js',
  'js/tracks.js',
  'js/lib/caseSchema.js',
  'js/views/summary.js',
  'js/views/map.js',
  'js/views/gps.js',
  'js/views/tasks.js',
  'js/views/cases.js',
  'js/views/settings.js',
  'js/views/casesettings.js',
  'js/views/caseaccess.js',
  'js/views/history.js',
  'js/views/directory.js',
  'js/views/editor.js',
  'js/views/report.js',
  'js/views/backup.js',
  'js/views/people.js',
  'js/views/bind.js',
  'js/caseBackup.js',
  'js/lib/caseBackup.js',
  'js/lib/zip.js',
  'js/lib/report.js',
  'js/lib/linkify.js',
  'js/export/docx.js',
  'js/export/pdf.js',
  'js/export/pdfRender.js',
  'vendor/docx/docx.mjs',
  'vendor/html2canvas/html2canvas.esm.js',
  'vendor/driver/driver.js.mjs',
  'vendor/driver/driver.css',
  'vendor/leaflet/leaflet.js',
  'vendor/leaflet/leaflet.css',
  'vendor/leaflet/images/layers.png',
  'vendor/leaflet/images/layers-2x.png',
  'vendor/leaflet/images/marker-icon.png',
  'vendor/leaflet/images/marker-icon-2x.png',
  'vendor/leaflet/images/marker-shadow.png',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'cases/template.json',
  'cases/schema.md',
];

// HASHES 開始（npm run hashes 自動產生，不要手改）
const HASHES = {
  './': '35cb41a4954bdb20',
  'index.html': '35cb41a4954bdb20',
  'guide.html': 'a4bf08b684b5cb2d',
  'manifest.webmanifest': '226050f8eb992580',
  'manifest-test.webmanifest': 'ea2ee8c82fc2557f',
  'js/siteIdentity.js': '3596bb591e634155',
  'icons/test-180.png': '54cee21ae6277bdb',
  'icons/test-192.png': '17915c0ded4b1c24',
  'icons/test-512.png': '4f5aeaeab08c4487',
  'css/app.css': 'dffe8512003434cf',
  'js/boot.js': '214e5945dff582ca',
  'js/app.js': '1668f8f5ec44b5dd',
  'js/db.js': '2bf88847ed29b5bc',
  'js/memberCheck.js': 'a76d7f630747fea0',
  'js/lib/memberAccess.js': 'd1c71fbb57af4f24',
  'js/ui.js': '0fba6a232673a7d3',
  'js/geo.js': 'f43e7de999a6620e',
  'js/markers.js': 'cf3ffa6a02e8864f',
  'js/marks.js': '9a8a8f3c5d44d25c',
  'js/lib/marks.js': 'e3674184d6f8a7cb',
  'js/views/markForm.js': 'e0618c40a7f505c9',
  'js/tiles.js': 'ca85275788e2e470',
  'js/version.js': '2acd07bc6325edfb',
  'js/update.js': 'c73ad596291facc4',
  'js/updateUi.js': '7b61391792a92d1b',
  'js/lib/minVersion.js': '4e3f72ac2060bebf',
  'js/log.js': '06b5659b818f4d7a',
  'js/lib/logFormat.js': '24f5e9cfd21e178a',
  'js/lib/adminLists.js': '73fa502a6e8ef617',
  'js/lib/logUpload.js': 'b424ddd20a4448cf',
  'js/lib/foldState.js': '225255c659afa3f7',
  'js/people.js': 'db1857d1a1d4a6bd',
  'js/bind.js': '44081e568c6674a8',
  'js/backend.js': 'a9d70eef0f4817dd',
  'js/lib/people.js': '4e571d2d01d35c14',
  'js/lib/points.js': 'fccfb85e6f83707d',
  'js/lib/bindMatch.js': '1ccdafa971383c7b',
  'js/lib/callout.js': 'c1591b7585091e09',
  'js/lib/attendance.js': 'c121885d884e87d2',
  'js/lib/allowance.js': '71240520c493cef7',
  'js/lib/insurance.js': 'bb450782dccdb776',
  'js/lib/insuredExport.js': '2f8e31da6d6af70f',
  'js/lib/calloutView.js': 'f4bbf78a24ce65a7',
  'js/lib/restValue.js': '9883437187c2acb1',
  'js/sensitive.js': '7fd41570ce174ac8',
  'js/insurance.js': 'c3d5ca16632206de',
  'js/callout.js': 'a22bb999c184046f',
  'js/push.js': '2db294b5269e2823',
  'js/lib/pushView.js': '0398dd535a2052cc',
  'js/views/push.js': 'f5d0c520f6ac9cdc',
  'js/signatureCleanup.js': '8cc9adbf0ae25d79',
  'vendor/firebase/messaging.js': '40c72b873e097409',
  'js/signaturePad.js': 'f4e58cee60a52604',
  'js/views/insurance.js': 'ed47072ab30d11c2',
  'js/views/callout.js': 'e417e98c32f995aa',
  'js/views/signups.js': '8b33824d1e7dd07f',
  'js/attendance.js': '399cb4a997bd7fef',
  'js/servedOutbox.js': '1dd9b0513ce5786d',
  'js/views/attendance.js': 'f855678250151472',
  'js/linechat.js': 'd34f4ba92c5bed6c',
  'js/lineAi.js': '15b0459abade6cb4',
  'js/lib/lineAi.js': '6b6cf3ddc3220399',
  'js/lib/lineCase.js': '133604c3fd0b486d',
  'js/lib/lineChat.js': '4d836f167c5234bd',
  'js/lib/lineMask.js': '53aac504abf53f76',
  'js/lib/lineRecord.js': 'f7feb24c08f1c3e9',
  'js/views/linechat.js': '13b859402bfa9987',
  'js/familyForm.js': '669fff148ba2473e',
  'js/lib/familyForm.js': '4c07834bb89549c7',
  'js/lib/familyReview.js': '6bf096eb4e9cf043',
  'js/views/familyform.js': '23addcbf1f9930fc',
  'js/lib/bindView.js': '1e75b380bc8996e9',
  'js/lib/roster.js': 'dbf32aa8a62a3323',
  'js/lib/xlsx.js': '19081b1737651df5',
  'js/icons.js': '3bb268592ef33970',
  'js/mapPicker.js': 'eba3292f28ab2d25',
  'js/lib/path.js': '55395d8ca5eed3c0',
  'js/lib/route.js': '76b49ce81d99679a',
  'js/lib/liveCase.js': '2ca3401e4466516a',
  'js/config.js': 'dcb292e0f520a2a6',
  'js/lib/site.js': '35d8c16811928274',
  'js/lib/statusWords.js': '5882181514daf406',
  'js/saveStatus.js': '4ee35b736efea1ca',
  'js/projectSwitch.js': '035729b1e1f060ee',
  'js/carry.js': '7165e9edc35b7636',
  'js/lib/carry.js': 'b17490e6362f11b3',
  'js/lib/caseAccess.js': 'a7c84a74890a84b3',
  'js/lib/caseDiff.js': '970fb3a894527cf7',
  'js/lib/caseHistory.js': '64780456cbedbe0a',
  'js/lib/historyText.js': 'ae567351e6f95b7a',
  'js/lib/drafts.js': 'cb8fba62d7209322',
  'js/gate.js': '0b071c156014815a',
  'js/cloud.js': 'f485b1557a04bf78',
  'js/photos.js': '452212b410434232',
  'js/lib/exif.js': 'b099f11fe961058d',
  'js/itemWrite.js': '1b7693781289584d',
  'js/views/photoForm.js': '57ae59e73b6a50e1',
  'js/lib/photoStore.js': 'ff9af00342d3160c',
  'js/handshakes.js': '7e88a18a3412745f',
  'js/handshakeWorker.js': '033a033ee557bd13',
  'js/handshakeLayer.js': '1d3bdb2bb114fb42',
  'js/handshakeTileWorker.js': 'ba0bd54a9a18b159',
  'js/lib/handshakeOrder.js': 'b3ee4e6359de2d8b',
  'js/lib/handshakeTile.js': '4707bbad6079ebc2',
  'js/tour.js': 'fde85c8dcc1c3043',
  'js/lib/tours.js': '95c8365d2ad74e77',
  'js/lib/viewshed.js': '4cb361ee5a10c8ad',
  'js/lib/terrarium.js': 'a8672524fae38160',
  'js/lib/mask.js': '285654a2df529218',
  'vendor/geotiff/geotiff.js': 'cb5c9731bfee1f8b',
  'js/lib/fsCodec.js': '512802d814e19eb4',
  'js/views/admin.js': '23bc223c119af2d4',
  'js/lib/memberImport.js': 'a067f30e758fa02d',
  'vendor/firebase/firebase.js': 'd66fd758ff2e4923',
  'js/lib/twd97.js': '5c490bfb41671cc4',
  'js/lib/mapLabels.js': '19619f8d338054ce',
  'js/lib/gpx.js': '36646bbe8603e09f',
  'js/lib/trackTags.js': '3be68082994a0513',
  'js/lib/trackDraw.js': '384e548c83cc663a',
  'js/tracks.js': '879175ff97c1f408',
  'js/lib/caseSchema.js': '6a8ed01bd1301a14',
  'js/views/summary.js': '72387636fc35a845',
  'js/views/map.js': '6d21fda5ca5be253',
  'js/views/gps.js': 'cf549745f9dc02ba',
  'js/views/tasks.js': 'a09053490ff526fb',
  'js/views/cases.js': '5fa81a68dde95ce8',
  'js/views/settings.js': '75d6d2b2498f934d',
  'js/views/casesettings.js': '589977f88beb2cf2',
  'js/views/caseaccess.js': '63f19cb8b4ebc076',
  'js/views/history.js': '1b4e96ba30c310dd',
  'js/views/directory.js': '59d3b64680e9bac9',
  'js/views/editor.js': '5e6d480b6cc8ea0e',
  'js/views/report.js': 'cc27a1bab02d1f58',
  'js/views/backup.js': '80b507ecb06c4b1f',
  'js/views/people.js': 'e6c33208140d1fcc',
  'js/views/bind.js': '434c293ce1875ad8',
  'js/caseBackup.js': 'bb85394f02b35143',
  'js/lib/caseBackup.js': 'a0006c9a664da5d7',
  'js/lib/zip.js': 'e31042348464528d',
  'js/lib/report.js': 'ef2aec153ceda242',
  'js/lib/linkify.js': 'ee83bf787b4e9e42',
  'js/export/docx.js': '42cc4d12f3a442d3',
  'js/export/pdf.js': 'fac636c9d77ce636',
  'js/export/pdfRender.js': 'a1dfe49b608b6333',
  'vendor/docx/docx.mjs': '4918ead5ce87babd',
  'vendor/html2canvas/html2canvas.esm.js': 'ae499501922f717b',
  'vendor/driver/driver.js.mjs': '60352de861ce5cbf',
  'vendor/driver/driver.css': '9b47907a54c76290',
  'vendor/leaflet/leaflet.js': 'db49d009c841f5ca',
  'vendor/leaflet/leaflet.css': 'a783710282418482',
  'vendor/leaflet/images/layers.png': '1dbbe9d028e292f3',
  'vendor/leaflet/images/layers-2x.png': '066daca850d8ffbe',
  'vendor/leaflet/images/marker-icon.png': '574c3a5cca85f411',
  'vendor/leaflet/images/marker-icon-2x.png': '00179c4c1ee830d3',
  'vendor/leaflet/images/marker-shadow.png': '264f5c640339f042',
  'icons/icon-180.png': 'c788da6515bc0ecc',
  'icons/icon-192.png': '4b651011d68ff778',
  'icons/icon-512.png': 'ee465ae60f0e62d5',
  'cases/template.json': 'f54866ce3421f6ff',
  'cases/schema.md': '8bed28e4e5478ac8',
};
// HASHES 結束

// 剛部署的幾分鐘內，伺服器可能還給舊檔：內容和這一版的雜湊不同就算失敗
async function download(u) {
  const res = await fetch(u, { cache: 'reload' });
  if (!res.ok) throw new Error(`${u} ${res.status}`);
  const buf = await res.arrayBuffer();
  const sum = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (!sum.startsWith(HASHES[u])) throw new Error(`${u} 不是這一版的內容`);
  return [u, new Response(buf, { headers: { 'Content-Type': res.headers.get('Content-Type') || '' } })];
}

// 全部下載並核對完才存、才換版；有一個不對就維持舊版，下次打開 App 再試
self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const files = await Promise.all(SHELL.map(download));
      const cache = await caches.open(SHELL_CACHE);
      await Promise.all(files.map(([u, res]) => cache.put(u, res)));
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('shell-') && k !== SHELL_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function tile(req) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req.url);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    // 瀏覽過的圖磚也順便存起來
    if (res.ok || res.type === 'opaque') cache.put(req.url, res.clone());
    return res;
  } catch {
    return new Response('', { status: 504 });
  }
}

// 快取裡有就用快取（離線也秒開）。不逐檔更新：新版一定整批裝好才換，
// 否則下載到一半斷線時會新舊檔案混在一起，離線就打不開
async function shell(req) {
  const cache = await caches.open(SHELL_CACHE);
  const hit = await cache.match(req, { ignoreSearch: true });
  return hit || fetch(req).catch(() => new Response('', { status: 504 }));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (TILE_HOSTS.includes(url.hostname)) return e.respondWith(tile(req));
  if (url.origin !== self.location.origin) return;
  // App 本身的網址（/、index.html、#/…）一律回 index.html；其他頁面（例如 guide.html）照常回應
  const isApp = req.mode === 'navigate' && !/\.html?$/.test(url.pathname.replace(/index\.html?$/, ''));
  return e.respondWith(shell(isApp ? new Request('index.html') : req));
});

// ---------- 推播 ----------
// 後端（gas/推播.js）送來 { data: { title, body, url, tag } }。收到就一定要顯示：iPhone 收到卻沒顯示會被停掉通知。
const appUrl = (url) => new URL(typeof url === 'string' && url.startsWith('#/') ? url : '#/', self.registration.scope).href;
self.addEventListener('push', (e) => {
  let d = {};
  try {
    d = e.data.json().data || {};
  } catch {
    // 內容讀不到也要顯示
  }
  const text = (v, other) => (typeof v === 'string' && v ? v : other);
  const tag = text(d.tag, '');
  e.waitUntil(self.registration.showNotification(text(d.title, '有新的通知'), {
    body: text(d.body, '打開 App 查看'),
    icon: self.location.hostname === 'ben901227.github.io' ? 'icons/test-192.png' : 'icons/icon-192.png',
    data: { url: text(d.url, '#/') },
    ...(tag ? { tag, renotify: true } : {}), // 同一件事重複送到時只留一則
  }));
});

// 請已經開著的 App 自己切頁，不重新載入，沒存的內容才不會不見。沒有回應（還在載入）回傳 false
const askToOpen = (client, url) => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  const done = (ok) => {
    clearTimeout(timer);
    port1.close();
    resolve(ok);
  };
  const timer = setTimeout(() => done(false), 1500);
  port1.onmessage = () => done(true);
  client.postMessage({ type: 'open', url }, [port2]);
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const href = appUrl(e.notification.data?.url);
  const page = (u) => u.split(/[?#]/)[0].replace(/index\.html$/, '');
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => page(c.url) === page(href));
    const app = open.find((c) => c.focused) || open[0];
    if (!app) return self.clients.openWindow(href);
    await app.focus().catch(() => {});
    if (await askToOpen(app, new URL(href).hash)) return;
    await app.navigate(href).catch(() => self.clients.openWindow(href));
  })());
});
