// 假的 Firestore REST：js/sensitive.js 送出的讀寫接到記憶體版的資料（fakeFirebase.mjs 的 remote）。
// rest.commits 記下送出的整批內容；rest.mode 模擬各種網路狀況
import { decodeFields, encodeFields } from '../../js/lib/restValue.js';
import { remote } from './fakeFirebase.mjs';

const fresh = () => ({ commits: [], reads: [], mode: null, deny: () => false, now: () => new Date().toISOString() });
export const rest = fresh();
export const resetRest = () => Object.assign(rest, fresh());

const reply = (status, body = {}) => ({ status, ok: status === 200, json: async () => body });
const refused = () => reply(403, { error: { status: 'PERMISSION_DENIED' } });
const pathOf = (name) => decodeURIComponent(name.split('/documents/')[1]);

function commit(writes) {
  const plan = writes.map((w) => {
    if (w.delete) return { path: pathOf(w.delete), gone: true };
    const path = pathOf(w.update.name);
    const next = { ...remote.get(path) };
    const set = decodeFields(w.update.fields);
    for (const k of w.updateMask.fieldPaths) k in set ? (next[k] = set[k]) : delete next[k];
    for (const t of w.updateTransforms || []) next[t.fieldPath] = rest.now();
    return { path, next, create: w.currentDocument?.exists === false };
  });
  if (plan.some((p) => rest.deny(p.path, p.next))) return refused();
  if (plan.some((p) => p.create && remote.get(p.path))) return reply(409, { error: { status: 'ALREADY_EXISTS' } });
  for (const p of plan) p.gone ? remote.delete(p.path) : remote.set(p.path, p.next);
  return reply(200);
}

// mode：offline 連不上；lost 寫進去了但沒收到回覆；dropped 沒寫進去也沒收到回覆；server 伺服器拒絕；busy 伺服器忙線
globalThis.fetch = async (url, { body } = {}) => {
  if (rest.mode === 'offline') throw new TypeError('Failed to fetch');
  if (rest.mode === 'busy') return reply(body ? 429 : 503, { error: { status: 'UNAVAILABLE' } });
  if (!body) {
    const path = pathOf(url);
    rest.reads.push(path);
    if (rest.deny(path)) return refused();
    const data = remote.get(path);
    return data ? reply(200, { fields: encodeFields(data) }) : reply(404);
  }
  const { writes, structuredQuery: q } = JSON.parse(body);
  if (q) {
    const { collectionId } = q.from[0];
    rest.reads.push(collectionId);
    if (rest.deny(collectionId)) return refused();
    const pick = (data) => Object.fromEntries(q.select.fields.map((f) => [f.fieldPath, data[f.fieldPath]]));
    return reply(200, [{ readTime: rest.now() }, ...remote.ids(collectionId).map((id) => ({ document: { name: `x/documents/${collectionId}/${id}`, fields: encodeFields(pick(remote.get(`${collectionId}/${id}`))) } }))]);
  }
  rest.commits.push(writes);
  if (rest.mode === 'server') return reply(400, { error: { status: 'INVALID_ARGUMENT' } });
  if (rest.mode === 'dropped') throw new TypeError('Failed to fetch');
  const res = commit(writes);
  if (rest.mode === 'lost') throw new TypeError('Failed to fetch');
  return res;
};
