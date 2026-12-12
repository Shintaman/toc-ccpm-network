'use strict';
// サマリー（ゴールとマイルストーンの線、担当者別の進捗）
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const network = require('../src/domain/network');
const schedule = require('../src/domain/schedule');
const baseline = require('../src/domain/baseline');
const sample = require('../src/infrastructure/sample-project');
const { createViewContext } = require('../src/presentation/view-context');
const G = require('../src/presentation/gantt-parts');
const SV = require('../src/presentation/summary-view');
const TV = require('../src/presentation/timeline-view');
const RV = require('../src/presentation/resource-view');
const header = require('../src/presentation/header');
const fmt = require('../src/presentation/format');

const TODAY = '2026-10-12';
function ctxOf(d, today, sel) { today = today || TODAY; return createViewContext(d, schedule.analyze(d, { today }), sel || null, today); }
const svgOf = (d, today, sel) => SV.render(ctxOf(d, today, sel)).svg;
const NO_OFF = { weekends: false, national: false };
function plain(startDate, nonWorking, tasks, links) {
  return project.normalize({ schema: 2, project: { name: 'x', startDate, bufferRatio: 0.5, nonWorking }, tasks, links });
}
/** <rect class="cls" ...> の属性 */
function rectOf(svg, cls) {
  const m = svg.match(new RegExp('<rect class="' + cls + '"([^>]*)>'));
  if (!m) return null;
  const a = {};
  m[1].replace(/(\w+)="([^"]*)"/g, (_, k, v) => { a[k] = Number(v); });
  return a;
}
/** <text class="cls" x y>中身</text> を { x, y, text } で（最初に当てはまるもの） */
function textOf(svg, cls, startsWith) {
  for (const m of svg.matchAll(new RegExp('<text class="' + cls + '" x="([^"]+)" y="([^"]+)"[^>]*>([^<]*)</text>', 'g'))) {
    if (!startsWith || m[3].startsWith(startsWith)) return { x: Number(m[1]), y: Number(m[2]), text: m[3] };
  }
  return null;
}
/** 担当者別の進捗の件数と率（空白の種類は問わない） */
const progressTexts = (svg) => [...svg.matchAll(/<text class="sm-pg-n"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1].replace(/\s+/g, ' '));

test('サマリー: ゴールの線は前提の最も早い開始からチェーンの終わりまで、続けて PB。マイルストーンは 1 行ずつ', () => {
  const d0 = project.normalize(sample(TODAY));
  project.findTask(d0, 'ms1').fixedOn = null; // 固定日のマイルストーンバッファは test/fixed-date.test.js で見る
  const ctx = ctxOf(d0), an = ctx.an;
  const rows = SV.rowsOf(ctx);
  assert.deepEqual(rows.map((r) => r.id), ['g1', 'ms1']); // 合流バッファの行は出さない
  const [g, ms] = rows;
  assert.deepEqual([g.kind, g.crit, g.start, g.end, g.at], ['goal', true, 0, 22, 30.5]);
  assert.deepEqual(g.buffer, { kind: 'PB', from: 22, to: 30.5, days: 8.5, into: null, feeding: null });
  assert.deepEqual([ms.kind, ms.crit, ms.start, ms.end], ['milestone', true, 0, 14]);
  assert.equal(ms.buffer, null); // チェーン上のマイルストーンに合流バッファはない
  const svg = SV.render(ctx).svg;
  assert.match(svg, /class="sm-line goal crit"/);
  assert.ok(svg.includes('>PB ' + an.projectBuffer + '日<'));
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
});

test('サマリー: チェーンに合流するマイルストーンは、合流バッファを続けて描く。行は遠い順（終わりの遅いものを上）', () => {
  const d = project.normalize(sample(TODAY));
  network.setKind(d, 't2', 'milestone');
  project.findTask(d, 'ms1').fixedOn = null; // 固定日のあるマイルストーンは上にまとめるので、遠い順は固定日のない同士で見る
  const ctx = ctxOf(d), an = ctx.an;
  const rows = SV.rowsOf(ctx);
  assert.deepEqual(rows.map((r) => r.id), ['g1', 't2', 'ms1']); // t2 は g1 の手前で合流、ms1 はチェーンの途中
  const ms = rows[1], fb = an.feeding.find((f) => f.from === 't2');
  assert.equal(ms.buffer.into, 'g1');
  assert.equal(ms.buffer.days, fb.buffer);
  assert.equal(ms.buffer.to, an.tasks.g1.fStart); // 合流先の見込みの開始の手前
  assert.equal(ms.buffer.from, ms.buffer.to - fb.buffer);
  assert.ok(SV.render(ctx).svg.includes('>FB ' + fb.buffer + '日<'));
});

test('サマリー: 行はゴール → 固定日のあるマイルストーン → 固定日のないマイルストーンの順。その中は遠い順', () => {
  const d = project.normalize(sample(TODAY));
  network.setKind(d, 't2', 'milestone'); // t2 は g1 の手前で合流するので、ms1 より遠い
  project.findTask(d, 'ms1').fixedOn = null;
  assert.deepEqual(SV.rowsOf(ctxOf(d)).map((r) => r.id), ['g1', 't2', 'ms1']);
  // ゴールより遠い固定日のマイルストーンでも、ゴールが上
  project.findTask(d, 'ms1').fixedOn = '2026-12-31';
  assert.deepEqual(SV.rowsOf(ctxOf(d)).map((r) => r.id), ['g1', 'ms1', 't2']);
  // 固定日のあるマイルストーンは、固定日のないもの（t2）より近くても上に来る（ms1 の終わり 20 < t2 の終わり 22）
  project.findTask(d, 'ms1').fixedOn = '2026-11-02';
  let rows = SV.rowsOf(ctxOf(d));
  assert.ok(rows[1].buffer.to < rows[2].buffer.to);
  assert.deepEqual(rows.map((r) => r.id), ['g1', 'ms1', 't2']);
  // 同じまとまりの中は、◆ でなくバッファの終わりで比べる（ms1 は ◆ 14 < t2 の ◆ 19.5 でも、MB の終わり 25 > 23 なので上）
  project.findTask(d, 'ms1').fixedOn = '2026-11-10';
  project.findTask(d, 't2').fixedOn = '2026-11-06';
  rows = SV.rowsOf(ctxOf(d));
  assert.deepEqual(rows.map((r) => [r.id, r.at, r.buffer.to]), [['g1', 30.5, 30.5], ['ms1', 14, 25], ['t2', 19.5, 23]]);
});

test('サマリー: ゴールが 2 つあれば、どちらもマイルストーンより上で、その中は遠い順', () => {
  // g2（近い。チェーンにない）を先に並べても、チェーンのゴール g1 が上
  const d = project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: { weekends: false, national: false } }, members: [],
    tasks: [{ id: 'g2', kind: 'goal', title: 'G2' }, { id: 'g1', kind: 'goal', title: 'G1' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-12-31' },
      { id: 'a', title: 'A', duration: 5 }, { id: 'b', title: 'B', duration: 2 }],
    links: [{ from: 'a', to: 'g1' }, { from: 'b', to: 'g2' }, { from: 'b', to: 'm' }] });
  assert.deepEqual(SV.rowsOf(ctxOf(d)).map((r) => r.id), ['g1', 'g2', 'm']);
});

test('サマリー: 休みをまたいでも、チェーンの線と PB はすき間なくつながり、日程と同じ位置に PB を置く', () => {
  // 月曜から 5 日の作業は金曜に終わり、PB は土日をはさんで続く
  const d = plain('2026-10-19', { weekends: true, national: false },
    [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 5 }], [{ from: 'a', to: 'g' }]);
  const ctx = ctxOf(d, '2026-10-19'), svg = SV.render(ctx).svg;
  const line = rectOf(svg, 'sm-line goal crit'), pb = rectOf(svg, 'buf-rect');
  assert.equal(pb.x, line.x + line.width);
  assert.equal(pb.x, rectOf(TV.render(ctx).svg, 'buf-rect').x);
});

test('サマリー: 遅れが約束の完了を越えると、線は◆の先まで伸び、◆の日付は上へ、線の先に見込みを出す', () => {
  const d = project.normalize(sample(TODAY));
  baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: TODAY }), TODAY));
  project.findTask(d, 't6').remaining = 30;
  const ctx = ctxOf(d, '2026-10-20'), an = ctx.an, g = SV.rowsOf(ctx)[0];
  assert.ok(an.progress.projected > an.span);
  assert.equal(g.end, an.progress.projected);
  assert.deepEqual([g.buffer.from, g.buffer.to], [an.chainEnd, an.span]); // バッファは計画の位置のまま
  const svg = SV.render(ctx).svg, S = G.scale(ctx);
  assert.match(svg, /class="proj-line late"/);
  const line = rectOf(svg, 'sm-line goal crit');
  assert.ok(line.x + line.width > S.xe(an.span)); // ◆より右まで伸びる
  const promise = textOf(svg, 'sm-date end', '約束 ');
  assert.equal(promise.text, '約束 ' + fmt.date(an.dates.end));
  assert.ok(promise.y > line.y + line.height && promise.x > S.xe(an.span)); // 線の下、◆の右
  assert.equal(textOf(svg, 'sm-date end late').text, '見込み ' + fmt.date(an.progress.projectedEnd));
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
});

test('サマリー: 短い計画で長いゴール名でも、約束の日付はゴール名と重ならない', () => {
  const d = plain('2026-10-19', NO_OFF,
    [{ id: 'g', kind: 'goal', title: '本番環境へのリリースが完了している' }, { id: 'a', title: 'リリース作業', duration: 2 }], [{ from: 'a', to: 'g' }]);
  baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: '2026-10-19' }), '2026-10-19'));
  network.updateTask(d, 'a', { status: 'doing', startedOn: '2026-10-19', remaining: 2 });
  const ctx = ctxOf(d, '2026-10-22'), svg = SV.render(ctx).svg;
  assert.ok(ctx.an.progress.projected > ctx.an.span);
  const name = { y: Number(svg.match(/<text class="sm-label" x="[^"]+" y="([^"]+)"/)[1]) }, promise = textOf(svg, 'sm-date end', '約束 ');
  assert.ok(promise);
  assert.ok(promise.y - 11 > name.y, 'ゴール名（線の上）より下の段に置く');
});

test('サマリー: 計画中は毎回組み直すので、遅れてもゴールの線は◆を越えない', () => {
  const d = project.normalize(sample(TODAY));
  project.findTask(d, 't6').remaining = 30;
  d.project.leveling = true;
  const ctx = ctxOf(d, '2026-10-20'), g = SV.rowsOf(ctx)[0];
  assert.ok(g.end <= g.at);
  assert.doesNotMatch(SV.render(ctx).svg, />約束 /);
});

test('サマリー: 計画より早まれば、ゴールの線は見込みの完了で止まる', () => {
  const d = plain('2026-10-01', NO_OFF,
    [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 3 }, { id: 'b', title: 'B', duration: 2 }, { id: 'c', title: 'C', duration: 1 }],
    [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'g' }]);
  baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: '2026-10-05' }), '2026-10-05'));
  network.updateTask(d, 'b', { status: 'done', startedOn: '2026-10-05', finishedOn: '2026-10-05' });
  const ctx = ctxOf(d, '2026-10-06'), an = ctx.an, g = SV.rowsOf(ctx)[0];
  assert.ok(an.progress.projected < an.chainEnd);
  assert.equal(g.end, an.progress.projected);
  const line = rectOf(SV.render(ctx).svg, 'sm-line goal crit'), S = G.scale(ctx);
  assert.equal(line.x + line.width, S.xe(an.progress.projected));
});

test('サマリー: チェーンにつながっていないゴールは、そのゴールの日付を出す', () => {
  const d = plain('2026-10-19', NO_OFF,
    [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 5 }, { id: 'h', kind: 'goal', title: 'H' }, { id: 'b', title: 'B', duration: 1 }],
    [{ from: 'a', to: 'g' }, { from: 'b', to: 'h' }]);
  const ctx = ctxOf(d, '2026-10-19'), an = ctx.an;
  const h = SV.rowsOf(ctx).find((r) => r.id === 'h');
  assert.deepEqual([h.crit, h.buffer, h.end], [false, null, an.tasks.h.fFinish]);
  const tip = SV.render(ctx).svg.match(/data-node="h"><title>([^<]*)<\/title>/)[1];
  assert.match(tip, new RegExp('見込み ' + require('../src/presentation/format').date(an.tasks.h.fFinishDate).replace(/[()]/g, '\\$&')));
  assert.doesNotMatch(tip, /完了予定|約束/);
});

test('サマリー: ゴールなし・循環・開始日なし・選択・到達でも描ける', () => {
  const noGoal = project.normalize(sample(TODAY));
  network.setKind(noGoal, 'g1', 'task');
  assert.match(svgOf(noGoal), /ゴールがありません/);

  const cyc = project.normalize(sample(TODAY));
  cyc.links.push({ from: 'g1', to: 't7' });
  assert.match(svgOf(cyc), /循環しているため/);

  const noStart = project.normalize(sample(TODAY));
  noStart.project.startDate = null;
  const s = svgOf(noStart);
  assert.match(svgOf(project.normalize(sample(TODAY))), /\d+\/\d+\(/); // 開始日があれば日付が出る
  assert.doesNotMatch(s, /\d+\/\d+\(/); // 開始日がなければ出せない
  assert.match(s, />PB \d/);
  assert.doesNotMatch(s, /NaN|undefined|Infinity/);

  const d = project.normalize(sample(TODAY));
  assert.match(svgOf(d, TODAY, { kind: 'task', id: 'g1' }), /class="nodeg sm selected" data-node="g1"/);
  network.updateTask(d, 't5', { status: 'done' });
  network.updateTask(d, 't12', { status: 'done' });
  assert.match(svgOf(d), /class="ms-mark reached"/);
});

test('サマリー: 担当者別の進捗は完了/作業中/未着手の件数と、完了 ÷ 受け持ったタスクの率', () => {
  const d = project.normalize(sample(TODAY));
  d.members.push({ id: 'm9', name: '新人' });
  let svg = svgOf(d);
  assert.match(svg, /担当者別の進捗/);
  // 佐藤・田中・鈴木・新人（受け持ちなし）
  assert.deepEqual(progressTexts(svg), ['0/0/4 0%', '0/1/5 0%', '1/1/2 25%', '受け持ちなし']);
  assert.match(svg, /<title>新人: 受け持ちなし<\/title>/);
  // 担当未定の作業があれば最後に
  network.updateTask(d, 't3', { ownerId: null });
  svg = svgOf(d);
  assert.match(svg, /<g class="sm-pg unassigned"><title>担当未定: 完了 0件・作業中 0件・未着手 1件/);
  // 担当者を登録していなければ欄ごと出さない
  d.members = [];
  d.tasks.forEach((t) => { t.ownerId = null; });
  assert.doesNotMatch(svgOf(d), /担当者別の進捗/);
});

test('サマリー: 使い始める前に終わっていた作業は、進捗の件数にもヘッダーの完了にも数えない', () => {
  const d = project.normalize(sample(TODAY));
  Object.assign(project.findTask(d, 't7'), { startedOn: '2026-09-01', finishedOn: '2026-09-30' }); // 開始日より前に完了
  const ctx = ctxOf(d);
  assert.ok(ctx.an.tasks.t7.preStart);
  const svg = SV.render(ctx).svg;
  assert.equal(progressTexts(svg)[2], '0/1/2 0%'); // 鈴木: t7 を除いて 3 件
  const h = header.metrics(ctx.an);
  assert.match(h, /title="使い始める前に終わっていた作業 1 件は数えていません"/);
  assert.match(h, />0<small>\/13<\/small>/);
  assert.doesNotMatch(header.metrics(ctxOf(project.normalize(sample(TODAY))).an), /使い始める前/);
});

test('サマリー: 行の説明に成功の基準と、満たした数を出す', () => {
  const d = project.normalize(sample(TODAY));
  const goal = d.tasks.find((t) => t.kind === 'goal');
  goal.successCriteria = [{ text: '基準その1', met: false }, { text: '基準その2', met: true }];
  const tipOf = (id) => svgOf(d).match(new RegExp('data-node="' + id + '"><title>([^<]*)</title>'))[1];
  const tip = tipOf(goal.id);
  assert.ok(tip.includes('1 / 2 満たした'));
  assert.ok(tip.includes('☐ 基準その1'));
  assert.ok(tip.includes('☑ 基準その2'));
  goal.successCriteria = [];
  assert.ok(!tipOf(goal.id).includes('成功の基準'), '基準がなければ出さない');
});

test('完了日の見せ方: 計画中は完了予定、実行中は約束の完了日、計画が動いたら計画の完了予定も並べる（上部の指標・サマリー）', () => {
  const chainDoc = (startDate) => plain(startDate, NO_OFF,
    [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 3 }, { id: 'b', title: 'B', duration: 2 }, { id: 'c', title: 'C', duration: 1 }],
    [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'g' }]);
  const commit = (d) => { baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: '2026-10-05' }), '2026-10-05')); return d; };
  const metricsOf = (d) => Object.fromEntries([...header.metrics(schedule.analyze(d, { today: '2026-10-05' }))
    .matchAll(/<span class="k">([^<]+)<\/span><span class="v">(.*?)<\/span><\/div>/g)].map((m) => [m[1], m[2]]));
  const tipOf = (d) => SV.render(ctxOf(d, '2026-10-05')).svg.match(/data-node="g"><title>([^<]*)<\/title>/)[1];

  const planning = chainDoc('2026-10-01');
  assert.ok('完了予定' in metricsOf(planning));
  assert.ok(!('約束の完了日' in metricsOf(planning)) && !('計画の完了予定' in metricsOf(planning)));
  assert.match(tipOf(planning), /\n完了予定 /);
  assert.doesNotMatch(tipOf(planning), /約束/);

  const committed = commit(chainDoc('2026-10-01')), promised = fmt.date(committed.project.baseline.end);
  assert.equal(metricsOf(committed)['約束の完了日'], promised);
  assert.ok(!('計画の完了予定' in metricsOf(committed)), '動いていなければ出さない');
  assert.match(tipOf(committed), new RegExp('約束の完了日 ' + promised.replace(/[()]/g, '\\$&')));
  assert.doesNotMatch(tipOf(committed), /計画の完了予定/);

  network.removeTask(committed, 'b'); // チェーン上の作業を消すと、計画の完了予定だけが早まる
  const moved = metricsOf(committed);
  assert.equal(moved['約束の完了日'], promised, '約束は動かない');
  assert.ok(moved['計画の完了予定'] && moved['計画の完了予定'] !== promised);
  assert.match(tipOf(committed), /約束の完了日 .*\n計画の完了予定 /);

  const undated = commit(chainDoc(null)); // 開始日がないまま確定した
  assert.equal(undated.project.baseline.end, null);
  assert.equal(metricsOf(undated)['約束の完了日'], '—');
  assert.match(metricsOf(undated)['計画の完了予定'], /日後/);
});

test('サマリー: 確定後に計画が約束から動いたら、◆の日付は「計画」と書き分ける', () => {
  const d = project.normalize(sample(TODAY));
  baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: TODAY }), TODAY));
  const an0 = schedule.analyze(d, { today: TODAY });
  const crit = d.tasks.find((t) => t.kind === 'task' && t.status === 'todo' && an0.tasks[t.id].critical && t.id !== 't6');
  network.removeTask(d, crit.id);
  project.findTask(d, 't6').remaining = 30; // 見込みが◆を越える
  const ctx = ctxOf(d, '2026-10-20'), svg = SV.render(ctx).svg;
  assert.ok(ctx.an.baseline.endMoved);
  assert.equal(textOf(svg, 'sm-date end', '計画 ').text, '計画 ' + fmt.date(ctx.an.dates.end));
  assert.equal(textOf(svg, 'sm-date end', '約束 '), null);
});

test('横の縮尺: 週・月は 1 日の幅を縮め、目盛りは週なら月曜、月なら月初めに付ける。位置は縮尺に比例する', () => {
  const d = plain(TODAY, { weekends: true, national: false },
    [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'ms', kind: 'milestone', title: 'M' }, { id: 'a', title: 'A', duration: 30 }, { id: 'b', title: 'B', duration: 3 }],
    [{ from: 'a', to: 'g' }, { from: 'b', to: 'ms' }, { from: 'ms', to: 'g' }]);
  const an = schedule.analyze(d, { today: TODAY });
  const at = (timeScale) => createViewContext(d, an, null, TODAY, null, { timeScale });
  assert.deepEqual(['day', 'week', 'month', 'year'].map((s) => G.pxd(at(s))), [40, 12, 4, 40]); // 知らない値は日
  const day = G.scale(at('day')), week = G.scale(at('week')), month = G.scale(at('month'));
  assert.equal((week.xe(10) - G.LEFT) / (day.xe(10) - G.LEFT), 12 / 40);
  assert.equal((month.xe(10) - G.LEFT) / (day.xe(10) - G.LEFT), 4 / 40);
  const axis = (s, days) => { const c = at(s); return G.axisSVG(c, { X: G.scale(c).X, days, height: 200, chainEndX: null }); };
  const labels = (svg) => [...svg.matchAll(/<text class="axis-label[^"]*"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
  // 2026-10-12 は月曜。60 日分
  assert.equal(labels(axis('day', 60)).filter((x) => /^\d+$/.test(x)).length, 61);
  assert.deepEqual(labels(axis('week', 20)), ['2026年10月', '12', '19', '26', '11月']);
  assert.deepEqual(labels(axis('month', 90)), ['2026年10月', '11月', '12月', '2027年1月']);
  assert.doesNotMatch(axis('month', 90), /class="weekend/, '月の縮尺は休みの帯を描かない');
  assert.match(axis('week', 20), /class="weekend/);
  for (const s of ['week', 'month']) {
    const ctx = at(s);
    for (const svg of [SV.render(ctx).svg, TV.render(ctx).svg]) assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
  }
});

test('横の縮尺: 週・月では負荷グラフの棒のすき間と重なりの数字を省き、帯の下の名前は帯の幅に収める（入らなければ出さない）', () => {
  // 同じ担当者の作業を重ねる（山崩しなし）。チェーン a → b → e に 1 日の作業を並べる（チェーンの行は名前を帯の幅に収める）
  const d = project.normalize({ schema: 2, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF, leveling: false },
    members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'とても長い作業の名前', duration: 1, ownerId: 'm1' }, { id: 'b', title: 'B', duration: 1, ownerId: 'm1' },
      { id: 'e', title: 'E', duration: 1, ownerId: 'm1' }, { id: 'c', title: 'C', duration: 1, ownerId: 'm1' }],
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'e' }, { from: 'e', to: 'g' }, { from: 'c', to: 'g' }] });
  const an = schedule.analyze(d, { today: TODAY });
  const at = (timeScale) => createViewContext(d, an, null, TODAY, null, { timeScale });
  const cells = (svg) => [...svg.matchAll(/<g class="res-cell[^"]*"[^>]*>.*?<rect x="[^"]*" y="[^"]*" width="([^"]+)"/g)].map((m) => Number(m[1]));
  const day = TV.render(at('day')).svg, week = TV.render(at('week')).svg, monthTl = TV.render(at('month')).svg;
  assert.ok(cells(day).length && cells(day).every((w) => w === 36), '日はすき間 2px ずつ');
  assert.ok(cells(week).length && cells(week).every((w) => w === 8), '週も 1 日 12px なので、すき間 2px ずつ');
  assert.ok(cells(monthTl).length && cells(monthTl).every((w) => w === 4), '月は 1 日 4px なので、すき間なし');
  assert.match(day, /class="res-n"/);
  assert.doesNotMatch(week, /class="res-n"/, '週は重なりの数字を省く');
  // 名前: 日は下限 30px を残して番号と担当を出す。月は 1 日 4px の帯に番号も入らないので、名前を出さない（説明 title にはある）
  const label = (svg, no) => new RegExp('<tspan class="tl-no">#' + no + '</tspan>').test(svg);
  const a = project.findTask(d, 'a');
  assert.ok(label(day, a.no));
  const month = TV.render(at('month')).svg;
  assert.ok(!label(month, a.no));
  assert.match(month, new RegExp('<title>#' + a.no + ' とても長い作業の名前'));
  // 担当者別も、月では隣の作業に重ねない（下限を外す）
  const rvDay = RV.render(at('day')).svg, rvMonth = RV.render(at('month')).svg;
  assert.ok(label(rvDay, a.no));
  assert.ok(!label(rvMonth, a.no));
  for (const svg of [RV.render(at('week')).svg, rvMonth]) assert.doesNotMatch(svg, /NaN|undefined|Infinity/);
});

test('横の縮尺: 開始日が月末近いと、年つきの先頭の月名を省き、次の月名に年を付ける。開始日がなければ日数で目盛る', () => {
  const d = plain('2026-11-28', NO_OFF, [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 60 }], [{ from: 'a', to: 'g' }]);
  const an = schedule.analyze(d, { today: '2026-11-28' });
  const labels = (s, days) => { const c = createViewContext(d, an, null, '2026-11-28', null, { timeScale: s }); return [...G.axisSVG(c, { X: G.scale(c).X, days, height: 200, chainEndX: null }).matchAll(/<text class="axis-label month"[^>]*>([^<]*)</g)].map((m) => m[1]); };
  assert.deepEqual(labels('week', 40), ['2026年12月', '2027年1月']);
  assert.deepEqual(labels('month', 40), ['2026年12月', '2027年1月']);
  assert.deepEqual(labels('day', 40), ['11月', '12月', '1月'], '日の縮尺は 1 日が広いので、そのまま');
  // 開始日なし: 日は 5 日、週は 10 日、月は 30 日ごと
  d.project.startDate = null;
  const bn = schedule.analyze(d, { today: '2026-11-28' });
  const nums = (s) => { const c = createViewContext(d, bn, null, '2026-11-28', null, { timeScale: s }); return [...G.axisSVG(c, { X: G.scale(c).X, days: 60, height: 200, chainEndX: null }).matchAll(/<text class="axis-label"[^>]*>([^<]*)</g)].map((m) => m[1]); };
  assert.deepEqual(nums('week'), ['0日', '10日', '20日', '30日', '40日', '50日', '60日']);
  assert.deepEqual(nums('month'), ['0日', '30日', '60日']);
  assert.equal(nums('day').length, 13);
});

test('横の縮尺: サマリーのバッファの文字は、週・月で帯に入らなければ出さない', () => {
  const d = project.normalize(sample(TODAY));
  const an = schedule.analyze(d, { today: TODAY });
  const svgAt = (s) => SV.render(createViewContext(d, an, null, TODAY, null, { timeScale: s })).svg;
  const bufs = (svg) => [...svg.matchAll(/<text class="sm-date buf"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.ok(bufs(svgAt('day')).length >= 2);
  assert.ok(bufs(svgAt('month')).length < bufs(svgAt('day')).length, '月では短い帯の文字を省く');
});

test('横の縮尺: 日の縮尺の帯の下の名前は、縮尺を足す前と同じ（チェーンの行の短い作業も番号と担当を出す）', () => {
  // 3 桁の番号・0.5 日の作業をチェーンに置く。日の縮尺では幅の下限 30px を残し、文字ははみ出しても番号と担当を出す
  const tasks = [{ id: 'g', kind: 'goal', title: 'G' }];
  for (let i = 0; i < 99; i++) tasks.push({ id: 'p' + i, kind: 'milestone', title: 'P' });
  tasks.push({ id: 'a', title: 'とても長い作業の名前', duration: 0.5, ownerId: 'm1' }, { id: 'b', title: 'B', duration: 1, ownerId: 'm1' });
  const d = project.normalize({ schema: 2, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [{ id: 'm1', name: '田中一郎' }], tasks,
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'g' }].concat(tasks.filter((t) => t.kind === 'milestone').map((t) => ({ from: t.id, to: 'g' }))) });
  const a = project.findTask(d, 'a');
  assert.ok(a.no >= 100);
  const ctx = createViewContext(d, schedule.analyze(d, { today: TODAY }), null, TODAY);
  const svg = TV.render(ctx).svg;
  const g = svg.match(new RegExp('<g class="nodeg tl[^"]*" data-node="a"[\\s\\S]*?</g>'))[0];
  assert.match(g, new RegExp('<tspan class="tl-no">#' + a.no + '</tspan><tspan class="tl-owner[^"]*" dx="6">田中一郎</tspan>'));
  // 日の縮尺は 0.5 日（20px）の帯でも、名前の幅の下限 30px を残す（押せる範囲 = 30 + 4）
  assert.match(g, /<rect class="tl-hit" x="-2" y="-2" width="34"/);
  // 週では同じ作業の担当を省く（帯に入らない）
  const wk = TV.render(createViewContext(d, schedule.analyze(d, { today: TODAY }), null, TODAY, null, { timeScale: 'week' })).svg;
  assert.doesNotMatch(wk.match(new RegExp('<g class="nodeg tl[^"]*" data-node="a"[\\s\\S]*?</g>'))[0], /田中一郎<\/tspan>/);
});
