// 握手範圍的背景執行緒：讀 GeoTIFF、下載地形算視域，不卡住畫面。
//   { type: 'import', file }：讀 QGIS 算好的握手範圍 TIFF
//   { type: 'compute', station: { x, y }, params }：用線上 DEM（Mapzen Terrarium）算基地台（TWD97 座標）的視域
//   回傳 { type: 'progress', text } … { type: 'done', grid, bits[, center] } 或 { type: 'error', message }
import '../vendor/geotiff/geotiff.js';
import { viewshed } from './lib/viewshed.js';
import { tiffToMask, cropMask, assertMaskSize } from './lib/mask.js';
import { tileUrl, decodeTerrarium, gridAround, tilesFor, sampleGrid, MAX_DISTANCE } from './lib/terrarium.js';

const { fromBlob } = globalThis.GeoTIFF;
const EMPTY = '範圍內沒有看得到的格子';

async function info(file) {
  let image;
  try {
    image = await (await fromBlob(file)).getImage();
  } catch {
    throw new Error('讀不到這個檔案，請確認是 GeoTIFF（.tif）');
  }
  const nd = image.fileDirectory.GDAL_NODATA;
  return {
    image,
    epsg: image.getGeoKeys()?.ProjectedCSTypeGeoKey,
    origin: image.getOrigin(),
    resolution: image.getResolution(),
    nodata: nd == null ? null : Number(String(nd).replace(/\0/g, '')),
  };
}

async function importTiff(file) {
  postMessage({ type: 'progress', text: '讀取檔案中…' });
  const { image, epsg, origin, resolution, nodata } = await info(file);
  assertMaskSize(image.getWidth(), image.getHeight());
  const data = await image.readRasters({ interleave: true });
  const r = tiffToMask({ width: image.getWidth(), height: image.getHeight(), samplesPerPixel: image.getSamplesPerPixel(), data, origin, resolution, epsg, nodata });
  const m = cropMask(r.mask, r.grid);
  if (!m) throw new Error(EMPTY);
  return { ...m, center: r.center };
}

// 從 Mapzen 抓圖磚、拼成一張高程圖
const NET_ERROR = '下載地形資料失敗，請確認有網路';
// 單張圖磚：失敗重試一次
async function fetchTile(url) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(res.status);
      return await res.blob();
    } catch {
      if (attempt) throw new Error(NET_ERROR);
    }
  }
}

async function fetchMosaic(tiles) {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') throw new Error('這個瀏覽器不支援線上計算，請更新系統（iOS 16.4 以上）或改用電腦');
  const { z, tx0, ty0, tw, th } = tiles;
  const mw = tw * 256;
  const mosaic = new Float32Array(mw * th * 256);
  const canvas = new OffscreenCanvas(256, 256);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const jobs = [];
  for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) jobs.push([i, j]);
  let done = 0;
  await Promise.all(
    jobs.map(async ([i, j]) => {
      const blob = await fetchTile(tileUrl(z, tx0 + i, ty0 + j));
      let bmp;
      try {
        bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      } catch {
        throw new Error('地形資料讀取失敗，請再試一次');
      }
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      const elev = decodeTerrarium(ctx.getImageData(0, 0, 256, 256).data);
      for (let y = 0; y < 256; y++) mosaic.set(elev.subarray(y * 256, y * 256 + 256), (j * 256 + y) * mw + i * 256);
      postMessage({ type: 'progress', text: `下載地形資料 ${++done}/${jobs.length}…` });
    }),
  );
  return mosaic;
}

async function compute(station, params) {
  if (!(params.maxDistance > 0 && params.maxDistance <= MAX_DISTANCE)) throw new Error(`最大距離要在 ${MAX_DISTANCE / 1000} km 以內`);
  postMessage({ type: 'progress', text: '下載地形資料…' });
  const { grid, ox, oy } = gridAround(station, params.maxDistance);
  const tiles = tilesFor(grid);
  const dem = sampleGrid(grid, tiles, await fetchMosaic(tiles));
  const z = dem[oy * grid.w + ox];
  if (!Number.isFinite(z)) throw new Error('基地台位置沒有高程資料');
  // 海上已當成 0 m；基地台落在海上多半是座標打錯（例如經緯度對調）
  if (z <= 0) throw new Error('基地台座標在海上，請確認座標（經緯度是否對調）');
  postMessage({ type: 'progress', text: '計算中…' });
  const vis = viewshed(dem, grid.w, grid.h, ox, oy, { ...params, cell: grid.cell });
  const m = cropMask(vis, grid);
  if (!m) throw new Error(EMPTY);
  return m;
}

onmessage = async ({ data: msg }) => {
  try {
    const out = msg.type === 'import' ? await importTiff(msg.file) : await compute(msg.station, msg.params);
    postMessage({ type: 'done', ...out }, [out.bits.buffer]);
  } catch (e) {
    postMessage({ type: 'error', message: e.message || String(e) });
  }
};
