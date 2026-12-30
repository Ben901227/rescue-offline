// JPEG 檔頭的 APP1。TIFF 內所有偏移都只能落在這個區段內。
function gpsOf(v) {
  const order = v.getUint16(0);
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const le = order === 0x4949;
  const word = (i) => v.getUint16(i, le);
  const long = (i) => v.getUint32(i, le);
  if (word(2) !== 42) return null;
  function tags(offset) {
    const n = word(offset);
    if (offset < 8 || offset + 6 + 12 * n > v.byteLength) return new Map();
    const result = new Map();
    for (let i = 0; i < n; i++) {
      const entry = offset + 2 + i * 12;
      result.set(word(entry), entry);
    }
    return result;
  }
  const ptr = tags(long(4)).get(0x8825);
  if (!ptr || word(ptr + 2) !== 4 || long(ptr + 4) !== 1) return null;
  const gps = tags(long(ptr + 8));
  function degrees(tag, directions) {
    const r = gps.get(tag), d = gps.get(tag + 1);
    if (!r || !d || word(r + 2) !== 2 || long(r + 4) !== 2 || word(d + 2) !== 5 || long(d + 4) !== 3) return NaN;
    const ref = String.fromCharCode(v.getUint8(r + 8));
    if (!directions.includes(ref) || v.getUint8(r + 9)) return NaN;
    const start = long(d + 8);
    const [a, m, s] = [start, start + 8, start + 16].map((i) => long(i) / long(i + 4));
    if (start < 8 || m >= 60 || s >= 60) return NaN;
    return (ref === directions[0] ? 1 : -1) * (a + m / 60 + s / 3600);
  }
  const lat = degrees(1, 'NS'), lng = degrees(3, 'EW');
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng) ? { lat, lng } : null;
}

export function readGps(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.getUint16(0) !== 0xffd8) return null;
    let i = 2;
    while (i < v.byteLength && v.getUint8(i++) === 255) {
      while (v.getUint8(i) === 255) i++;
      const marker = v.getUint8(i++);
      if (marker === 0xda || marker === 0xd9) break;
      const size = v.getUint16(i);
      if (size < 2 || i + size > v.byteLength) return null;
      if (marker === 0xe1 && size >= 16 && v.getUint32(i + 2) === 0x45786966 && !v.getUint16(i + 6)) {
        return gpsOf(new DataView(buffer, i + 8, size - 8));
      }
      i += size;
    }
  } catch { /* DataView 遇到截斷或越界的偏移，視為沒有位置 */ }
  return null;
}

export async function photoGps(file) {
  try { return readGps(await file.slice(0, 256 * 1024).arrayBuffer()); }
  catch { return null; }
}
