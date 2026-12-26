import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameValue, changedFields, planSave, applyChanges, baseOf, fieldLabels, restoreDraft } from '../js/lib/caseDiff.js';

const paths = (list) => list.map((c) => c.path.join('.'));
const base = { id: 'c', meta: { name: '示範山', status: '搜索中', updated: '2026-10-01' }, subject: { age: 40 }, log: [{ date: '10/11', entries: ['a'] }], found: null, updatedAt: '1' };
const edit = (fn, from = base) => {
  const x = structuredClone(from);
  fn(x);
  return x;
};

test('sameValue：欄位順序、空白與沒有這一欄都算一樣', () => {
  assert.ok(sameValue({ a: 1, b: '' }, { b: null, a: 1 }));
  assert.ok(sameValue({ a: undefined }, {}));
  assert.ok(!sameValue([1, 2], [2, 1]));
  assert.ok(!sameValue(0, ''));
  assert.ok(!sameValue(false, null));
});

test('只列有改的欄位，陣列整欄算', () => {
  const next = edit((x) => {
    x.subject.age = 41;
    x.log.push({ date: '10/12' });
    x.updatedAt = '2';
    x._sync = {};
  });
  assert.deepEqual(paths(changedFields(base, next)), ['subject.age', 'log']);
});

test('清空送出空白，刪掉的欄位 value 是 undefined', () => {
  assert.deepEqual(changedFields({ a: 'x', b: 1, c: { d: 1, e: 2 } }, { a: '', c: { d: 1 } }), [
    { path: ['a'], value: '' },
    { path: ['b'], value: undefined },
    { path: ['c', 'e'], value: undefined },
  ]);
});

test('座標：只改到緯度也會連經度一起送', () => {
  assert.deepEqual(paths(changedFields({ ipp: { lat: 1, lng: 2, note: 'x' } }, { ipp: { lat: 3, lng: 2, note: 'x' } })), ['ipp.lat', 'ipp.lng']);
});

test('座標：緯度、經度只要一個衝突，另一個也算，不會變成一半自己、一半隊友', () => {
  const was = { ipp: { lat: 1, lng: 2 } };
  const p = planSave({ base: was, next: { ipp: { lat: 5, lng: 6 } }, current: { ipp: { lat: 1, lng: 9 } } });
  assert.deepEqual(paths(p.conflicts), ['ipp.lat', 'ipp.lng']);
});

test('兩人改不同欄位：沒有衝突，合併後兩邊都在', () => {
  const next = edit((x) => (x.subject.age = 41));
  const current = edit((x) => (x.meta.name = '隊友改名'));
  const p = planSave({ base, next, current });
  assert.deepEqual([paths(p.changes), p.conflicts], [['subject.age'], []]);
  const merged = applyChanges(current, p.changes);
  assert.equal(merged.meta.name, '隊友改名');
  assert.equal(merged.subject.age, 41);
  assert.equal(current.subject.age, 40, '不改到傳入的物件');
});

test('同一欄位都改：列為衝突；改成一樣的不算', () => {
  const next = edit((x) => x.log.push({ date: '我' }));
  assert.deepEqual(paths(planSave({ base, next, current: edit((x) => x.log.push({ date: '隊友' })) }).conflicts), ['log']);
  const none = planSave({ base, next, current: next });
  assert.deepEqual([none.changes, none.conflicts], [[], []]);
});

test('上一層被隊友清掉時整層一起送，並列為衝突', () => {
  const was = edit((x) => (x.found = { lat: 1, lng: 2, condition: '清醒' }));
  const p = planSave({ base: was, next: edit((x) => (x.found.condition = '失溫'), was), current: base });
  assert.deepEqual(p.changes, [{ path: ['found'], value: { lat: 1, lng: 2, condition: '失溫' } }]);
  assert.equal(p.conflicts.length, 1);
});

test('只有自動填的日期不同：不用送', () => {
  assert.deepEqual(planSave({ base, next: edit((x) => (x.meta.updated = '2026-10-02')), current: base }).changes, []);
  const p = planSave({ base, next: edit((x) => ((x.meta.updated = '2026-10-03'), (x.report = 'r'))), current: edit((x) => (x.meta.updated = '2026-10-02')) });
  assert.deepEqual([paths(p.changes), p.conflicts], [['meta.updated', 'report'], []]);
});

test('norm：開頁時的格式整理不算修改，也不算衝突', () => {
  const norm = (c) => ({ ...c, debrief: typeof c.debrief === 'string' ? { lessons: [c.debrief] } : c.debrief });
  const was = { ...base, debrief: '舊文字' };
  const form = norm(was);
  assert.deepEqual(planSave({ base: was, next: { ...form, report: 'r' }, current: was, norm }).changes, [{ path: ['report'], value: 'r' }]);
  const p = planSave({ base: was, next: { ...form, debrief: { lessons: ['舊文字', '新'] } }, current: was, norm });
  assert.deepEqual([paths(p.changes), p.conflicts], [['debrief'], []]);
});

test('不知道開頁時的版本：和目前不同的都要確認，目前有、表單沒有的不刪', () => {
  const p = planSave({ base: null, next: { subject: { age: 41 }, report: '新填' }, current: { subject: { age: 40, name: '隊友填的' } } });
  assert.deepEqual([paths(p.changes), paths(p.conflicts)], [['subject.age', 'report'], ['subject.age']]);
});

test('baseOf：只存手機的修改要和改之前的版本比', () => {
  assert.equal(baseOf(base), base);
  assert.equal(baseOf({ ...base, _localEdit: true, _base: base }), base);
  assert.equal(baseOf({ ...base, _localEdit: true }), null);
});

test('fieldLabels：給使用者看的名稱', () => {
  assert.deepEqual(fieldLabels([{ path: ['log'] }, { path: ['subject', 'age'] }, { path: ['subject', 'name'] }, { path: ['ipp', 'rings'] }, { path: ['其他'] }]), ['每日搜救紀錄', '失聯者', 'IPP 距離圈', '其他']);
});

test('還原草稿：案件還在雲端時照舊；改成只在這支手機後，只套上草稿改過的欄位', () => {
  const opened = { ...base, _sync: { source: 'cloud' } };
  const draft = edit((x) => (x.subject.age = 50));
  assert.deepEqual(restoreDraft({ draft, base: opened, current: opened }), { draft, base: opened, conflicts: [] });
  // 舊版存的草稿沒有記開頁時的版本
  assert.deepEqual(restoreDraft({ draft, base: undefined, current: base }), { draft, base: null, conflicts: [] });
  // 新增案件的草稿：沒有目前的案件
  assert.deepEqual(restoreDraft({ draft, base: null, current: null }), { draft, base: null, conflicts: [] });

  const phone = edit((x) => (x.report = '手機上寫的'));
  const r = restoreDraft({ draft, base: opened, current: phone });
  assert.equal(r.base, phone);
  assert.deepEqual([r.draft.subject.age, r.draft.report, r.conflicts], [50, '手機上寫的', []]);
});

test('還原草稿：兩邊改到同一欄要列為衝突，可以選留手機上的，其他欄位照樣還原', () => {
  const opened = { ...base, _sync: { source: 'cloud' } };
  const draft = edit((x) => {
    x.subject.age = 50;
    x.log.push({ date: '10/12', entries: ['草稿寫的'] });
  });
  const phone = edit((x) => x.log.push({ date: '10/11', entries: ['手機上寫的'] }));
  const mine = restoreDraft({ draft, base: opened, current: phone });
  assert.deepEqual(fieldLabels(mine.conflicts), ['每日搜救紀錄']);
  assert.deepEqual([mine.draft.log, mine.draft.subject.age], [draft.log, 50]);
  const theirs = restoreDraft({ draft, base: opened, current: phone, keepPhone: true });
  assert.deepEqual([theirs.draft.log, theirs.draft.subject.age], [phone.log, 50]);
});

test('還原草稿：只在這支手機的案件，草稿之後又存過新內容，不會被舊草稿蓋掉', () => {
  const draft = edit((x) => (x.subject.age = 50));
  const saved = edit((x) => (x.report = '後來存的'));
  const r = restoreDraft({ draft, base, current: saved });
  assert.deepEqual([r.draft.subject.age, r.draft.report, r.conflicts], [50, '後來存的', []]);
  assert.equal(restoreDraft({ draft, base, current: structuredClone(base) }).draft, draft); // 沒有再存過就原樣還原
});
