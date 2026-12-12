'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const network = require('../src/domain/network');
const members = require('../src/domain/members');
const schedule = require('../src/domain/schedule');
const sample = require('../src/infrastructure/sample-project');

const TODAY = '2026-10-12';
// 暦日で数えるテスト用（休みなし）
const NO_HOLIDAYS = { weekends: false, national: false };
function calendarDays(d) { d.project.nonWorking = { weekends: false, national: false, extra: [] }; return d; }

function chainDoc() {
  // g ← a(3) ← b(2)、g ← c(1)
  return project.normalize({
    schema: 2,
    project: { name: 't', bufferRatio: 0.5, startDate: '2026-10-01', nonWorking: NO_HOLIDAYS },
    members: [{ id: 'm1', name: '佐藤' }],
    tasks: [
      { id: 'g', kind: 'goal', title: 'G' },
      { id: 'a', title: 'A', duration: 3 },
      { id: 'b', title: 'B', duration: 2 },
      { id: 'c', title: 'C', duration: 1 }
    ],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'g' }]
  });
}

test('normalize は壊れたつながり・重複・存在しない担当者を落とす', () => {
  const d = project.normalize({
    schema: 2,
    members: [{ id: 'm1', name: '佐藤' }, { id: 'm2', name: '佐藤' }, { id: 'm3', name: ' ' }],
    tasks: [{ id: 'a', ownerId: 'm1' }, { id: 'a' }, { id: 'b', duration: -3, ownerId: 'm9' }],
    links: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }, { from: 'a', to: 'x' }, { from: 'b', to: 'b' }]
  });
  assert.deepEqual(d.members, [{ id: 'm1', name: '佐藤', ref: null }]);
  assert.equal(d.tasks.length, 2);
  assert.equal(d.tasks[0].ownerId, 'm1');
  assert.equal(d.tasks[1].ownerId, null);
  assert.equal(d.tasks[1].duration, 1);
  assert.deepEqual(d.links, [{ from: 'a', to: 'b' }]);
  assert.throws(() => project.normalize({}), /tasks/);
});

test('schema 1 の担当者名は担当者リストに移す', () => {
  const d = project.normalize({
    schema: 1,
    tasks: [{ id: 'a', owner: '田中' }, { id: 'b', owner: '佐藤' }, { id: 'c', owner: '田中' }, { id: 'd', owner: '' }]
  });
  assert.equal(d.schema, project.SCHEMA);
  assert.deepEqual(d.members.map((m) => m.name), ['田中', '佐藤']);
  assert.equal(d.tasks[0].ownerId, d.tasks[2].ownerId);
  assert.equal(d.tasks[3].ownerId, null);
  assert.equal('owner' in d.tasks[0], false);
});

test('担当者: 追加・名前変更・削除の規則', () => {
  const d = chainDoc();
  assert.equal(members.add(d, '  ').ok, false);
  assert.equal(members.add(d, '佐藤').ok, false);
  const r = members.add(d, '田中');
  assert.equal(r.ok, true);
  assert.equal(r.member.id, 'm2');
  network.updateTask(d, 'a', { ownerId: 'm2' });
  network.updateTask(d, 'b', { ownerId: 'm2' });
  assert.equal(members.rename(d, 'm2', '佐藤').ok, false);
  assert.equal(members.rename(d, 'm2', '田中 一郎').ok, true);
  assert.equal(members.nameOf(d, project.findTask(d, 'a').ownerId), '田中 一郎');
  assert.equal(members.assignedCount(d, 'm2'), 2);
  assert.deepEqual(members.remove(d, 'm2'), { ok: true, unassigned: 2 });
  assert.equal(project.findTask(d, 'a').ownerId, null);
  assert.equal(members.move(d, 'm1', 1).ok, false);
});

test('存在しない担当者やゴールには割り当てない', () => {
  const d = chainDoc();
  network.updateTask(d, 'a', { ownerId: 'm9' });
  network.updateTask(d, 'g', { ownerId: 'm1' });
  assert.equal(project.findTask(d, 'a').ownerId, null);
  assert.equal(project.findTask(d, 'g').ownerId, null);
});

test('つながりは循環・重複・ゴールからを断る', () => {
  const d = chainDoc();
  assert.equal(network.link(d, 'g', 'b').ok, false);
  assert.equal(network.link(d, 'a', 'b').ok, false);
  assert.equal(network.link(d, 'b', 'a').ok, false);
  assert.equal(network.link(d, 'c', 'a').ok, true);
  assert.deepEqual(network.predecessorCandidates(d, 'b').map((t) => t.id), ['c']);
});

test('作ってつなぐ: ゴールの先・前後の同じタスク・循環は断り、タスクも残さない', () => {
  const d = chainDoc();
  const n = d.tasks.length, links = d.links.length;
  const after = network.addLinked(d, { title: '後' }, { after: ['a'] });
  assert.equal(after.ok, true);
  assert.ok(network.hasLink(d, 'a', after.task.id));
  const before = network.addLinked(d, { title: '前' }, { before: ['b'] });
  assert.ok(network.hasLink(d, before.task.id, 'b'));
  const snap = JSON.stringify(d);
  assert.equal(network.addLinked(d, {}, { after: ['g'] }).ok, false);
  assert.equal(network.addLinked(d, {}, { after: ['a'], before: ['a'] }).ok, false);
  assert.equal(network.addLinked(d, {}, { after: ['a'], before: ['b'] }).ok, false, 'b → a があるので a → 新 → b は循環');
  assert.equal(network.addLinked(d, { kind: 'goal' }, { before: ['a'] }).ok, false);
  assert.equal(network.addLinked(d, {}, { after: ['nope'] }).ok, false);
  assert.equal(JSON.stringify(d), snap, '断ったら何も変えない');
  assert.equal(d.tasks.length, n + 2);
  assert.equal(d.links.length, links + 2);
});

test('クリティカルチェーンとバッファ', () => {
  const r = schedule.analyze(chainDoc(), { today: '2026-10-01' });
  assert.deepEqual(r.chain, ['b', 'a']);
  assert.equal(r.chainLength, 5);
  assert.equal(r.projectBuffer, 2.5);
  assert.deepEqual(r.feeding, [{ from: 'c', to: 'g', length: 1, buffer: 0.5 }]);
  assert.equal(r.tasks.c.finish, 4.5);
  assert.equal(r.span, 7.5);
  assert.equal(r.dates.end, '2026-10-08'); // 7.5 日目まで = 8 日目（10/8）のうちに終わる
});

test('計画中: 計画は今日から残りの作業で組み直す', () => {
  // 開始日 10/1、今日 10/12（11 日目）。何も進んでいなくても計画は今日から始まる
  const r = schedule.analyze(chainDoc(), { today: TODAY });
  assert.equal(r.origin, 11);
  assert.deepEqual([r.tasks.b.start, r.tasks.a.finish], [11, 16]);
  assert.equal(r.span, 18.5);
  assert.equal(r.dates.end, '2026-10-19');
  assert.equal(r.progress.bufferUsed, 0);
});

test('見込み: 何も進んでいなければ計画と同じ位置', () => {
  const r = schedule.analyze(chainDoc(), { today: '2026-10-01' });
  ['a', 'b', 'c'].forEach((id) => {
    assert.equal(r.tasks[id].fStart, r.tasks[id].start);
    assert.equal(r.tasks[id].fFinish, r.tasks[id].finish);
  });
  assert.equal(r.progress.bufferUsed, 0);
});

test('計画中: 進み具合に合わせて計画を組み直す（完了は 0 日、作業中は残り日数）', () => {
  // b（見積 2 日）を 1 日で終えた。計画はチェーン a だけになり、今日（2 日目）から始まる
  const d = chainDoc();
  network.updateTask(d, 'b', { status: 'done', startedOn: '2026-10-01', finishedOn: '2026-10-02', actual: 1 });
  let r = schedule.analyze(d, { today: '2026-10-02' });
  assert.deepEqual([r.tasks.b.fStart, r.tasks.b.fFinish], [0, 1]); // 完了は実績の位置に描く
  assert.deepEqual(r.chain, ['a']);
  assert.equal(r.projectBuffer, 1.5);
  assert.deepEqual([r.tasks.a.start, r.tasks.a.finish], [1, 4]);
  assert.deepEqual([r.tasks.a.fStart, r.tasks.a.fFinish], [1, 4]);
  assert.equal(r.progress.bufferUsed, 0); // 計画と見込みのあいだに隙間は出ない

  // a に着手したが、残りが 4 日と分かった（見積 3 日はそのまま）。計画もバッファも残り 4 日で組み直す
  network.updateTask(d, 'a', { status: 'doing', startedOn: '2026-10-02', remaining: 4 });
  r = schedule.analyze(d, { today: '2026-10-04' });
  assert.equal(project.findTask(d, 'a').duration, 3);
  assert.equal(r.chainLength, 4);
  assert.equal(r.projectBuffer, 2);
  assert.deepEqual([r.tasks.a.fStart, r.tasks.a.fFinish], [1, 7]);
  assert.equal(r.progress.projectedEnd, '2026-10-07'); // 7 日目の終わり = 10/7 のうちに終わる
  assert.equal(r.progress.bufferUsed, 0);
  assert.equal(r.tasks.g.finish, r.span);
});

test('未着手の残り日数は見積と同じ（見積を変えると残りもついてくる）', () => {
  const d = chainDoc();
  network.updateTask(d, 'b', { status: 'done', finishedOn: '2026-10-02' });
  network.updateTask(d, 'a', { remaining: 1 }); // 未着手では残り日数を持たない
  const a = project.findTask(d, 'a');
  assert.equal(a.remaining, null);
  assert.equal(project.remainingOf(a), 3);
  network.updateTask(d, 'a', { duration: 4 });
  assert.equal(project.remainingOf(a), 4);
  const r = schedule.analyze(d, { today: '2026-10-02' });
  assert.deepEqual([r.tasks.b.fStart, r.tasks.b.fFinish], [0, 1]); // 着手日がなければ完了日から見積を遡る
  assert.deepEqual([r.tasks.a.fStart, r.tasks.a.fFinish], [1, 5]);
  assert.equal(project.remainingOf(project.findTask(d, 'b')), 0);
  // 作業中に入れた残り日数は、未着手に戻すと消える
  network.updateTask(d, 'a', { status: 'doing', remaining: 0 });
  assert.equal(project.remainingOf(a), 0);
  network.updateTask(d, 'a', { status: 'todo' });
  assert.equal(a.remaining, null);
  assert.equal(project.remainingOf(a), 4);
  // 読み込むときも未着手の残り日数は捨てる
  assert.equal(project.normalize({ tasks: [{ id: 'x', status: 'todo', duration: 5, remaining: 1 }] }).tasks[0].remaining, null);
});

test('使い始める前に終わっていた作業（完了日が開始日より前）は日程に出さない', () => {
  const d = chainDoc();
  network.updateTask(d, 'b', { status: 'done', finishedOn: '2026-09-30' });
  network.updateTask(d, 'a', { status: 'doing', remaining: 2 });
  let r = schedule.analyze(d, { today: '2026-10-01' });
  assert.equal(r.tasks.b.preStart, true);
  assert.equal(r.tasks.b.critical, false);
  assert.deepEqual(r.chain, ['a']);
  assert.equal(r.chainLength, 2); // 作業中は残り日数で計画する
  assert.equal(r.projectBuffer, 1);
  assert.equal(r.progress.bufferUsed, 0);
  // 完了日が開始日以降・空なら日程に出す（計画では、完了した作業はどれも 0 日）
  network.updateTask(d, 'b', { finishedOn: '2026-10-01' });
  r = schedule.analyze(d, { today: '2026-10-01' });
  assert.equal(r.tasks.b.preStart, false);
  assert.equal(r.chainLength, 2);
  network.updateTask(d, 'b', { finishedOn: null });
  assert.equal(schedule.analyze(d, { today: '2026-10-01' }).tasks.b.preStart, false);
});

function overdueDoc() {
  // 佐藤: p(2) → g と q(3) → r(4) → g。計画では p と q は時期が離れていて順番づけされない
  return project.normalize({
    schema: 2, project: { name: 't', startDate: '2026-10-01', leveling: true, nonWorking: NO_HOLIDAYS },
    members: [{ id: 'm1', name: '佐藤' }, { id: 'm2', name: '田中' }],
    tasks: [
      { id: 'g', kind: 'goal' },
      { id: 'p', duration: 2, ownerId: 'm1' },
      { id: 'q', duration: 3, ownerId: 'm1' },
      { id: 'r', duration: 4, ownerId: 'm2' }
    ],
    links: [{ from: 'p', to: 'g' }, { from: 'q', to: 'r' }, { from: 'r', to: 'g' }]
  });
}

test('見込み: 遅れて今日に寄った作業も、同じ担当者の作業とは重ならない', () => {
  const d = overdueDoc();
  const r = schedule.analyze(d, { today: '2026-10-20' });
  const p = r.tasks.p, q = r.tasks.q;
  assert.ok(p.fFinish <= q.fStart + 1e-9 || q.fFinish <= p.fStart + 1e-9, JSON.stringify([p, q]));
  assert.equal(Math.min(p.fStart, q.fStart), 19);
});

test('見込み: チェーンが早まれば、合流側の作業も計画の開始を待たずに早まる', () => {
  // g ← a(3) ← b(4)、a ← c(1)。計画では c は合流バッファ 0.5 日の手前（2.5〜3.5 日目）
  const d = project.normalize({
    schema: 2, project: { name: 't', startDate: '2026-10-01', nonWorking: NO_HOLIDAYS },
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'a', duration: 3 }, { id: 'b', duration: 4 }, { id: 'c', duration: 1 }],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'a' }]
  });
  let r = schedule.analyze(d, { today: '2026-10-01' });
  assert.deepEqual([r.tasks.c.start, r.tasks.c.fStart, r.tasks.a.fStart], [2.5, 2.5, 4]);
  network.updateTask(d, 'b', { status: 'done', finishedOn: '2026-10-02' });
  r = schedule.analyze(d, { today: '2026-10-02' });
  assert.deepEqual([r.tasks.c.fStart, r.tasks.c.fFinish], [1, 2]);
  assert.equal(r.tasks.a.fStart, 2); // c を待って 3.5 日目まで空くことはない
});

test('状態を変えると着手日・完了日を記録し、未着手に戻すと消す', () => {
  const t = project.findTask(chainDoc(), 'a');
  assert.deepEqual(project.recordStatus(t, { status: 'doing' }, TODAY), { status: 'doing', startedOn: TODAY, finishedOn: null });
  const doing = Object.assign({}, t, { status: 'doing', startedOn: '2026-10-05' });
  assert.deepEqual(project.recordStatus(doing, { status: 'done' }, TODAY), { status: 'done', startedOn: '2026-10-05', finishedOn: TODAY });
  assert.deepEqual(project.recordStatus(t, { status: 'done' }, TODAY), { status: 'done', startedOn: null, finishedOn: TODAY });
  assert.deepEqual(project.recordStatus(doing, { status: 'todo' }, TODAY), { status: 'todo', startedOn: null, finishedOn: null });
  // 状態といっしょに渡した日付はそのまま使う
  assert.deepEqual(project.recordStatus(doing, { status: 'done', finishedOn: '2026-10-08' }, TODAY), { status: 'done', startedOn: '2026-10-05', finishedOn: '2026-10-08' });
  assert.deepEqual(project.recordStatus(t, { title: 'x' }, TODAY), { title: 'x' });
});

test('同じ担当者の作業は重ならないように前倒しされ、チェーンに入る', () => {
  const d = chainDoc();
  network.updateTask(d, 'a', { ownerId: 'm1' });
  network.updateTask(d, 'c', { ownerId: 'm1', duration: 2 });
  const r = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(r.resourceLinks, [{ from: 'c', to: 'a', ownerId: 'm1' }]);
  assert.equal(r.tasks.c.critical, true);
  const ta = r.tasks.a, tc = r.tasks.c;
  assert.ok(ta.finish <= tc.start || tc.finish <= ta.start);
});

test('担当者の名前を変えても計算は変わらない', () => {
  const d = project.normalize(sample(TODAY));
  const before = schedule.analyze(d, { today: TODAY });
  members.rename(d, 'm2', '田中 花子');
  const after = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(after.chain, before.chain);
  assert.deepEqual(after.resourceLinks, before.resourceLinks);
});

function leveledSample() {
  const d = calendarDays(project.normalize(sample(TODAY)));
  d.project.leveling = true;
  return d;
}

test('サンプル: チェーン・合流・進捗', () => {
  const r = schedule.analyze(leveledSample(), { today: TODAY });
  assert.equal(r.cycle, null);
  // 今日（8 日目）から残りの作業で組む: t7 は完了、t6・t8 は残り日数。山崩しで佐藤の t12 → t5 がチェーンに入る
  assert.equal(r.origin, 7);
  assert.deepEqual(r.chain, ['t12', 't5', 't4', 't1']);
  assert.equal(r.chainLength, 18);
  assert.equal(r.projectBuffer, 9);
  assert.ok(r.resourceLinks.some((l) => l.ownerId === 'm2'));
  assert.ok(r.feeding.some((f) => f.from === 't8' && f.to === 't5'));
  // 合流バッファを確保するため、合流側の作業がチェーンより 2 日早く始まる
  assert.equal(r.offset, 2);
  assert.equal(r.progress.bufferUsed, 0);
  assert.equal(r.progress.zone, 'green');
});

test('循環を含むデータは輪の作業だけを挙げて日程を出さない', () => {
  const d = project.normalize({
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'a' }, { id: 'b' }],
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'a', to: 'g' }]
  });
  const r = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(r.cycle.sort(), ['a', 'b']);
  assert.ok(r.warnings.some((w) => w.level === 'bad'));
});

test('ゴールにつながっていない作業を知らせる', () => {
  const d = chainDoc();
  network.addTask(d, { title: 'ぽつん', duration: 2 });
  const r = schedule.analyze(d, { today: TODAY });
  assert.ok(r.warnings.some((w) => /ぽつん/.test(w.text)));
});

test('フィーバーチャートの区分', () => {
  assert.equal(schedule.feverZone(0, 0.05), 'green');
  assert.equal(schedule.feverZone(0, 0.2), 'yellow');
  assert.equal(schedule.feverZone(0, 0.5), 'red');
  assert.equal(schedule.feverZone(0.8, 0.5), 'green');
  assert.equal(schedule.feverZone(0.9, 1.0), 'red');
});

test('遠回りでも届くつながりを見つけて外す', () => {
  const d = project.normalize(sample(TODAY));
  assert.deepEqual(network.redundantLinks(d), []);
  d.links.push({ from: 't6', to: 't2' }); // t6→t3→t2 で届く
  d.links.push({ from: 't7', to: 't4' }); // t7→t6→t5→t4 で届く
  const r = network.redundantLinks(d);
  assert.deepEqual(r.map((x) => x.from + '>' + x.to), ['t6>t2', 't7>t4']);
  assert.deepEqual(r[0].via, ['t6', 't3', 't2']);
  const before = d.tasks.map((t) => d.tasks.filter((u) => u.id !== t.id && network.hasPath(d, t.id, u.id)).map((u) => u.id).join());
  const removed = network.removeRedundantLinks(d);
  assert.equal(removed.length, 2);
  assert.equal(d.links.length, 18);
  const after = d.tasks.map((t) => d.tasks.filter((u) => u.id !== t.id && network.hasPath(d, t.id, u.id)).map((u) => u.id).join());
  assert.deepEqual(after, before); // どれがどれの前提かは変わらない
  assert.deepEqual(network.redundantLinks(d), []);
});

test('山崩し: オフだと同じ担当者の重なりを報告し、オンだと重ならない', () => {
  const d = calendarDays(project.normalize(sample(TODAY)));
  assert.equal(d.project.leveling, false);
  const off = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(off.overloads.map((o) => [o.ownerId, o.ids.sort().join()]),
    [['m1', 't12,t5'], ['m1', 't1,t13'], ['m2', 't10,t11,t2,t3,t9']]);
  assert.ok(off.warnings.some((w) => /田中の作業が重なっています/.test(w.text)));
  assert.equal(off.resourceLinks.length, 0);

  d.project.leveling = true;
  const on = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(on.overloads, []);
  assert.equal(on.chainLength, 18);
});

test('山崩し: 合流バッファで前倒しした作業も、同じ担当者の作業と重ならない', () => {
  // 佐藤が チェーン上の c(4) と、ゴールに直接合流する x(5) を持つ。
  // 遅い順に並べた段階では重ならないが、x を合流バッファ（2.5 日）分前倒しすると c と重なる
  const d = project.normalize({
    schema: 2, project: { name: 't', startDate: '2026-10-01', nonWorking: NO_HOLIDAYS },
    members: [{ id: 'm1', name: '佐藤' }, { id: 'm2', name: '田中' }],
    tasks: [
      { id: 'g', kind: 'goal' },
      { id: 'c', duration: 4, ownerId: 'm1' },
      { id: 'a', duration: 6, ownerId: 'm2' },
      { id: 'x', duration: 5, ownerId: 'm1' }
    ],
    links: [{ from: 'c', to: 'a' }, { from: 'a', to: 'g' }, { from: 'x', to: 'g' }]
  });
  const r = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(r.overloads, []);
  ['m1', 'm2'].forEach((m) => {
    const ts = d.tasks.filter((t) => t.ownerId === m).map((t) => r.tasks[t.id]).sort((p, q) => p.start - q.start);
    for (let i = 1; i < ts.length; i++) assert.ok(ts[i].start >= ts[i - 1].finish - 1e-9);
  });
});

test('マイルストーン: 日数と担当を持たず、チェーン上に乗り、前提が完了すると到達になる', () => {
  const d = project.normalize(sample(TODAY));
  const ms = project.findTask(d, 'ms1');
  assert.equal(ms.kind, 'milestone');
  assert.equal(ms.duration, 0);
  assert.equal(ms.ownerId, null);
  let r = schedule.analyze(d, { today: TODAY });
  assert.equal(r.tasks.ms1.critical, true); // t5 → ms1 → t4 はクリティカルチェーン
  assert.equal(r.tasks.ms1.start, r.tasks.ms1.finish);
  assert.equal(r.tasks.ms1.finish, r.tasks.t5.finish);
  assert.ok(!r.chain.includes('ms1')); // チェーンの作業一覧には入らない
  assert.equal(r.chainLength, 17); // t6 は作業中（残り 3 日）、t7 は完了で 0 日
  assert.equal(r.progress.taskCount, 14); // 進捗の数にも入らない
  assert.equal(r.tasks.ms1.reached, false);
  network.updateTask(d, 't5', { status: 'done' });
  network.updateTask(d, 't12', { status: 'done' });
  r = schedule.analyze(d, { today: TODAY });
  assert.equal(r.tasks.ms1.reached, true);
});

test('見込み: 到達したマイルストーンは、前提が終わった日に置く（合流先の直前まで寄せない）', () => {
  // g ← a(6)、g ← ms ← c(1)。計画では c と ms は合流バッファの手前に寄る
  const d = project.normalize({
    schema: 2, project: { name: 't', startDate: '2026-10-01', nonWorking: NO_HOLIDAYS },
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'a', duration: 6 }, { id: 'ms', kind: 'milestone' }, { id: 'c', duration: 1 }],
    links: [{ from: 'a', to: 'g' }, { from: 'ms', to: 'g' }, { from: 'c', to: 'ms' }]
  });
  let r = schedule.analyze(d, { today: '2026-10-01' });
  assert.deepEqual([r.tasks.c.fFinish, r.tasks.ms.fFinish], [5.5, 5.5]);
  network.updateTask(d, 'c', { status: 'done', finishedOn: '2026-10-01' });
  r = schedule.analyze(d, { today: '2026-10-02' });
  assert.equal(r.tasks.ms.reached, true);
  assert.deepEqual([r.tasks.ms.fStart, r.tasks.ms.fFinish], [1, 1]);
});

test('種類の切り替え: タスク ⇄ マイルストーン、結果側があるとゴールにはできない', () => {
  const d = project.normalize(sample(TODAY));
  assert.equal(network.setKind(d, 't3', 'milestone').ok, true);
  const t3 = project.findTask(d, 't3');
  assert.deepEqual([t3.kind, t3.duration, t3.ownerId], ['milestone', 0, null]);
  assert.equal(network.setKind(d, 't3', 'task').ok, true);
  assert.equal(project.findTask(d, 't3').duration, 1); // 0 日のタスクにはしない
  const g = network.setKind(d, 'ms1', 'goal');
  assert.equal(g.ok, false);
  assert.match(g.reason, /ゴールにはできません/);
  // マイルストーンは前提にできる
  assert.equal(network.canLink(d, 'ms1', 't1').ok, true);
  // 項目の変更では種類を変えない（ゴールにできるかの確かめを迂回させない）
  network.updateTask(d, 'ms1', { kind: 'goal', title: '節目' });
  assert.deepEqual([project.findTask(d, 'ms1').kind, project.findTask(d, 'ms1').title], ['milestone', '節目']);
});

test('外で書いた JSON でゴールがほかの前提になっていたら、つながりを消さずに知らせる', () => {
  const raw = sample(TODAY);
  raw.tasks.find((t) => t.id === 'ms1').kind = 'goal';
  const d = project.normalize(raw);
  assert.equal(project.findTask(d, 'ms1').kind, 'goal');
  assert.ok(d.links.some((l) => l.from === 'ms1'));
  const w = schedule.analyze(d, { today: TODAY }).warnings.find((x) => x.ids && x.ids[0] === 'ms1' && x.level === 'bad');
  assert.match(w.text, /ゴール「.*」がほかの作業の前工程になっています/);
});

test('担当が決まっていない作業を知らせる（担当者が登録されているときだけ、チェーン上を先に）', () => {
  const d = project.normalize(sample(TODAY));
  network.updateTask(d, 't3', { ownerId: null });
  network.updateTask(d, 't4', { ownerId: null }); // チェーン上
  network.updateTask(d, 't7', { ownerId: null }); // 完了しているので数えない
  let r = schedule.analyze(d, { today: TODAY });
  const w = r.warnings.find((x) => /担当が決まっていない作業が 2 件/.test(x.text));
  assert.ok(w);
  assert.deepEqual(w.ids, ['t4', 't3']);
  assert.equal(r.tasks.t3.unassigned, true);
  assert.ok(!r.tasks.t7.unassigned);
  // 担当者を登録していなければ知らせない
  d.members = [];
  d.tasks.forEach((t) => { t.ownerId = null; });
  r = schedule.analyze(d, { today: TODAY });
  assert.ok(!r.warnings.some((x) => /担当が決まっていない/.test(x.text)));
});

test('タスクを消すと前提と後続をつなぎ直す（ほかの道で届くなら足さない）', () => {
  const d = project.normalize({
    project: { name: 'P', startDate: '2026-10-01' },
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'x', title: 'X' }, { id: 'c', title: 'C' }],
    links: [{ from: 'a', to: 'x' }, { from: 'b', to: 'x' }, { from: 'x', to: 'g' }, { from: 'b', to: 'c' }, { from: 'c', to: 'g' }]
  });
  const added = network.removeTask(d, 'x');
  assert.deepEqual(added, [{ from: 'a', to: 'g' }], 'b は c を通って g に届くので足さない');
  assert.ok(!d.tasks.some((t) => t.id === 'x'));
  assert.ok(network.hasLink(d, 'a', 'g'));
  assert.ok(!network.hasLink(d, 'b', 'g'));

  const e = project.normalize({
    project: { name: 'P', startDate: '2026-10-01' },
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A' }, { id: 'x', title: 'X' }],
    links: [{ from: 'a', to: 'x' }, { from: 'x', to: 'g' }]
  });
  assert.deepEqual(network.removeTask(e, 'x', { bridge: false }), []);
  assert.deepEqual(e.links, []);
});

test('入力も出力も複数あるタスクを消すと、すべての組をつなぎ直す（循環は作らず、元に戻せる）', () => {
  // a1, a2, a3 → x → b1, b2。a3 は b2 に別の道（a3 → m → b2）でも届く
  const d = project.normalize({
    project: { name: 'P', startDate: '2026-10-01' },
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'x', title: 'X' }, { id: 'm', title: 'M' }]
      .concat(['a1', 'a2', 'a3', 'b1', 'b2'].map((id) => ({ id, title: id }))),
    links: [
      { from: 'a1', to: 'x' }, { from: 'a2', to: 'x' }, { from: 'a3', to: 'x' },
      { from: 'x', to: 'b1' }, { from: 'x', to: 'b2' },
      { from: 'a3', to: 'm' }, { from: 'm', to: 'b2' },
      { from: 'b1', to: 'g' }, { from: 'b2', to: 'g' }
    ]
  });
  const added = network.removeTask(d, 'x');
  const key = (l) => l.from + '>' + l.to;
  assert.deepEqual(added.map(key).sort(), ['a1>b1', 'a1>b2', 'a2>b1', 'a2>b2', 'a3>b1'], 'a3 → b2 は m を通って届くので足さない');
  assert.ok(!d.links.some((l) => l.from === 'x' || l.to === 'x'));
  assert.equal(new Set(d.links.map(key)).size, d.links.length, '同じつながりを二重に持たない');
  for (const a of ['a1', 'a2', 'a3']) for (const b of ['b1', 'b2']) assert.ok(network.hasPath(d, a, b), a + ' から ' + b + ' に届く');
  assert.ok(!network.hasPath(d, 'b1', 'a1') && !network.hasPath(d, 'g', 'a1'), '循環しない');
  assert.equal(schedule.analyze(d, { today: TODAY }).cycle, null);
});

test('プロジェクトサービス: 入力・出力が複数のタスクを消しても、元に戻すで消す前の形に戻る', () => {
  const { createProjectService } = require('../src/application/project-service');
  const s = createProjectService({ doc: sample(TODAY), today: () => TODAY });
  const d0 = s.current();
  const many = d0.tasks.find((t) => network.predecessors(d0, t.id).length > 1 && network.successors(d0, t.id).length >= 1) ||
    d0.tasks.find((t) => network.predecessors(d0, t.id).length > 1);
  assert.ok(many, 'サンプルに入力が複数のタスクがある');
  const before = JSON.stringify(d0.links);
  const r = s.removeTask(many.id);
  assert.equal(r.ok, true);
  assert.ok(r.bridged.length >= 1);
  s.undo();
  assert.equal(JSON.stringify(s.current().links), before);
});

test('まとめる: 前提と結果は両方を引き継ぎ、見積を足す。間にほかの作業があると断る', () => {
  const d = chainDoc();
  // c(1) を a(3) にまとめる: c → g は a → g と重なるので 1 本になる
  const r = network.mergeTasks(d, 'a', 'c');
  assert.equal(r.ok, true);
  assert.equal(project.findTask(d, 'c'), null);
  const a = project.findTask(d, 'a');
  assert.equal(a.duration, 4);
  assert.match(a.note, /まとめた作業: C/);
  assert.deepEqual(d.links, [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }]);
  // b → a は直接のつながりだけなので、まとめられる（つながりは消える）
  assert.equal(network.mergeTasks(d, 'b', 'a').ok, true);
  assert.deepEqual(d.links, [{ from: 'b', to: 'g' }]);

  const e = chainDoc();
  network.link(e, 'b', 'c'); // b → a、b → c → g … a と c の間に作業はない
  const x = network.addLinked(e, { title: 'X' }, { after: ['b'], before: ['a'] }).task; // b → X → a
  const snap = JSON.stringify(e);
  assert.equal(network.mergeTasks(e, 'b', 'a').ok, false, 'b → X → a があるので、まとめると循環');
  assert.equal(network.mergeTasks(e, 'a', 'g').ok, false, '種類が違う');
  assert.equal(JSON.stringify(e), snap, '断ったら何も変えない');
  assert.ok(!network.mergeCandidates(e, 'b').some((t) => t.id === 'a'));
  assert.ok(network.mergeCandidates(e, 'b').some((t) => t.id === x.id));
});

test('まとめる: 状態・残り・着手日をまとめる', () => {
  const d = chainDoc();
  network.updateTask(d, 'a', { status: 'done', actual: 4, startedOn: '2026-10-02', finishedOn: '2026-10-05' });
  network.updateTask(d, 'c', { status: 'todo' });
  network.mergeTasks(d, 'a', 'c');
  const a = project.findTask(d, 'a');
  assert.equal(a.status, 'doing');
  assert.equal(project.remainingOf(a), 1, '完了した分は 0、未着手の分は見積');
  assert.equal(a.startedOn, '2026-10-02');
  assert.equal(a.finishedOn, null);
});

test('分ける: 直列は前提 → 1 → 2 → 結果、並列はどれも同じ前提と結果', () => {
  const d = chainDoc();
  network.updateTask(d, 'a', { ownerId: 'm1' });
  const s = network.splitTask(d, 'a', 'serial', network.splitParts(project.findTask(d, 'a'), 2));
  assert.equal(s.ok, true);
  const [a1, a2] = s.tasks;
  assert.equal(a1.id, 'a', '1 つめは元の作業');
  assert.deepEqual([a1.title, a2.title], ['A（1）', 'A（2）']);
  assert.deepEqual([a1.duration, a2.duration], [1.5, 1.5]);
  assert.equal(a2.ownerId, 'm1');
  assert.ok(network.hasLink(d, 'b', 'a') && network.hasLink(d, 'a', a2.id) && network.hasLink(d, a2.id, 'g'));
  assert.ok(!network.hasLink(d, 'a', 'g'));

  const e = chainDoc();
  const p = network.splitTask(e, 'a', 'parallel', [{ title: '画面' }, { title: 'API', duration: 2 }, { title: 'DB', duration: 1 }]);
  assert.equal(p.tasks.length, 3);
  assert.equal(project.findTask(e, 'a').title, '画面');
  p.tasks.forEach((t) => assert.ok(network.hasLink(e, 'b', t.id) && network.hasLink(e, t.id, 'g')));

  assert.equal(network.splitTask(e, 'g', 'serial', [{}, {}]).ok, false);
  assert.equal(network.splitTask(e, 'b', 'serial', [{}]).ok, false);
  network.updateTask(e, 'c', { status: 'done' });
  assert.equal(network.splitTask(e, 'c', 'serial', [{}, {}]).ok, false, '完了した作業は分けない');
});

test('分ける: 等分しても見積の合計は変わらない', () => {
  const sum = (ps) => ps.reduce((n, p) => n + p.duration, 0);
  [[1, 3], [5, 3], [4, 2], [1.3, 2], [0, 2], [7, 5]].forEach(([days, count]) => {
    const parts = network.splitParts({ title: 'X', duration: days }, count);
    assert.equal(parts.length, count);
    assert.equal(Math.round(sum(parts) * 100) / 100, days, days + ' 日を ' + count + ' つ');
  });
  assert.deepEqual(network.splitParts({ title: '', duration: 5 }, 3).map((p) => p.duration), [2, 1.5, 1.5]);
});

test('分ける: 作業中なら残り日数を見積の比で 1 つめに配る', () => {
  const d = chainDoc();
  network.updateTask(d, 'a', { status: 'doing', remaining: 2, startedOn: '2026-10-05' });
  const r = network.splitTask(d, 'a', 'serial', [{ duration: 1 }, { duration: 2 }]);
  const [a1, a2] = r.tasks;
  assert.equal(a1.status, 'doing');
  assert.equal(a1.startedOn, '2026-10-05');
  assert.equal(project.remainingOf(a1), 0.5, '残り 2 日 × 1/3 を 0.5 日刻みに');
  assert.equal(a2.status, 'todo');
  assert.equal(network.splitTask(d, 'b', 'serial', new Array(network.SPLIT_MAX + 1).fill({})).ok, false, '分けすぎは断る');
});

test('まとめる: もとから遠回りで届いていたつながりは「新しく要らなくなった」と言わない', () => {
  // p → b があり、p → x → b でも届く（もとから要らない）。b を a にまとめても、それは知らせない
  const d = project.normalize({
    project: { name: 't', startDate: '2026-10-01' },
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'a' }, { id: 'b' }, { id: 'p' }, { id: 'x' }],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }, { from: 'p', to: 'b' }, { from: 'p', to: 'x' }, { from: 'x', to: 'b' }]
  });
  assert.deepEqual(network.mergeTasks(d, 'a', 'b').redundant, []);
});

test('まとめる: 完了していた分の実績はメモに残す', () => {
  const d = chainDoc();
  network.updateTask(d, 'c', { status: 'done', actual: 6, finishedOn: '2026-10-03' });
  network.mergeTasks(d, 'a', 'c');
  assert.match(project.findTask(d, 'a').note, /まとめた作業: C（完了済み・実績 6 日）/);
});

test('まとめる候補は canMerge と同じ規則', () => {
  const d = project.normalize(sample(TODAY));
  d.tasks.forEach((t) => {
    const fast = network.mergeCandidates(d, t.id).map((x) => x.id);
    const slow = d.tasks.filter((x) => x.id !== t.id && network.canMerge(d, t.id, x.id).ok).map((x) => x.id);
    assert.deepEqual(fast, slow, t.id);
  });
});

test('件数: 使い始める前に終わっていた作業は数えず、ゴールとマイルストーンも数えない', () => {
  const d = project.normalize(sample(TODAY));
  const before = project.statusCounts(d.tasks, d.project.startDate);
  assert.deepEqual(before, { todo: 11, doing: 2, done: 1, total: 14, preStart: 0 });
  Object.assign(project.findTask(d, 't7'), { startedOn: '2026-09-01', finishedOn: '2026-09-30' });
  assert.deepEqual(project.statusCounts(d.tasks, d.project.startDate), { todo: 11, doing: 2, done: 0, total: 13, preStart: 1 });
  assert.equal(project.statusCounts(d.tasks, null).preStart, 0, '開始日がなければ「使い始める前」はない');
  assert.deepEqual(project.statusCounts([{ kind: 'task', status: 'blocked' }], null), { todo: 0, doing: 0, done: 0, total: 0, preStart: 0 }, '知らない状態は数えない');
  const p = schedule.analyze(d, { today: TODAY }).progress;
  assert.deepEqual([p.doneCount, p.taskCount, p.preStartCount], [0, 13, 1]);
  // 担当者ごと（登録順）。削除の確認に使う担当数は、外れる作業をすべて数える
  assert.deepEqual(members.statusByOwner(d).map((c) => [c.id, c.done, c.doing, c.todo, c.total, c.preStart]),
    [['m1', 0, 0, 4, 4, 0], ['m2', 0, 1, 5, 6, 0], ['m3', 0, 1, 2, 3, 1]]);
  assert.equal(members.assignedCount(d, 'm3'), 4);
});

test('件数: 担当未定は数える作業があるときだけ最後に足し、担当者がいなければ空', () => {
  const d = project.normalize(sample(TODAY));
  assert.ok(members.statusByOwner(d).every((c) => c.id !== null));
  network.updateTask(d, 't7', { ownerId: null });
  Object.assign(project.findTask(d, 't7'), { startedOn: '2026-09-01', finishedOn: '2026-09-30' });
  assert.ok(members.statusByOwner(d).every((c) => c.id !== null), '使い始める前に終わっていた作業だけなら出さない');
  network.updateTask(d, 't3', { ownerId: null });
  const last = members.statusByOwner(d).pop();
  assert.deepEqual([last.id, last.todo, last.total, last.preStart], [null, 1, 1, 1]);
  d.members = [];
  assert.deepEqual(members.statusByOwner(d), []);
});

test('ODSC: ゴールとマイルストーンだけが持ち、一覧は改行区切りの文字列も受け取る。成功の基準は満たしたかの印を持つ', () => {
  const fixes = [];
  const d = project.normalize({
    tasks: [
      { id: 'g', kind: 'goal', objective: '目的', deliverables: 'A\n\n B \n', successCriteria: ['基準', '', 3, { text: ' 済み ', met: true }, { text: '印が壊れている', met: 'yes' }, { met: true }] },
      { id: 'm', kind: 'milestone' },
      { id: 't', objective: 'タスクには書けない', deliverables: ['X'] }
    ],
    links: [{ from: 't', to: 'm' }, { from: 'm', to: 'g' }]
  }, fixes);
  const [g, m, t] = d.tasks;
  assert.equal(d.schema, project.SCHEMA);
  assert.deepEqual([g.objective, g.deliverables, g.successCriteria], ['目的', ['A', 'B'],
    [{ text: '基準', met: false }, { text: '3', met: false }, { text: '済み', met: true }, { text: '印が壊れている', met: false }]]);
  assert.deepEqual(project.normalize({ tasks: [{ id: 'g', kind: 'goal', successCriteria: 'X\nY' }] }).tasks[0].successCriteria, [{ text: 'X', met: false }, { text: 'Y', met: false }]);
  assert.deepEqual([m.objective, m.deliverables, m.successCriteria], ['', [], []]);
  assert.ok(!('objective' in t) && !('deliverables' in t) && !('successCriteria' in t));
  // 作業が持っていた ODSC は消さずにメモへ移し、直したこととして知らせる（check に出る）
  assert.match(t.note, /目的: タスクには書けない/);
  assert.match(t.note, /- X/);
  assert.deepEqual(fixes.map((f) => f.kind), ['odsc']);
});

test('ODSC: 作業に空の ODSC が付いているだけなら、項目を外すだけでメモも変えず、直したとも知らせない', () => {
  const fixes = [];
  const d = project.normalize({ tasks: [{ id: 't', title: 'T', note: 'メモ', objective: '  ', deliverables: [], successCriteria: [] }] }, fixes);
  assert.equal(d.tasks[0].note, 'メモ');
  assert.ok(!('objective' in d.tasks[0]));
  assert.deepEqual(fixes, []);
});

test('ODSC: 作業 → マイルストーン → 作業と変えても、メモに移した ODSC は重ならない', () => {
  const d = project.normalize({ tasks: [{ id: 'g', kind: 'goal' }, { id: 'm', kind: 'milestone', successCriteria: ['基準'] }], links: [{ from: 'm', to: 'g' }] });
  network.setKind(d, 'm', 'task');
  network.setKind(d, 'm', 'milestone');
  network.setKind(d, 'm', 'task');
  assert.equal(project.findTask(d, 'm').note.match(/^- 基準$/gm).length, 1);
});

test('normalize は 2 回かけても同じ（同期がない差分を出さない）', () => {
  const once = project.normalize({
    tasks: [
      { id: 'g', kind: 'goal', objective: '目的', deliverables: 'A\nA\nB', successCriteria: ['基準', { text: '基準', met: true }] },
      { id: 't', title: 'T', objective: 'o' }
    ],
    links: [{ from: 't', to: 'g' }]
  });
  assert.deepEqual(project.normalize(project.clone(once)), once);
  assert.deepEqual(project.normalize(project.clone(project.normalize(sample(TODAY)))), project.normalize(sample(TODAY)));
});

test('ODSC: 種類を変えてもゴールとマイルストーンの間では残り、タスクにするとメモに移す', () => {
  const d = project.normalize({
    tasks: [
      { id: 'g', kind: 'goal' },
      { id: 'm', kind: 'milestone', note: 'メモ', objective: '目的', deliverables: ['成果物'], successCriteria: ['基準', { text: '済み', met: true }] }
    ],
    links: [{ from: 'm', to: 'g' }]
  });
  const m = project.findTask(d, 'm');
  network.setKind(d, 'm', 'task');
  assert.ok(!('objective' in m) && !('successCriteria' in m));
  for (const part of ['メモ', '目的: 目的', '- 成果物', '- 基準', '- 済み（満たした）']) assert.ok(m.note.includes(part), part);
  network.setKind(d, 'm', 'milestone');
  assert.deepEqual([m.objective, m.deliverables, m.successCriteria], ['', [], []]);
  network.updateTask(d, 'm', { successCriteria: [{ text: '基準', met: true }] });
  network.unlink(d, 'm', 'g');
  network.setKind(d, 'm', 'goal');
  assert.deepEqual(m.successCriteria, [{ text: '基準', met: true }], 'ゴールにしても残る');
});

test('ODSC: マイルストーンをまとめると目的をつなげ、成果物と成功の基準は重ならないよう両方を残す', () => {
  const d = project.normalize({
    tasks: [
      { id: 'g', kind: 'goal' },
      { id: 'a', kind: 'milestone', objective: '目的A', deliverables: ['共通', 'A'], successCriteria: ['基準A', '共通'] },
      { id: 'b', kind: 'milestone', objective: '目的B', deliverables: ['共通', 'B'], successCriteria: [{ text: '共通', met: true }, { text: '基準B', met: true }] }
    ],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }]
  });
  assert.equal(network.mergeTasks(d, 'a', 'b').ok, true);
  const a = project.findTask(d, 'a');
  const same = project.normalize({
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'x', kind: 'milestone', objective: '同じ' }, { id: 'y', kind: 'milestone', objective: '同じ' }],
    links: [{ from: 'x', to: 'g' }, { from: 'y', to: 'g' }]
  });
  network.mergeTasks(same, 'x', 'y');
  assert.equal(project.findTask(same, 'x').objective, '同じ', '同じ目的は 1 つにする');
  assert.deepEqual([a.objective, a.deliverables, a.successCriteria], ['目的A\n目的B', ['共通', 'A', 'B'],
    [{ text: '基準A', met: false }, { text: '共通', met: false }, { text: '基準B', met: true }]]);
});

test('つながり: 段は後続の段 + 1 の最大で、循環している作業は 0。残す作業だけにすると、隠した作業を飛ばしてつなぐ', () => {
  const ids = ['g', 'b', 'a', 'c1', 'c2'];
  const pred = { g: ['b'], b: ['a'], a: [], c1: ['c2'], c2: ['c1'] }, succ = { g: [], b: ['g'], a: ['b'], c1: ['c2'], c2: ['c1'] };
  const lv = network.levels(ids, pred, succ);
  assert.deepEqual([lv.level.g, lv.level.b, lv.level.a, lv.level.c1, lv.level.c2, lv.maxLevel], [0, 1, 2, 0, 0, 2]);
  const doc = { tasks: ['a', 'x', 'y', 'b'].map((id) => ({ id })), links: [{ from: 'a', to: 'x' }, { from: 'x', to: 'y' }, { from: 'y', to: 'b' }, { from: 'a', to: 'b' }] };
  const c = network.contract(doc, { a: true, b: true });
  assert.deepEqual(c.links, [{ from: 'a', to: 'b' }], '本当のつながりがあれば、飛ばしたつながりは足さない');
  assert.deepEqual(c.bridges, {});
  const only = network.contract({ tasks: doc.tasks, links: doc.links.slice(0, 3) }, { a: true, b: true });
  assert.deepEqual([only.links, only.bridges], [[{ from: 'a', to: 'b' }], { 'a>b': true }]);
});

test('計算: 済んだもの（done）は、完了した作業と到達したマイルストーン', () => {
  const doc = project.normalize({ schema: project.SCHEMA, project: { name: 't', startDate: '2026-10-01' }, tasks: [
    { id: 'g', kind: 'goal', title: 'G' }, { id: 'm', kind: 'milestone', title: 'M' }, { id: 'n', kind: 'milestone', title: 'N' },
    { id: 'd', title: 'D', duration: 1, status: 'done' }, { id: 't', title: 'T', duration: 1 }
  ], links: [{ from: 'd', to: 'm' }, { from: 't', to: 'n' }, { from: 'm', to: 'g' }, { from: 'n', to: 'g' }] });
  const an = schedule.analyze(doc, { today: '2026-10-26' });
  assert.deepEqual(['g', 'm', 'n', 'd', 't'].map((id) => an.tasks[id].done), [false, true, false, true, false]);
});

test('番号: 「45」「#45」「＃４５」を数にし、番号で作業を探す', () => {
  assert.equal(project.parseNo('45'), 45);
  assert.equal(project.parseNo(' #45 '), 45);
  assert.equal(project.parseNo('＃４５'), 45, '全角でもよい');
  assert.equal(project.parseNo('# 7'), 7);
  for (const bad of ['', '#', 'abc', '4.5', '-3', '#45a', null, undefined]) assert.equal(project.parseNo(bad), null, String(bad));
  const doc = project.normalize(sample(TODAY));
  const t = doc.tasks[2];
  assert.equal(project.findByNo(doc, project.parseNo('#' + t.no)), t);
  assert.equal(project.findByNo(doc, 9999), null, 'ない番号');
  assert.equal(project.findByNo(doc, null), null, '番号の形でなかったもの');
});

test('並び順: ファイルの中の作業とつながりの並び順を入れ替えても、計画・見込み・チェーン・固定日の比べは変わらない', () => {
  const baseline = require('../src/domain/baseline');
  let seed = 41;
  const rnd = () => { seed = seed * 48271 % 2147483647; return seed / 2147483647; }; // 掛け算が 2^53 を越えない（値が重ならない）
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const sd = '2026-11-02';
  const key = (an) => JSON.stringify([Object.keys(an.tasks).sort().map((id) => {
    const r = an.tasks[id];
    return [id, r.start, r.finish, r.fStart, r.fFinish, r.critical, r.milestoneBuffer, !!r.gap];
  }), an.chain, an.resourceLinks.map((l) => l.from + '>' + l.to).sort(), an.feeding.map((f) => f.from + '>' + f.to + ':' + f.buffer).sort(),
  an.deadlines.map((x) => [x.id, x.state, x.over]), an.progress.bufferUsed, an.span,
  // 知らせ（文と並び）と担当の重なりの一覧も、並び順に依らない
  an.warnings.map((w) => w.text + '|' + (w.ids || []).join()), an.overloads.map((o) => o.ownerId + ':' + o.ids.join())]);
  let compared = 0;
  for (let n = 0; n < 250; n++) {
    const nodes = [], count = 5 + Math.floor(rnd() * 9);
    for (let i = 0; i < count; i++) {
      if (i > 0 && i < count - 1 && rnd() < 0.3) {
        nodes.push({ id: 'ms' + i, no: i + 2, kind: 'milestone', title: 'M', fixedOn: rnd() < 0.6 ? '2026-11-' + String(5 + Math.floor(rnd() * 15)).padStart(2, '0') : null });
        continue;
      }
      const status = pick(['todo', 'todo', 'todo', 'doing', 'done']);
      const t = { id: 't' + i, no: i + 2, title: 'T', duration: pick([0, 1, 2, 2, 3, 4]), ownerId: rnd() < 0.85 ? pick(['m1', 'm2', 'm3']) : null, status };
      if (status === 'doing') Object.assign(t, { startedOn: sd, remaining: pick([1, 2, 3]) });
      if (status === 'done') Object.assign(t, { startedOn: sd, finishedOn: pick([sd, '2026-11-03']), actual: 1 });
      nodes.push(t);
    }
    const links = [];
    nodes.forEach((x, i) => {
      const later = nodes.slice(i + 1);
      if (rnd() > 0.05) links.push({ from: x.id, to: later.length && rnd() < 0.75 ? pick(later).id : 'g' }); // ときどきゴールにつながらない作業（知らせが出る）
      if (later.length > 1 && rnd() < 0.3) links.push({ from: x.id, to: pick(later).id });
    });
    const tasks = [{ id: 'g', no: 1, kind: 'goal', title: 'G', fixedOn: rnd() < 0.6 ? '2026-12-' + String(1 + Math.floor(rnd() * 25)).padStart(2, '0') : null }].concat(nodes);
    const proj = { name: 'x', startDate: sd, bufferRatio: 0.5, nonWorking: rnd() < 0.5 ? NO_HOLIDAYS : { weekends: true, national: true }, leveling: rnd() < 0.85 };
    const today = pick([sd, '2026-11-04', '2026-11-09']);
    const make = (ts, ls) => project.normalize(JSON.parse(JSON.stringify({ schema: project.SCHEMA, project: proj,
      members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }, { id: 'm3', name: 'C' }], tasks: ts, links: ls })));
    let bl = null;
    if (rnd() < 0.3) { // 確定した計画（実行中）も混ぜる
      const p = make(tasks.map((t) => t.kind ? t : Object.assign({}, t, { status: 'todo', startedOn: null, finishedOn: null, remaining: null })), links);
      bl = baseline.create(p, schedule.analyze(p, { today: sd }), sd);
    }
    const run = (ts, ls) => { const d = make(ts, ls); if (bl) baseline.commit(d, JSON.parse(JSON.stringify(bl))); return schedule.analyze(d, { today }); };
    const first = run(tasks, links);
    if (first.cycle) continue;
    compared++;
    const want = key(first);
    for (let k = 0; k < 4; k++) {
      assert.equal(key(run(shuffle(tasks), shuffle(links))), want, '計画 ' + n + '（' + JSON.stringify({ proj, tasks, links, today, executing: !!bl }) + '）');
    }
  }
  assert.ok(compared > 200);
});

test('山崩し: ゴールから遡って置くとき、同じ担当で同じ日数の作業が同じ後続を待てば、前に長い流れを持つほうを後ろに置く。同じなら番号の小さいほうが先に始まる', () => {
  const doc = (tasks, links) => project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_HOLIDAYS },
    members: [{ id: 'm1', name: '佐藤' }], tasks, links });
  // p(3) → x(2, 佐藤) → g、y(2, 佐藤) → g。x のほうが前に長い流れ（5 日）を持つので後ろに置く。
  // x の番号（#2）を y（#3）より小さくしてあるので、番号だけで決めると x が先に始まり、チェーンは p → x → y の 7 日になる
  let an = schedule.analyze(doc([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'x', title: 'X', duration: 2, ownerId: 'm1' }, { id: 'y', title: 'Y', duration: 2, ownerId: 'm1' },
    { id: 'p', title: 'P', duration: 3 }], [{ from: 'p', to: 'x' }, { from: 'x', to: 'g' }, { from: 'y', to: 'g' }]), { today: TODAY });
  assert.deepEqual([an.tasks.x.start, an.tasks.y.start, an.chainLength], [3, 1, 5]);
  // 前の流れが同じなら、番号の小さいほう（#2 の a）が先に始まる。内部の ID の文字の順（0.14.0 の決め手。a が後ろに置かれた）には依らない
  an = schedule.analyze(doc([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 2, ownerId: 'm1' }, { id: 'b', title: 'B', duration: 2, ownerId: 'm1' }],
    [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }]), { today: TODAY });
  assert.ok(an.tasks.a.start < an.tasks.b.start);
});

test('合流バッファ: 一覧は合流先の開始が早い順に並び、合流の長さ（feedLength）を作業に付ける', () => {
  // c1(4) → c2(4) → c3(4) → g、f1(1) → c2、f2(1) → c3。f2 を先に並べても、合流先の早い f1 が先
  const d = project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_HOLIDAYS }, members: [],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'f2', title: 'F2', duration: 1 }, { id: 'f1', title: 'F1', duration: 1 },
      { id: 'c1', title: 'C1', duration: 4 }, { id: 'c2', title: 'C2', duration: 4 }, { id: 'c3', title: 'C3', duration: 4 }],
    links: [{ from: 'c1', to: 'c2' }, { from: 'c2', to: 'c3' }, { from: 'c3', to: 'g' }, { from: 'f1', to: 'c2' }, { from: 'f2', to: 'c3' }] });
  const an = schedule.analyze(d, { today: TODAY });
  assert.deepEqual(an.feeding.map((f) => f.from + '>' + f.to), ['f1>c2', 'f2>c3']);
  assert.deepEqual([an.tasks.f1.feedLength, an.tasks.c2.feedLength], [1, 0]);
});

test('マイルストーンまでのチェーン: そこまでの最も長い流れの作業とつながり。同じ長さの流れはすべて含め、マイルストーンの後ろは含めない', () => {
  // g ← ms ← a(3) ← b(2)、ms ← c(5)、ms ← d(1)、g ← e(9)
  const d = project.normalize({
    schema: 2,
    project: { name: 't', bufferRatio: 0.5, nonWorking: NO_HOLIDAYS },
    tasks: [
      { id: 'g', kind: 'goal' }, { id: 'ms', kind: 'milestone' },
      { id: 'a', duration: 3 }, { id: 'b', duration: 2 }, { id: 'c', duration: 5 }, { id: 'd', duration: 1 }, { id: 'e', duration: 9 }
    ],
    links: [{ from: 'ms', to: 'g' }, { from: 'a', to: 'ms' }, { from: 'b', to: 'a' }, { from: 'c', to: 'ms' }, { from: 'd', to: 'ms' }, { from: 'e', to: 'g' }]
  });
  const c = schedule.analyze(d, { today: TODAY }).tasks.ms.msChain;
  assert.equal(c.length, 5);
  assert.deepEqual(c.ids.slice().sort(), ['a', 'b', 'c', 'ms']);
  assert.deepEqual(c.links.map((l) => l.from + '>' + l.to).sort(), ['a>ms', 'b>a', 'c>ms']);
  assert.ok(c.links.every((l) => !l.resource));
  assert.equal(schedule.analyze(d, { today: TODAY }).tasks.g.msChain, undefined, 'ゴールには付けない');
});

test('マイルストーンまでのチェーン: 山崩しのリソース依存も流れに入れ、そのつながりに印を付ける。流れが 0 日なら付けない', () => {
  const d = project.normalize({
    schema: 2,
    project: { name: 't', bufferRatio: 0.5, nonWorking: NO_HOLIDAYS },
    members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'ms', kind: 'milestone' }, { id: 'x', duration: 3, ownerId: 'm1' }, { id: 'y', duration: 2, ownerId: 'm1' }],
    links: [{ from: 'ms', to: 'g' }, { from: 'x', to: 'ms' }, { from: 'y', to: 'ms' }]
  });
  const c = schedule.analyze(d, { today: TODAY }).tasks.ms.msChain;
  assert.equal(c.length, 5);
  assert.equal(c.links.filter((l) => l.resource).length, 1);

  const z = project.normalize({ schema: 2, tasks: [{ id: 'g', kind: 'goal' }, { id: 'ms', kind: 'milestone' }], links: [{ from: 'ms', to: 'g' }] });
  assert.equal(schedule.analyze(z, { today: TODAY }).tasks.ms.msChain, undefined);
});
