// 儲存案件內容：只送有改的欄位。跑真正的 saveAndUpload，雲端與本機資料庫用記憶體版。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './fixtures/cloudEnv.mjs';
import { calls, remote, offline, signInAs } from './fixtures/fakeFirebase.mjs';
import { db, resetDb } from './fixtures/memoryDb.mjs';
import { encode, decode } from '../js/lib/fsCodec.js';

const config = await import('../js/config.js');
const { LEGACY_PROJECT } = await import('../js/lib/site.js');
const cloud = await import('../js/cloud.js');
const { importBackup } = await import('../js/caseBackup.js');
cloud.start({ current: { id: 'demo-case' }, reload: async () => {} });

const ME = 'a@example.com';
const ID = 'demo-case';
const PATH = `cases/${ID}`;
const demo = (extra = {}) => ({
  schemaVersion: 1, id: ID, meta: { name: '示範山', updated: '2026-10-01' }, subject: { age: 40, hair: '短髮' }, area: { bbox: [[23.9, 121.4], [24, 121.5]] },
  log: [{ date: '10/11', entries: ['出發'] }], checklist: [], found: null, updatedAt: '2026-10-01T00:00:00.000Z', ...extra,
});
const server = () => decode(remote.get(PATH));
const local = () => db.get('cases', ID);
const edit = (rec, fn) => {
  const x = structuredClone(rec);
  fn(x);
  return x;
};
// 隊友改了雲端；quiet：這支手機還沒收到
const mate = async (fn, { quiet = false } = {}) => {
  const next = encode(edit(server(), (x) => {
    fn(x);
    x.updatedAt = '2026-10-02T00:00:00.000Z';
  }));
  quiet ? remote.setQuiet(PATH, next) : remote.set(PATH, next);
  await settle();
};
const sent = () => calls.filter((c) => c.path === PATH);
const never = () => assert.fail('不應該詢問');
const save = (page, fn, opts = {}) => cloud.saveAndUpload(edit(page, fn), undefined, { base: page, ask: never, ...opts });

async function openPage(extra) {
  remote.set(`members/${ME}`, { role: 'member' });
  remote.set(PATH, encode(demo(extra)));
  await signInAs(ME);
  await settle();
  // CI 剛啟動時比較慢，固定等 0.1 秒不一定夠，等到案件真的同步下來
  for (let i = 0; i < 50 && !(await local()); i++) await settle();
  calls.length = 0;
  return local();
}
const read = remote.read;
beforeEach(async () => {
  navigator.onLine = true;
  offline.queue = null;
  remote.read = read;
  await signInAs(null);
  await settle();
  remote.reset();
  resetDb();
});

for (const quiet of [false, true]) {
  const note = quiet ? '（隊友的修改還沒同步到手機）' : '';
  test(`兩人改不同欄位：都保留${note}`, async () => {
    const page = await openPage();
    await mate((x) => {
      x.subject.hair = '長髮';
      x.log.push({ date: '10/12', entries: ['隊友寫的'] });
    }, { quiet });
    const r = await save(page, (x) => (x.subject.age = 41));
    assert.equal(r.uploaded, true);
    assert.deepEqual(sent().map((c) => [c.op, c.fields]), [['update', ['subject.age', 'updatedAt', 'updatedBy', 'lastRev']]]);
    for (const c of [server(), await local()]) {
      assert.deepEqual(c.subject, { age: 41, hair: '長髮' });
      assert.equal(c.log.length, 2);
      assert.deepEqual(c.area.bbox, [[23.9, 121.4], [24, 121.5]]);
    }
    assert.equal(server().updatedBy, ME);
  });

  test(`改到同一欄位：先問，不會默默蓋掉${note}`, async () => {
    const page = await openPage();
    await mate((x) => x.log.push({ date: '10/12', entries: ['隊友寫的'] }), { quiet });
    const change = (x) => {
      x.log.push({ date: '10/12', entries: ['我寫的'] });
      x.subject.age = 41;
    };
    let asked;
    const answer = (v) => ({ ask: async (labels) => ((asked = labels), v) });

    let r = await save(page, change, answer(null));
    assert.deepEqual(asked, ['每日搜救紀錄']);
    assert.deepEqual([r.uploaded, r.blocked, sent().length], [false, true, 0]);
    assert.equal(server().subject.age, 40);

    r = await save(page, change, answer('theirs'));
    assert.deepEqual([r.uploaded, r.keptTheirs], [true, true]);
    assert.deepEqual([server().log[1].entries, server().subject.age], [['隊友寫的'], 41]);
    assert.deepEqual((await local()).log[1].entries, ['隊友寫的']);

    r = await save(page, change, answer('mine'));
    assert.equal(r.uploaded, true);
    assert.deepEqual(server().log[1].entries, ['我寫的']);
  });
}

test('清空與刪除欄位有送出', async () => {
  const page = await openPage({ found: { lat: 1, lng: 2 }, retreatPlan: '原路' });
  await save(page, (x) => {
    x.subject.hair = '';
    x.found = null;
    delete x.retreatPlan;
  });
  const s = server();
  assert.equal(s.subject.hair, '');
  assert.equal(s.found, null);
  assert.ok(!('retreatPlan' in s));
  assert.equal(s.subject.age, 40);
});

test('沒有改內容：不寫雲端', async () => {
  const page = await openPage();
  const r = await save(page, (x) => (x.meta.updated = '2026-10-05'));
  assert.equal(r.uploaded, true);
  assert.deepEqual(calls, []);
});

for (const del of ['delete', 'deleteQuiet']) {
  test(`編輯期間案件被刪除（${del}）：不會重新出現，畫面留在原地`, async () => {
    const page = await openPage();
    remote[del](PATH);
    await settle();
    const r = await save(page, (x) => (x.subject.age = 41));
    assert.deepEqual([r.uploaded, r.blocked], [false, true]);
    assert.match(r.reason, /沒有這個案件/);
    assert.deepEqual(calls, []);
    assert.equal(remote.get(PATH), undefined);
  });
}

test('送出的瞬間案件被刪除：更新失敗，手機上也不留殘缺的案件', async () => {
  const page = await openPage();
  remote.read = async (ref) => {
    const snap = await read(ref);
    remote.delete(PATH); // 讀完之後才刪
    await settle();
    return snap;
  };
  const r = await save(page, (x) => (x.subject.age = 41));
  assert.deepEqual([r.uploaded, r.blocked], [false, true]);
  assert.equal(remote.get(PATH), undefined);
  assert.equal(await local(), undefined);
});

test('離線儲存：排隊的只有改過的欄位，連線後隊友改的其他欄位還在', async () => {
  const page = await openPage();
  navigator.onLine = false;
  offline.start();
  remote.read = () => assert.fail('離線時不讀雲端');
  const r = await save(page, (x) => (x.subject.age = 41));
  assert.match(r.reason, /離線/);
  assert.equal((await local()).subject.age, 41);
  await mate((x) => (x.subject.hair = '長髮'), { quiet: true });
  navigator.onLine = true;
  await offline.flush();
  await settle();
  assert.deepEqual(server().subject, { age: 41, hair: '長髮' });
});

test('離線儲存後案件被刪除：連線後不會重新出現', async () => {
  const page = await openPage();
  navigator.onLine = false;
  offline.start();
  await save(page, (x) => (x.subject.age = 41));
  remote.delete(PATH);
  await settle();
  navigator.onLine = true;
  await offline.flush();
  await settle();
  assert.equal(remote.get(PATH), undefined);
  assert.equal(await local(), undefined);
});

test('讀不到雲端最新版（訊號弱）：用手機上的比對，照常送出', async () => {
  const page = await openPage();
  remote.read = async () => {
    throw new Error('unavailable');
  };
  const r = await save(page, (x) => (x.subject.age = 41));
  assert.equal(r.uploaded, true);
  assert.equal(server().subject.age, 41);
});

test('未登入時改的內容：登入後再存會一起送，不蓋掉隊友的', async () => {
  const page = await openPage();
  await signInAs(null);
  await settle();
  await db.put('cases', page); // 登入狀態遺失，手機資料還在
  await save(page, (x) => (x.report = '未登入時寫的'));
  const page2 = await local();
  assert.equal(page2.report, '未登入時寫的');
  assert.equal(page2._base.report, undefined);
  await mate((x) => (x.subject.hair = '長髮'), { quiet: true });
  await signInAs(ME);
  await settle();
  calls.length = 0;
  // 用同步前開的頁面再存一次
  const r = await save(page2, (x) => (x.subject.age = 41));
  assert.equal(r.uploaded, true);
  assert.deepEqual([...sent()[0].fields].sort(), ['lastRev', 'report', 'subject.age', 'updatedAt', 'updatedBy']);
  assert.deepEqual([server().report, server().subject.hair, server().subject.age], ['未登入時寫的', '長髮', 41]);
  const l = await local();
  assert.ok(!l._base && !l._localEdit);
});

test('不知道開頁時的版本（舊版草稿）：和雲端不同的欄位先問', async () => {
  const page = await openPage();
  let asked;
  const r = await cloud.saveAndUpload(edit(page, (x) => (x.subject.age = 41)), undefined, { base: null, ask: async (l) => ((asked = l), null) });
  assert.equal(r.blocked, true);
  assert.deepEqual(asked, ['失聯者']);
});

test('匯入備份：仍以檔案為準，整份寫入', async () => {
  await openPage({ retreatPlan: '原路' });
  const { updatedAt, ...data } = demo();
  const r = await importBackup(data);
  assert.equal(r.uploaded, true);
  assert.deepEqual(sent().map((c) => c.op), ['set']);
  assert.ok(!('retreatPlan' in server()));
});

for (const where of ['未登入', '沿用舊專案']) {
  test(`${where}時改了又改回原樣：手機上也要改回來`, async (t) => {
    const page = await openPage();
    if (where === '未登入') {
      await signInAs(null);
      await settle();
      await db.put('cases', page);
    } else {
      config.useProject(LEGACY_PROJECT, true);
      t.after(() => config.useProject(LEGACY_PROJECT, false));
    }
    await save(page, (x) => {
      x.subject.age = 99;
      x.log.push({ date: '寫錯的' });
    });
    assert.equal((await local()).subject.age, 99);
    await save(await local(), (x) => {
      x.subject.age = 40;
      x.log.pop();
    });
    assert.deepEqual([(await local()).subject.age, (await local()).log.length], [40, 1]);
    // 不給 base（距離圈以外剛從手機讀的情況）也一樣
    const now = await local();
    await cloud.saveAndUpload({ ...now, ipp: { rings: [5] } });
    await cloud.saveAndUpload({ ...now, ipp: { rings: [] } });
    assert.deepEqual((await local()).ipp.rings, []);
    assert.deepEqual(calls, []);
  });
}

test('詢問期間雲端又變了：再問一次，不會用舊的回答蓋掉', async () => {
  const page = await openPage();
  await mate((x) => (x.report = '隊友一'), { quiet: true });
  const asked = [];
  const r = await save(page, (x) => {
    x.report = '我的';
    x.subject.age = 41;
  }, {
    ask: async (labels) => {
      asked.push(labels);
      if (asked.length === 1) await mate((x) => (x.subject.age = 77), { quiet: true });
      return 'theirs';
    },
  });
  assert.equal(r.uploaded, true);
  assert.deepEqual(asked, [['通報事由'], ['失聯者', '通報事由']]);
  assert.deepEqual([server().report, server().subject.age], ['隊友一', 77]);
});

test('詢問後讀不到雲端：記得剛才看到的版本，不會當成沒有衝突', async () => {
  const page = await openPage();
  await mate((x) => (x.report = '隊友'), { quiet: true });
  await save(page, (x) => (x.report = '我的'), {
    ask: async () => {
      remote.read = async () => {
        throw new Error('unavailable');
      };
      return 'theirs';
    },
  });
  assert.equal(server().report, '隊友');
});
