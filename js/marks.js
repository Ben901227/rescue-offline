import { collection, doc, getDocs, getDocFromServer, setDoc, updateDoc, deleteDoc, onSnapshot } from '../vendor/firebase/firebase.js';
import { fs, email, casesRoot, myName, state, caps, onChange } from './cloud.js';
import { db } from './db.js';
import { HELD } from './config.js';
import { cleanMark } from './lib/marks.js';
import { itemWrite } from './itemWrite.js';
import * as log from './log.js';

export const mayShare = (c) => !!state.user && !HELD && c?._sync?.source === 'cloud' && (c._sync.root || 'cases') === casesRoot() && caps(c).edit;
const col = (caseId) => collection(fs, casesRoot(), caseId, 'marks');
const rows = (snap) => snap.docs.map((d) => ({ ...d.data(), id: d.id, pending: !!d.metadata?.hasPendingWrites }));

export function listenMarks(caseId, cb) {
  let stop, identity;
  function refresh() {
    const next = email() && casesRoot() + '/' + email();
    if (identity === next) return;
    stop?.();
    if (identity) cb([], true);
    identity = next;
    if (!identity) return;
    stop = onSnapshot(col(caseId), { includeMetadataChanges: true }, (snap) => {
      if (identity === next) cb(rows(snap), snap.metadata.fromCache);
    }, (err) => {
      log.warn('標記', '同步失敗', err.message);
      if (identity === next) cb([], true);
    });
  }
  const off = onChange(refresh);
  refresh();
  return () => { identity = null; off(); stop?.(); };
}

export async function listMarks(caseId) {
  const snap = await getDocs(col(caseId));
  return { marks: rows(snap), marksPartial: snap.metadata.fromCache || snap.metadata.hasPendingWrites };
}

function createData(input) {
  if (!email() || HELD) throw new Error('請先登入並確認雲端專案');
  return { ...cleanMark(input), by: email(), byName: (myName() || '').slice(0, 60), created: new Date().toISOString() };
}

export async function addMark(caseId, input) {
  const ref = doc(col(caseId));
  const data = createData(input);
  const status = await itemWrite(setDoc(ref, data), ref, caseId, '新增標記「' + data.name + '」');
  return { id: ref.id, state: status };
}

export async function updateMark(caseId, id, input, original) {
  const ref = doc(col(caseId), id);
  const next = cleanMark(input);
  const fields = {};
  for (const key of ['name', 'type', 'note']) {
    if (next[key] !== original?.[key]) fields[key] = next[key];
  }
  if (next.lat !== original?.lat || next.lng !== original?.lng) Object.assign(fields, { lat: next.lat, lng: next.lng });
  if (!Object.keys(fields).length) return 'unchanged';
  return itemWrite(updateDoc(ref, fields), ref, caseId, '修改標記「' + next.name + '」', { fields }, '這個標記已被刪除');
}

export function deleteMark(caseId, id) {
  const ref = doc(col(caseId), id);
  return itemWrite(deleteDoc(ref), ref, caseId, '刪除標記', { gone: true });
}

// 先把同一個文件 ID 留在手機，逾時重試先向伺服器核對。
export async function shareLocalPoint(caseId, point) {
  if (!navigator.onLine) throw new Error('要連上網路才能分享');
  const data = createData(point);
  const root = casesRoot();
  const collectionRef = col(caseId);
  let id;
  await db.update('points', point.id, (cur) => {
    if (!cur || cur.caseId !== caseId || (cur.root || 'cases') !== root || cur.exportOnly) return;
    id = cur.sharing?.by === data.by && cur.sharing.root === root ? cur.sharing.id : doc(collectionRef).id;
    return { ...cur, sharing: { id, root, by: data.by } };
  });
  if (!id) throw new Error('找不到手機上的標記');
  const ref = doc(collectionRef, id);
  const existing = await getDocFromServer(ref);
  if (email() !== data.by || casesRoot() !== root) throw new Error('帳號或模式已變更，已停止分享');
  if (existing.exists()) {
    if (existing.data().by !== data.by || existing.metadata?.hasPendingWrites) throw new Error('分享尚未確認，請稍後再試');
  } else {
    const status = await itemWrite(setDoc(ref, data), ref, caseId, '分享標記');
    if (status !== 'synced') throw new Error('分享待確認，手機上的點已保留，請稍後再試');
  }
  // GPS 原始時間、高度與精度只留給本機 GPX 紀錄，不再顯示第二個地圖點。
  await db.update('points', point.id, (cur) => {
    if (cur?.sharing?.id !== id) return;
    if (cur.type !== 'gps') return null;
    delete cur.sharing;
    return { ...cur, exportOnly: true };
  });
  return id;
}
