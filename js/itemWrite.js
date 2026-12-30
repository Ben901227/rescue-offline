// 照片與標記共用的送出狀態。只把伺服器確認當成成功。
import { getDocFromServer } from '../vendor/firebase/firebase.js';
import { trackWrite, deniedText, email, casesRoot } from './cloud.js';
import { HELD } from './config.js';
import { toast } from './ui.js';

export const writeContext = () => ({ owner: email(), root: casesRoot() });
export function checkContext({ owner, root }) {
  if (email() !== owner || casesRoot() !== root) throw new Error('帳號或模式已變更，請重新開啟案件');
}

export async function itemWrite(write, ref, caseId, label, check = {}, missing = '') {
  const owner = email(), root = casesRoot();
  const sent = trackWrite(write, { id: caseId, what: [label], check: { path: ref.path, ...check } });
  const result = write.then(() => 'synced', async (e) => {
    if (missing && (e.code === 'not-found' || (e.code === 'permission-denied' && await getDocFromServer(ref).then((snap) => !snap.exists(), () => false)))) {
      throw new Error(missing, { cause: e });
    }
    throw new Error(await deniedText(e, caseId), { cause: e });
  });
  if (navigator.onLine && !HELD) {
    let timer;
    try {
      const status = await Promise.race([result, new Promise((resolve) => { timer = setTimeout(resolve, 15000); })]);
      if (status) return status;
    } finally { clearTimeout(timer); }
  }
  sent.waiting = false;
  const report = (msg) => {
    if (email() === owner && casesRoot() === root) toast(label + msg, 5000);
  };
  result.then(() => report('已同步'), (e) => report('同步失敗：' + e.message));
  return 'pending';
}
