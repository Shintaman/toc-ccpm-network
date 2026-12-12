'use strict';
// ファイルを開いて同期する流れ（アプリケーション層）。ファイル置き場と共有先は偽物で確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const { createProjectService } = require('../src/application/project-service');
const { createSyncService } = require('../src/application/sync-service');
const { createFileSyncService } = require('../src/application/file-sync-service');

function doc(name) {
  return project.normalize({ project: { name, startDate: '2026-10-01' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }] });
}

/** 保存した内容（プロジェクト名）を覚える共有先 */
function fakeRepo(label) {
  const r = { kind: 'file', label, saved: [] };
  r.save = async (d) => { r.saved.push(d.project.name); return { ok: true }; };
  r.poll = async () => null;
  r.accept = async () => {};
  return r;
}

/** ファイル置き場の偽物。files: 名前 → 中身。repos: 名前 → 最後に作った共有先 */
function fakeStore(files) {
  const st = { next: null, repos: {}, remembered: [], ids: [], recentIds: {}, lastHandle: null };
  const read = (name) => {
    const repo = st.repos[name] = fakeRepo(name);
    return { repo, doc: files[name], handle: { name } };
  };
  Object.assign(st, {
    isSupported: () => true,
    pick: async () => read(st.next),
    reopen: async (h) => read(h.name),
    create: async (name) => ({ repo: st.repos[name] = fakeRepo(name), handle: { name } }),
    idOf: async (h) => 'id-' + h.name,
    // 一覧にあるファイルなら、その id のまま覚える（本物と同じ。ほかのタブが先に覚えた id を書き換えない）
    remember: async (h, info) => {
      const old = st.recentIds[h.name];
      st.recentIds[h.name] = old || info.id;
      st.remembered.push([h.name, info.project]); st.ids.push(info.id); st.lastHandle = h;
      return st.recentIds[h.name];
    },
    last: async () => st.lastHandle && { name: st.lastHandle.name, handle: st.lastHandle },
    forget: async () => { st.lastHandle = null; },
    recent: async () => st.remembered.filter(([name]) => st.recentIds[name]).map(([name, p]) => ({ id: st.recentIds[name], name, project: p, handle: { name } })),
    same: async (a, b) => a.name === b.name,
    removeRecent: async (id) => { for (const k of Object.keys(st.recentIds)) if (st.recentIds[k] === id) delete st.recentIds[k]; }
  });
  return st;
}

function make(files) {
  const service = createProjectService({ doc: doc('今の計画'), today: () => '2026-10-12' });
  const sync = createSyncService({ service, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  const store = fakeStore(files);
  return { service, sync, store, fs: createFileSyncService({ service, sync, store }) };
}

test('ファイルを開く: 内容を取り込み、元に戻すの履歴を区切り、同期できてから覚える', async () => {
  const { service, sync, store, fs } = make({ 'b.json': doc('計画B') });
  service.renameProject('今の計画（編集）');
  assert.equal(service.canUndo(), true);
  store.next = 'b.json';
  const r = await fs.open();
  assert.deepEqual([r.ok, r.replaced, r.label], [true, true, 'b.json']);
  assert.equal(service.current().project.name, '計画B');
  assert.equal(service.canUndo(), false, '元に戻すで前の計画を新しいファイルに保存しない');
  assert.equal(sync.remoteInfo().label, 'b.json');
  assert.deepEqual(store.remembered, [['b.json', '計画B']]);
  assert.deepEqual(store.repos['b.json'].saved, [], 'ファイルの内容そのものなので書き戻さない');
  sync.disconnect();
});

test('ファイルを開く: 中身が同じなら取り込まない', async () => {
  const { service, sync, store, fs } = make({ 'same.json': doc('今の計画') });
  service.renameProject('今の計画');
  store.next = 'same.json';
  assert.equal((await fs.open()).replaced, false);
  sync.disconnect();
});

test('ファイルを切り替える前に、前のファイルへの保存待ちを済ませる', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A'), 'b.json': doc('計画B') });
  store.next = 'a.json';
  await fs.open();
  service.renameProject('計画A（編集）'); // 保存待ち（1 秒まとめる）
  assert.equal(sync.hasPending(), true);
  store.next = 'b.json';
  await fs.open();
  assert.deepEqual(store.repos['a.json'].saved, ['計画A（編集）']);
  assert.deepEqual(store.repos['b.json'].saved, []);
  assert.equal(service.current().project.name, '計画B');
  sync.disconnect();
});

test('新しい版の形式のファイルは開かず、覚えもしない', async () => {
  const { service, sync, store, fs } = make({ 'new.json': Object.assign({}, doc('未来'), { schema: 99 }) });
  store.next = 'new.json';
  await assert.rejects(fs.open(), (e) => e.newer === true);
  assert.equal(service.current().project.name, '今の計画');
  assert.equal(sync.remoteInfo(), null);
  assert.deepEqual(store.remembered, []);
});

test('閲覧モードでもファイルを開いて同期できる', async () => {
  const { service, sync, store, fs } = make({ 'b.json': doc('計画B') });
  service.setReadOnly(true);
  store.next = 'b.json';
  await fs.open();
  assert.equal(service.current().project.name, '計画B');
  sync.disconnect();
});

test('前回のファイル・最近のファイルから同期し直す', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A'), 'b.json': doc('計画B') });
  store.next = 'a.json';
  await fs.open();
  store.next = 'b.json';
  await fs.open();
  await fs.disconnect();
  assert.deepEqual(await fs.pendingReconnect(), null, '同期をやめたら前回のファイルを忘れる');
  const list = await fs.recent();
  await fs.openRecent(list[0].id);
  assert.equal(service.current().project.name, '計画A');
  assert.deepEqual((await fs.recent()).filter((f) => f.current).map((f) => f.name), ['a.json', 'a.json']); // 偽物の一覧は重複を除かない
  sync.disconnect();
  assert.deepEqual(await fs.pendingReconnect(), { name: 'a.json' });
  await fs.reconnect();
  assert.equal(sync.remoteInfo().label, 'a.json');
  sync.disconnect();
});

test('新しく保存: 保存できたときだけ覚える', async () => {
  const { sync, store, fs } = make({});
  const r = await fs.saveAs('plan.json');
  assert.deepEqual([r.ok, r.label], [true, 'plan.json']);
  assert.deepEqual(store.repos['plan.json'].saved, ['今の計画']);
  assert.deepEqual(store.remembered, [['plan.json', '今の計画']]);

  store.create = async (name) => ({ repo: Object.assign(fakeRepo(name), { save: async () => { throw new Error('書けない'); } }), handle: { name } });
  assert.equal((await fs.saveAs('ro.json')).ok, false);
  assert.equal(store.remembered.length, 1);
  sync.disconnect();
});

test('ファイルを開いたとき、読み込みで直した内容を返す', async () => {
  const broken = Object.assign({}, doc('壊れた計画'), { links: [{ from: 'g', to: 'nothing' }] });
  const { sync, store, fs } = make({ 'broken.json': broken });
  store.next = 'broken.json';
  const r = await fs.open();
  assert.equal(r.fixes.length, 1);
  assert.equal(r.fixes[0].kind, 'link');
  sync.disconnect();
});

test('同期をやめる前に、ファイルへの保存待ちを済ませる', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  service.renameProject('計画A（編集）');
  await fs.disconnect();
  assert.deepEqual(store.repos['a.json'].saved, ['計画A（編集）'], '直前の変更を捨てない');
  assert.equal(sync.remoteInfo(), null);
  assert.equal(service.current().project.name, '計画A（編集）', '表示している内容はそのまま');
});

test('ファイルを閉じる: 保存待ちを済ませ、空の新しいプロジェクトにし、閉じたファイルには書かない', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  service.renameProject('計画A（編集）');
  const r = await fs.close();
  assert.equal(r.label, 'a.json');
  assert.equal(sync.remoteInfo(), null);
  assert.equal(service.current().project.name, '新しいプロジェクト');
  assert.equal(service.canUndo(), false, '元に戻すで閉じたファイルの内容に戻さない');
  service.renameProject('別の計画');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(store.repos['a.json'].saved, ['計画A（編集）']);
  assert.equal(await fs.pendingReconnect(), null, '閉じたファイルを前回のファイルとして出さない');
});

test('閲覧モードでもファイルを閉じられる', async () => {
  const { service, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  service.setReadOnly(true);
  await fs.close();
  assert.equal(service.current().project.name, '新しいプロジェクト');
});

test('閉じている途中に開いたファイルを、遅れて空にしたり切ったりしない', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A'), 'b.json': doc('計画B') });
  store.next = 'a.json';
  await fs.open();
  let release;
  store.forget = () => new Promise((r) => { release = () => { store.lastHandle = null; r(); }; });
  const closing = fs.close();
  store.next = 'b.json';
  const opening = fs.open();
  await new Promise((r) => setTimeout(r, 10));
  release();
  await closing;
  await opening;
  assert.equal(sync.remoteInfo().label, 'b.json');
  assert.equal(service.current().project.name, '計画B');
  service.renameProject('計画B（編集）');
  await sync.flush();
  assert.deepEqual(store.repos['b.json'].saved, ['計画B（編集）']);
  sync.disconnect();
});

test('閉じる前の保存の最中に変えた分も、ファイルに残してから閉じる', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  const repo = store.repos['a.json'];
  let release;
  repo.save = (d) => new Promise((r) => { release = () => { repo.saved.push(d.project.name); r({ ok: true }); }; });
  service.renameProject('1回目');
  sync.flush(); // 保存を始める
  const closing = fs.close();
  service.renameProject('2回目'); // 保存の最中に変える
  repo.save = async (d) => { repo.saved.push(d.project.name); return { ok: true }; };
  release();
  await closing;
  assert.deepEqual(repo.saved, ['1回目', '2回目']);
  assert.equal(sync.remoteInfo(), null);
});

for (const [label, result] of [['書き込みに失敗', null], ['外で書き換わっていた', { conflict: true, doc: doc('相手'), adopt() {} }]]) {
  test('閉じる前の保存が' + label + 'なら閉じない。保存せずに続けるなら閉じる', async () => {
    const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
    store.next = 'a.json';
    await fs.open();
    store.repos['a.json'].save = async () => { if (!result) throw new Error('書けない'); return result; };
    service.renameProject('計画A（編集）');
    let err;
    await assert.rejects(fs.close(), (e) => { err = e; return e.unsaved === true && e.conflict === !!result; });
    assert.equal(sync.remoteInfo().label, 'a.json', '同期したまま');
    assert.equal(service.current().project.name, '計画A（編集）', '内容も変えない');
    await assert.rejects(fs.replace(doc('別')), (e) => e.unsaved === true);
    store.next = 'b.json';
    await fs.close({ discard: err.discard });
    assert.equal(sync.remoteInfo(), null);
    assert.equal(service.current().project.name, '新しいプロジェクト');
  });
}

test('前のファイルに保存できなければ、ほかのファイルを開かない', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A'), 'b.json': doc('計画B') });
  store.next = 'a.json';
  await fs.open();
  store.repos['a.json'].save = async () => { throw new Error('書けない'); };
  service.renameProject('計画A（編集）');
  store.next = 'b.json';
  let err;
  await assert.rejects(fs.open(), (e) => { err = e; return e.unsaved === true; });
  assert.equal(sync.remoteInfo().label, 'a.json');
  await fs.open({ discard: err.discard });
  assert.equal(sync.remoteInfo().label, 'b.json');
  sync.disconnect();
});

test('差し替え: 同期中なら閉じてから差し替え、閉じたファイルに書かず、元に戻すで閉じたファイルの内容に戻さない', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  const r = await fs.replace(doc('サンプル'));
  assert.deepEqual([r.ok, r.closed], [true, 'a.json']);
  assert.equal(sync.remoteInfo(), null);
  assert.equal(service.current().project.name, 'サンプル');
  assert.equal(service.canUndo(), false);
  service.renameProject('サンプル（編集）');
  await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(store.repos['a.json'].saved, []);
});

test('差し替え: 同期していなければそのまま差し替え、元に戻せる', async () => {
  const { service, fs } = make({});
  const r = await fs.replace(doc('サンプル'));
  assert.deepEqual([r.ok, r.closed], [true, '']);
  assert.equal(service.canUndo(), true);
});

test('差し替え: 形式がだめ・閲覧モードなら、ファイルを閉じずに断る', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  await assert.rejects(fs.replace({ project: {} }));
  await assert.rejects(fs.replace(Object.assign({}, doc('未来'), { schema: 99 })), (e) => e.newer === true);
  service.setReadOnly(true);
  assert.equal((await fs.replace(doc('別'))).readOnly, true);
  assert.equal(sync.remoteInfo().label, 'a.json');
  assert.equal(service.current().project.name, '計画A');

  // 保存を待つ間に閲覧モードにしたときも
  service.setReadOnly(false);
  service.renameProject('計画A（編集）');
  const replacing = fs.replace(doc('別'));
  service.setReadOnly(true);
  assert.equal((await replacing).readOnly, true);
  assert.equal(sync.remoteInfo().label, 'a.json');
  assert.deepEqual(store.repos['a.json'].saved, ['計画A（編集）']);
  sync.disconnect();
});

test('新しく保存したファイルへの最初の保存が失敗したら、閉じる前にもう一度保存し、できなければ閉じない', async () => {
  const { sync, store, fs } = make({});
  store.create = async (name) => ({ repo: Object.assign(fakeRepo(name), { save: async () => { throw new Error('書けない'); } }), handle: { name } });
  assert.equal((await fs.saveAs('ro.json')).ok, false);
  assert.equal(sync.hasPending(), true, '書けていないので保存待ちのまま');
  await assert.rejects(fs.close(), (e) => e.unsaved === true);
  assert.equal(sync.remoteInfo().label, 'ro.json');
  sync.disconnect();
});

test('保存せずに続けるは、選んだときの接続にだけ効く（ほかのファイルに切り替えたあとは保存を省かない）', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  store.repos['a.json'].save = async () => { throw new Error('書けない'); };
  service.renameProject('計画A（編集）');
  let err;
  await assert.rejects(fs.close(), (e) => { err = e; return e.unsaved; });
  await fs.saveAs('c.json'); // 逃げ道として新しいファイルに保存する
  service.renameProject('計画C（編集）');
  await fs.close({ discard: err.discard }); // 古いバナーのボタン
  assert.deepEqual(store.repos['c.json'].saved, ['計画A（編集）', '計画C（編集）'], 'c.json への保存は省かない');
  assert.equal(sync.remoteInfo(), null);
});

test('保存を待つ間に入力を始めても、差し替えたあと元に戻すで閉じたファイルの内容に戻らない', async () => {
  const { service, sync, store, fs } = make({ 'a.json': doc('計画A') });
  store.next = 'a.json';
  await fs.open();
  service.renameProject('計画A（編集）');
  const closing = fs.close();
  service.beginEdit(); // 保存を待つ間に入力欄に入る
  await closing;
  service.endEdit();
  assert.equal(service.isEditing(), false);
  assert.equal(service.canUndo(), false);
  assert.equal(service.current().project.name, '新しいプロジェクト');
  assert.equal(sync.remoteInfo(), null);
});

// ---- 内容がどのファイルのものか（2 つのタブで別々のファイルと同期しても混ざらない） ----
const { createFileScope } = require('../src/application/file-scope');
const { createBrowserCache, createScopedCache } = require('../src/infrastructure/browser-cache');
const { createBackupService } = require('../src/application/backup-service');

function memory() {
  const m = {};
  return { m, getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } };
}

/** main.js と同じ組み立て: このブラウザへの保存と控えをファイルごとに分ける（main.js そのものは main.test.js で動かす） */
function makeTab(files, storage, tab, opts) {
  const scope = createFileScope({ store: createBrowserCache(tab, 'tab') , id: opts && opts.id });
  const cache = createScopedCache(storage, scope, 'cache');
  const service = createProjectService({ doc: doc('今の計画'), today: () => '2026-10-12' });
  const sync = createSyncService({ service, cache, debounceMs: 1000, pollMs: 0 });
  const backups = createBackupService({ service, scope, store: createBrowserCache(storage, 'backups') });
  const store = (opts && opts.store) || fakeStore(files);
  const fs = createFileSyncService({ service, sync, store, scope });
  return { service, sync, store, fs, scope, cache, backups };
}
const saved = (storage, key) => storage.m[key] && JSON.parse(storage.m[key]).project.name;

test('ファイルごと: 開くと、ブラウザへの保存はそのファイルの分に入り、前の内容は前の分に残る', async () => {
  const storage = memory();
  const { service, sync, store, fs, scope } = makeTab({ 'a.json': doc('計画A'), 'b.json': doc('計画B') }, storage, memory());
  service.renameProject('ブラウザだけの計画');
  store.next = 'a.json';
  await fs.open();
  assert.equal(scope.id(), 'id-a.json');
  assert.deepEqual(store.ids, ['id-a.json'], '覚える id と同じ');
  store.next = 'b.json';
  await fs.open();
  assert.equal(saved(storage, 'cache'), 'ブラウザだけの計画', 'ファイルと同期していないときの保存は残る');
  assert.equal(saved(storage, 'cache:file:id-a.json'), '計画A');
  assert.equal(saved(storage, 'cache:file:id-b.json'), '計画B');
  await fs.close();
  assert.equal(scope.id(), null);
  assert.equal(saved(storage, 'cache'), '新しいプロジェクト');
  assert.equal(saved(storage, 'cache:file:id-b.json'), '計画B', '閉じたファイルの分は書き換えない');
  sync.disconnect();
});

test('ファイルごと: 新しく保存すると、今の内容をそのファイルの分にも入れる。同期をやめると以後はファイルの外', async () => {
  const storage = memory();
  const { service, fs, scope } = makeTab({}, storage, memory());
  await fs.saveAs('plan.json');
  assert.equal(scope.id(), 'id-plan.json');
  assert.equal(saved(storage, 'cache:file:id-plan.json'), '今の計画');
  await fs.disconnect();
  assert.equal(scope.id(), null);
  service.renameProject('同期をやめたあと');
  assert.equal(saved(storage, 'cache'), '同期をやめたあと');
  assert.equal(saved(storage, 'cache:file:id-plan.json'), '今の計画');
});

test('ファイルごと: 読み直したタブは、このブラウザで前回のファイルではなく、そのタブのファイルとつなぎ直す', async () => {
  const storage = memory(), tab1 = memory(), tab2 = memory();
  const files = { 'a.json': doc('計画A'), 'b.json': doc('計画B') };
  const one = makeTab(files, storage, tab1);
  one.store.next = 'a.json';
  await one.fs.open();
  const two = makeTab(files, storage, tab2, { store: one.store }); // 同じブラウザ（最近のファイルと前回のファイルは共有）
  one.store.next = 'b.json';
  await two.fs.open();
  one.sync.disconnect(); two.sync.disconnect();
  // 新しいタブ（タブごとの置き場が空）は、これまでどおり前回のファイル
  const fresh = makeTab(files, storage, memory(), { store: one.store });
  assert.deepEqual(await fresh.fs.pendingReconnect(), { name: 'b.json' });

  // タブ 1 を読み直す: タブごとの置き場から A を思い出し、A の保存を読む
  const again = makeTab(files, storage, tab1, { store: one.store });
  assert.equal(again.scope.id(), 'id-a.json');
  assert.equal(again.cache.load().project.name, '計画A');
  assert.deepEqual(await again.fs.pendingReconnect(), { name: 'a.json' });
  await again.fs.reconnect();
  assert.equal(again.sync.remoteInfo().label, 'a.json');
  again.sync.disconnect();

  // 新しいタブで開く（?file=）ときは、そのファイル
  const opened = makeTab(files, storage, memory(), { store: one.store, id: 'id-a.json' });
  assert.deepEqual(await opened.fs.pendingReconnect(), { name: 'a.json' });
});

test('ファイルごと: ほかのタブで一覧から外しても、そのファイルの保存は消さない。読み直したタブには別の計画を勧めない', async () => {
  const storage = memory(), tab1 = memory();
  const files = { 'a.json': doc('計画A'), 'b.json': doc('計画B') };
  const one = makeTab(files, storage, tab1);
  one.store.next = 'a.json';
  await one.fs.open();
  const two = makeTab(files, storage, memory(), { store: one.store });
  one.store.next = 'b.json';
  await two.fs.open();
  await two.fs.removeRecent('id-a.json'); // タブ 2 で、タブ 1 が同期中の A を一覧から外す
  assert.equal(saved(storage, 'cache:file:id-a.json'), '計画A');
  one.sync.disconnect(); two.sync.disconnect();

  const again = makeTab(files, storage, tab1, { store: one.store }); // タブ 1 を読み直す
  assert.equal(again.cache.load().project.name, '計画A');
  const p = await again.fs.pendingReconnect();
  assert.equal(p.missing, true, '前回のファイル（B）を勧めない');
  assert.match(p.message, /開き直して/);
  await assert.rejects(again.fs.reconnect(), /開き直して/);
});

test('ファイルごと: 一覧から外れたファイルの保存は片付けられる（一覧を読めず空なら何もしない）', () => {
  const storage = memory();
  const scope = createFileScope();
  const cache = createScopedCache(storage, scope, 'cache');
  for (const id of ['a', 'b', 'c']) { scope.set(id); cache.save(doc(id)); }
  scope.set(null); cache.save(doc('ファイルなし'));
  storage.length = Object.keys(storage.m).length; // localStorage と同じく length と key(i) で数える
  storage.key = (i) => Object.keys(storage.m)[i];
  cache.prune([]);
  assert.deepEqual(Object.keys(storage.m).sort(), ['cache', 'cache:file:a', 'cache:file:b', 'cache:file:c']);
  cache.prune(['a', 'c']);
  assert.deepEqual(Object.keys(storage.m).sort(), ['cache', 'cache:file:a', 'cache:file:c']);
});

test('ファイルごと: 中身が同じファイルを開いても、内容はそのファイルのものになる', async () => {
  const storage = memory();
  const { service, fs, sync, scope, store } = makeTab({ 'same.json': doc('今の計画') }, storage, memory());
  store.next = 'same.json';
  const r = await fs.open();
  assert.equal(r.replaced, false);
  assert.equal(scope.id(), 'id-same.json');
  service.renameProject('開いたあと');
  assert.equal(saved(storage, 'cache:file:id-same.json'), '開いたあと');
  assert.notEqual(saved(storage, 'cache'), '開いたあと', 'ファイルと同期していないときの保存には入れない');
  sync.disconnect();
});

test('ファイルごと: 2 つのタブが同じファイルを同時に初めて開いたら、先に覚えた id にそろえる', async () => {
  const storage = memory();
  const files = { 'a.json': doc('計画A') };
  const one = makeTab(files, storage, memory());
  const two = makeTab(files, storage, memory(), { store: one.store });
  one.store.idOf = async (h) => 'id-' + h.name + '-' + (one.store.ids.length ? 'late' : 'first'); // それぞれ別の id が振られる
  one.store.next = 'a.json';
  await one.fs.open();
  await two.fs.open();
  assert.equal(one.scope.id(), 'id-a.json-first');
  assert.equal(two.scope.id(), 'id-a.json-first', '後のタブは先に覚えた id に合わせる');
  assert.equal(saved(storage, 'cache:file:id-a.json-first'), '計画A');
  assert.deepEqual((await two.fs.recent()).map((f) => f.id), ['id-a.json-first', 'id-a.json-first']);
  one.sync.disconnect(); two.sync.disconnect();
});

test('ファイルごと: 新しく保存した直後に別のファイルを開くと、差し替える前の内容は保存したファイルの控えになる', async () => {
  const storage = memory();
  const { fs, sync, store, backups } = makeTab({ 'z.json': doc('計画Z'), 'x.json': doc('今の計画') }, storage, memory());
  await fs.saveAs('x.json');
  store.next = 'z.json';
  await fs.open();
  const [b] = backups.list();
  assert.deepEqual([b.name, b.reason, b.other], ['今の計画', 'replace', true]);
  // X を開き直せば戻せる
  await fs.openRecent('id-x.json');
  assert.equal(backups.list().filter((e) => e.name === '今の計画' && e.reason === 'replace')[0].other, false);
  sync.disconnect();
});

test('タブの置き場: 新しいタブで開く id を優先して残し、変わったら知らせる', () => {
  const tab = memory();
  const store = createBrowserCache(tab, 'tab');
  store.save('old');
  const seen = [];
  const scope = createFileScope({ store, id: 'new' });
  assert.equal(scope.id(), 'new');
  assert.equal(store.load(), 'new');
  scope.subscribe((id) => seen.push(id));
  scope.set('new');
  scope.set(null);
  assert.deepEqual(seen, [null], '同じなら知らせない');
  assert.equal(createFileScope({ store }).id(), null);
});
