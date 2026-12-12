'use strict';
// ゴール・マイルストーンの固定日（fixedOn）と、固定日をはみ出す作業（schedule の deadlines と各ビュー・コマンド）
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const network = require('../src/domain/network');
const schedule = require('../src/domain/schedule');
const baseline = require('../src/domain/baseline');
const sample = require('../src/infrastructure/sample-project');
const { createProjectService } = require('../src/application/project-service');
const { createViewContext } = require('../src/presentation/view-context');
const SV = require('../src/presentation/summary-view');
const TV = require('../src/presentation/timeline-view');
const RV = require('../src/presentation/resource-view');
const G = require('../src/presentation/gantt-parts');
const nodeCard = require('../src/presentation/node-card');
const { run } = require('../src/cli/commands');

const TODAY = '2026-11-02'; // 月曜
const NO_OFF = { weekends: false, national: false };

/**
 * 休みなし・開始日 = 今日。a(3) → ms → c(2) → g、b(1) → g。
 * チェーンは a → ms → c → g（5 日）、PB 2.5 日。a は 0〜3、ms は 3、c は 3〜5
 */
function plan(fixed) {
  fixed = fixed || {};
  return project.normalize({
    schema: project.SCHEMA,
    project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
    members: [{ id: 'm1', name: '佐藤' }],
    tasks: [
      { id: 'g', kind: 'goal', title: 'G', fixedOn: fixed.g },
      { id: 'ms', kind: 'milestone', title: 'M', fixedOn: fixed.ms },
      { id: 'a', title: 'A', duration: 3, ownerId: 'm1' },
      { id: 'b', title: 'B', duration: 1 },
      { id: 'c', title: 'C', duration: 2 }
    ],
    links: [{ from: 'a', to: 'ms' }, { from: 'ms', to: 'c' }, { from: 'c', to: 'g' }, { from: 'b', to: 'g' }]
  });
}
const analyze = (d, today) => schedule.analyze(d, { today: today || TODAY });
const ctxOf = (d, today) => { today = today || TODAY; return createViewContext(d, analyze(d, today), null, today); };

test('固定日: ゴールとマイルストーンだけが持ち、読み書きの往復で保つ。作業に書いた固定日は外して知らせる', () => {
  const fixes = [];
  const d = project.normalize({
    schema: project.SCHEMA, project: { name: 'x' },
    tasks: [{ id: 'g', kind: 'goal', fixedOn: '2026-12-01' }, { id: 'm', kind: 'milestone', fixedOn: '2026-02-30' }, { id: 't', title: 'T', fixedOn: '2026-12-01' }],
    links: []
  }, fixes);
  assert.equal(d.tasks[0].fixedOn, '2026-12-01');
  assert.equal(d.tasks[1].fixedOn, null); // 実在しない日は空
  assert.equal('fixedOn' in d.tasks[2], false);
  assert.deepEqual(fixes.map((f) => f.kind), ['fixed']);
  assert.deepEqual(project.normalize(JSON.parse(JSON.stringify(d))), d);
  assert.equal(project.create('新しい').tasks[0].fixedOn, null);
});

test('固定日: 種類を作業に変えると外れ、到達点どうしをまとめると早いほうを残す', () => {
  const d = plan({ ms: '2026-11-20' });
  network.setKind(d, 'ms', 'task');
  assert.equal('fixedOn' in project.findTask(d, 'ms'), false);

  const e = plan({ ms: '2026-11-20' });
  const m2 = network.addTask(e, { kind: 'milestone', title: 'M2', fixedOn: '2026-11-10' });
  network.mergeTasks(e, 'ms', m2.id);
  assert.equal(project.findTask(e, 'ms').fixedOn, '2026-11-10');
});

test('固定日: サービスは作業への固定日と、読めない日付を断る。空にすると外れる', () => {
  const s = createProjectService({ doc: plan(), today: () => TODAY });
  assert.match(s.updateTask('a', { fixedOn: '2026-11-20' }).reason, /作業なので、固定日は付けられません/);
  assert.match(s.updateTask('ms', { fixedOn: '11/20' }).reason, /日付として読めません/);
  s.updateTask('ms', { fixedOn: '2026-11-20' });
  assert.equal(project.findTask(s.current(), 'ms').fixedOn, '2026-11-20');
  s.updateTask('ms', { fixedOn: '' }); // 日付の欄を空にした
  assert.equal(project.findTask(s.current(), 'ms').fixedOn, null);
});

test('固定日: 見込みが固定日を越えると late。越える作業（前提をたどった、終わっていないもの）を overflow に出す', () => {
  // ms の見込みは 3 日目の終わり（11/4）。固定日 11/3 の終わりは 2 → 1 日はみ出す。a（0〜3）がはみ出す
  const an = analyze(plan({ ms: '2026-11-03' }));
  assert.equal(an.deadlines.length, 1);
  const d = an.deadlines[0];
  assert.deepEqual({ id: d.id, state: d.state, limit: d.limit, reach: d.reach, reachDate: d.reachDate, over: d.over, overflow: d.overflow },
    { id: 'ms', state: 'late', limit: 2, reach: 3, reachDate: '2026-11-04', over: 1, overflow: ['a'] });
  assert.deepEqual(an.tasks.a.overflow, ['ms']);
  assert.equal(an.tasks.b.overflow, undefined); // ms の前提ではない
  const w = an.warnings.find((x) => /固定日/.test(x.text));
  assert.equal(w.level, 'bad');
  assert.match(w.text, /マイルストーン「#2 M」の固定日 2026-11-03 を、見込み（2026-11-04）が 1 日はみ出します。はみ出す作業 1 件: #3/);
  assert.deepEqual(w.ids, ['ms', 'a']);
});

test('固定日: 間に合えば ok、到達済みなら reached（はみ出す作業は出さない）。今日から積む計画では、チェーン上のマイルストーンは寄せる余地がない', () => {
  const before = analyze(plan());
  // ms までの流れは a（3 日）で、マイルストーンバッファは 1.5 日。11/6 の終わり（5）− 1.5 = 3.5 に見込み 3 が収まる
  const ok = analyze(plan({ ms: '2026-11-06' }));
  assert.equal(ok.deadlines[0].state, 'ok');
  assert.equal(ok.deadlines[0].milestoneBuffer, 1.5);
  assert.equal(ok.deadlines[0].over, 0);
  assert.equal(ok.tasks.a.fFinish, before.tasks.a.fFinish);
  assert.equal(ok.span, before.span);
  assert.ok(!ok.warnings.some((x) => /固定日/.test(x.text)));

  // 今日から積む計画ではチェーンが起点から詰まっているので、チェーン上の ms は寄せる余地がない。マイルストーンバッファは付ける。
  // 11/4 の終わり（3）− 1.5 = 1.5 から 3 までがバッファ。見込み 3 はバッファを使い切る
  const chain = analyze(plan({ ms: '2026-11-04' }));
  const c = chain.deadlines[0];
  assert.deepEqual([c.state, c.bufferKind, c.milestoneBuffer, c.bufferUsed, c.mbFrom, c.mbTo, c.over], ['buffer', 'milestone', 1.5, 1.5, 1.5, 3, 0]);
  assert.equal(chain.tasks.a.start, before.tasks.a.start);
  const w = chain.warnings.find((x) => /マイルストーンバッファ/.test(x.text));
  assert.equal(w.level, 'warn');
  assert.equal(w.text, 'マイルストーン「#2 M」の見込み（2026-11-04）が、固定日 2026-11-04 の手前のマイルストーンバッファ 1.5 日のうち 1.5 日に食い込んでいます。固定日まで余裕がありません。');

  const d = plan({ ms: '2026-11-01' });
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: '2026-11-02', finishedOn: '2026-11-05' });
  const an = analyze(d, '2026-11-06');
  assert.equal(an.deadlines[0].state, 'reached');
  assert.deepEqual(an.deadlines[0].overflow, []);
});

test('固定日: チェーンのゴールは見込みの完了で比べ、間に合ってもバッファが入りきらなければ buffer', () => {
  // チェーンの終わり 5 日目（11/6）、PB の終わり 7.5 日目（11/9 の途中）
  const buf = analyze(plan({ g: '2026-11-07' })).deadlines[0];
  assert.deepEqual([buf.state, buf.over, buf.bufferOver, buf.reachDate], ['buffer', 0, 1.5, '2026-11-06']);
  const late = analyze(plan({ g: '2026-11-05' }));
  assert.deepEqual([late.deadlines[0].state, late.deadlines[0].over], ['late', 1]);
  // c（3〜5）と、合流バッファの手前に置いた b（3.5〜4.5）が越える。a（0〜3）は越えない。見込みの開始の早い順
  assert.deepEqual(late.deadlines[0].overflow, ['c', 'b']);
  assert.equal(analyze(plan({ g: '2026-11-10' })).deadlines[0].state, 'ok');
});

test('固定日: 固定日の早い順に並べる。開始日がなければ比べず、知らせだけ出す', () => {
  const an = analyze(plan({ g: '2026-11-05', ms: '2026-11-03' }));
  assert.deepEqual(an.deadlines.map((d) => d.id), ['ms', 'g']);
  const d = plan({ ms: '2026-11-03' });
  d.project.startDate = null;
  const none = analyze(d);
  assert.deepEqual(none.deadlines, []);
  assert.ok(none.warnings.some((w) => w.level === 'info' && /開始日がないので、固定日と見込みを比べられません/.test(w.text)));
});

test('固定日: 日程と担当者別は固定日に縦線を引き、はみ出した帯は越えた部分を赤くする', () => {
  const ctx = ctxOf(plan({ ms: '2026-11-03' }));
  for (const V of [TV, RV]) {
    const svg = V.render(ctx).svg;
    assert.match(svg, /<g class="fixed-mark late">/);
    assert.match(svg, /固定 ◆ #2 11\/3/);
    assert.match(svg, /class="tbar crit todo overflow"/);
    // 帯（a: 11/2〜11/4）の左端からの位置。固定日の終わり（11/3 の終わり）から帯の終わりまでの 1 日分
    const part = svg.match(/<rect class="overflow-part" x="([\d.]+)" y="0" width="([\d.]+)"/);
    assert.deepEqual([Number(part[1]), Number(part[2])], [80, 40]);
  }
  // 間に合う固定日は線だけ（赤くしない）
  const okSvg = TV.render(ctxOf(plan({ ms: '2026-11-10' }))).svg;
  assert.match(okSvg, /<g class="fixed-mark ok">/);
  assert.doesNotMatch(okSvg, /overflow-part/);
});

test('固定日: 固定日が計画より先でも、目盛りを固定日まで伸ばす', () => {
  const ctx = ctxOf(plan({ g: '2026-12-31' }));
  const w = TV.render(ctx).bounds.w, base = TV.render(ctxOf(plan())).bounds.w;
  assert.ok(w > base + 40 * 40);
});

test('固定日: サマリーは行に固定日の印を置き、越えた分の線を赤くし、はみ出す作業を並べる', () => {
  const svg = SV.render(ctxOf(plan({ ms: '2026-11-03', g: '2026-11-07' }))).svg;
  assert.match(svg, /<rect class="sm-over"/);
  assert.match(svg, /<g class="fixed-mark late">/);
  assert.match(svg, /<g class="fixed-mark buffer">/);
  assert.match(svg, />固定日をはみ出す作業</);
  assert.match(svg, /◆ #2 M　固定 11\/3\(火\)・見込み 11\/4\(水\)（1日はみ出し）/);
  assert.match(svg, /#3　佐藤　A　見込み 11\/2\(月\)〜11\/4\(水\)（1日はみ出し）　★チェーン/);
  assert.match(svg, /固定日 11\/3\(火\): 見込み 11\/4\(水\)・1日はみ出す（はみ出す作業 1 件）\nはみ出す作業: #3 A/);
  // はみ出す固定日がなければ、欄を出さない
  assert.doesNotMatch(SV.render(ctxOf(plan({ ms: '2026-11-10' }))).svg, /固定日をはみ出す作業/);
});

test('固定日: ネットワーク図のカードに固定日を出し、はみ出す作業のカードに印を付ける', () => {
  const ctx = ctxOf(plan({ ms: '2026-11-03' }));
  assert.match(nodeCard.nodeHTML(ctx, ctx.task('ms')), /<span class="n-fixed late" title="固定日 11\/3\(火\)。見込み 11\/4\(水\)・1日はみ出す（はみ出す作業 1 件）">固定 11\/3<\/span>/);
  const a = nodeCard.nodeHTML(ctx, ctx.task('a'));
  assert.match(a, /class="node[^"]* overflow"/);
  assert.match(a, /#2 M の固定日 11\/3\(火\) をはみ出す/);
});

test('固定日: サンプルは監査の日に間に合わないマイルストーンの例を持つ', () => {
  const an = analyze(project.normalize(sample('2026-10-12')), '2026-10-12');
  assert.equal(an.deadlines.length, 1);
  assert.equal(an.deadlines[0].state, 'late');
  assert.ok(an.deadlines[0].overflow.length >= 1);
});

test('コマンド: set --fixed / --no-fixed で固定日を付け外しし、summary・task・check が知らせる', () => {
  let doc = JSON.parse(JSON.stringify(plan()));
  const cmd = (...args) => { const r = run(doc, args, { today: TODAY }); if (r.doc) doc = r.doc; return r; };
  assert.match(cmd('set', '#2', '--fixed', '2026-11-03').lines[0], /固定:2026-11-03（1日はみ出し）/);
  assert.equal(project.findTask(doc, 'ms').fixedOn, '2026-11-03');
  const sum = cmd('summary');
  assert.ok(sum.lines.includes('#2 M: 固定日 2026-11-03（見込み 2026-11-04・1 日はみ出す。はみ出す作業: #3）'));
  assert.deepEqual(sum.data.deadlines, [{ task: '#2', fixedOn: '2026-11-03', state: 'late', reach: '2026-11-04', over: 1, bufferOver: 0, milestoneBuffer: 1.5, bufferUsed: 1.5, overflow: ['#3'] }]);
  const task = cmd('task', '#3');
  assert.match(task.lines[0], /⚠固定日をはみ出す:#2/);
  assert.ok(task.lines.includes('注意: #2 M の固定日 2026-11-03 を、見込みの完了 2026-11-04 がはみ出しています'));
  const check = cmd('check');
  assert.equal(check.code, 2);
  assert.ok(check.lines.some((l) => l.startsWith('問題: マイルストーン「#2 M」の固定日')));

  assert.match(cmd('set', '#3', '--fixed', '2026-11-03').lines[0], /ゴールとマイルストーンにだけ付けられます/);
  assert.match(cmd('set', '#2', '--fixed', '11/3').lines[0], /--fixed には日付/);
  cmd('set', '#2', '--no-fixed');
  assert.equal(project.findTask(doc, 'ms').fixedOn, null);
  const added = cmd('add', 'M2', '--milestone', '--before', '#1', '--fixed', '2026-11-30');
  assert.equal(added.data.task.fixedOn, '2026-11-30');
  assert.match(cmd('add', 'T', '--before', '#1', '--fixed', '2026-11-30').lines[0], /ゴールとマイルストーンにだけ付けられます/);
});

test('固定日: 日程の目盛りの下で、固定日の名前とマイルストーンの名前は段を分けて重ならない', () => {
  const fmt = require('../src/presentation/format');
  // 近い日に固定日とマイルストーンを並べる（a → ms → c → g に、同じ前提を待つマイルストーンを足す）
  const d = plan({ ms: '2026-11-04', g: '2026-11-05' });
  ['m2', 'm3', 'm4'].forEach((id, i) => {
    network.addTask(d, { kind: 'milestone', title: '近い日のマイルストーン' + i, fixedOn: '2026-11-0' + (3 + i) });
  });
  d.tasks.filter((t) => /^ms\d/.test(t.id) && t.id !== 'ms').forEach((t) => d.links.push({ from: 'a', to: t.id }, { from: t.id, to: 'g' }));
  const ctx = ctxOf(d);
  const an = ctx.an, S = G.scale(ctx);
  const L = G.milestoneLabels(ctx, d.tasks.filter((t) => t.kind === 'milestone'), (m) => S.xe(an.tasks[m.id].fFinish));
  assert.equal(L.fixed.length, 5);
  const boxes = L.items.map((it) => ({ y: it.y, s: it.x + 4, e: it.x + 4 + fmt.textWidth(it.label, 11) }))
    .concat(L.fixed.map((it) => ({ y: it.y, s: it.x - 4 - fmt.textWidth(it.label, 11), e: it.x - 4 })));
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(a.y !== b.y || a.e <= b.s || b.e <= a.s, '重なっている: ' + JSON.stringify([a, b]));
    }
  }
  assert.ok(L.extra > 0); // 段が増えた分、作業を下げる
  for (const it of L.fixed) assert.match(TV.render(ctx).svg, new RegExp('<text class="fixed-label" x="' + (it.x - 4) + '" y="' + it.y + '"'));
});

/**
 * 合流側のマイルストーン（実際の計画で、合流側の流れの先にある固定日のマイルストーンの形）。休みなし・開始日 = 今日。
 * チェーン: x(5) → y(4) → g。合流: p(1) → q(0.5) → ms → y。ms に固定日を付けると、ms までの流れ（1.5 日）と
 * マイルストーンバッファ（0.8 日）を固定日に収めるよう前へ寄せる。山崩しはしない（その計画と同じ）
 */
function feedingPlan(fixedOn) {
  return project.normalize({
    schema: project.SCHEMA,
    project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF, leveling: false },
    members: [{ id: 'm1', name: '平井' }, { id: 'm2', name: 'CTW' }],
    tasks: [
      { id: 'g', kind: 'goal', title: 'G' },
      { id: 'ms', kind: 'milestone', title: 'IFの合意', fixedOn },
      { id: 'x', title: 'インフラ', duration: 5, ownerId: 'm1' },
      { id: 'y', title: 'API', duration: 4, ownerId: 'm1' },
      { id: 'p', title: '定義書', duration: 1, ownerId: 'm1' },
      { id: 'q', title: '確定', duration: 0.5, ownerId: 'm2' }
    ],
    links: [{ from: 'x', to: 'y' }, { from: 'y', to: 'g' }, { from: 'p', to: 'q' }, { from: 'q', to: 'ms' }, { from: 'ms', to: 'y' }]
  });
}

test('マイルストーンバッファ: 固定日のない合流側のマイルストーンは、合流先に合わせてできるだけ遅く置く（これまでどおり）', () => {
  const an = analyze(feedingPlan(null));
  // y は 5 から。合流バッファ 0.8 の手前の 4.2 に ms、q は 3.7〜4.2
  assert.deepEqual([an.tasks.ms.finish, an.tasks.q.start, an.tasks.q.fFinish], [4.2, 3.7, 4.2]);
  assert.equal(an.tasks.ms.milestoneBuffer, undefined);
});

test('マイルストーンバッファ: 固定日のある合流側のマイルストーンは、流れとバッファを固定日に収めるよう前へ寄せる', () => {
  const an = analyze(feedingPlan('2026-11-03')); // 11/3 の終わり = 2
  assert.equal(an.tasks.ms.milestoneBuffer, 0.8);
  // 2 − 0.8 = 1.2 に ms を置きたいが、p（1 日）は起点 0 より前に置けないので 0〜1、q は前提の後ろへ戻して 1〜1.5
  assert.deepEqual([an.tasks.p.start, an.tasks.p.finish, an.tasks.q.start, an.tasks.q.finish, an.tasks.ms.finish], [0, 1, 1, 1.5, 1.5]);
  const d = an.deadlines[0];
  assert.deepEqual([d.state, d.reach, d.milestoneBuffer, d.bufferUsed], ['buffer', 1.5, 0.8, 0.3]);
  assert.match(an.warnings.find((w) => /マイルストーンバッファ/.test(w.text)).text, /IFの合意」の見込み（2026-11-03）が、固定日 2026-11-03 の手前のマイルストーンバッファ 0.8 日のうち 0.3 日に食い込んでいます/);
  // チェーンは動かさない
  assert.deepEqual([an.tasks.x.start, an.tasks.y.start, an.chainLength], [0, 5, 9]);
  // 余裕のある固定日なら、バッファの手前に収まって ok
  const ok = analyze(feedingPlan('2026-11-04'));
  assert.deepEqual([ok.tasks.ms.finish, ok.deadlines[0].state, ok.deadlines[0].bufferUsed], [2.2, 'ok', 0]);
});

test('マイルストーンバッファ: 寄せきれない（起点より前になる）ときは、固定日をはみ出す作業として出す', () => {
  const an = analyze(feedingPlan('2026-11-02')); // 11/2 の終わり = 1。流れは 1.5 日なので間に合わない
  const d = an.deadlines[0];
  assert.deepEqual([d.state, d.over, d.overflow], ['late', 0.5, ['q']]);
});

test('マイルストーンバッファ: サマリーは固定日の手前に MB を描き、日程はマイルストーンの行に MB を置く', () => {
  // 11/9 の終わり = 8。MB の範囲は 7.2〜8。ms は後続 y（5）の合流バッファの手前の 4.2 のまま（範囲と ms の位置がずれる日を選ぶ）
  const ctx = ctxOf(feedingPlan('2026-11-09'));
  const row = SV.rowsOf(ctx).find((r) => r.id === 'ms');
  assert.equal(ctx.an.tasks.ms.finish, 4.2);
  assert.deepEqual(row.buffer, { kind: 'MB', from: 7.2, to: 8, days: 0.8, into: null, feeding: null });
  // ms の位置を決めているのは y への合流（固定日より先）なので、合流バッファも ◆ の後ろに描き、MB との間を固定日までの余裕にする
  assert.deepEqual([row.feed.kind, row.feed.from, row.feed.to, row.feed.into], ['FB', 4.2, 5, 'y']);
  const svg = SV.render(ctx).svg;
  assert.match(svg, />MB 0.8日</);
  assert.match(svg, /マイルストーンバッファ 0.8日/);
  const msPart = (s) => {
    const i = s.indexOf('data-node="ms"'), j = s.indexOf('data-node=', i + 1);
    assert.ok(i >= 0, 'ms の行がない'); // 見つからないまま「出ない」の確かめが通らないように
    return s.slice(i, j < 0 ? undefined : j);
  };
  assert.match(msPart(svg), />FB 0.8日</);
  assert.match(svg, /<title>固定日までの余裕 2.2日（#4 API への合流のあと、マイルストーンバッファまで）<\/title><line class="sm-slack"/);
  assert.match(svg, /<title>合流バッファ 0.8日（11\/7\(土\) に #4 API へ合流）<\/title>/);
  assert.match(svg, /合流バッファ 0.8日 → #4 API\n/); // 行の説明にも合流先を出す
  assert.doesNotMatch(msPart(svg), /<text class="sm-date end"[^>]*>合流/); // 合流の日は余裕（2.2 日）に入らないので出さない
  // そのとき「固定」の文字は、固定日の線のすぐ後ろ（線から離れない）
  const fixedLine = Number(msPart(svg).match(/class="fixed-line" x1="([\d.]+)"/)[1]);
  assert.equal(Number(msPart(svg).match(/class="fixed-label" x="([\d.]+)"/)[1]), fixedLine + 6);
  // 余裕が広ければ、合流の日を合流バッファの後ろに出し、余裕の破線はその文字の後ろから引く
  const wide = msPart(SV.render(ctxOf(feedingPlan('2026-11-13'))).svg);
  const at = Number(wide.match(/<text class="sm-date end" x="([\d.]+)"[^>]*>合流 11\/7\(土\)</)[1]);
  assert.ok(Number(wide.match(/class="sm-slack" x1="([\d.]+)"/)[1]) > at + 60);
  // 余裕が狭く 2 つの帯の文字が重なるなら、合流バッファの文字は出さない（帯の説明に残る）
  const narrow = msPart(SV.render(ctxOf(feedingPlan('2026-11-07'))).svg);
  assert.deepEqual([/>FB 0.8日</.test(narrow), />MB 0.8日</.test(narrow), /<title>合流バッファ 0.8日/.test(narrow)], [false, true, true]);
  // 固定日のほうが先（11/4）・2 つのバッファが重なる（11/6）・遅れている（11/2）ときは、合流バッファを描かない（0.14.0 と同じ形）。
  // 行の説明には合流先を出す
  for (const f of ['2026-11-02', '2026-11-04', '2026-11-06']) {
    const c = ctxOf(feedingPlan(f)), r = SV.rowsOf(c).find((x) => x.id === 'ms'), part = msPart(SV.render(c).svg);
    assert.deepEqual([r.feed, r.buffer.kind, r.mergeInto.into], [null, 'MB', 'y'], f);
    assert.doesNotMatch(part, /sm-slack|FB 0.8日|<title>合流バッファ/, f);
    assert.match(part, /合流バッファ 0.8日 → #4 API\n/, f);
  }
  // 余裕の破線は 8px より短ければ描かない（点 1 つにしか見えない）。合流の日の文字は、破線も引けるときだけ出す
  const slackAt = (f, scale) => { const c = ctxOf(feedingPlan(f)); c.timeScale = scale; return msPart(SV.render(c).svg); };
  assert.match(slackAt('2026-11-07', 'day'), /class="sm-slack"/); // ちょうど 8px
  assert.doesNotMatch(slackAt('2026-11-07', 'week'), /class="sm-slack"/); // 2.4px
  assert.match(slackAt('2026-11-09', 'month'), /class="sm-slack"/); // 8.8px
  const month30 = slackAt('2026-11-30', 'month'); // 合流の日を出すと破線が 8px に足りないので、文字は出さずに破線を引く
  assert.match(month30, /class="sm-slack"/);
  assert.doesNotMatch(month30, /<text class="sm-date end"[^>]*>合流/);
  // 合流先 y をもう始めていて、合流の日が ◆ より前なら、余裕はないので合流バッファも破線も描かない
  const started = feedingPlan('2026-11-13');
  Object.assign(project.findTask(started, 'y'), { status: 'doing', startedOn: TODAY, remaining: 4 });
  const sc = ctxOf(started), sr = SV.rowsOf(sc).find((x) => x.id === 'ms');
  assert.ok(sr.mergeInto.to < sr.end);
  assert.equal(sr.feed, null);
  assert.doesNotMatch(msPart(SV.render(sc).svg), /sm-slack/);
  assert.match(svg, /class="fixed-label"[^>]*>固定 11\/9</); // 右端の固定日の名前
  assert.match(TV.render(ctx).svg, /<title>マイルストーンバッファ 0.8日（「IFの合意」の固定日 11\/9\(月\) の手前）<\/title>/);
  assert.equal(ctx.deadlineText('ms'), '見込み 11/6(金)・間に合う・マイルストーンバッファ 0.8日');
  // 帯の位置と幅は、MB の範囲（7.2〜8 稼働日）を画面の位置に直したもの
  const S = G.scale(ctx), want = [S.xs(7.2), S.xe(8) - S.xs(7.2)];
  const rectAfter = (svg, title) => {
    const m = svg.match(new RegExp('<title>' + title + '[^<]*</title><rect class="buf-rect" x="([\\d.]+)" y="[\\d.]+" width="([\\d.]+)"'));
    return [Number(m[1]), Number(m[2])];
  };
  assert.deepEqual(rectAfter(TV.render(ctx).svg, 'マイルストーンバッファ'), want);
  assert.deepEqual(rectAfter(svg, 'マイルストーンバッファ'), want);
});

test('マイルストーンバッファ: 固定日が休みの日でも、MB の帯は MB の日数分（休みの前の稼働日の終わりまで）', () => {
  const d = feedingPlan('2026-11-07'); // 土曜
  d.project.nonWorking = { weekends: true, national: false, extra: [] };
  const fri = feedingPlan('2026-11-06');
  fri.project.nonWorking = d.project.nonWorking;
  // 土曜の固定日の終わりは、金曜の終わりと同じ稼働日
  assert.equal(analyze(d).deadlines[0].mbTo, analyze(fri).deadlines[0].mbTo);
  // 帯は MB の範囲を画面の位置に直したもの（休みの土曜の分は伸ばさない）。固定日の縦線は土曜の終わり
  const ctx = ctxOf(d), S = G.scale(ctx), dl = ctx.deadline('ms');
  const m = TV.render(ctx).svg.match(/<title>マイルストーンバッファ[^<]*<\/title><rect class="buf-rect" x="([\d.]+)" y="[\d.]+" width="([\d.]+)"/);
  assert.deepEqual([Number(m[1]), Number(m[2])], [S.xs(dl.mbFrom), S.xe(dl.mbTo) - S.xs(dl.mbFrom)]);
  assert.ok(G.fixedX(ctx, '2026-11-07') > S.xe(dl.mbTo));
});

test('マイルストーンバッファ: 境界（前提の状態・山崩し・前提の共有・前提のないマイルストーン）', () => {
  // 完了した前提は流れに数えないので、進むほど MB は縮む（計画中は残りの日数で組むため）
  const done = feedingPlan('2026-11-04');
  Object.assign(project.findTask(done, 'p'), { status: 'done', startedOn: '2026-11-02', finishedOn: '2026-11-02' });
  assert.equal(analyze(done, '2026-11-03').tasks.ms.milestoneBuffer, 0.3);
  // 作業中の前提は動かせないので、その後ろから
  const doing = feedingPlan('2026-11-03');
  Object.assign(project.findTask(doing, 'p'), { status: 'doing', startedOn: '2026-11-02' });
  const ad = analyze(doing);
  assert.deepEqual([ad.tasks.q.fStart, ad.tasks.q.fFinish, ad.deadlines[0].state], [1, 1.5, 'buffer']);
  // 2 つの固定日のマイルストーンが前提 p を共有: 早いほうの「固定日 − MB」に合わせる
  const shared = feedingPlan('2026-11-06');
  network.addTask(shared, { kind: 'milestone', title: 'M2', fixedOn: '2026-11-03' });
  const m2 = shared.tasks.find((t) => t.title === 'M2').id;
  shared.links.push({ from: 'p', to: m2 }, { from: m2, to: 'y' });
  const as = analyze(shared);
  assert.equal(as.tasks[m2].milestoneBuffer, 0.5); // p（1 日）× 0.5
  assert.ok(as.tasks.p.finish <= 2 - 0.5 + 1e-9);
  assert.deepEqual(as.deadlines.map((x) => x.state), ['ok', 'ok']);
  // 前提のないマイルストーン: MB は 0 で、文に MB を出さない
  const lone = feedingPlan(null);
  network.addTask(lone, { kind: 'milestone', title: 'M3', fixedOn: '2026-11-05' });
  const m3 = lone.tasks.find((t) => t.title === 'M3').id;
  lone.links.push({ from: m3, to: 'y' });
  const ctx = ctxOf(lone);
  assert.deepEqual([ctx.deadline(m3).milestoneBuffer, ctx.deadline(m3).bufferKind, ctx.deadline(m3).state], [0, null, 'ok']);
  // 前提がないので、後続 y（5）の手前から、固定日 11/5 の終わり（4）へ寄る
  assert.equal(ctx.an.tasks[m3].finish, 4);
  assert.doesNotMatch(ctx.deadlineText(m3), /マイルストーンバッファ/);
});

test('マイルストーンバッファ: 山崩しが有効なら、前へ寄せた作業も同じ担当者の作業と重ねない', () => {
  // チェーン: q(3, m1) → x(10, m2) → g。合流: p(2, m1) → ms → g。ms の固定日 11/4（終わり = 3）
  const mk = (fixedOn) => project.normalize({
    schema: project.SCHEMA,
    project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
    members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }],
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'ms', kind: 'milestone', fixedOn }, { id: 'q', title: 'q', duration: 3, ownerId: 'm1' },
      { id: 'x', title: 'x', duration: 10, ownerId: 'm2' }, { id: 'p', title: 'p', duration: 2, ownerId: 'm1' }],
    links: [{ from: 'q', to: 'x' }, { from: 'x', to: 'g' }, { from: 'p', to: 'ms' }, { from: 'ms', to: 'g' }]
  });
  assert.deepEqual([analyze(mk(null)).tasks.p.start, analyze(mk(null)).tasks.p.finish], [10, 12]);
  const an = analyze(mk('2026-11-04'));
  // 0〜2 に寄せると q（0〜3）と重なるので、q の後ろの 3〜5。計画と見込みがそろう
  assert.deepEqual([an.tasks.p.start, an.tasks.p.finish, an.tasks.p.fStart, an.tasks.p.fFinish], [3, 5, 3, 5]);
  assert.equal(an.deadlines[0].state, 'late');
  assert.deepEqual(an.overloads, []);
});

test('マイルストーンバッファ: 配っているサンプルのサマリーは、固定日のマイルストーンの行に MB を描く', () => {
  const ctx = ctxOf(project.normalize(sample('2026-10-12')), '2026-10-12');
  const row = SV.rowsOf(ctx).find((r) => r.id === 'ms1');
  const d = ctx.deadline('ms1');
  assert.equal(row.buffer.kind, 'MB');
  // 帯は固定日の終わりまで、MB の日数分。MB は ms1 までの最も長い流れ × バッファ率 0.5
  assert.equal(row.buffer.to, d.limit);
  assert.equal(Math.round((row.buffer.to - row.buffer.from) * 10) / 10, row.buffer.days);
  const longest = (id) => Math.max(0, ...ctx.preds(id).map((p) => longest(p))) + ctx.an.tasks[id].days;
  assert.equal(row.buffer.days, Math.round(longest('ms1') * 0.5 * 10) / 10);
  assert.ok(SV.render(ctx).svg.includes('>MB ' + row.buffer.days + '日<'));
});

test('コマンド: 固定日のマイルストーンの summary の文と --json に、マイルストーンバッファを出す', () => {
  const sum = (fixedOn) => run(JSON.parse(JSON.stringify(feedingPlan(fixedOn))), ['summary'], { today: TODAY });
  const buf = sum('2026-11-03');
  assert.ok(buf.lines.includes('#2 IFの合意: 固定日 2026-11-03（見込み 2026-11-03・マイルストーンバッファ 0.8 日のうち 0.3 日に食い込む）'));
  assert.deepEqual(buf.data.deadlines.map((x) => [x.state, x.milestoneBuffer, x.bufferUsed]), [['buffer', 0.8, 0.3]]);
  const ok = sum('2026-11-04');
  assert.ok(ok.lines.includes('#2 IFの合意: 固定日 2026-11-04（見込み 2026-11-04・間に合う・マイルストーンバッファ 0.8 日）'));
  assert.deepEqual(ok.data.deadlines.map((x) => [x.state, x.milestoneBuffer, x.bufferUsed]), [['ok', 0.8, 0]]);
  assert.equal(run(JSON.parse(JSON.stringify(feedingPlan('2026-11-03'))), ['task', '#2'], { today: TODAY }).data.task.deadline.bufferKind, 'milestone');
});

test('右パネル: 固定日の欄に状態の文・色・「外す」を出し、「外す」は画面の操作として受ける', () => {
  const inspector = require('../src/presentation/inspector');
  const fs = require('fs'), path = require('path');
  const ctx = ctxOf(feedingPlan('2026-11-03'));
  const html = inspector.taskPanel(ctx, ctx.task('ms'), {});
  assert.match(html, /<input id="f-fixed" type="date" value="2026-11-03"/);
  assert.match(html, /<p class="fixed-state buffer">見込み 11\/3\(火\)・マイルストーンバッファ 0.8日のうち 0.3日に食い込む<\/p>/);
  assert.match(html, /data-act="clearFixed"/);
  assert.match(html, /固定日の手前にマイルストーンバッファ/);
  // 到達済み（前提がすべて完了）は緑（ok）で出す
  const reachedDoc = feedingPlan('2026-11-03');
  ['p', 'q'].forEach((id) => Object.assign(project.findTask(reachedDoc, id), { status: 'done', startedOn: '2026-11-02', finishedOn: '2026-11-02' }));
  const rctx = ctxOf(reachedDoc, '2026-11-03');
  assert.match(inspector.taskPanel(rctx, rctx.task('ms'), {}), /<p class="fixed-state ok">到達済み<\/p>/);
  const goalHtml = inspector.taskPanel(ctx, ctx.task('g'), {});
  assert.match(goalHtml, /プロジェクトバッファの終わりをこの日に合わせ、計画をこの日から逆算して組みます/);
  assert.doesNotMatch(goalHtml, /data-act="clearFixed"/); // 固定日がなければ「外す」は出さない
  // inspector が出す data-act は、どれも controller が受ける
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', 'presentation', f), 'utf8');
  const acts = [...new Set([...src('inspector.js').matchAll(/data-act="(\w+)"/g)].map((m) => m[1]))];
  const ctl = src('controller.js');
  for (const a of acts) assert.ok(ctl.includes("case '" + a + "'"), 'controller に ' + a + ' がない');
});

test('マイルストーンバッファ: 山崩しが有効でも、前へ寄せて位置が決まった作業の元の位置は空け、同じ担当者の後続を寄せる', () => {
  // 不具合のレビューで見つかった形。寄せる前は t4（o0）8.5〜9.5・t2（o0）9.5〜11.5（t4 → t2 のリソース依存）。
  // m2 の MB は 4 日なので、固定日 11/12 の終わり（11）− 4 = 7 までに寄せたい。t4 は前提 t0（〜7）の後ろの 7〜8 に決まり、
  // 元の位置 8.5〜9.5 は空く。同じ o0 の t2 は t4 の後ろの 8〜10 に寄れる（元の位置を埋まったままにすると 9.5〜11.5 に戻り、偽のはみ出しになる）
  const T = (id, duration, ownerId) => ({ id, title: id, duration, ownerId });
  const d = project.normalize({
    schema: project.SCHEMA,
    project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
    members: [{ id: 'o0', name: 'A' }, { id: 'o1', name: 'B' }],
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'm0', kind: 'milestone', fixedOn: '2026-11-12' }, { id: 'm1', kind: 'milestone', fixedOn: '2026-11-09' },
      { id: 'm2', kind: 'milestone', fixedOn: '2026-11-12' },
      T('t0', 3, 'o1'), T('t1', 4, 'o1'), T('t2', 2, 'o0'), T('t3', 2, 'o1'), T('t4', 1, 'o0'), T('t5', 4, 'o1')],
    links: [['t3', 't0'], ['t3', 't4'], ['t3', 't5'], ['t3', 't2'], ['t3', 'm0'], ['t0', 't4'], ['t0', 't5'], ['t0', 'm1'], ['t1', 'g'],
      ['t4', 'm2'], ['t5', 'm0'], ['t2', 'm2'], ['m2', 'g'], ['m1', 'g'], ['m0', 'g']].map(([from, to]) => ({ from, to }))
  });
  const an = analyze(d);
  // 前からの段で、まだ位置の決まらない作業の仮の位置（前提より前）を避けないので、t0 も 2〜5 に寄り、t4 は 5〜6、t2 は 6〜8
  assert.deepEqual([an.tasks.t0.start, an.tasks.t4.start, an.tasks.t4.finish, an.tasks.t2.start, an.tasks.t2.finish], [2, 5, 6, 6, 8]);
  const m2 = an.deadlines.find((x) => x.id === 'm2');
  assert.deepEqual([m2.state, m2.over, m2.bufferUsed], ['buffer', 0, 1]); // 偽のはみ出し（late）にしない
  // 寄せた後も、同じ担当者の作業の計画の位置は重ならない
  const own = d.tasks.filter((t) => t.kind === 'task');
  for (const a of own) for (const b of own) {
    if (a.id < b.id && a.ownerId === b.ownerId) {
      assert.ok(an.tasks[a.id].finish <= an.tasks[b.id].start + 1e-9 || an.tasks[b.id].finish <= an.tasks[a.id].start + 1e-9, a.id + ' と ' + b.id + ' が重なった');
    }
  }
});

test('マイルストーンバッファ: 山崩しが有効なら、固定日で寄せても同じ担当者の作業の計画の位置を新しく重ねない（いろいろな計画で）', () => {
  // 決まった種で計画を作る。マイルストーンは後の作業の前提にもなり、担当は 2 人、固定日は 11/3〜11/14。
  // fitFixed の山崩し（overlapping）を常に「重ならない」にする・寄せる前の位置へ戻す行を外す、のどちらでも落ちる（確かめ済み）
  let seed = 11;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const pairs = (doc, an) => {
    const out = new Set(), ts = doc.tasks.filter((t) => t.kind === 'task' && an.tasks[t.id].days > 0);
    for (const a of ts) for (const b of ts) {
      const ra = an.tasks[a.id], rb = an.tasks[b.id];
      if (a.id < b.id && a.ownerId === b.ownerId && ra.start < rb.finish - 1e-6 && rb.start < ra.finish - 1e-6) out.add(a.id + '|' + b.id);
    }
    return out;
  };
  let moved = 0;
  for (let n = 0; n < 500; n++) {
    const nodes = [];
    const count = 5 + Math.floor(rnd() * 8), msCount = 1 + Math.floor(rnd() * 2);
    for (let i = 0; i < count + msCount; i++) {
      const isMs = i > 0 && i < count + msCount - 1 && nodes.filter((x) => x.kind === 'milestone').length < msCount && rnd() < 0.3;
      nodes.push(isMs ? { id: 'n' + i, kind: 'milestone', fixedOn: '2026-11-' + String(3 + Math.floor(rnd() * 12)).padStart(2, '0') }
        : { id: 'n' + i, title: 'n' + i, duration: 1 + Math.floor(rnd() * 4), ownerId: rnd() < 0.6 ? 'm1' : 'm2' });
    }
    const links = [];
    nodes.forEach((x, i) => {
      const later = nodes.slice(i + 1);
      links.push({ from: x.id, to: later.length && rnd() < 0.75 ? pick(later).id : 'g' });
      if (later.length > 1 && rnd() < 0.3) links.push({ from: x.id, to: pick(later).id });
    });
    const raw = { schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
      members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }], tasks: [{ id: 'g', kind: 'goal' }].concat(nodes), links };
    const d = project.normalize(JSON.parse(JSON.stringify(raw)));
    const base = project.normalize(JSON.parse(JSON.stringify(raw)));
    base.tasks.forEach((t) => { if (t.kind === 'milestone') t.fixedOn = null; });
    const an = analyze(d), bn = analyze(base);
    if (an.cycle) continue;
    if (d.tasks.some((t) => t.kind === 'task' && an.tasks[t.id].start !== bn.tasks[t.id].start)) moved++;
    const where = '計画 ' + n + '（' + JSON.stringify(raw) + '）';
    // 寄せるのは前へだけ。固定日のせいで元の位置より後ろへ遅らせない
    for (const t of d.tasks) if (t.kind === 'task') assert.ok(an.tasks[t.id].start <= bn.tasks[t.id].start + 1e-6, where + ' で ' + t.id + ' が後ろへ動いた');
    const before = pairs(base, bn);
    for (const p of pairs(d, an)) assert.ok(before.has(p), where + ' で ' + p + ' が新しく重なった');
  }
  assert.ok(moved > 20, '固定日で作業が動いた計画が少なすぎる（' + moved + ' 件）');
});

test('納期からの逆算: チェーンのゴールに固定日があれば、プロジェクトバッファの終わりを固定日に合わせて計画を後ろへずらす', () => {
  const before = analyze(plan());
  // 今日から積むと PB の終わりは 7.5。11/20 の終わり = 19 なので 11.5 日遅らせる
  const an = analyze(plan({ g: '2026-11-20' }));
  assert.deepEqual(an.backward, { id: 'g', fixedOn: '2026-11-20', lead: 11.5 });
  assert.deepEqual([an.tasks.a.start, an.tasks.ms.finish, an.tasks.c.start, an.chainEnd, an.span], [11.5, 14.5, 14.5, 16.5, 19]);
  assert.equal(an.tasks.b.start, before.tasks.b.start + 11.5); // 合流側も一緒にずれる
  assert.equal(an.chainLength, before.chainLength);
  assert.equal(an.dates.end, '2026-11-20');
  // 見込みもチェーンの先頭は計画の開始まで待つので、バッファは使っていない
  assert.deepEqual([an.tasks.a.fStart, an.progress.bufferUsed, an.deadlines[0].state, an.deadlines[0].bufferOver], [11.5, 0, 'ok', 0]);
  const w = an.warnings.find((x) => /逆算/.test(x.text));
  assert.equal(w.level, 'info');
  assert.match(w.text, /ゴール「#1 G」の固定日 2026-11-20 から逆算して計画しています.*11\.5 日遅く置いています/);
  assert.doesNotMatch(w.text, /マイルストーンの前工程/, '固定日のあるマイルストーンがなければ、寄せる話はしない');
});

test('納期からの逆算: 今日から積んでも越える固定日・固定日のないゴール・開始日のない計画では、ずらさない', () => {
  const before = analyze(plan());
  for (const an of [analyze(plan({ g: '2026-11-05' })), before]) {
    assert.equal(an.backward, null);
    assert.equal(an.tasks.a.start, 0);
    assert.ok(!an.warnings.some((x) => /逆算/.test(x.text)));
  }
  const d = plan({ g: '2026-11-20' });
  d.project.startDate = null;
  assert.equal(analyze(d).backward, null);
});

test('納期からの逆算: チェーン上の固定日のマイルストーンは、そこまでのチェーンを固定日 − MB へ寄せ、後ろのチェーンはゴールに合わせる', () => {
  // ゴールは 11/20（PB の終わり 19）。ms は 11/6 の終わり（5）− MB 1.5 = 3.5 までに着く
  const an = analyze(plan({ g: '2026-11-20', ms: '2026-11-06' }));
  assert.deepEqual([an.tasks.a.start, an.tasks.a.finish, an.tasks.ms.finish, an.tasks.c.start, an.span], [0.5, 3.5, 3.5, 14.5, 19]);
  assert.ok(an.tasks.a.critical && an.tasks.c.critical);
  // 見込み: c は ms のあとすぐではなく、計画の開始まで待つ（間の空いたチェーン）
  assert.deepEqual([an.tasks.a.fStart, an.tasks.ms.fFinish, an.tasks.c.fStart], [0.5, 3.5, 14.5]);
  const ms = an.deadlines.find((x) => x.id === 'ms');
  assert.deepEqual([ms.state, ms.milestoneBuffer, ms.mbFrom, ms.bufferUsed], ['ok', 1.5, 3.5, 0]);
  // 寄せきれない固定日なら、起点から積んではみ出しとして出す
  const late = analyze(plan({ g: '2026-11-20', ms: '2026-11-03' }));
  assert.deepEqual([late.tasks.a.start, late.deadlines.find((x) => x.id === 'ms').state], [0, 'late']);
});

test('納期からの逆算: 見込みでも、チェーン上のマイルストーンは計画の位置まで待ち、合流側の作業も計画の開始まで待つ', () => {
  // x(3) → m1（固定 11/6）→ m2 → g（固定 11/20）、f(1) → m2。チェーンの作業は m1 の前へ寄り、m2 の後ろに作業はない
  const d = project.normalize({
    schema: project.SCHEMA,
    project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
    tasks: [
      { id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-20' },
      { id: 'm1', kind: 'milestone', title: 'M1', fixedOn: '2026-11-06' },
      { id: 'm2', kind: 'milestone', title: 'M2' },
      { id: 'x', title: 'X', duration: 3 },
      { id: 'f', title: 'F', duration: 1 }
    ],
    links: [{ from: 'x', to: 'm1' }, { from: 'm1', to: 'm2' }, { from: 'm2', to: 'g' }, { from: 'f', to: 'm2' }]
  });
  const an = analyze(d);
  assert.deepEqual([an.tasks.x.start, an.tasks.m1.finish, an.tasks.f.start, an.tasks.m2.finish, an.span], [0.5, 3.5, 16, 17.5, 19]);
  // 以前は m2 とゴールが前提のそろう 3.5 に着き、f を 0 に留めていた。m2 は間の後ろなので、f が 17 に終わっても計画の位置 17.5 に着く
  assert.deepEqual([an.tasks.f.fStart, an.tasks.m2.fFinish, an.tasks.g.fFinish], [16, 17.5, 17.5]);
});

/** 休みなし・開始日 = 今日の計画（tasks・links をそのまま） */
function bare(tasks, links, extra) {
  return project.normalize({ schema: project.SCHEMA, project: Object.assign({ name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, extra || {}), tasks, links });
}

test('納期からの逆算: 合わせるのはチェーンのゴールの早いほうの固定日。チェーンにないゴールの固定日では逆算しない。合流の前倒しも数に入れる', () => {
  // g: a(4) → g（チェーン）、g2: b(1) → g2。チェーン 4・PB 2 で、今日から積むと PB の終わりは 6
  const two = (fg, fg2) => bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: fg }, { id: 'g2', kind: 'goal', title: 'G2', fixedOn: fg2 },
    { id: 'a', title: 'A', duration: 4 }, { id: 'b', title: 'B', duration: 1 }], [{ from: 'a', to: 'g' }, { from: 'b', to: 'g2' }]);
  assert.equal(analyze(two(null, '2026-11-20')).backward, null, 'チェーンにないゴールの固定日では逆算しない');
  // 2 つともチェーン（同じ長さ）なら早いほう: 11/12 の終わり = 11
  const both = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-20' }, { id: 'g2', kind: 'goal', title: 'G2', fixedOn: '2026-11-12' },
    { id: 'a', title: 'A', duration: 4 }, { id: 'b', title: 'B', duration: 4 }], [{ from: 'a', to: 'g' }, { from: 'b', to: 'g2' }]);
  const an = analyze(both);
  assert.deepEqual([an.backward.id, an.backward.lead, an.span], ['g2', 5, 11]);
  // 合流の前倒し: a(3) → c(3) → g、f(2.5) → c。f は合流バッファ 1.3 の手前で 0.8 日早く始まる（offset 0.8）
  const off = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-20' }, { id: 'a', title: 'A', duration: 3 }, { id: 'c', title: 'C', duration: 3 }, { id: 'f', title: 'F', duration: 2.5 }],
    [{ from: 'a', to: 'c' }, { from: 'c', to: 'g' }, { from: 'f', to: 'c' }]);
  const o = analyze(off);
  assert.equal(o.offset, 0.8);
  assert.equal(o.span, 19, 'PB の終わりは前倒しの分を入れても固定日の終わりちょうど');
  assert.equal(o.tasks.f.start, 19 - 9 - 0.8);
});

test('固定日: チェーンにないゴールの固定日は、前提が計画で遅く置かれても見込み（できるだけ早く）で比べる', () => {
  // ゴール g の前提 a(10)、ゴール g2（固定 11/6）の前提 b(2)。b の計画は 8〜10 だが、見込みは 0〜2 で間に合う
  const d = bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'g2', kind: 'goal', title: 'G2', fixedOn: '2026-11-06' },
    { id: 'a', title: 'A', duration: 10 }, { id: 'b', title: 'B', duration: 2 }], [{ from: 'a', to: 'g' }, { from: 'b', to: 'g2' }]);
  const an = analyze(d);
  assert.deepEqual([an.tasks.b.fStart, an.tasks.b.fFinish, an.deadlines[0].state], [0, 2, 'ok']);
});

test('見込み: 実行中にチェーンが早まれば、ゴールの見込みも合流側も一緒に早まる', () => {
  const d = bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 4 }, { id: 'c', title: 'C', duration: 2 }, { id: 'f', title: 'F', duration: 2 }],
    [{ from: 'a', to: 'c' }, { from: 'c', to: 'g' }, { from: 'f', to: 'g' }]);
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 });
  const an = analyze(d, '2026-11-03');
  assert.deepEqual([an.tasks.g.fFinish, an.progress.projected, an.tasks.f.fFinish], [3, 3, 3]);
});

test('見込み: 何も進んでいなければ、前提のないマイルストーンの見込みは計画と同じ位置', () => {
  const d = bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'm', kind: 'milestone', title: 'M' }, { id: 'a', title: 'A', duration: 5 }, { id: 'b', title: 'B', duration: 1 }],
    [{ from: 'a', to: 'g' }, { from: 'm', to: 'b' }, { from: 'b', to: 'g' }]);
  const an = analyze(d);
  assert.ok(an.tasks.m.finish > 0);
  assert.equal(an.tasks.m.fFinish, an.tasks.m.finish);
});

test('納期からの逆算: 計画中にチェーンの作業を始めたら、それが今日より後ろへ行く分はずらさない（今日から積む）', () => {
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'a', title: 'A', duration: 6, status: 'doing', startedOn: TODAY, remaining: 4 },
    { id: 'b', title: 'B', duration: 2 }], [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }]);
  const an = analyze(d);
  assert.equal(an.backward, null);
  assert.deepEqual([an.tasks.a.start, an.tasks.a.finish, an.tasks.g.fFinish], [0, 4, 4]);
  // 合流側の作業中は、チェーンを動かさない理由にならない
  project.findTask(d, 'a').status = 'todo';
  Object.assign(project.findTask(d, 'b'), { status: 'doing', startedOn: TODAY, remaining: 1 });
  assert.ok(analyze(d).backward.lead > 0);
});

test('納期からの逆算: 実行中は確定時の完了日までしかずらさない。逆算せずに確定した計画は、あとからゴールに固定日を付けても動かない', () => {
  const d = plan();
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  project.findTask(d, 'g').fixedOn = '2026-11-20';
  const an = analyze(d, '2026-11-04');
  assert.equal(an.backward, null);
  assert.deepEqual([an.tasks.a.start, an.baseline.endMoved], [0, false]);
  // 逆算して確定した計画は、確定した日から日がたっても確定時の位置を保つ
  const e = plan({ g: '2026-11-20' });
  baseline.commit(e, baseline.create(e, analyze(e), TODAY));
  const en = analyze(e, '2026-11-05');
  assert.deepEqual([en.backward.lead, en.tasks.a.start, en.dates.end, en.baseline.endMoved], [11.5, 11.5, '2026-11-20', false]);
});

test('納期からの逆算: 乱数の計画で、固定日は作業を後ろへ動かさず、担当の重なりを新しく作らず、何も進んでいなければバッファの消費を増やさない', () => {
  // 山崩しの計画では、何も進んでいなくても見込みが計画からずれてバッファを使うことが前からある。固定日のない計画と比べて増えないことを見る
  let seed = 23;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const pairs = (doc, an) => {
    const out = new Set(), ts = doc.tasks.filter((t) => t.kind === 'task' && an.tasks[t.id].days > 0);
    for (const a of ts) for (const b of ts) {
      const ra = an.tasks[a.id], rb = an.tasks[b.id];
      if (a.id < b.id && a.ownerId === b.ownerId && ra.start < rb.finish - 1e-6 && rb.start < ra.finish - 1e-6) out.add(a.id + '|' + b.id);
    }
    return out;
  };
  let pulled = 0;
  for (let n = 0; n < 400; n++) {
    const nodes = [], count = 5 + Math.floor(rnd() * 8);
    for (let i = 0; i < count; i++) {
      const isMs = i > 0 && i < count - 1 && rnd() < 0.3;
      nodes.push(isMs ? { id: 'n' + i, kind: 'milestone', fixedOn: rnd() < 0.7 ? '2026-11-' + String(3 + Math.floor(rnd() * 12)).padStart(2, '0') : null }
        : { id: 'n' + i, title: 'n' + i, duration: 1 + Math.floor(rnd() * 4), ownerId: rnd() < 0.6 ? 'm1' : 'm2' });
    }
    const links = [];
    nodes.forEach((x, i) => {
      const later = nodes.slice(i + 1);
      links.push({ from: x.id, to: later.length && rnd() < 0.75 ? pick(later).id : 'g' });
      if (later.length > 1 && rnd() < 0.3) links.push({ from: x.id, to: pick(later).id });
    });
    const raw = { schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
      members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }], tasks: [{ id: 'g', kind: 'goal', fixedOn: '2026-12-' + String(1 + Math.floor(rnd() * 20)).padStart(2, '0') }].concat(nodes), links };
    const d = project.normalize(JSON.parse(JSON.stringify(raw))), base = project.normalize(JSON.parse(JSON.stringify(raw)));
    base.tasks.forEach((t) => { if (t.kind === 'milestone') t.fixedOn = null; });
    const plain = project.normalize(JSON.parse(JSON.stringify(base)));
    plain.tasks.forEach((t) => { t.fixedOn = null; });
    const an = analyze(d), bn = analyze(base), pn = analyze(plain);
    if (an.cycle) continue;
    if (an.chainPulled) pulled++;
    const where = '計画 ' + n + '（' + JSON.stringify(raw) + '）';
    for (const t of d.tasks) {
      if (t.kind === 'task') assert.ok(an.tasks[t.id].start <= bn.tasks[t.id].start + 1e-6, where + ' で ' + t.id + ' が後ろへ動いた');
      if (t.kind === 'milestone' && !d.links.some((l) => l.to === t.id)) assert.equal(an.tasks[t.id].fFinish, an.tasks[t.id].finish, where + ' で前提のない ' + t.id + ' の見込みが計画とずれた');
    }
    assert.equal(bn.progress.bufferUsed, pn.progress.bufferUsed, where + ' で逆算するとバッファの消費が変わった');
    assert.ok(an.progress.bufferUsed <= bn.progress.bufferUsed + 1e-6, where + ' でマイルストーンの固定日がバッファの消費を増やした');
    const before = pairs(base, bn);
    for (const p of pairs(d, an)) assert.ok(before.has(p), where + ' で ' + p + ' が新しく重なった');
  }
  assert.ok(pulled > 20, 'チェーンを寄せた計画が少なすぎる（' + pulled + ' 件）');
});

test('見込み: 0 日の作業をはさんだチェーンも、リレーで進む（間とみなして計画の位置まで待たない）', () => {
  // A(5) → Z(0 日) → M（固定 11/6）→ C → G（固定 12/31）。確定して A を 1 日目に終えると、M は Z を通して 1 日目に着く
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'ms', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' },
    { id: 'a', title: 'A', duration: 5 }, { id: 'z', title: 'Z', duration: 0 }, { id: 'c', title: 'C', duration: 2 }],
    [{ from: 'a', to: 'z' }, { from: 'z', to: 'ms' }, { from: 'ms', to: 'c' }, { from: 'c', to: 'g' }]);
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: TODAY, finishedOn: '2026-11-03' });
  const an = analyze(d, '2026-11-03');
  assert.deepEqual([an.tasks.ms.fFinish, an.deadlines.find((x) => x.id === 'ms').state], [1, 'ok']);
});

test('納期からの逆算: チェーンにない固定日のゴールは、逆算でずらして固定日を越えさせない', () => {
  // a(2) → g2（チェーン外、固定 11/12 の終わり = 11）、a → b(6) → g（チェーン、固定 11/30）。今日から積むと g2 は 8 なので、3 日までしかずらさない
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'g2', kind: 'goal', title: 'G2', fixedOn: '2026-11-12' },
    { id: 'a', title: 'A', duration: 2 }, { id: 'b', title: 'B', duration: 6 }], [{ from: 'a', to: 'g2' }, { from: 'a', to: 'b' }, { from: 'b', to: 'g' }]);
  const an = analyze(d);
  assert.deepEqual([an.backward.lead, an.tasks.g2.finish, an.deadlines.find((x) => x.id === 'g2').state], [3, 11, 'ok']);
});

test('見込み: 間の後ろのチェーンは、バトンを渡されるまで計画の位置で待ち、渡されたらリレーで始める（確定した日の消費は 0、先行すれば回復）', () => {
  // x(3) → m1（固定 11/6）→ y(2) → g（固定 11/30）。逆算と m1 の寄せで x と y の間が空く
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'm1', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' },
    { id: 'x', title: 'X', duration: 3 }, { id: 'y', title: 'Y', duration: 2 }], [{ from: 'x', to: 'm1' }, { from: 'm1', to: 'y' }, { from: 'y', to: 'g' }]);
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  // 確定した日: 何も進んでいないので、y は計画の位置で待ち、消費は 0（間を回復と数えない）
  const c0 = analyze(d);
  assert.ok(c0.chainPulled);
  // 間の印は y だけ（m1 は寄せた側、ゴールは y がチェーンの終わりに接している）
  assert.deepEqual(['x', 'm1', 'y', 'g'].map((id) => !!c0.tasks[id].gap), [false, false, true, false]);
  assert.deepEqual([c0.tasks.y.fStart, c0.progress.bufferUsed], [c0.tasks.y.start, 0]);
  assert.equal(c0.tasks.g.fFinish, c0.chainEnd, '待ったゴールは、前提より遅くてもチェーンの終わりに置いたまま');
  // x が 1 日目に終わると、m1 に着いて y にバトンが渡る。y は計画の日まで待たずに始め、早まった分が回復になる
  Object.assign(project.findTask(d, 'x'), { status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 });
  const an = analyze(d, '2026-11-03');
  assert.deepEqual([an.tasks.y.fStart, an.progress.projected], [1, 3]);
  assert.ok(an.progress.bufferUsed < 0);
});

test('見込み: 今日から積む計画では、前提のないチェーンの先頭のマイルストーンは、これまでどおり開始日に着く', () => {
  // m → a(3) → c(3) → g、f(2.5) → c。合流の前倒しで m の計画は 0.8 だが、見込みは前の版と同じ 0
  const d = bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'm', kind: 'milestone', title: 'M' }, { id: 'a', title: 'A', duration: 3 }, { id: 'c', title: 'C', duration: 3 }, { id: 'f', title: 'F', duration: 2.5 }],
    [{ from: 'm', to: 'a' }, { from: 'a', to: 'c' }, { from: 'c', to: 'g' }, { from: 'f', to: 'c' }]);
  const an = analyze(d);
  assert.deepEqual([an.offset, an.tasks.m.critical, an.tasks.m.finish, an.tasks.m.fFinish], [0.8, true, 0.8, 0]);
});

test('マイルストーンバッファ: 山崩しで寄せるとき、まだ位置の決まらない作業の仮の位置（実行中の完了した作業を含む）は避けない', () => {
  // t と k（同じ担当）が m の前提。確定後に k を終え、m の固定日を早めた。t は今日から置ける
  const d = project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [{ id: 'm1', name: 'A' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-11-09' }, { id: 't', title: 'T', duration: 3, ownerId: 'm1' },
      { id: 'k', title: 'K', duration: 3, ownerId: 'm1' }, { id: 'c', title: 'C', duration: 2 }],
    links: [{ from: 't', to: 'm' }, { from: 'k', to: 'm' }, { from: 'm', to: 'c' }, { from: 'c', to: 'g' }] });
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  Object.assign(project.findTask(d, 'k'), { status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 });
  project.findTask(d, 'm').fixedOn = '2026-11-05';
  assert.equal(analyze(d).tasks.t.start, 0);
});

test('見込み: チェーンを寄せていない計画では、完了した作業が作る見かけの間を待たない（前の版と同じ）', () => {
  // n0(4) → n2（完了）→ n3(1) → g、n1(3) → n2・n3。完了した n2 は 0 日で、合流バッファの分だけ前に置かれる
  const raw = (ms) => bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'n0', title: 'n0', duration: 4 }, { id: 'n1', title: 'n1', duration: 3 },
    { id: 'n2', title: 'n2', duration: 1, status: 'done', startedOn: TODAY, finishedOn: TODAY }, { id: 'n3', title: 'n3', duration: 1 }].concat(ms ? [{ id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-12-20' }] : []),
  [{ from: 'n0', to: 'n2' }, { from: 'n1', to: 'n3' }, { from: 'n1', to: 'n2' }, { from: 'n2', to: 'n3' }, { from: 'n3', to: 'g' }].concat(ms ? [{ from: 'n1', to: 'm' }, { from: 'm', to: 'g' }] : []));
  // 固定日なし／チェーンを寄せない遠い固定日のマイルストーンあり、のどちらでも g の見込みは 5
  for (const ms of [false, true]) {
    const an = analyze(raw(ms), '2026-11-03');
    assert.equal(an.chainPulled, false);
    assert.equal(an.tasks.g.fFinish, 5, ms ? '遠い固定日あり' : '固定日なし');
  }
  // 遠い固定日のマイルストーンがチェーン上（n0 → m）でも、計画の食い違い（前に置かれた完了の n2）を理由に n0 を寄せない
  const chainMs = raw(false);
  chainMs.tasks.push(project.normalize({ schema: project.SCHEMA, project: { name: 'x' }, tasks: [{ id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-12-20' }], links: [] }).tasks[0]);
  chainMs.links.push({ from: 'n0', to: 'm' }, { from: 'm', to: 'g' });
  const cm = analyze(chainMs, '2026-11-03');
  assert.deepEqual([cm.chainPulled, cm.tasks.n3.fStart], [false, 4]);
});

test('見込み: 間を待ったチェーンのゴールは、前提が先に着いてもチェーンの終わりに置く', () => {
  // a(10) → m（固定 11/20）→ g（固定 12/31）。m の寄せでゴールの前に間が空く。m は 14 に着くが、g はチェーンの終わり
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-11-20' }, { id: 'a', title: 'A', duration: 10 }],
    [{ from: 'a', to: 'm' }, { from: 'm', to: 'g' }]);
  const an = analyze(d);
  assert.ok(an.chainPulled);
  assert.ok(an.tasks.m.fFinish < an.chainEnd);
  assert.equal(an.tasks.g.fFinish, an.chainEnd);
});

test('納期からの逆算: 逆算して確定したあとでゴールの固定日を遅らせても、確定時の位置を保つ。前提のない固定日のゴールは上限にしない', () => {
  const e = plan({ g: '2026-11-20' });
  baseline.commit(e, baseline.create(e, analyze(e), TODAY));
  project.findTask(e, 'g').fixedOn = '2026-12-20';
  const en = analyze(e, '2026-11-04');
  assert.deepEqual([en.backward.lead, en.tasks.a.start, en.dates.end, en.baseline.endMoved], [11.5, 11.5, '2026-11-20', false]);
  // 前提のない（何も約束していない）固定日のゴールは、ほかのゴールの逆算を限らない
  const d = plan({ g: '2026-11-20' });
  d.tasks.push(project.normalize({ schema: project.SCHEMA, project: { name: 'x' }, tasks: [{ id: 'g3', kind: 'goal', title: 'G3', fixedOn: '2026-11-03' }], links: [] }).tasks[0]);
  assert.equal(analyze(d).backward.lead, 11.5);
});

test('見込み: 間の後ろのゴールも、前提が済めば（バトンを渡されれば）リレーで着く', () => {
  // a(10) → m（固定 11/20）→ g（固定 12/31）。確定して a を 11/3 に終えると、m に着いてゴールにバトンが渡る
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-11-20' }, { id: 'a', title: 'A', duration: 10 }],
    [{ from: 'a', to: 'm' }, { from: 'm', to: 'g' }]);
  baseline.commit(d, baseline.create(d, analyze(d), TODAY));
  assert.equal(analyze(d).tasks.g.fFinish, analyze(d).chainEnd, '渡される前はチェーンの終わりで待つ');
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: TODAY, finishedOn: '2026-11-03' });
  const an = analyze(d, '2026-11-04');
  assert.equal(an.tasks.g.fFinish, an.tasks.m.fFinish);
  assert.ok(an.tasks.g.fFinish < an.chainEnd);
});

test('見込み: バトンは、山崩しのリソース依存（同じ担当の前の作業）が済むまで渡らない。0 日の前提だけのチェーンの先頭も待つ', () => {
  // x(3, m1) → m（固定 11/6）、y(2, m1) → g（固定 11/30）。同じ担当なので y は x の後ろ（リソース依存 x → y）
  const d = project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [{ id: 'm1', name: 'A' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' },
      { id: 'x', title: 'X', duration: 3, ownerId: 'm1' }, { id: 'y', title: 'Y', duration: 2, ownerId: 'm1' }],
    links: [{ from: 'x', to: 'm' }, { from: 'm', to: 'g' }, { from: 'y', to: 'g' }] });
  const an = analyze(d);
  const rl = an.resourceLinks.map((l) => l.from + '>' + l.to);
  assert.ok(an.chainPulled && rl.includes('x>y'), JSON.stringify(rl));
  assert.equal(an.tasks.y.fStart, an.tasks.y.start, 'x がまだなので、y は計画の位置で待つ');
  // 完了した前提（0 日）だけが付いたチェーンの先頭も、逆算した計画では計画の開始まで待つ（確定した日の消費は 0）
  const e = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, { id: 'p', title: 'P', duration: 1, status: 'done', startedOn: TODAY, finishedOn: TODAY },
    { id: 'a', title: 'A', duration: 3 }, { id: 'b', title: 'B', duration: 2 }], [{ from: 'p', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'g' }]);
  const en = analyze(e);
  assert.equal(en.tasks.a.fStart, en.tasks.a.start);
  baseline.commit(e, baseline.create(e, en, TODAY));
  assert.equal(analyze(e).progress.bufferUsed, 0);
});

test('見込み: 今日から積む計画では、完了した前提の付いたチェーンの作業は、これまでどおり今日から始まる（先頭として待たない）', () => {
  // p（完了）→ a(3) → c(3) → g、f(2.5) → c。合流の前倒しで a の計画は 0.8 だが、見込みは前の版と同じ今日（0）
  const d = bare([{ id: 'g', kind: 'goal', title: 'G' }, { id: 'p', title: 'P', duration: 1, status: 'done', startedOn: TODAY, finishedOn: TODAY },
    { id: 'a', title: 'A', duration: 3 }, { id: 'c', title: 'C', duration: 3 }, { id: 'f', title: 'F', duration: 2.5 }],
    [{ from: 'p', to: 'a' }, { from: 'a', to: 'c' }, { from: 'c', to: 'g' }, { from: 'f', to: 'c' }]);
  const an = analyze(d);
  assert.deepEqual([an.offset, an.tasks.a.critical, an.tasks.a.start, an.tasks.a.fStart], [0.8, true, 0.8, 0]);
});

test('マイルストーンバッファ: 前から寄せる段は、作業の並び順に依らず、始められる日が早い作業から置く。同じならチェーン上を先に置く', () => {
  // a(2, m1) → c(3) → ms（固定 11/06）→ d(4) → g（固定 11/30）、b(m1) → ms。b の番号を a より小さくし、b を先に並べても、
  // a が先に今日から始まる（0.14.0 では b, a の順だと b が先に置かれ、ms が late になった）
  const make = (order, bDays) => {
    const all = {
      g: { id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-11-30' }, ms: { id: 'ms', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' },
      b: { id: 'b', no: 3, title: 'B', duration: bDays, ownerId: 'm1' }, a: { id: 'a', no: 4, title: 'A', duration: 2, ownerId: 'm1' },
      c: { id: 'c', title: 'C', duration: 3, ownerId: 'm2' }, d: { id: 'd', title: 'D', duration: 4, ownerId: 'm3' }
    };
    return project.normalize({ schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF },
      members: [{ id: 'm1', name: 'A' }, { id: 'm2', name: 'B' }, { id: 'm3', name: 'C' }], tasks: order.map((k) => all[k]),
      links: [['a', 'c'], ['c', 'ms'], ['ms', 'd'], ['d', 'g'], ['b', 'ms']].map(([from, to]) => ({ from, to })) });
  };
  // b(1): b は 1 日目からしか始められないので、0 日目から始められる a が先
  // b(3): どちらも 0 日目から始められる（同点）。チェーン上の a が先
  for (const [bDays, want] of [[1, [[0, 2], [2, 3], [2, 5], [5, 5]]], [3, [[0, 2], [2, 5], [2, 5], [5, 5]]]]) {
    for (const order of [['g', 'ms', 'b', 'a', 'c', 'd'], ['g', 'ms', 'a', 'b', 'c', 'd']]) {
      const an = analyze(make(order, bDays)), where = 'b ' + bDays + ' 日、' + order.join();
      assert.deepEqual(['a', 'b', 'c', 'ms'].map((id) => [an.tasks[id].start, an.tasks[id].finish]), want, where);
      assert.notEqual(an.deadlines.find((x) => x.id === 'ms').state, 'late', where);
    }
  }
});

test('見込み: チェーンにつながらない 0 日の作業が前提にあっても、間の後ろのチェーンは計画の位置で待つ', () => {
  // a(3) → ms（固定 11/10）→ c(2) → g（固定 12/31）に、どこにもつながらない 0 日の作業 z → c を足す。
  // z はリレーを渡さない（チェーンにつながっていない）ので、c の前の間は消えない（0.14.0 では z が間を消し、c が 7.5 日目から始まった）
  const make = (withZ) => bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'ms', kind: 'milestone', title: 'M', fixedOn: '2026-11-10' },
    { id: 'a', title: 'A', duration: 3 }, { id: 'c', title: 'C', duration: 2 }].concat(withZ ? [{ id: 'z', title: 'Z', duration: 0 }] : []),
  [{ from: 'a', to: 'ms' }, { from: 'ms', to: 'c' }, { from: 'c', to: 'g' }].concat(withZ ? [{ from: 'z', to: 'c' }] : []));
  for (const withZ of [false, true]) {
    const an = analyze(make(withZ)), c = an.tasks.c;
    assert.ok(an.chainPulled);
    assert.deepEqual([!!c.gap, c.fStart], [true, c.start], 'z ' + (withZ ? 'あり' : 'なし'));
  }
});

test('見込み: 間の印は、固定日の寄せで前提が前へ動いたときだけ付く（合流バッファで空いて見えるだけの所では待たない）', () => {
  // t0（0 日・完了）→ m1（固定 11/06）→ t3(2) → t4(0 日) → g（固定 12/04）、t2(1) → t4。
  // m1 は到達しているので t3 はリレーで始まり、t4 は合流バッファの分だけ前に置かれてゴールとの間が空いて見えるが、
  // そこは寄せてできた間ではないので、ゴールはチェーンの終わりまで待たない（0.14.0 は 32 日目まで待たせた）
  const d = bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-04' }, { id: 't0', title: 'T0', duration: 0, status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 },
    { id: 'm1', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' }, { id: 't2', title: 'T2', duration: 1 }, { id: 't3', title: 'T3', duration: 2 }, { id: 't4', title: 'T4', duration: 0 }],
  [{ from: 't0', to: 'm1' }, { from: 'm1', to: 't3' }, { from: 't2', to: 't4' }, { from: 't3', to: 't4' }, { from: 't4', to: 'g' }]);
  const an = analyze(d);
  assert.ok(an.chainPulled);
  assert.deepEqual([!!an.tasks.t3.gap, !!an.tasks.g.gap], [true, false]);
  // t3 はバトンを渡されてリレーで始まり（計画の開始より前）、ゴールもチェーンの終わりまで待たずに着く
  assert.ok(an.tasks.t3.fStart < an.tasks.t3.start);
  assert.ok(an.tasks.g.fFinish < an.chainEnd);
});

test('見込み: 寄せたチェーンと間の後ろの作業の間に未着手の 0 日の作業があっても、間の後ろは計画の位置で待つ（0 日の作業を完了にするまで）', () => {
  // a(3) → m（固定 11/05）→ g（固定 12/31）、a → z(0 日) → x(2) → g。z は寄せの対象の外で、x の直前に置かれたまま。
  // 0 日の作業は、たどった先のリレーを渡す前提（a）の終わりで比べるので、x の前は間になる（0.14.0 では x が 3 日目から始まった）
  const make = (withZ) => bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'm', kind: 'milestone', title: 'M', fixedOn: '2026-11-05' },
    { id: 'a', title: 'A', duration: 3 }, { id: 'x', title: 'X', duration: 2 }].concat(withZ ? [{ id: 'z', title: 'Z', duration: 0 }] : []),
  [{ from: 'a', to: 'm' }, { from: 'm', to: 'g' }, { from: 'x', to: 'g' }].concat(withZ ? [{ from: 'a', to: 'z' }, { from: 'z', to: 'x' }] : [{ from: 'a', to: 'x' }]));
  for (const withZ of [false, true]) {
    const d = make(withZ), where = 'z ' + (withZ ? 'あり' : 'なし');
    baseline.commit(d, baseline.create(d, analyze(d), TODAY));
    const c0 = analyze(d), x = c0.tasks.x;
    assert.deepEqual([!!x.gap, x.fStart, c0.progress.bufferUsed], [true, x.start, 0], where + '（確定した日の消費は 0）');
    // a を終えても、z が未着手ならバトンは渡らない。z も終えるとリレーで始まる
    Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 });
    assert.equal(analyze(d, '2026-11-03').tasks.x.fStart, withZ ? x.start : 1, where + '（a を終えた）');
    if (withZ) {
      Object.assign(project.findTask(d, 'z'), { status: 'done', startedOn: TODAY, finishedOn: TODAY });
      assert.equal(analyze(d, '2026-11-03').tasks.x.fStart, 1, where + '（z も終えた）');
    }
  }
});

test('見込み: ゴールの手前の間は、チェーンの終わりで比べる（チェーン上の別の流れがチェーンの終わりで終われば、間ではない）', () => {
  // a(3) → ms（固定 11/04）→ g、b(3) → g（固定 12/31）。ms は寄せで前へ動くが、b がチェーンの終わりで g に渡すので g は待たない
  const an = analyze(bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-31' }, { id: 'ms', kind: 'milestone', title: 'M', fixedOn: '2026-11-04' },
    { id: 'a', title: 'A', duration: 3 }, { id: 'b', title: 'B', duration: 3 }], [{ from: 'a', to: 'ms' }, { from: 'ms', to: 'g' }, { from: 'b', to: 'g' }]));
  assert.ok(an.chainPulled);
  assert.deepEqual([an.tasks.b.critical, an.tasks.b.finish, !!an.tasks.g.gap], [true, an.chainEnd, false]);
});

test('見込み: 間の印は寄せてできた間にだけ付き、リレーを渡す前提のないチェーンの先頭には付けない', () => {
  // t0（2 日・完了）→ m1（固定 11/06）→ t2(2) → g（固定 12/06）。完了した t0 は 0 日でチェーンにつながらないので、m1 はチェーンの先頭。
  // t2 の前は m1 を寄せてできた間。印は見込みには、先頭の待ちと同じに効く（印の意味をそろえるためのテスト）
  const an = analyze(bare([{ id: 'g', kind: 'goal', title: 'G', fixedOn: '2026-12-06' }, { id: 't0', title: 'T0', duration: 2, status: 'done', startedOn: TODAY, finishedOn: TODAY, actual: 1 },
    { id: 'm1', kind: 'milestone', title: 'M', fixedOn: '2026-11-06' }, { id: 't2', title: 'T2', duration: 2 }], [{ from: 't0', to: 'm1' }, { from: 'm1', to: 't2' }, { from: 't2', to: 'g' }]));
  assert.ok(an.chainPulled);
  assert.deepEqual([!!an.tasks.m1.chainHead, !!an.tasks.m1.gap, !!an.tasks.t2.gap], [true, false, true]);
});

// マイルストーンのバッファ傾向グラフ（schedule の tasks[id].fever）。バッファ = そこまでの最も長い流れ × バッファ率、
// 消費 = 計画の到達からの遅れ。plan() の ms までの流れは a（3 日）なのでバッファ 1.5 日、計画の到達は 3 日目
// 流れのたどり方（リソース依存・合流で長いほう）・計画中の切り捨て・測る起点（前提がそろう時。前提の到達点もさかのぼる）・
// 実行中だけ出す・到達済みの扱いは、処理を 1 つずつ壊してこれらのテストが落ちることを確かめた
const inspector = require('../src/presentation/inspector');
const commitOn = (d) => { baseline.commit(d, baseline.create(d, analyze(d), TODAY)); return d; };
const doing = (d, id, remaining) => { Object.assign(project.findTask(d, id), { status: 'doing', startedOn: TODAY, remaining }); return d; };
const panelOf = (d, id, today) => inspector.taskPanel(ctxOf(d, today), project.findTask(d, id), {});

test('マイルストーンのバッファ: 計画中は遅れた分だけを消費とし、画面はグラフを出さずバッファの日数だけ書く', () => {
  assert.deepEqual(analyze(plan()).tasks.ms.fever, { buffer: 1.5, chainDone: 0, bufferUsed: 0, bufferRate: 0, zone: 'green' });
  // 計画中は今日から組み直すので、早く進んでも消費は 0 未満にしない
  assert.equal(analyze(doing(plan(), 'a', 1), '2026-11-03').tasks.ms.fever.bufferUsed, 0);
  const html = panelOf(plan({ ms: '2026-11-06' }), 'ms');
  assert.match(html, /このマイルストーンまでのバッファ 1.5日（そこまでの最も長い流れ × バッファ率）。バッファ傾向グラフは、計画を確定して実行中になると出します/);
  assert.doesNotMatch(html, /<svg class="fever"/);
  // コマンドも計画中は出さない
  const sum = run(plan(), ['summary', '--json'], { today: TODAY });
  assert.deepEqual(sum.data.milestones, []);
  assert.equal(run(plan(), ['task', '#2', '--json'], { today: TODAY }).data.task.fever, null);
});

test('マイルストーンのバッファ: 実行中は計画の到達からの遅れで測る（早ければマイナス）。固定日の有無に依らない', () => {
  // 11/3 に a の残り 1 日 → 見込み 2、計画より 1 日早い。進捗 2/3
  const f1 = analyze(doing(commitOn(plan()), 'a', 1), '2026-11-03').tasks.ms.fever;
  assert.deepEqual([f1.bufferUsed, Math.round(f1.chainDone * 100), f1.zone], [-1, 67, 'green']);
  // 11/4 に a の残りがまだ 3 日 → 見込み 5、2 日遅れ（バッファ 1.5 日を越える）
  const late = doing(commitOn(plan()), 'a', 3);
  const f2 = analyze(late, '2026-11-04').tasks.ms.fever;
  assert.deepEqual([f2.bufferUsed, Math.round(f2.bufferRate * 100), f2.chainDone, f2.zone], [2, 133, 0, 'red']);
  // 固定日に余裕があっても、確定した直後の消費は 0（固定日の手前のマイルストーンバッファからは測らない）
  assert.deepEqual(analyze(commitOn(plan({ ms: '2026-11-20' }))).tasks.ms.fever, { buffer: 1.5, chainDone: 0, bufferUsed: 0, bufferRate: 0, zone: 'green' });

  const html = panelOf(late, 'ms', '2026-11-04');
  assert.match(html, /<svg class="fever"[^>]*>.*このマイルストーンまでの進捗/);
  assert.match(html, /バッファ消費 133%（2日 \/ 1.5日）。要対策/);
  assert.doesNotMatch(html, /上の「固定日」で見ます/); // 固定日がなければ固定日の欄に触れない
  assert.match(panelOf(doing(commitOn(plan({ ms: '2026-11-20' })), 'a', 3), 'ms', '2026-11-04'), /上の「固定日」で見ます/);

  const sum = run(late, ['summary'], { today: '2026-11-04' });
  assert.ok(sum.lines.includes('#2 M: バッファ 消費 133%（要対策・2 / 1.5 日）、進捗 0%'));
  const json = run(late, ['summary', '--json'], { today: '2026-11-04' }).data.milestones;
  assert.deepEqual(json, [{ task: '#2', reached: false, retro: false, buffer: 1.5, bufferUsed: 2, bufferRate: 2 / 1.5, zone: 'red', progress: 0 }]);
  const { task, ...fever } = json[0];
  assert.deepEqual(run(late, ['task', '#2', '--json'], { today: '2026-11-04' }).data.task.fever, fever);
  assert.ok(run(late, ['task', '#2'], { today: '2026-11-04' }).lines.includes('バッファ 消費 133%（要対策・2 / 1.5 日）、進捗 0%'));
});

test('マイルストーンのバッファ: 到達済みは画面もコマンドも「到達済み」。前提に日数のある作業がなければバッファはない', () => {
  const d = commitOn(plan());
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: TODAY, finishedOn: '2026-11-04' });
  assert.match(panelOf(d, 'ms', '2026-11-05'), /到達済みです。/);
  assert.ok(run(d, ['summary'], { today: '2026-11-05' }).lines.includes('#2 M: バッファ 到達済み'));

  // バッファが 0 日なら fever を付けず、理由（noBuffer）ごとに文を出し分ける。固定日があっても「固定日がない」とは言わない
  const none = plan();
  network.addTask(none, { kind: 'milestone', title: 'M2', fixedOn: '2026-11-10' });
  const m2 = none.tasks.find((t) => t.title === 'M2');
  assert.deepEqual([analyze(none).tasks[m2.id].fever, analyze(none).tasks[m2.id].noBuffer], [undefined, 'none']);
  assert.match(panelOf(none, m2.id), /前工程に日数のある作業がないので、このマイルストーンまでのバッファはありません。/);
  // バッファ率 0%
  const z = plan();
  z.project.bufferRatio = 0;
  assert.equal(analyze(z).tasks.ms.noBuffer, 'ratio');
  assert.match(panelOf(z, 'ms'), /バッファ率が 0% なので、このマイルストーンまでのバッファはありません。/);
  // 流れが短く、0.1 日に満たない（3 日 × 1%）
  const small = plan();
  small.project.bufferRatio = 0.01;
  assert.equal(analyze(small).tasks.ms.noBuffer, 'small');
  // 前提の作業は日数があるが、もう終わっている（計画に使う日数は 0）。着手日・完了日がなければ、振り返りも出せないと書く
  const done = plan();
  Object.assign(project.findTask(done, 'a'), { status: 'done' });
  assert.deepEqual([analyze(done).tasks.ms.noBuffer, analyze(done).tasks.ms.retroMissing], ['done', ['a']]);
  assert.match(panelOf(done, 'ms'), /前工程の作業はもう終わっているので、このマイルストーンまでのバッファはありません（到達済み）。着手日・完了日のない作業（#3 A）があるので、見積に対する振り返りも出せません。/);
  commitOn(done);
  assert.match(panelOf(done, 'ms'), /前工程の作業は確定した時点で終わっていたので、このマイルストーンまでのバッファはありません（到達済み）。/);
});

// 確定前に前提が終わっていたマイルストーンの振り返り（schedule の retro）。plan() の ms までの見積の流れは a（3 日）→ バッファ 1.5 日。
// 計画の到達 = 前提のない作業の着手日から見積の分だけ前へ積んだ終わり、実際の到達 = 最も遅い完了日の終わり。
// 計算（前へ積む・前提のない作業だけ着手日を見る・完了日の終わり・見積・日付の欠け・前提がみな完了・到達済みだけ・
// 使い始める前の作業を外す・進捗 100%）と表示の分かれ道は、壊してこれらのテストが落ちることを確かめた
const finishedA = (startedOn, finishedOn, opts) => {
  const d = plan();
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn, finishedOn });
  return opts && opts.planning ? d : commitOn(d);
};

test('振り返り: 遅れ・見積どおり・早い・注意を、画面とコマンドに出す', () => {
  // 11/2 着手・11/6 完了 → 実際の到達 5、計画の到達 3 → 2 日遅れ（バッファ 1.5 日を越える）
  const late = finishedA(TODAY, '2026-11-06');
  assert.deepEqual(analyze(late).tasks.ms.fever, { buffer: 1.5, chainDone: 1, bufferUsed: 2, bufferRate: 2 / 1.5, retro: true, zone: 'red' });
  assert.equal(analyze(late).tasks.ms.noBuffer, undefined);
  const html = panelOf(late, 'ms');
  assert.match(html, /<svg class="fever"/);
  assert.match(html, /振り返った値です（到達済み）/);
  assert.match(html, /2日（133%）を使いました。見積に対してバッファを超えるほど遅れて着きました。/);
  assert.ok(run(late, ['summary'], { today: TODAY }).lines.includes('#2 M: バッファ 到達済み（確定前に終わった作業の振り返り: 見積に対して 消費 133%（要対策・2 / 1.5 日））'));
  // 1 日遅れ（67%）。進捗 100% の点なので順調（進捗 0 の点なら要対策）
  const one = finishedA(TODAY, '2026-11-05');
  assert.deepEqual([analyze(one).tasks.ms.fever.bufferUsed, analyze(one).tasks.ms.fever.zone], [1, 'green']);
  assert.match(panelOf(one, 'ms'), /見積に対して順調に着きました。/);
  // 注意: a(2.5)・バッファ率 25% → バッファ 0.6 日。11/2〜11/4 に終える → 0.5 日遅れ（83%）
  const yellow = plan();
  yellow.project.bufferRatio = 0.25;
  Object.assign(project.findTask(yellow, 'a'), { duration: 2.5, status: 'done', startedOn: TODAY, finishedOn: '2026-11-04' });
  commitOn(yellow);
  assert.deepEqual([analyze(yellow).tasks.ms.fever.bufferUsed, analyze(yellow).tasks.ms.fever.zone], [0.5, 'yellow']);
  assert.match(panelOf(yellow, 'ms'), /見積よりやや遅れて着きました（注意の範囲）。/);
  // 2 日早い（実行中も計画中も丸めない）
  const early = finishedA(TODAY, TODAY);
  assert.equal(analyze(early).tasks.ms.fever.bufferUsed, -2);
  assert.match(panelOf(early, 'ms'), /見積より 2日早く着きました。/);
  assert.ok(run(early, ['summary'], { today: TODAY }).lines.includes('#2 M: バッファ 到達済み（確定前に終わった作業の振り返り: 見積に対して 2 日早い）'));
});

test('振り返り: 計画中も記録として同じ値を出す（グラフは実行中だけ）', () => {
  const d = finishedA(TODAY, TODAY, { planning: true });
  assert.equal(analyze(d).tasks.ms.fever.bufferUsed, -2);
  const html = panelOf(d, 'ms');
  assert.doesNotMatch(html, /<svg class="fever"/);
  assert.match(html, /前工程の作業はもう終わっているので、見積と着手日・完了日から振り返った値です/);
  assert.equal(run(d, ['task', '#2', '--json'], { today: TODAY }).data.task.fever.retro, true);
});

test('振り返り: 作業ごとに前へ積む。最も長い流れに乗らない作業が早く着手しても遅れにしない。着手日は前提のない作業だけ見る', () => {
  // x(1) → a(3) と b(1) が ms の前提（b → ms を足す）。x は 11/2、a は着手日なしで 11/5 に完了、b は 11/2
  const d = plan();
  network.addTask(d, { title: 'X', duration: 1 });
  const x = d.tasks.find((t) => t.title === 'X');
  d.links.push({ from: x.id, to: 'a' }, { from: 'b', to: 'ms' });
  Object.assign(x, { status: 'done', startedOn: TODAY, finishedOn: TODAY });
  Object.assign(project.findTask(d, 'a'), { status: 'done', finishedOn: '2026-11-05' }); // 前提のある作業は着手日がなくてよい
  Object.assign(project.findTask(d, 'b'), { status: 'done', startedOn: TODAY, finishedOn: TODAY });
  commitOn(d);
  // 見積の流れ x → a の 4 日 → バッファ 2 日。計画の到達 = 0 + 1 + 3 = 4、実際 = 11/5 の終わり = 4 → 見積どおり
  assert.deepEqual([analyze(d).tasks.ms.fever.buffer, analyze(d).tasks.ms.fever.bufferUsed], [2, 0]);
  // 前提のない b は自分の着手日から積む（計画の着手日を持っていないので、遅れて着手しても遅れにはならない）。
  // 11/6 に着手・完了 → b の計画の終わり 5 = 実際 5 → 遅れなし
  Object.assign(project.findTask(d, 'b'), { startedOn: '2026-11-06', finishedOn: '2026-11-06' });
  assert.equal(analyze(d).tasks.ms.fever.bufferUsed, 0);
  // b が 11/6 に着手して 11/9 までかかれば（見積 1 日）、その 3 日は遅れ
  Object.assign(project.findTask(d, 'b'), { finishedOn: '2026-11-09' });
  assert.equal(analyze(d).tasks.ms.fever.bufferUsed, 3);
  // a が x を待たずに遅れて終えた分は遅れ（a の着手日は見ない）
  Object.assign(project.findTask(d, 'b'), { startedOn: TODAY, finishedOn: TODAY });
  Object.assign(project.findTask(d, 'a'), { startedOn: '2026-11-04', finishedOn: '2026-11-06' });
  assert.equal(analyze(d).tasks.ms.fever.bufferUsed, 1);
});

test('振り返り: 使い始める前に終わっていた作業は素通しにして、手前の作業の計画の終わりを伝える。着手日が完了日より後なら完了日に着手したとみなす', () => {
  // x(2) → p(使い始める前に終わっていた) → a(3) → ms。x は 11/2〜11/3、a は p の後に 11/4〜11/6（p の記録は 11/1 で x より前だが、つながりは x → p → a）
  const d = plan();
  network.addTask(d, { title: 'X', duration: 2 });
  network.addTask(d, { title: 'P', duration: 1 });
  const x = d.tasks.find((t) => t.title === 'X'), p = d.tasks.find((t) => t.title === 'P');
  d.links.push({ from: x.id, to: p.id }, { from: p.id, to: 'a' });
  Object.assign(x, { status: 'done', startedOn: TODAY, finishedOn: '2026-11-03' });
  Object.assign(p, { status: 'done', startedOn: '2026-11-01', finishedOn: '2026-11-01' });
  Object.assign(project.findTask(d, 'a'), { status: 'done', finishedOn: '2026-11-06' });
  commitOn(d);
  assert.ok(analyze(d).tasks[p.id].preStart);
  // 計画の到達 = x の着手 0 + 2（P は素通し）+ 3 = 5、実際 = 11/6 の終わり = 5 → 遅れなし（素通しにしないと a が前提のない作業になる）
  assert.equal(analyze(d).tasks.ms.fever.bufferUsed, 0);
  // 着手日が完了日より後（a(3)、着手 11/10・完了 11/3）→ 11/3 に着手したとみなす: 計画の到達 1 + 3 = 4、実際 2 → 2 日早い
  const bad = finishedA('2026-11-10', '2026-11-03');
  assert.equal(analyze(bad).tasks.ms.fever.bufferUsed, -2);
});

test('振り返り: 休みは稼働日で数える。使い始める前に終わっていた作業は数えない', () => {
  // 土日休み。a(3) を金曜 11/6 に着手し、土日をはさんで火曜 11/10 に終える → 稼働日で 3 日、見積どおり
  const d = plan();
  d.project.nonWorking = { weekends: true, national: false, extra: [] };
  Object.assign(project.findTask(d, 'a'), { status: 'done', startedOn: '2026-11-06', finishedOn: '2026-11-10' });
  assert.equal(analyze(commitOn(d)).tasks.ms.fever.bufferUsed, 0);
  // 開始日より前に終わっていた作業は日程に出さないので、振り返りにも数えない（数える作業がなければ振り返らない）
  assert.equal(analyze(finishedA('2026-10-26', '2026-10-28')).tasks.ms.fever, undefined);
});

test('振り返り: 到達していない・日付がない・確定後に戻した・バッファが 0.1 日に満たないなら出さず、理由を画面とコマンドに出す', () => {
  // 前提のないマイルストーン（到達しない）が前提にあると、ms も到達していないので振り返らない
  const unreached = finishedA(TODAY, '2026-11-03');
  network.addTask(unreached, { kind: 'milestone', title: 'M0' });
  const m0 = unreached.tasks.find((t) => t.title === 'M0');
  unreached.links.push({ from: m0.id, to: 'ms' });
  assert.equal(analyze(unreached).tasks.ms.fever, undefined);
  // 日付がない（<b> のタイトルはエスケープして出す）
  const missing = plan();
  Object.assign(project.findTask(missing, 'a'), { status: 'done', title: '<b>A</b>' });
  commitOn(missing);
  assert.deepEqual(analyze(missing).tasks.ms.retroMissing, ['a']);
  assert.match(panelOf(missing, 'ms'), /着手日・完了日のない作業（#3 &lt;b&gt;A&lt;\/b&gt;）があるので、見積に対する振り返りも出せません。/);
  assert.deepEqual(run(missing, ['task', '#2', '--json'], { today: TODAY }).data.task.noBuffer, { reason: 'done', reached: true, reopened: false, missingDates: ['#3'] });
  assert.ok(run(missing, ['task', '#2'], { today: TODAY }).lines.includes('バッファ なし（前工程の作業は確定した時点で終わっていた）・到達済み。着手日・完了日のない作業 #3 があるので、見積に対する振り返りも出せません'));
  // 前提のない作業に着手日がなければ、その作業だけを知らせる（後ろの a は前提から積むので着手日は要らない）。完了日だけがない作業も知らせる
  const chained = plan();
  network.addTask(chained, { title: 'X', duration: 1 });
  const x = chained.tasks.find((t) => t.title === 'X');
  chained.links.push({ from: x.id, to: 'a' });
  Object.assign(x, { status: 'done', finishedOn: TODAY });
  Object.assign(project.findTask(chained, 'a'), { status: 'done', finishedOn: '2026-11-05' });
  commitOn(chained);
  assert.deepEqual(analyze(chained).tasks.ms.retroMissing, [x.id]); // X は着手日がない。a は着手日がなくても挙げない
  Object.assign(x, { startedOn: TODAY });
  project.findTask(chained, 'a').finishedOn = null;
  assert.deepEqual(analyze(chained).tasks.ms.retroMissing, ['a']); // a は完了日がない
  // 確定したあとで前提の作業を未着手に戻す（着手日・完了日が残っていても、終わっていないので振り返らない）
  const reopened = finishedA(TODAY, '2026-11-04');
  project.findTask(reopened, 'a').status = 'todo';
  assert.deepEqual([analyze(reopened).tasks.ms.fever, analyze(reopened).tasks.ms.noBuffer], [undefined, 'done']);
  assert.match(panelOf(reopened, 'ms'), /前工程に、今は終わっていない作業があります。確定し直すと、その作業も追えます。/);
  assert.ok(run(reopened, ['task', '#2'], { today: TODAY }).lines.includes('バッファ なし（前工程の作業は確定した時点で終わっていた）。前工程に今は終わっていない作業があります。確定し直すと、その作業も追えます'));
  // 戻した作業がなければ、到達していなくても「確定し直すと追える」とは言わない: 前提のないマイルストーン M0 が前提にある、
  // 日数 0 の未着手の作業 Z が前提にある（確定し直しても流れは 0 日のまま）
  const noReopen = (extra) => {
    const d = finishedA(TODAY, '2026-11-04', { planning: true });
    const n = network.addTask(d, extra);
    d.links.push({ from: n.id, to: 'ms' });
    return commitOn(d);
  };
  // 作業中で残り 0 日の作業 W も、確定し直しても 0 日なので同じ（計画中にも出さない）
  const zeroLeft = finishedA(TODAY, '2026-11-04', { planning: true });
  const w = network.addTask(zeroLeft, { title: 'W', duration: 3 });
  Object.assign(w, { status: 'doing', startedOn: TODAY, remaining: 0 });
  zeroLeft.links.push({ from: w.id, to: 'ms' });
  assert.equal(analyze(zeroLeft).tasks.ms.reopened, undefined);
  assert.equal(analyze(commitOn(zeroLeft)).tasks.ms.reopened, undefined);
  [{ kind: 'milestone', title: 'M0' }, { title: 'Z', duration: 0 }].forEach((extra) => {
    const d = noReopen(extra);
    assert.deepEqual([analyze(d).tasks.ms.reached, analyze(d).tasks.ms.reopened], [false, undefined], extra.title);
    assert.doesNotMatch(panelOf(d, 'ms'), /確定し直すと/, extra.title);
    assert.equal(run(d, ['task', '#2', '--json'], { today: TODAY }).data.task.noBuffer.reopened, false, extra.title);
  });
  // 見積の流れ × バッファ率が 0.1 日に満たない（3 日 × 1%）
  const small = finishedA(TODAY, '2026-11-04', { planning: true });
  small.project.bufferRatio = 0.01;
  assert.equal(analyze(small).tasks.ms.fever, undefined);
  // バッファがあるマイルストーンには noBuffer を出さない
  assert.equal(run(finishedA(TODAY, TODAY), ['task', '#2', '--json'], { today: TODAY }).data.task.noBuffer, null);
});

test('マイルストーンのバッファ: 流れは山崩しのリソース依存（同じ担当の順番待ち）も含め、合流では長いほうをとる', () => {
  // t0(3) → M1 → G、t2(2) → t3(4) → G。担当はみな佐藤で、山崩しで t2 → t0 → t3 と並ぶ。
  // M1 までの流れは t2 → t0 の 5 日（論理の前提だけなら t0 の 3 日、合流で足し合わせればもっと長い）→ バッファ 2.5 日
  const d = project.normalize({
    schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 't0', title: 'T0', duration: 3, ownerId: 'm1' }, { id: 't1', kind: 'milestone', title: 'M1' },
      { id: 't2', title: 'T2', duration: 2, ownerId: 'm1' }, { id: 't3', title: 'T3', duration: 4, ownerId: 'm1' }],
    links: [{ from: 't0', to: 't1' }, { from: 't1', to: 'g' }, { from: 't2', to: 't3' }, { from: 't3', to: 'g' }]
  });
  const an = analyze(d);
  assert.deepEqual(an.resourceLinks.map((l) => l.from + '>' + l.to).sort(), ['t0>t3', 't2>t0']);
  assert.equal(an.tasks.t1.fever.buffer, 2.5);
});

test('マイルストーンのバッファ: 計画中は、見込みが計画の到達より早くても消費を 0 未満にしない', () => {
  // 乱数の計画から取り出した例。チェーンにない T0 の計画の開始は今日より後ろだが、見込みは今日から始めるので、M4 の見込みは計画より 1 日早い
  const d = project.normalize({
    schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 't0', title: 'T0', duration: 2 }, { id: 't1', title: 'T1', duration: 4, ownerId: 'm1' },
      { id: 't2', title: 'T2', duration: 2 }, { id: 't3', title: 'T3', duration: 2, ownerId: 'm1' }, { id: 't4', kind: 'milestone', title: 'M4' },
      { id: 't5', title: 'T5', duration: 1, ownerId: 'm1', status: 'doing', remaining: 1, startedOn: TODAY }],
    links: [{ from: 't0', to: 't2' }, { from: 't0', to: 't4' }, { from: 't1', to: 't3' }, { from: 't2', to: 'g' }, { from: 't3', to: 't5' }, { from: 't4', to: 't5' }, { from: 't5', to: 'g' }]
  });
  assert.equal(analyze(d, '2026-11-03').tasks.t4.fever.bufferUsed, 0);
});

test('マイルストーンのバッファ: 計画の到達は前提がそろう時。チェーンにない（後ろへ寄せて置く）マイルストーンも、確定した直後の消費は 0', () => {
  // a(3) → m1 → m2 → g、a → c(5) → g。m1・m2 はチェーンになく、計画では後続の直前（8 日目）まで寄るが、見込みは a が終わる 3 日目に着く。
  // 前提がマイルストーン（m1）でも、そのマイルストーンの前提がそろう時までさかのぼる
  const make = () => commitOn(project.normalize({
    schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF }, members: [],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'm1', kind: 'milestone', title: 'M1' }, { id: 'm2', kind: 'milestone', title: 'M2' },
      { id: 'a', title: 'A', duration: 3 }, { id: 'c', title: 'C', duration: 5 }],
    links: [{ from: 'a', to: 'm1' }, { from: 'm1', to: 'm2' }, { from: 'm2', to: 'g' }, { from: 'a', to: 'c' }, { from: 'c', to: 'g' }]
  }));
  const an = analyze(make());
  assert.ok(an.tasks.m2.finish > an.tasks.m2.fFinish); // 計画の位置は見込みより後ろ
  assert.deepEqual([an.tasks.m1.fever.bufferUsed, an.tasks.m2.fever.bufferUsed], [0, 0]);
  // 3 日後に a の残りがまだ 3 日（3 日遅れ）なら、遅れとして数える（計画の位置との差で隠れない）
  const late = analyze(doing(make(), 'a', 3), '2026-11-05').tasks.m2.fever;
  assert.deepEqual([late.bufferUsed, late.zone], [3, 'red']);
});

test('マイルストーンのバッファ: 前提のない到達点は計画の位置、チェーン上で計画の位置まで待つもの（間の後ろ）はそこまでを計画の到達とする（確定した直後の消費は 0）', () => {
  // どちらも乱数の計画から取り出した例（山崩しあり）
  const committedAn = (tasks, links) => analyze(commitOn(project.normalize({
    schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF, leveling: true }, members: [{ id: 'm1', name: '佐藤' }], tasks, links
  })));
  // 前提のないマイルストーン M1（固定日あり）が M2 の前提。M1 は見込みでも計画の位置に残るので、M2 の計画の到達は M1 の位置まで
  const a = committedAn([{ id: 'g', kind: 'goal', title: 'G' }, { id: 't0', title: 'T0', duration: 4, ownerId: 'm1' }, { id: 't1', kind: 'milestone', title: 'M1', fixedOn: '2026-11-15' },
    { id: 't2', kind: 'milestone', title: 'M2' }, { id: 't3', title: 'T3', duration: 4, ownerId: 'm1' }],
  [{ from: 't0', to: 't2' }, { from: 't1', to: 't2' }, { from: 't2', to: 'g' }, { from: 't3', to: 'g' }]);
  assert.equal(a.tasks.t2.fever.bufferUsed, 0);
  // 固定日で前を寄せたチェーン上の、間の後ろのマイルストーン M4（計画 4.5 日目。前提 T0 は 4 日目に終わる）は、見込みで計画の位置まで待つ。
  // 計画の到達もそこ。前提が計画の位置を越えて遅れたら、越えた分だけを消費にする（間の 0.5 日を遅れに数えない）
  const gapPlan = () => commitOn(project.normalize({
    schema: project.SCHEMA, project: { name: 'x', startDate: TODAY, bufferRatio: 0.5, nonWorking: NO_OFF, leveling: true }, members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 't0', title: 'T0', duration: 4 }, { id: 't1', title: 'T1', duration: 3, ownerId: 'm1' },
      { id: 't2', title: 'T2', duration: 4 }, { id: 't3', kind: 'milestone', title: 'M3', fixedOn: '2026-11-06' }, { id: 't4', kind: 'milestone', title: 'M4', fixedOn: '2026-11-08' }],
    links: [{ from: 't0', to: 't3' }, { from: 't0', to: 't4' }, { from: 't1', to: 'g' }, { from: 't2', to: 't3' }, { from: 't3', to: 'g' }, { from: 't4', to: 'g' }]
  }));
  [[4, 0], [4.6, 0.1], [5, 0.5]].forEach(([remaining, used]) => {
    assert.equal(analyze(doing(gapPlan(), 't0', remaining)).tasks.t4.fever.bufferUsed, used, '残り ' + remaining);
  });
  const b = committedAn([{ id: 'g', kind: 'goal', title: 'G' }, { id: 't0', title: 'T0', duration: 4 }, { id: 't1', title: 'T1', duration: 3, ownerId: 'm1' },
    { id: 't2', title: 'T2', duration: 4 }, { id: 't3', kind: 'milestone', title: 'M3', fixedOn: '2026-11-06' }, { id: 't4', kind: 'milestone', title: 'M4', fixedOn: '2026-11-08' }],
  [{ from: 't0', to: 't3' }, { from: 't0', to: 't4' }, { from: 't1', to: 'g' }, { from: 't2', to: 't3' }, { from: 't3', to: 'g' }, { from: 't4', to: 'g' }]);
  assert.ok(b.tasks.t4.critical && b.tasks.t4.gap);
  assert.equal(b.tasks.t4.fever.bufferUsed, 0);
});
