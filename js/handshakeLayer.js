// 握手範圍圖層：每個遮罩用自己的顏色（rgb）畫成半透明；兩筆以上重疊的地方畫斜紋，
// 各筆顏色輪流出現，看得出是哪幾筆重疊。全部給同一個顏色就是聯集（與 QGIS 匯出的紅色相同）。
// 像素在背景執行緒算（lib/handshakeTile.js），一次只送一張：已經滑出畫面的圖磚不用白算。
import { renderTile, withBox } from './lib/handshakeTile.js';
import * as log from './log.js';

const ALPHA = 156; // 聯集：與 QGIS 匯出相同

export function createHandshakeLayer(pane = 'overlayPane') {
  const layer = L.gridLayer({ pane, updateWhenIdle: true });
  let masks = [];
  let worker = null;
  let broken = false; // 背景執行緒開不起來，改在主畫面算
  let sent = false; // 目前的遮罩已經交給背景執行緒
  let seq = 0;
  let busy = null; // 正在算的那張
  const queue = new Map(); // 圖磚 canvas → 還沒算的工作

  function finish(job, data) {
    // 一張出錯不能讓後面的圖磚都停住：空白會被看成「這裡收不到訊號」
    try {
      if (data) job.canvas.getContext('2d').putImageData(new ImageData(data, job.size, job.size), 0, 0);
    } catch (e) {
      return failed(job, e);
    }
    job.done(null, job.canvas);
  }

  let failedOnce = false;
  function failed(job, e) {
    if (!failedOnce) log.warn('握手範圍', '有圖磚畫不出來', e.message);
    failedOnce = true;
    job.done(e, job.canvas);
  }

  function stopWorker() {
    worker?.terminate();
    worker = null;
    sent = false;
    busy = null;
  }

  function fallback(message) {
    if (!broken) log.warn('握手範圍', '背景繪圖不能用，改在主畫面繪製', message);
    broken = true;
    const job = busy;
    stopWorker();
    if (job && !job.gone) queue.set(job.canvas, job);
    next();
  }

  function startWorker() {
    try {
      worker = new Worker(new URL('./handshakeTileWorker.js', import.meta.url), { type: 'module' });
    } catch (e) {
      return fallback(e.message);
    }
    worker.onmessage = ({ data: { id, data } }) => {
      if (busy?.id !== id) return;
      const job = busy;
      busy = null;
      if (!job.gone) finish(job, data);
      next();
    };
    worker.onerror = (e) => fallback(e.message);
  }

  function next() {
    if (busy || !queue.size) return;
    if (!worker && !broken) startWorker();
    if (busy || !queue.size) return; // 開不起來時 fallback 已經接手
    const [canvas, job] = queue.entries().next().value;
    queue.delete(canvas);
    busy = job;
    const { id, x, y, z, size } = job;
    if (broken) {
      // 一張一張讓出主執行緒，不要一次卡住
      setTimeout(() => {
        if (busy !== job) return;
        busy = null;
        try {
          if (!job.gone) finish(job, renderTile(masks, job));
        } catch (e) {
          failed(job, e);
        }
        next();
      });
      return;
    }
    if (!sent) worker.postMessage({ type: 'masks', masks });
    sent = true;
    worker.postMessage({ type: 'tile', id, x, y, z, size });
  }

  layer.setMasks = (list) => {
    masks = list.map((m) => withBox({ rgb: [255, 0, 0], alpha: ALPHA, ...m }));
    sent = false;
    if (layer._map) layer.redraw();
  };

  layer.createTile = (coords, done) => {
    const size = layer.getTileSize().x;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    queue.set(canvas, { id: ++seq, canvas, done, x: coords.x * size, y: coords.y * size, z: coords.z, size, gone: false });
    // Leaflet 要等 createTile 回傳後才認得這張圖磚
    queueMicrotask(next);
    return canvas;
  };

  // 圖磚被移除（滑出畫面、換層級、重畫）：還沒算的不用算，正在算的結果丟掉
  layer.on('tileunload', ({ tile }) => {
    queue.delete(tile);
    if (busy?.canvas === tile) busy.gone = true;
  });
  layer.on('remove', () => {
    queue.clear();
    stopWorker();
  });

  return layer;
}
