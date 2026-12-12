'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const network = require('../src/domain/network');
const schedule = require('../src/domain/schedule');
const baseline = require('../src/domain/baseline');
const sample = require('../src/infrastructure/sample-project');
const { createProjectService } = require('../src/application/project-service');

const NO_HOLIDAYS = { weekends: false, national: false };

function chainDoc() {
  // g ← a(3) ← b(2)、g ← c(1)。開始日 10/1、休みなし
  return project.normalize({
    schema: 2,
    project: { name: 't', bufferRatio: 0.5, startDate: '2026-10-01', nonWorking: NO_HOLIDAYS },
    tasks: [
      { id: 'g', kind: 'goal', title: 'G' },
      { id: 'a', title: 'A', duration: 3 },
      { id: 'b', title: 'B', duration: 2 },
      { id: 'c', title: 'C', duration: 1 }
    ],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'g' }]
  });
}

/** 今日 today で確定した文書を返す */
function committed(d, today) {
  const an = schedule.analyze(d, { today });
  baseline.commit(d, baseline.create(d, an, today));
  return d;
}

test('確定した日は、計画中と同じ計画になり、バッファ消費は 0', () => {
  const d = chainDoc();
  const before = schedule.analyze(d, { today: '2026-10-05' });
  committed(d, '2026-10-05');
  const r = schedule.analyze(d, { today: '2026-10-05' });
  assert.equal(r.mode, 'execution');
  assert.deepEqual([r.chainLength, r.projectBuffer, r.dates.end], [before.chainLength, before.projectBuffer, before.dates.end]);
  assert.deepEqual([r.tasks.b.start, r.tasks.a.finish], [4, 9]);
  assert.equal(r.progress.bufferUsed, 0);
  assert.equal(d.project.baseline.end, before.dates.end);
  assert.deepEqual(d.project.baseline.days, { a: 3, b: 2, c: 1 });
});

test('実行中: 日が過ぎても計画は動かず、進まなければバッファを消費する', () => {
  const d = committed(chainDoc(), '2026-10-05');
  const r = schedule.analyze(d, { today: '2026-10-08' }); // 3 日たっても何も始めていない
  assert.deepEqual([r.tasks.b.start, r.tasks.a.finish], [4, 9]); // 計画はそのまま
  assert.equal(r.dates.end, d.project.baseline.end);
  assert.equal(r.progress.bufferUsed, 3);
});

test('実行中: 早く終われば計画より早い（マイナスの消費）', () => {
  const d = committed(chainDoc(), '2026-10-05');
  network.updateTask(d, 'b', { status: 'done', startedOn: '2026-10-05', finishedOn: '2026-10-05' });
  const r = schedule.analyze(d, { today: '2026-10-06' });
  assert.equal(r.tasks.a.fStart, 5); // b の次の日から a を始められる
  assert.equal(r.progress.bufferUsed, -1);
  assert.equal(r.chainLength, 5); // 確定した計画のチェーンは変わらない
});

test('実行中: 見積を変えても計画とバッファは動かず、知らせる。足した作業は見積で入れる', () => {
  const d = committed(chainDoc(), '2026-10-05');
  network.updateTask(d, 'a', { duration: 6 });
  const t = network.addTask(d, { title: 'D', duration: 2 });
  network.link(d, t.id, 'g');
  const r = schedule.analyze(d, { today: '2026-10-05' });
  assert.equal(r.chainLength, 5);
  assert.equal(r.projectBuffer, 2.5);
  assert.deepEqual(r.baseline.changed, ['a']);
  assert.deepEqual(r.baseline.added, [t.id]);
  assert.equal(r.tasks[t.id].days, 2);
  assert.ok(r.warnings.some((w) => /見積を変えた未着手の作業が 1 件/.test(w.text)));
  assert.ok(r.warnings.some((w) => /確定後に足した作業が 1 件/.test(w.text)));
  // 見込みは新しい見積（未着手の残り = 見積）で出るので、遅れが消費として見える
  assert.equal(r.progress.bufferUsed, 3);
});

test('実行中: 作業を消しても約束は動かず、計画の完了予定だけが動いたことを知らせる', () => {
  const d = committed(chainDoc(), '2026-10-05');
  const promised = d.project.baseline.end;
  network.removeTask(d, 'b');
  const r = schedule.analyze(d, { today: '2026-10-05' });
  assert.equal(r.baseline.end, promised, '約束の完了日は確定時のまま');
  assert.deepEqual([r.baseline.chainLength, r.baseline.projectBuffer], [5, 2.5], '約束のチェーンとバッファも確定時のまま');
  assert.ok(r.dates.end < promised, '計画の完了予定は早まる');
  assert.equal(r.baseline.endMoved, true);
  assert.ok(r.warnings.some((w) => /確定時（.*）から .* に動いています/.test(w.text)));
});

test('実行中: 合流バッファのためにチェーンの開始を遅らせた計画でも、確定した日の消費は 0', () => {
  const d = project.normalize(sample('2026-10-12'));
  d.project.leveling = true;
  committed(d, '2026-10-12');
  const r = schedule.analyze(d, { today: '2026-10-12' });
  assert.ok(r.offset > 0);
  assert.equal(r.progress.bufferUsed, 0);
});

test('計画中に戻すと、今日から組み直す', () => {
  const d = committed(chainDoc(), '2026-10-05');
  baseline.release(d);
  const r = schedule.analyze(d, { today: '2026-10-08' });
  assert.equal(r.mode, 'planning');
  assert.equal(r.tasks.b.start, 7);
  assert.equal(r.progress.bufferUsed, 0);
  assert.equal(d.project.baselineHistory.length, 1); // 記録は残る
});

test('確定した計画の読み込み: 正しくない値は計画中、ない作業の日数は捨てる', () => {
  const raw = chainDoc();
  raw.project.baseline = { committedOn: '2026-10-05', days: { a: 3, zz: 9, b: -1 }, end: '2026-13-01', chainLength: 5 };
  raw.project.baselineHistory = [{ committedOn: 'x' }, { committedOn: '2026-10-05', end: '2026-10-12' }];
  const d = project.normalize(JSON.parse(JSON.stringify(raw)));
  assert.deepEqual(d.project.baseline.days, { a: 3 });
  assert.equal(d.project.baseline.end, null);
  assert.equal(d.project.baselineHistory.length, 1);
  raw.project.baseline = { days: {} };
  assert.equal(project.normalize(JSON.parse(JSON.stringify(raw))).project.baseline, null);
});

test('ユースケース: 確定・確定し直し・計画中に戻すは元に戻せる', () => {
  let day = '2026-10-05';
  const s = createProjectService({ doc: chainDoc(), today: () => day });
  const r = s.commitPlan();
  assert.equal(r.ok, true);
  assert.equal(r.again, false);
  assert.equal(s.analysis().mode, 'execution');
  day = '2026-10-07';
  assert.equal(s.commitPlan().again, true);
  assert.equal(s.current().project.baseline.committedOn, '2026-10-07');
  assert.equal(s.current().project.baselineHistory.length, 2);
  s.releasePlan();
  assert.equal(s.analysis().mode, 'planning');
  s.undo();
  assert.equal(s.analysis().mode, 'execution');
  s.undo();
  s.undo();
  assert.equal(s.current().project.baseline, null);
});

test('ユースケース: 循環しているときは確定できない', () => {
  const d = chainDoc();
  d.links.push({ from: 'a', to: 'b' });
  const s = createProjectService({ doc: d, today: () => '2026-10-05' });
  assert.equal(s.commitPlan().ok, false);
  assert.equal(s.current().project.baseline, null);
});

test('実行中に分けた・まとめた作業は、確定時の日数を外して見積で計画する', () => {
  const s = createProjectService({ doc: chainDoc(), today: () => '2026-10-05' });
  s.commitPlan();
  const days = () => s.current().project.baseline.days;
  assert.deepEqual(Object.keys(days()).sort(), ['a', 'b', 'c']);
  s.splitTask('a', 'serial');
  assert.deepEqual(Object.keys(days()).sort(), ['b', 'c'], '分けた作業だけ外す');
  s.mergeTasks('b', 'c');
  assert.deepEqual(Object.keys(days()), [], 'まとめた 2 つとも外す');
  assert.equal(s.current().project.baseline.end !== null, true, '約束の完了日は残る');
});
