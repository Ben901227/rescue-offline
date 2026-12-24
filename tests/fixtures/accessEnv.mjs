// 案件權限測試共用的準備：一個隊員、一個幹部、兩個案件，和簡化版的規則
import { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './cloudEnv.mjs';
import { remote, signInAs, calls, queries, offline, rules, recheckRules, cachedCols } from './fakeFirebase.mjs';
import { check } from './fakeMemberCheck.mjs';
import { db, resetDb } from './memoryDb.mjs';
import { encode, decode } from '../../js/lib/fsCodec.js';

export const cloud = await import('../../js/cloud.js');
export const { importBackup } = await import('../../js/caseBackup.js');
const app = { current: null, reload: async () => {} };
cloud.start(app);

export const ME = 'a@example.com';
export const BOSS = 'b@example.com';
export const PID = 'p-me';
export const MINE = 'demo-mine';
export const OTHER = 'demo-other';
export const acl = (extra = {}) => ({ aclLeaders: ['p-lead'], aclRecorders: [], aclPeople: ['p-lead', PID], aclNames: { 'p-lead': '林大山', [PID]: '陳小溪' }, ...extra });
export const demo = (id, name, extra = {}) => ({ schemaVersion: 1, id, meta: { name, status: '搜索中', updated: '2026-01-01' }, report: '原本的事由', checklist: [], log: [], updatedAt: '2026-01-01T00:00:00.000Z', ...extra });
export const wait = async (n = 4) => { for (let i = 0; i < n; i++) await settle(); };
export const signIn = async (who) => { await signInAs(who); await wait(); };
export const ids = async () => (await db.keys('cases')).sort();
export const server = (id = MINE) => decode(remote.get(`cases/${id}`));
export const online = (on) => (navigator.onLine = on);
export const mode = async (cases) => { remote.set('settings/access', { cases }); recheckRules(); await wait(); };
export const lost = () => JSON.stringify(cloud.state.lost);
export const edit = async (id, patch, opts = {}) => {
  const page = await db.get('cases', id);
  return cloud.saveAndUpload({ ...structuredClone(page), ...patch }, undefined, { base: page, ask: () => assert.fail('不應該詢問'), ...opts });
};

// 簡化版的規則：restricted 時，隊員只能用自己的編號查案件，不在案件裡不能讀寫
let who = ME;
// 規則看的是哪個帳號（登入之前先換）
export const actAs = (mail) => (who = mail);
const strict = () => remote.get('settings/access')?.cases === 'restricted' && remote.get(`members/${who}`)?.role === 'member';
const joined = (data) => !!data?.aclPeople?.includes(remote.get(`members/${who}`)?.personId);
rules.read = (ref) => {
  if (!/^cases(\/|$)/.test(ref.path) || !remote.get(`members/${who}`)) return !/^cases(\/|$)/.test(ref.path);
  if (!strict()) return true;
  if (ref.path === 'cases') return (ref.filters || []).some(([k, op, v]) => k === 'aclPeople' && op === 'array-contains' && v === remote.get(`members/${who}`).personId);
  return joined(remote.get(ref.path.split('/').slice(0, 2).join('/')));
};
rules.write = (path, op, old, next) => {
  if (!/^cases\//.test(path) || !strict()) return true;
  const c = remote.get(path.split('/').slice(0, 2).join('/'));
  if (!joined(c)) return false;
  const [, , sub] = path.split('/');
  if (sub === 'history') return true;
  if (!sub && old?.lastRev === next?.lastRev) return false; // 切換後每次修改都要附上修改歷史
  const rest = (x) => JSON.stringify(Object.entries({ ...x, debrief: 0, updatedAt: 0, updatedBy: 0, lastRev: 0 }).sort());
  return c.closedAtMs == null || (!sub && rest(old) === rest(next));
};

beforeEach(async () => {
  online(true);
  cachedCols.clear();
  check.answer = undefined;
  if (offline.queue) await offline.flush();
  await signIn(null);
  remote.reset();
  resetDb();
  cloud.state.restricted = false;
  cloud.state.lost = [];
  who = ME;
  remote.set(`members/${ME}`, { role: 'member', personId: PID });
  remote.set(`members/${BOSS}`, { role: 'staff', personId: 'p-boss' });
  remote.set(`cases/${MINE}`, encode(demo(MINE, '示範山', acl())));
  remote.set(`cases/${OTHER}`, encode(demo(OTHER, '範例溪')));
  app.current = { id: MINE };
  calls.length = 0;
  queries.length = 0;
});
