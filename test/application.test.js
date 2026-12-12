'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const { createProjectService } = require('../src/application/project-service');
const { createSyncService } = require('../src/application/sync-service');
const sample = require('../src/infrastructure/sample-project');

const TODAY = '2026-10-12';
function make() {
  const doc = project.normalize(sample(TODAY));
  doc.project.leveling = true; // サンプルは山崩しオフで始まるが、テストは山崩しした日程で確かめる
  return createProjectService({ doc, today: () => TODAY });
}

test('前提を追加すると新しいタスクがつながり、元に戻せる', () => {
  const s = make();
  const n = s.current().tasks.length;
  const r = s.addPredecessor('g1');
  assert.equal(r.ok, true);
  assert.equal(s.current().tasks.length, n + 1);
  assert.ok(s.current().links.some((l) => l.from === r.task.id && l.to === 'g1'));
  assert.equal(s.undo(), true);
  assert.equal(s.current().tasks.length, n);
  assert.equal(s.redo(), true);
  assert.equal(s.current().tasks.length, n + 1);
});

test('結果を追加すると新しいタスクが後続としてつながり、元に戻せる', () => {
  const s = make();
  const n = s.current().tasks.length;
  const r = s.addSuccessor('t1', { title: '後工程' });
  assert.equal(r.ok, true);
  assert.equal(project.findTask(s.current(), r.task.id).title, '後工程');
  assert.ok(s.current().links.some((l) => l.from === 't1' && l.to === r.task.id));
  assert.equal(s.undo(), true);
  assert.equal(s.current().tasks.length, n);
  assert.equal(s.redo(), true);
  assert.equal(s.current().tasks.length, n + 1);
});

test('ゴールの先には結果を足せず、履歴も変更の知らせも残さない', () => {
  const s = make();
  const before = JSON.stringify(s.current()), changes = [];
  s.subscribe((c) => changes.push(c.reason));
  assert.equal(s.addSuccessor('g1').ok, false);
  assert.equal(s.addSuccessor('nope').ok, false);
  assert.equal(s.addPredecessor('nope').ok, false);
  assert.equal(JSON.stringify(s.current()), before);
  assert.equal(s.canUndo(), false);
  assert.deepEqual(changes, []);
});

test('入力中の変更は 1 回分の履歴にまとまる', () => {
  const s = make();
  s.beginEdit();
  s.updateTask('t1', { title: '本' });
  s.updateTask('t1', { title: '本番' });
  s.updateTask('t1', { title: '本番切替' });
  s.endEdit();
  s.undo();
  assert.equal(project.findTask(s.current(), 't1').title, '本番切替と稼働確認');
});

test('規則違反は理由を返し、文書も履歴も変えない', () => {
  const s = make();
  const r = s.link('g1', 't1');
  assert.equal(r.ok, false);
  assert.match(r.reason, /ゴール/);
  assert.equal(s.addMember('佐藤').ok, false);
  assert.equal(s.canUndo(), false);
});

test('新しい担当者を登録してそのまま割り当てる', () => {
  const s = make();
  const r = s.assignNewMember('t9', '山本');
  assert.equal(r.ok, true);
  const t9 = project.findTask(s.current(), 't9');
  assert.equal(s.current().members.find((m) => m.id === t9.ownerId).name, '山本');
  // 既にいる名前なら登録せずに割り当てる
  s.assignNewMember('t1', '田中');
  assert.equal(project.findTask(s.current(), 't1').ownerId, 'm2');
  assert.equal(s.current().members.length, 4);
});

test('担当者を消すと担当が外れ、解析にも反映される', () => {
  const s = make();
  assert.ok(s.analysis().resourceLinks.length > 0);
  const r = s.removeMember('m2');
  assert.equal(r.unassigned, 6);
  assert.ok(s.analysis().resourceLinks.every((l) => l.ownerId !== 'm2'));
});

test('同期: 共有先へまとめて保存し、ほかの人の変更を取り込み、衝突を解決できる', async () => {
  const s = make();
  const cached = [];
  const saves = [];
  let remoteDoc = null;
  const repo = {
    kind: 'server', label: 'テスト',
    save: async (doc, o) => {
      saves.push(o.force);
      if (saves.length === 2) return { conflict: true, doc: Object.assign({}, doc, { project: Object.assign({}, doc.project, { name: '相手' }) }), adopt() {} };
      return { ok: true, revision: saves.length };
    },
    poll: async () => { const d = remoteDoc; remoteDoc = null; return d; }
  };
  const sync = createSyncService({ service: s, cache: { save: (d) => cached.push(d.project.name) }, debounceMs: 0, pollMs: 0 });
  const conflicts = [];
  sync.onConflict((c) => conflicts.push(c));
  await sync.connect(repo, { push: true });
  assert.deepEqual(saves, [true]);
  assert.equal(s.current().project.revision, 1);

  s.renameProject('自分');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(conflicts.length, 1);
  await sync.resolveConflict('theirs');
  assert.equal(s.current().project.name, '相手');
  s.undo(); // 取り込む前の自分の内容に戻せる
  assert.equal(s.current().project.name, '自分');

  await new Promise((r) => setTimeout(r, 5));
  remoteDoc = Object.assign(s.snapshot(), { project: Object.assign(s.snapshot().project, { name: '別の人の更新' }) });
  sync.checkNow();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.current().project.name, '別の人の更新');
  sync.disconnect();
});

test('不要なつながりの整理は 1 回で元に戻せる', () => {
  const s = make();
  s.link('t6', 't2');
  const n = s.current().links.length;
  const r = s.removeRedundantLinks();
  assert.equal(r.removed.length, 1);
  assert.equal(s.current().links.length, n - 1);
  s.undo();
  assert.equal(s.current().links.length, n);
});

test('山崩しの切り替えは元に戻せ、オフにすると重なりが出る', () => {
  const s = make();
  assert.deepEqual(s.analysis().overloads, []);
  s.setLeveling(false);
  assert.equal(s.current().project.leveling, false);
  assert.ok(s.analysis().overloads.length > 0);
  s.undo();
  assert.equal(s.current().project.leveling, true);
  assert.deepEqual(s.analysis().overloads, []);
});

test('状態の変更で着手日・完了日が記録される', () => {
  const s = make();
  s.updateTask('t1', { status: 'doing' });
  assert.equal(project.findTask(s.current(), 't1').startedOn, TODAY);
  s.updateTask('t1', { status: 'done' });
  const t = project.findTask(s.current(), 't1');
  assert.deepEqual([t.startedOn, t.finishedOn], [TODAY, TODAY]);
});

test('項目の変更では種類を変えられない（setKind を通す）', () => {
  const s = make();
  const r = s.updateTask('ms1', { kind: 'goal' });
  assert.equal(r.ok, false);
  assert.equal(project.findTask(s.current(), 'ms1').kind, 'milestone');
  assert.equal(s.canUndo(), false);
  assert.equal(s.setKind('t3', 'milestone').ok, true);
  assert.equal(project.findTask(s.current(), 't3').kind, 'milestone');
});

test('解析は日付が変われば計算し直す', () => {
  let day = '2026-10-13'; // 火曜（10/12 はスポーツの日で稼働日に数えない）
  const s = createProjectService({ doc: project.normalize(sample(TODAY)), today: () => day });
  const a = s.analysis();
  assert.equal(s.analysis(), a);
  day = '2026-10-14';
  const b = s.analysis();
  assert.notEqual(b, a);
  assert.equal(b.now, a.now + 1);
});

/** 保存に時間のかかる共有先。release で 1 件ずつ終わらせる */
function slowRepo() {
  const r = { kind: 'server', label: 'テスト', saved: [], waiting: [], running: 0, maxRunning: 0 };
  r.save = (doc) => new Promise((done) => {
    r.running++; r.maxRunning = Math.max(r.maxRunning, r.running);
    r.waiting.push(() => { r.running--; r.saved.push(doc.project.name); done({ ok: true }); });
  });
  r.poll = async () => null;
  r.release = async () => { r.waiting.shift()(); await new Promise((x) => setTimeout(x, 5)); };
  return r;
}

test('同期: 保存中に変えた分は、終わってからもう一度保存する。それまで「保存しました」にしない', async () => {
  const s = make();
  const repo = slowRepo(), states = [];
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 0, pollMs: 0 });
  await sync.connect(repo);
  sync.onStatus((x) => states.push(x.state));
  s.renameProject('B');
  await new Promise((x) => setTimeout(x, 5)); // B の保存が始まる
  s.renameProject('C');
  await new Promise((x) => setTimeout(x, 5)); // C は B が終わるのを待つ
  assert.equal(repo.running, 1); // 重ねて保存しない
  await repo.release(); // B が終わった
  assert.equal(sync.hasPending(), true);
  assert.ok(!states.includes('saved'));
  await repo.release(); // C が終わった
  assert.deepEqual(repo.saved, ['B', 'C']);
  assert.equal(repo.maxRunning, 1);
  assert.equal(sync.hasPending(), false);
  assert.equal(states[states.length - 1], 'saved');
  sync.disconnect();
});

test('同期: 保存中に flush を呼んでも、終わってから最新の内容で保存し直すまで待つ', async () => {
  const s = make();
  const repo = slowRepo();
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  await sync.connect(repo);
  s.renameProject('B');
  const first = sync.flush();
  s.renameProject('C');
  let done = false;
  const second = sync.flush().then(() => { done = true; });
  await repo.release();
  assert.equal(done, false); // C を保存し終えるまで待つ
  await repo.release();
  await Promise.all([first, second]);
  assert.deepEqual(repo.saved, ['B', 'C']);
  sync.disconnect();
});

test('同期: 共有先がなく、このブラウザに保存できなければ「保存しました」と出さない', () => {
  const s = make();
  const states = [];
  const sync = createSyncService({ service: s, cache: { save: () => false }, debounceMs: 0, pollMs: 0 });
  sync.onStatus((x) => states.push(x));
  s.renameProject('B');
  assert.equal(states[states.length - 1].state, 'error');
  assert.match(states[states.length - 1].message, /このブラウザに保存できませんでした/);
});

test('同期: 保存の予約は予約したときの共有先にだけ効く。つなぎ直したら取り消し、保存できたと返さない', async () => {
  const s = make();
  const a = slowRepo(), b = slowRepo(), c = slowRepo();
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  await sync.connect(a);
  s.renameProject('A への変更');
  const toA = sync.flush(); // A への保存が終わらないうちに
  const toB = sync.connect(b, { push: true }); // B へ書き出す予約をし
  await sync.connect(c); // 別のファイル C を開いた
  assert.deepEqual(await toB, { ok: false, cancelled: true }); // B の予約は取り消し（「保存しました」と出させない）
  await a.release();
  assert.deepEqual(await toA, { ok: false, cancelled: true }); // A の結果は、もう C には関係ない
  await new Promise((x) => setTimeout(x, 5));
  assert.equal(c.waiting.length, 0); // B の予約を C への強制保存にしない
  assert.equal(b.waiting.length, 0);
  assert.equal(sync.hasPending(), false);
  sync.disconnect();
});

test('同期: 保存中につないだ先へ書き出すときは、前の保存を待ってから新しい先へ保存する', async () => {
  const s = make();
  const a = slowRepo(), b = slowRepo();
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  await sync.connect(a);
  s.renameProject('X');
  sync.flush();
  const toB = sync.connect(b, { push: true });
  await a.release();
  assert.equal(b.waiting.length, 1);
  await b.release();
  assert.deepEqual(await toB, { ok: true });
  assert.deepEqual(b.saved, ['X']);
  sync.disconnect();
});

test('同期: 保存の結果を返す（衝突・失敗は ok: false）', async () => {
  const s = make();
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  await sync.connect({ kind: 'server', label: 't', poll: async () => null, save: async () => ({ conflict: true, doc: s.snapshot() }) });
  s.renameProject('X');
  assert.deepEqual(await sync.flush(), { ok: false, conflict: true });
  await sync.connect({ kind: 'server', label: 't', poll: async () => null, save: async () => { throw new Error('down'); } });
  assert.deepEqual(await sync.flush(), { ok: false, error: 'down' });
  sync.disconnect();
});

test('同期: settle は保存待ちがなくなるまで保存する（保存中の変更も含める）。失敗は ok: false で返し、読み直しを止められる', async () => {
  const s = make();
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 1000, pollMs: 0 });
  assert.deepEqual(await sync.settle(), { ok: true }, '保存待ちがなければすぐ済む');

  const saved = [];
  await sync.connect({
    kind: 'server', label: 't', poll: async () => null,
    save: async (doc) => {
      saved.push(doc.project.name);
      if (saved.length === 1) s.renameProject('2 回目'); // 保存している間に、また変わった
      return { ok: true, revision: saved.length };
    }
  });
  s.renameProject('1 回目');
  assert.deepEqual(await sync.settle(), { ok: true });
  assert.deepEqual(saved, ['1 回目', '2 回目'], '保存中の変更も保存してから済む');
  assert.equal(sync.hasPending(), false);

  await sync.connect({ kind: 'server', label: 't', poll: async () => null, save: async () => { throw new Error('down'); } });
  s.renameProject('X');
  assert.deepEqual(await sync.settle(), { ok: false, error: 'down' });
  sync.disconnect();
});

test('同期: 共有先がなければ、settle はこのブラウザへの保存が済んでいるかを確かめる（失敗していれば読み直させない）', async () => {
  const s = make();
  let full = true;
  const saved = [];
  const sync = createSyncService({ service: s, cache: { save: (d) => (full ? false : (saved.push(d.project.name), true)) }, debounceMs: 0, pollMs: 0 });
  s.renameProject('保存できていない変更');
  assert.deepEqual(await sync.settle(), { ok: false, error: 'このブラウザに保存できませんでした。' });
  full = false; // 空きができた
  assert.deepEqual(await sync.settle(), { ok: true }, 'もう一度保存して、できれば済んだことにする');
  assert.deepEqual(saved, ['保存できていない変更']);
  assert.deepEqual(await sync.settle(), { ok: true });
  assert.equal(saved.length, 1, '保存できていれば、もう保存し直さない');
});

test('つながりの間にタスクを挿入すると前提→新→結果につなぎ直し、1 回で元に戻せる', () => {
  const s = make();
  const l = s.current().links[0];
  const n = s.current().tasks.length, m = s.current().links.length;
  const r = s.insertTask(l.from, l.to);
  assert.equal(r.ok, true);
  const links = s.current().links;
  assert.equal(s.current().tasks.length, n + 1);
  assert.equal(links.length, m + 1);
  assert.ok(!links.some((x) => x.from === l.from && x.to === l.to));
  assert.ok(links.some((x) => x.from === l.from && x.to === r.task.id));
  assert.ok(links.some((x) => x.from === r.task.id && x.to === l.to));
  assert.equal(r.task.duration, 1);
  assert.ok(r.task.no > 0);
  assert.equal(s.undo(), true);
  assert.equal(s.current().tasks.length, n);
  assert.ok(s.current().links.some((x) => x.from === l.from && x.to === l.to));
  assert.equal(s.insertTask('nope', l.to).ok, false);
});

test('閲覧モードでは文書を変える操作をすべて断り、版が変わらない。編集モードに戻せば今までどおり', () => {
  const doc = project.normalize(sample(TODAY));
  const s = createProjectService({ doc, today: () => TODAY, readOnly: true });
  const before = JSON.stringify(s.current());
  const changes = [];
  s.subscribe((c) => changes.push(c.reason));
  const l = s.current().links[0];
  const results = [
    s.addPredecessor('g1'), s.addSuccessor('t1'), s.insertTask(l.from, l.to), s.updateTask('t1', { title: 'x' }), s.removeTask('t1'),
    s.unlink(l.from, l.to), s.link('t9', 'g1'), s.renameProject('x'), s.setStartDate('2026-11-01'), s.setLeveling(true),
    s.addMember('新人'), s.removeMember(s.current().members[0].id), s.removeRedundantLinks(), s.commitPlan(),
    s.setKind('t1', 'milestone'), s.addTask({}), s.addGoal(), s.addMilestone(), s.setNonWorking({ weekends: false }),
    s.editOdsc('g1', 'deliverables', { type: 'add', text: 'x' })
  ];
  results.forEach((r, i) => assert.equal(r && r.readOnly, true, 'operation ' + i));
  assert.equal(s.replace(project.create('新')).readOnly, true);
  s.beginEdit(); s.endEdit();
  assert.equal(s.undo(), false);
  assert.equal(s.redo(), false);
  assert.equal(s.canUndo(), false);
  assert.equal(JSON.stringify(s.current()), before);
  assert.deepEqual(changes, []);

  // 外からの変更の取り込みは閲覧モードでも続ける
  const theirs = s.snapshot();
  theirs.project.name = '相手の更新';
  s.receive(theirs);
  assert.equal(s.current().project.name, '相手の更新');

  s.setReadOnly(false);
  assert.equal(s.isReadOnly(), false);
  assert.equal(s.renameProject('編集できる').ok, true);
  assert.equal(s.current().project.name, '編集できる');
  assert.equal(s.undo(), true);
});

test('取り込み・読み込みで直した内容を、変更の知らせと結果で伝える', () => {
  const { createProjectService } = require('../src/application/project-service');
  const project = require('../src/domain/project');
  const s = createProjectService({ doc: project.create('P', '2026-10-01'), today: () => '2026-10-12' });
  const seen = [];
  s.subscribe((c) => seen.push(c));
  const raw = { project: { name: 'Q' }, tasks: [{ id: 'g', kind: 'goal' }, { id: 'g', title: '重複' }], links: [{ from: 'g', to: 'g' }] };
  s.receive(raw);
  assert.equal(seen[0].reason, 'remote');
  assert.deepEqual(seen[0].fixes.map((f) => f.kind), ['task', 'link']);
  const r = s.replace(raw);
  assert.equal(r.fixes.length, 2);
  // つないで、遠回りで届くようになった線を返す
  s.replace({ project: { name: 'R' }, tasks: [{ id: 'g', kind: 'goal' }, { id: 'a' }, { id: 'b' }], links: [{ from: 'a', to: 'g' }] });
  const l = s.link('b', 'g');
  assert.deepEqual(l.redundant, []);
  const m = s.link('a', 'b');
  assert.deepEqual(m.redundant.map((x) => x.from + '>' + x.to), ['a>g']);
});

test('分ける・まとめるは元に戻せ、断ったときは履歴に残らない', () => {
  const s = make();
  const t = s.current().tasks.find((x) => x.kind === 'task' && x.status === 'todo');
  const n = s.current().tasks.length;
  const r = s.splitTask(t.id, 'serial', { titles: ['前半', '後半'], days: [1, 2] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.tasks.map((x) => [x.title, x.duration]), [['前半', 1], ['後半', 2]]);
  assert.equal(s.current().tasks.length, n + 1);
  assert.equal(s.splitTask(t.id, 'serial', { titles: ['a', 'b'], count: 3 }).ok, false, 'タイトルと数が合わない');
  assert.equal(s.splitTask(t.id, 'serial', { count: 3, days: [1] }).ok, false, '見積の数が合わない');
  assert.equal(s.splitTask(t.id, 'serial', { count: 1 }).ok, false);
  const m = s.mergeTasks(t.id, r.tasks[1].id);
  assert.equal(m.ok, true);
  assert.match(m.merged, /後半/);
  assert.equal(s.current().tasks.length, n);
  assert.equal(s.mergeTasks(t.id, 'nope').ok, false);
  s.undo();
  assert.equal(s.current().tasks.length, n + 1, '断った操作は履歴に入らないので、1 回で統合の前に戻る');
  s.undo();
  assert.equal(s.current().tasks.length, n);
  assert.equal(s.canUndo(), false);
});

test('ODSC の一覧の編集: 1 回の操作が 1 回の元に戻すで戻る。作業には書けない（画面もコマンドも同じ規則）', () => {
  const s = make();
  const before = s.current().tasks.find((t) => t.id === 'g1').successCriteria;
  assert.equal(s.editOdsc('g1', 'successCriteria', { type: 'met', i: 0, was: before[0].text, met: true }).ok, true);
  assert.equal(s.current().tasks.find((t) => t.id === 'g1').successCriteria[0].met, true);
  assert.equal(s.undo(), true);
  assert.deepEqual(s.current().tasks.find((t) => t.id === 'g1').successCriteria, before);

  // 入力中（beginEdit〜endEdit）に何度確定しても、元に戻すのは 1 回
  s.beginEdit();
  s.editOdsc('g1', 'deliverables', { type: 'add', text: 'a' });
  s.editOdsc('g1', 'deliverables', { type: 'add', text: 'b' });
  s.endEdit();
  s.undo();
  assert.equal(s.current().tasks.find((t) => t.id === 'g1').deliverables.includes('a'), false);

  const n = JSON.stringify(s.current());
  assert.match(s.editOdsc('t1', 'deliverables', { type: 'add', text: 'x' }).reason, /作業なので/);
  assert.match(s.updateTask('t1', { objective: 'x' }).reason, /作業なので/);
  assert.equal(s.editOdsc('g1', 'deliverables', { type: 'remove', i: 0, was: 'ない文' }).ok, false);
  assert.equal(JSON.stringify(s.current()), n, '断ったときは何も変えない');
});

test('ODSC: 何も変わらない操作は履歴に残さず、知らせもしない。ゴールの目的は書けて元に戻せる', () => {
  const s = make();
  const changes = [];
  s.subscribe((c) => changes.push(c.reason));
  const first = s.current().tasks.find((t) => t.id === 'g1').deliverables[0];
  assert.equal(s.editOdsc('g1', 'deliverables', { type: 'move', i: 0, was: first, by: -1 }).ok, true);
  assert.equal(s.canUndo(), false);
  assert.deepEqual(changes, []);
  assert.equal(s.editOdsc('g1', 'deliverables', { type: 'set', i: 0, was: first, text: first + '（直した）' }).inPlace, true);

  const before = s.current().tasks.find((t) => t.id === 'g1').objective;
  assert.equal(s.updateTask('g1', { objective: '新しい目的' }).ok, true);
  assert.equal(s.current().tasks.find((t) => t.id === 'g1').objective, '新しい目的');
  s.undo();
  assert.equal(s.current().tasks.find((t) => t.id === 'g1').objective, before);
});
