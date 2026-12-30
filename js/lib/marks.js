export const MARK_TYPES = ['mark', 'poi', 'camp', 'cp', 'signal'];
const trim = (value, length) => Array.from(String(value ?? '').trim()).slice(0, length).join('');

export function cleanMark({ name, type, lat, lng, note }) {
  if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lng) || Math.abs(lng) > 180) throw new Error('請輸入座標');
  return { name: trim(name, 80) || '標記', type: MARK_TYPES.includes(type) ? type : 'mark', lat, lng, note: trim(note, 1000) };
}

export function photosByMark(photos, marks) {
  const attached = new Map(marks.map((m) => [m.id, []]));
  const loose = [];
  for (const p of photos) (attached.get(p.markId) || loose).push(p);
  return { attached, loose };
}

export const canDeleteMark = (mark, { me, staff, edit }) => !!(edit && me && (staff || me === mark.by));
