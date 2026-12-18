// 最小的 zip 讀寫，給「匯出全部案件」用，不依賴第三方程式庫。
//   zipStore：只打包不壓縮（照片本來就是 JPEG，壓不了多少），回傳可直接丟給 Blob 的片段。
//   openZip／unzip：讀回 zip（openZip 一次只讀一個檔，省記憶體）；自己打包的（不壓縮）一定讀得回來，
//             用電腦重新壓過的（deflate）靠瀏覽器內建的 DecompressionStream 解開。
// 不支援 zip64（單檔或總長超過 4GB、超過 65535 個檔案）與加密。

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

// prev：接續前一段算出來的值，可以把大檔分段算
export function crc32(bytes, prev = 0) {
  let c = (prev ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const MAX32 = 0xffffffff;
const enc = new TextEncoder();

function dosTime(d) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

// entries: [{ name, data: Uint8Array }]，或 { name, data: Blob, size, crc }（大檔先算好 crc 再換成 Blob，省記憶體）。
// 回傳可直接丟給 new Blob() 的片段陣列（依序接起來就是 zip 檔）
export function zipStore(entries, date = new Date()) {
  if (entries.length > 0xffff) throw new Error('檔案數量太多，無法打包');
  const { time, date: day } = dosTime(date);
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const size = e.size ?? e.data.length;
    const crc = e.crc ?? crc32(e.data);
    if (size > MAX32 || offset > MAX32) throw new Error('備份檔超過 4GB，無法打包；請取消「包含照片」或逐案匯出');
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true); // 解開所需版本
    head.setUint16(6, 0x0800, true); // 檔名是 UTF-8
    head.setUint16(8, 0, true); // 不壓縮
    head.setUint16(10, time, true);
    head.setUint16(12, day, true);
    head.setUint32(14, crc, true);
    head.setUint32(18, size, true);
    head.setUint32(22, size, true);
    head.setUint16(26, name.length, true);
    head.setUint16(28, 0, true);
    parts.push(new Uint8Array(head.buffer), name, e.data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, day, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + size;
  }
  const centralSize = central.reduce((n, p) => n + p.length, 0);
  if (offset > MAX32 || offset + centralSize > MAX32) throw new Error('備份檔超過 4GB，無法打包；請取消「包含照片」或逐案匯出');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return [...parts, ...central, new Uint8Array(end.buffer)];
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('這個瀏覽器無法解開壓縮過的 zip，請先在電腦解壓縮，再逐一匯入裡面的 JSON');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const sliceBytes = async (blob, from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());

// 打開 zip 但不把內容讀進來：只讀檔尾的目錄。blob 可以是使用者選的 File。
// 回傳 [{ name, size, read() }]（不含資料夾）；read() 才真的讀出那一個檔（Uint8Array），用完就能釋放。
export async function openZip(blob) {
  const total = blob.size;
  const tailStart = Math.max(0, total - 22 - 0xffff);
  const tail = await sliceBytes(blob, tailStart, total);
  const tv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 檔');
  const count = tv.getUint16(eocd + 10, true);
  const cenSize = tv.getUint32(eocd + 12, true);
  const cenStart = tv.getUint32(eocd + 16, true);
  if (count === 0xffff || cenStart === MAX32) throw new Error('不支援這種 zip（zip64），請先解壓縮，再逐一匯入裡面的 JSON');
  if (cenStart + cenSize > total) throw new Error('zip 檔已損壞');
  const cen = await sliceBytes(blob, cenStart, cenStart + cenSize);
  const view = new DataView(cen.buffer);
  const dec = new TextDecoder();
  const out = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cen.length || view.getUint32(p, true) !== 0x02014b50) throw new Error('zip 檔已損壞');
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const csize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = dec.decode(cen.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw new Error('不支援加密的 zip');
    if (method !== 0 && method !== 8) throw new Error(`不支援的 zip 壓縮方式（${method}）`);
    if (local + 30 > total) throw new Error('zip 檔已損壞');
    out.push({
      name,
      size,
      async read() {
        const head = await sliceBytes(blob, local, local + 30);
        const hv = new DataView(head.buffer);
        if (hv.getUint32(0, true) !== 0x04034b50) throw new Error('zip 檔已損壞');
        const start = local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
        if (start + csize > total) throw new Error('zip 檔已損壞');
        const raw = await sliceBytes(blob, start, start + csize);
        const data = method === 0 ? raw : await inflateRaw(raw);
        if (crc32(data) !== crc) throw new Error(`zip 裡的「${name}」已損壞`);
        return data;
      },
    });
  }
  return out;
}

// bytes: Uint8Array；一次全部讀出，回傳 [{ name, data: Uint8Array }]。小檔與測試用；大檔請用 openZip 一個一個讀。
export async function unzip(bytes) {
  const out = [];
  for (const e of await openZip(new Blob([bytes]))) out.push({ name: e.name, data: await e.read() });
  return out;
}
