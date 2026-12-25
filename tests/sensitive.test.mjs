// 不留快取的讀寫。網路是假的，只看送出什麼、怎麼判斷結果。資料都是虛構的
import './fixtures/cloudEnv.mjs';
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const { auth } = await import('../js/cloud.js');
const { readSensitive, listSensitive, commitSensitive } = await import('../js/sensitive.js');

const SECRET = 'SECRET-A100000001';
const PID = 'p-secret-1';
let calls;
let tokens;
const user = { uid: 'u1', getIdToken: async (fresh) => { tokens.push(!!fresh); return `T${tokens.length}`; } };
const reply = (status, body) => ({ status, ok: status === 200, json: async () => { if (body === undefined) throw new SyntaxError(`Unexpected ${SECRET}`); return body; } });
const err = (status, name) => reply(status, { error: { status: name, message: `no ${SECRET} ${PID}` } });
const net = (...replies) => {
  globalThis.fetch = async (url, o) => {
    calls.push({ url, ...o, body: o.body && JSON.parse(o.body) });
    const r = replies.length > 1 ? replies.shift() : replies[0];
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(o) : r;
  };
};
const hang = (o) => new Promise((_, reject) => { o.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
// 錯誤只有種類和固定的說明，不能帶出路徑、內容或原本的錯誤
const fails = (kind) => (e) => {
  assert.equal(e.kind, kind);
  assert.doesNotMatch(`${e.message} ${e.stack} ${JSON.stringify(e)} ${e.cause}`, /SECRET|A100000001|p-secret/);
  return true;
};
const write = { path: `insurance/${PID}`, set: { idNo: SECRET } };

beforeEach(() => {
  calls = [];
  tokens = [];
  auth.currentUser = user;
  navigator.onLine = true;
  net(new Error('測試不能連到外面')); // 每個測試再換成自己的假回應
});

test('讀取：帶登入憑證、不留快取，回傳一般資料', async () => {
  net(reply(200, { name: 'x', fields: { last4: { stringValue: '0001' }, n: { integerValue: '2' } } }));
  assert.deepEqual(await readSensitive('insuranceMine/p 1'), { last4: '0001', n: 2 });
  const [c] = calls;
  assert.match(c.url, /^https:\/\/firestore\.googleapis\.com\/v1\/projects\/[\w-]+\/databases\/\(default\)\/documents\/insuranceMine\/p%201$/);
  assert.equal(c.cache, 'no-store');
  assert.equal(c.headers.Authorization, 'Bearer T1');
  net(reply(200, { name: 'x' }));
  assert.deepEqual(await readSensitive('insuranceMine/p1'), {});
});

test('讀取的各種結果', async () => {
  net(err(404, 'NOT_FOUND'));
  assert.equal(await readSensitive(write.path), null);
  for (const [r, kind] of [[err(403, 'PERMISSION_DENIED'), 'denied'], [err(500, 'INTERNAL'), 'server'], [err(429, 'RESOURCE_EXHAUSTED'), 'server'], [new TypeError(`Failed ${SECRET}`), 'offline'], [reply(200), 'server']]) {
    net(r);
    await assert.rejects(readSensitive(write.path), fails(kind));
  }
  net(hang);
  await assert.rejects(readSensitive(write.path, { ms: 20 }), fails('offline'));
});

test('寫入：一次送出全部，只動列出的欄位', async () => {
  net(reply(200, {}));
  await commitSensitive([
    { path: 'signatures/c1_p1_1', set: { dates: ['2030-01-01'], image: 'x' }, serverTime: ['at'], create: true },
    { path: 'cases/c1/signups/p1', set: { status: 'pending', 'a.b': 1 }, remove: ['cancelReason'] },
    { path: 'insurance/p1', delete: true },
  ]);
  assert.equal(calls.length, 1);
  const [c] = calls;
  assert.match(c.url, /documents:commit$/);
  assert.equal(c.method, 'POST');
  assert.equal(c.cache, 'no-store');
  assert.equal(c.headers.Authorization, 'Bearer T1');
  const [a, b, d] = c.body.writes;
  assert.match(a.update.name, /^projects\/[\w-]+\/databases\/\(default\)\/documents\/signatures\/c1_p1_1$/);
  assert.deepEqual(a.update.fields, { dates: { arrayValue: { values: [{ stringValue: '2030-01-01' }] } }, image: { stringValue: 'x' } });
  assert.deepEqual(a.updateMask, { fieldPaths: ['dates', 'image'] });
  assert.deepEqual(a.updateTransforms, [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }]);
  assert.deepEqual(a.currentDocument, { exists: false });
  assert.deepEqual(b.updateMask, { fieldPaths: ['status', '`a.b`', 'cancelReason'] });
  assert.equal(b.currentDocument, undefined);
  assert.equal(b.updateTransforms, undefined);
  assert.deepEqual(Object.keys(d), ['delete']);
  assert.match(d.delete, /insurance\/p1$/);
});

test('沒有要寫的就不連線', async () => {
  net(reply(200, {}));
  await commitSensitive([]);
  assert.equal(calls.length, 0);
});

test('寫入確定沒有成功的情況', async () => {
  for (const [r, kind] of [
    [err(403, 'PERMISSION_DENIED'), 'denied'],
    [err(409, 'ALREADY_EXISTS'), 'exists'],
    [err(409, 'ABORTED'), 'server'], // 同時有人在寫，不是已經存在
    [err(400, 'INVALID_ARGUMENT'), 'server'],
    [err(429, 'RESOURCE_EXHAUSTED'), 'server'],
  ]) {
    net(r);
    await assert.rejects(commitSensitive([write]), fails(kind));
  }
});

test('寫入結果不明：送出後逾時、斷線，或伺服器出錯', async () => {
  net(hang);
  await assert.rejects(commitSensitive([write], { ms: 20 }), fails('unknown'));
  for (const r of [new TypeError(`Failed ${SECRET}`), err(500, 'INTERNAL'), err(503, 'UNAVAILABLE'), err(504, 'DEADLINE_EXCEEDED'), reply(502)]) {
    net(r);
    await assert.rejects(commitSensitive([write]), fails('unknown'));
  }
  assert.ok(calls.length === 6, '結果不明時不能自己重送');
});

test('伺服器已經回成功，內容沒收完也算成功', async () => {
  net(reply(200));
  await commitSensitive([write]);
});

test('還沒送出就知道離線：是 offline，不是結果不明', async () => {
  net(reply(200, {}));
  navigator.onLine = false;
  await assert.rejects(commitSensitive([write]), fails('offline'));
  await assert.rejects(readSensitive(write.path), fails('offline'));
  navigator.onLine = true;
  auth.currentUser = { uid: 'u1', getIdToken: () => new Promise(() => {}) };
  await assert.rejects(commitSensitive([write], { ms: 20 }), fails('offline'));
  auth.currentUser = { uid: 'u1', getIdToken: async () => { throw Object.assign(new Error(SECRET), { code: 'auth/network-request-failed' }); } };
  await assert.rejects(commitSensitive([write]), fails('offline'));
  assert.equal(calls.length, 0);
});

test('沒登入、帳號已失效是 denied，不會送出', async () => {
  net(reply(200, {}));
  auth.currentUser = null;
  await assert.rejects(commitSensitive([write]), fails('denied'));
  auth.currentUser = { uid: 'u1', getIdToken: async () => { throw Object.assign(new Error(SECRET), { code: 'auth/user-token-expired' }); } };
  await assert.rejects(readSensitive(write.path), fails('denied'));
  assert.equal(calls.length, 0);
});

test('登入憑證過期：換新的再試一次，只試一次', async () => {
  net(err(401, 'UNAUTHENTICATED'), reply(200, {}));
  await commitSensitive([write]);
  assert.deepEqual(tokens, [false, true]);
  calls = [];
  net(err(401, 'UNAUTHENTICATED'));
  await assert.rejects(commitSensitive([write]), fails('denied'));
  assert.equal(calls.length, 2);
});

test('指定帳號時，手機換人登入就不送出', async () => {
  net(reply(200, {}));
  await assert.rejects(commitSensitive([write], { uid: 'u2' }), fails('denied'));
  assert.equal(calls.length, 0);
  // 等登入憑證的時候換人
  auth.currentUser = { uid: 'u1', getIdToken: async () => { auth.currentUser = { ...user, uid: 'u2' }; return 'T'; } };
  await assert.rejects(commitSensitive([write], { uid: 'u1' }), fails('denied'));
  assert.equal(calls.length, 0);
  auth.currentUser = user;
  await commitSensitive([write], { uid: 'u1' });
  assert.equal(calls.length, 1);
});

test('換憑證重試時換人登入：不能用下一個人的身分送出', async () => {
  const other = { uid: 'u2', getIdToken: async () => 'OTHER' };
  net(() => { auth.currentUser = other; return err(401, 'UNAUTHENTICATED'); });
  await assert.rejects(commitSensitive([write]), fails('denied'));
  assert.deepEqual(calls.map((c) => c.headers.Authorization), ['Bearer T1']);
});

test('讀取途中換人登入或登出：不交出前一個人的資料', async () => {
  for (const next of [{ uid: 'u2' }, null]) {
    auth.currentUser = user;
    net(() => { auth.currentUser = next; return reply(200, { fields: { birthday: { stringValue: SECRET } } }); });
    await assert.rejects(readSensitive(write.path), fails('denied'));
  }
});

test('報了 offline 之後，不會又把內容送出去', async () => {
  net(reply(200, {}));
  auth.currentUser = { uid: 'u1', getIdToken: () => new Promise((res) => { setTimeout(() => res('late'), 40); }) };
  await assert.rejects(commitSensitive([write], { ms: 10 }), fails('offline'));
  await new Promise((res) => { setTimeout(res, 80); });
  assert.equal(calls.length, 0);
});

test('換新憑證時斷線：伺服器沒收下，是 offline 不是結果不明', async () => {
  net(err(401, 'UNAUTHENTICATED'));
  auth.currentUser = { uid: 'u1', getIdToken: (fresh) => (fresh ? new Promise(() => {}) : Promise.resolve('T')) };
  await assert.rejects(commitSensitive([write], { ms: 20 }), fails('offline'));
});

test('剛開 App：等讀到登入狀態再判斷，不能當成沒登入', async (t) => {
  net(reply(200, {}));
  auth.currentUser = null;
  auth.authStateReady = async () => { auth.currentUser = user; };
  t.after(() => { delete auth.authStateReady; });
  await commitSensitive([write]);
  assert.equal(calls.length, 1);
});

test('逾時會中斷連線；其他狀態碼與收到一半斷線', async () => {
  net(hang);
  await assert.rejects(commitSensitive([write], { ms: 10 }));
  assert.equal(calls[0].signal.aborted, true);
  net(reply(408));
  await assert.rejects(commitSensitive([write]), fails('unknown'));
  net(err(401, 'UNAUTHENTICATED'));
  await assert.rejects(readSensitive(write.path), fails('denied'));
  net({ status: 200, ok: true, json: async () => { throw new TypeError(SECRET); } });
  await assert.rejects(readSensitive(write.path), fails('offline'));
});

test('路徑或內容不對：不送出，錯誤也不帶內容', async () => {
  net(reply(200, {}));
  for (const path of ['insurance', 'insurance/', 'insurance/../members/x', `insurance/${PID}/x`, '/insurance/p1', undefined]) {
    await assert.rejects(readSensitive(path), fails('server'), String(path));
    await assert.rejects(commitSensitive([{ path, set: {} }]), fails('server'), String(path));
  }
  await assert.rejects(commitSensitive([{ path: 'a/b', set: { [SECRET]: NaN } }]), fails('server'));
  assert.equal(calls.length, 0);
});

test('列出集合：只讀指定的欄位、不留快取；中途出錯、少了內容都不能當成沒有資料', async () => {
  const readTime = '2030-01-01T00:00:00Z';
  net(reply(200, [{ readTime, document: { name: 'x/documents/devices/F1', fields: { email: { stringValue: 'a@example.com' } } } }]));
  assert.deepEqual(await listSensitive('devices', ['email']), [{ id: 'F1', data: { email: 'a@example.com' } }]);
  assert.match(calls[0].url, /documents:runQuery$/);
  assert.equal(calls[0].cache, 'no-store');
  assert.deepEqual(calls[0].body.structuredQuery, { from: [{ collectionId: 'devices' }], select: { fields: [{ fieldPath: 'email' }] } });
  net(reply(200, [{ readTime }]));
  assert.deepEqual(await listSensitive('devices', ['email']), []);
  for (const [r, kind] of [[reply(200, []), 'server'], [reply(200, [{ readTime }, { error: { message: SECRET } }]), 'server'], [err(403, 'PERMISSION_DENIED'), 'denied'], [new TypeError(SECRET), 'offline']]) {
    net(r);
    await assert.rejects(listSensitive('devices', ['email']), fails(kind));
  }
});
