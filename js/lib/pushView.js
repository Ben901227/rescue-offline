// 通知相關的畫面文字與名單比對。純函式，測試在 tests/pushView.test.mjs
const ms = (v) => (v == null ? null : typeof v === 'number' ? v : v.toMillis ? v.toMillis() : v.toDate ? v.toDate().getTime() : new Date(v).getTime());
const LATE = 10 * 60000;
const USE_LINE = '請用 LINE 通知';

// 有效搜救員裡誰還沒開啟通知。members 是成員名單，devices 是登記的手機。沒有綁定 Gmail 的人不在成員名單，要另外找
export function notEnabled(members, devices, now = Date.now()) {
  const have = new Set(devices.map((d) => String(d.email || '').toLowerCase()));
  const valid = members.filter((m) => ['admin', 'staff'].includes(m.role) || (m.role === 'member' && ms(m.validUntil) > now));
  const missing = valid.filter((m) => !have.has(m.email.toLowerCase())).sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, 'zh-Hant'));
  return { total: valid.length, on: valid.length - missing.length, missing };
}

// 一筆待發通知（pushJobs）現在的結果：{ text, tone: 'ok' | 'warn' | 'muted' }。沒有這一筆是 null
export function jobView(job, now = Date.now()) {
  if (!job) return null;
  if (['pending', 'sending'].includes(job.status)) {
    const at = ms(job.at);
    return at !== null && now - at >= LATE ? { text: `通知可能沒有發出，${USE_LINE}`, tone: 'warn' } : { text: '通知發送中…', tone: 'muted' };
  }
  // 發到一半才停（召集取消、太久沒發完）：有人已經收到了，不能說沒有發出
  if (job.status !== 'done' && (job.sent || job.unknown)) {
    const got = job.sent ? `已通知 ${job.sent} 支手機` : `${job.unknown} 支不確定有沒有收到`;
    return { text: `${got}，其他的沒有發出，${USE_LINE}`, tone: 'warn' };
  }
  if (job.status !== 'done') return { text: `通知沒有發出，${USE_LINE}`, tone: 'warn' };
  const { sent = 0, failed = 0, unknown = 0 } = job;
  if (!sent && !failed && !unknown) return { text: `要通知的人都還沒有人開啟通知，${USE_LINE}`, tone: 'warn' };
  const rest = [failed && `失敗 ${failed} 支`, unknown && `${unknown} 支不確定有沒有收到`].filter(Boolean);
  const text = [`已通知 ${sent} 支手機`, ...rest].join('，');
  return sent ? { text, tone: rest.length ? 'warn' : 'ok' } : { text: `${text}，${USE_LINE}`, tone: 'warn' };
}
