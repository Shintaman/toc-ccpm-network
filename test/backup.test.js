'use strict';
// 以前の版の控え: いつ取り、どう戻すか
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const { createProjectService } = require('../src/application/project-service');
const { createBackupService } = require('../src/application/backup-service');
const { createBrowserCache } = require('../src/infrastructure/browser-cache');
const sample = require('../src/infrastructure/sample-project');

const TODAY = '2026-10-12';
function memory() {
  const m = {};
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); } };
}
function make(o) {
  o = o || {};
  const service = createProjectService({ doc: project.normalize(sample(TODAY)), today: () => TODAY });
  let t = Date.parse('2026-10-12T09:00:00Z');
  const clock = { now: () => new Date(t), advance: (min) => { t += min * 60000; } };
  const store = o.store || createBrowserCache(memory(), 'backups');
  const backups = createBackupService({ service, store, now: clock.now, max: o.max });
  return { service, backups, clock, store };
}

test('開いた時点の控えを取り、同じ中身なら重ねて取らない', () => {
  const { backups } = make();
  assert.ok(backups.start());
  assert.equal(backups.start(), null);
  const list = backups.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].reason, 'open');
  assert.equal(list[0].tasks, 14);
});

test('置き換える前の内容を控えに残し、その版に戻せる（戻す前の内容も残る）', () => {
  const { service, backups } = make();
  service.renameProject('大事な計画');
  const n = service.current().tasks.length;
  service.replace(project.create('新しいプロジェクト'));
  const [replaced] = backups.list();
  assert.equal(replaced.reason, 'replace');
  assert.equal(replaced.name, '大事な計画');

  assert.equal(backups.restore(replaced.id).ok, true);
  assert.equal(service.current().project.name, '大事な計画');
  assert.equal(service.current().tasks.length, n);
  const [before] = backups.list();
  assert.equal(before.reason, 'restore');
  assert.equal(before.name, '新しいプロジェクト');
  // 元に戻すでも戻す前に戻れる
  assert.equal(service.undo(), true);
  assert.equal(service.current().project.name, '新しいプロジェクト');
});

test('ほかの人の変更を取り込む前の内容を残す', () => {
  const { service, backups } = make();
  const theirs = service.snapshot();
  theirs.project.name = '相手の版';
  service.receive(theirs);
  const [b] = backups.list();
  assert.equal(b.reason, 'remote');
  assert.notEqual(b.name, '相手の版');
});

test('編集中は一定の間隔ごとに控えを取る', () => {
  const { service, backups, clock } = make();
  service.renameProject('A');
  assert.equal(backups.list().length, 0);
  clock.advance(31);
  service.renameProject('B');
  assert.deepEqual(backups.list().map((b) => [b.reason, b.name]), [['auto', 'B']]);
  clock.advance(5);
  service.renameProject('C');
  assert.equal(backups.list().length, 1);
});

test('上限を超えた分と、容量に入りきらない分は古いものから消す', () => {
  const { service, backups } = make({ max: 3 });
  for (let i = 0; i < 5; i++) { service.renameProject('版' + i); service.replace(project.create('置換' + i)); }
  assert.deepEqual(backups.list().map((b) => b.name), ['版4', '版3', '版2']);

  // 2 件までしか入らない置き場
  const inner = createBrowserCache(memory(), 'b');
  const tight = { load: inner.load, save: (list) => (list.length > 2 ? false : inner.save(list)) };
  const s = make({ store: tight, max: 10 });
  for (let i = 0; i < 4; i++) { s.service.renameProject('版' + i); s.service.replace(project.create('置換' + i)); }
  assert.deepEqual(s.backups.list().map((b) => b.name), ['版3', '版2']);
});

test('見つからない控えには戻さない', () => {
  const { backups } = make();
  assert.equal(backups.restore('nope').ok, false);
});

for (const reason of ['fileOpen', 'fileClose']) {
  test('同期するファイルを開く・閉じるとき（reason: ' + reason + '）は置き換える前の控えを残し、元に戻すで前の内容に戻さない', () => {
    const { service, backups } = make();
    service.renameProject('前の計画');
    service.receive(project.create('次の計画'), { reason });
    assert.equal(service.current().project.name, '次の計画');
    assert.equal(service.canUndo(), false);
    const [b] = backups.list();
    assert.equal(b.reason, 'replace');
    assert.equal(b.name, '前の計画');
  });
}

// ---- ファイルごとに分ける（2 つのタブで別々のファイルと同期しても混ざらない） ----
const { createFileScope } = require('../src/application/file-scope');

function makeScoped(store) {
  const scope = createFileScope();
  const service = createProjectService({ doc: project.normalize(sample(TODAY)), today: () => TODAY });
  const backups = createBackupService({ service, store, scope });
  return { service, backups, scope };
}

test('ファイルごと: ほかのファイルの控えは一覧で分かり、今の内容には戻せない（書き出し用には読める）', () => {
  const store = createBrowserCache(memory(), 'backups');
  const a = makeScoped(store), b = makeScoped(store);
  a.scope.set('A'); b.scope.set('B');
  a.service.renameProject('計画A');
  a.backups.start();
  b.service.renameProject('計画B');
  b.backups.start();
  // タブ A から見ると、B の控えは「ほか」。同じ置き場を見ている
  const list = a.backups.list();
  assert.deepEqual(list.map((e) => [e.name, e.other]), [['計画B', true], ['計画A', false]]);
  const r = a.backups.restore(list[0].id);
  assert.equal(r.ok, false);
  assert.equal(a.service.current().project.name, '計画A');
  assert.equal(a.backups.get(list[0].id).project.name, '計画B');
  assert.equal(a.backups.restore(list[1].id).ok, true);
});

test('ファイルごと: 同じ中身は重ねて取らないのも、ファイルの中で比べる', () => {
  const store = createBrowserCache(memory(), 'backups');
  const a = makeScoped(store), b = makeScoped(store);
  a.scope.set('A'); b.scope.set('B');
  assert.ok(a.backups.start());
  assert.ok(b.backups.start()); // 中身は同じでもファイルが違う
  assert.equal(a.backups.start(), null);
});

test('ファイルごと: 差し替える前の内容は、差し替える前のファイルの控えにする', () => {
  const { service, backups, scope } = makeScoped(createBrowserCache(memory(), 'backups'));
  scope.set('A');
  service.renameProject('計画A');
  // ファイルを開くときは、内容がどのファイルのものかを変えてから差し替える
  scope.set('B');
  service.receive(project.create('計画B'), { reason: 'fileOpen' });
  assert.deepEqual(backups.list().map((e) => [e.name, e.reason, e.other]), [['計画A', 'replace', true]]);
  // 続けて差し替えると、その前の内容（B）は B の控え
  scope.set(null);
  service.receive(project.create(), { reason: 'fileClose' });
  assert.deepEqual(backups.list().map((e) => [e.name, e.other]), [['計画B', true], ['計画A', true]]);
});

test('ファイルごと: 数の上限はファイルごと。全体の上限で古いものから消す', () => {
  const store = createBrowserCache(memory(), 'backups');
  const scope = createFileScope();
  const service = createProjectService({ doc: project.normalize(sample(TODAY)), today: () => TODAY });
  const backups = createBackupService({ service, store, scope, max: 2, total: 3 });
  const take = (file, name) => { scope.set(file); service.renameProject(name); backups.start(); };
  take('A', 'a1'); take('B', 'b1'); take('A', 'a2'); take('A', 'a3');
  assert.deepEqual(store.load().map((e) => e.name), ['a3', 'a2', 'b1']); // A は 2 件まで、B は残る
  take('C', 'c1');
  assert.deepEqual(store.load().map((e) => e.name), ['c1', 'a3', 'a2']); // 全体は 3 件まで
});

test('ファイルの中身が入るまで空で待っている内容は、開いた時点にも置き換える前にも控えにしない', () => {
  const { service, backups, scope } = makeScoped(createBrowserCache(memory(), 'backups'));
  scope.set('A');
  backups.ignoreCurrent();
  assert.equal(backups.start(), null);
  service.receive(project.create('計画A'), { reason: 'fileOpen' });
  assert.deepEqual(backups.list(), []);
  service.receive(project.create('計画B'), { reason: 'fileOpen' });
  assert.deepEqual(backups.list().map((e) => e.name), ['計画A'], '中身が入ったあとは控えにする');
});
