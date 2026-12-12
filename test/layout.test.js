'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const schedule = require('../src/domain/schedule');
const sample = require('../src/infrastructure/sample-project');
const L = require('../src/presentation/network-layout');

function sampleWithThirdPrereq() {
  const doc = project.normalize(sample('2026-10-12'));
  // 利用者トレーニング（t2）に、離れた段の t7 も前提として足す
  doc.links.push({ from: 't7', to: 't2' });
  return doc;
}

function crossesBox(p, q, n) {
  // 水平に近い区間だけ調べる（同じ段の中を通る直線）
  if (p.y !== q.y) return false;
  const x1 = Math.min(p.x, q.x), x2 = Math.max(p.x, q.x);
  return p.y > n.y && p.y < n.y + n.h && x1 < n.x + n.w && x2 > n.x;
}

test('前提が多いタスクには、線が別々の位置から入る', () => {
  const doc = sampleWithThirdPrereq();
  const lay = L.layout(doc, schedule.analyze(doc, { today: '2026-10-12' }));
  const into = lay.edges.filter((e) => e.to === 't2');
  assert.equal(into.length, 4); // t3, t9, t10 と、離れた段の t7
  const ys = into.map((e) => e.points[e.points.length - 1].y);
  assert.equal(new Set(ys).size, 4);
  const n = lay.nodes.t2;
  ys.forEach((y) => assert.ok(y > n.y && y < n.y + n.h));
});

test('段をまたぐ線は、途中のタスクの上を通らない', () => {
  const doc = sampleWithThirdPrereq();
  const lay = L.layout(doc, schedule.analyze(doc, { today: '2026-10-12' }));
  lay.edges.forEach((e) => {
    for (let i = 0; i < e.points.length - 1; i++) {
      Object.keys(lay.nodes).forEach((id) => {
        if (id === e.from || id === e.to) return;
        assert.ok(!crossesBox(e.points[i], e.points[i + 1], lay.nodes[id]), `${e.from}→${e.to} が ${id} に重なる`);
      });
    }
  });
});

test('タスクどうしは重ならない', () => {
  const doc = sampleWithThirdPrereq();
  const lay = L.layout(doc, schedule.analyze(doc, { today: '2026-10-12' }));
  const ns = Object.values(lay.nodes);
  for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
    const a = ns[i], b = ns[j];
    const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    assert.ok(!overlap);
  }
});

test('担当者別ビュー: 重なる作業は別の段に、重ならない作業は同じ段に並ぶ', () => {
  const RV = require('../src/presentation/resource-view');
  const { createViewContext } = require('../src/presentation/view-context');
  const doc = project.normalize(sample('2026-10-12')); // 山崩しオフ: 田中の #4 #10 #11 が重なる
  const an = schedule.analyze(doc, { today: '2026-10-12' });
  const ctx = createViewContext(doc, an, null, '2026-10-12');
  const tanaka = doc.tasks.filter((t) => t.kind === 'task' && t.ownerId === 'm2');
  const lanes = RV.lanesOf(ctx, tanaka);
  assert.ok(lanes.length >= 3);
  lanes.forEach((lane) => {
    for (let i = 1; i < lane.length; i++) assert.ok(an.tasks[lane[i].id].start >= an.tasks[lane[i - 1].id].finish - 1e-9);
  });
  doc.project.leveling = true;
  const an2 = schedule.analyze(doc, { today: '2026-10-12' });
  const ctx2 = createViewContext(doc, an2, null, '2026-10-12');
  assert.equal(RV.lanesOf(ctx2, tanaka).length, 1); // 山崩しすると 1 段に収まる
  const out = RV.render(ctx2);
  assert.match(out.svg, /担当未定|田中/);
});

test('日程の負荷グラフ: 担当未定の作業があれば「担当未定」の行を足す', () => {
  const TV = require('../src/presentation/timeline-view');
  const network = require('../src/domain/network');
  const { createViewContext } = require('../src/presentation/view-context');
  const doc = project.normalize(sample('2026-10-12'));
  const svgOf = () => TV.render(createViewContext(doc, schedule.analyze(doc, { today: '2026-10-12' }), null, '2026-10-12')).svg;
  assert.doesNotMatch(svgOf(), /担当未定<\/text>/);
  network.updateTask(doc, 't3', { ownerId: null });
  const svg = svgOf();
  assert.match(svg, /<g class="res-name unassigned">.*?⚠ 担当未定<\/text>/);
  assert.match(svg, /class="res-cell unassigned" data-ids="t3"/);
  assert.doesNotMatch(svg, /NaN|undefined/);
});

test('ネットワーク図: 担当者で絞り込むと、ほかの担当の作業を薄くする', () => {
  const NV = require('../src/presentation/network-view');
  const { createViewContext, OWNER_NONE } = require('../src/presentation/view-context');
  const network = require('../src/domain/network');
  const doc = project.normalize(sample('2026-10-12'));
  const an = schedule.analyze(doc, { today: '2026-10-12' });
  const dimmed = (filter, sel) => {
    const svg = NV.render(createViewContext(doc, an, sel || null, '2026-10-12', filter)).svg;
    return doc.tasks.filter((t) => new RegExp('class="nodeg[^"]* dim" data-node="' + t.id + '"').test(svg)).map((t) => t.id);
  };
  assert.deepEqual(dimmed(null), []);
  const tanaka = doc.tasks.filter((t) => t.ownerId === 'm2').map((t) => t.id);
  const d = dimmed('m2');
  tanaka.forEach((id) => assert.ok(!d.includes(id), id));
  assert.equal(d.length, doc.tasks.length - tanaka.length); // ゴール・マイルストーン・ほかの担当は薄く
  // タスクを選んでいれば、選んだタスクの関係を優先する
  assert.ok(!dimmed('m2', { kind: 'task', id: 't1' }).includes('t1'));
  // 担当未定
  network.updateTask(doc, 't1', { ownerId: null });
  const an2 = schedule.analyze(doc, { today: '2026-10-12' });
  const svg = NV.render(createViewContext(doc, an2, null, '2026-10-12', OWNER_NONE)).svg;
  assert.doesNotMatch(svg, /class="nodeg[^"]* dim" data-node="t1"/);
  assert.match(svg, /class="nodeg[^"]* dim" data-node="t2"/);
});

test('日程: PB はチェーン最後の作業の帯からすき間なく続き、遅れると見込みの線を出す', () => {
  const TV = require('../src/presentation/timeline-view');
  const baseline = require('../src/domain/baseline');
  const network = require('../src/domain/network');
  const { createViewContext } = require('../src/presentation/view-context');
  // 月曜から 5 日の作業は金曜に終わり、PB は土日をはさんで続く
  const d = project.normalize({ schema: 2, project: { name: 'x', startDate: '2026-10-19', bufferRatio: 0.5, nonWorking: { weekends: true, national: false } },
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 5 }], links: [{ from: 'a', to: 'g' }] });
  const svgOf = (today) => TV.render(createViewContext(d, schedule.analyze(d, { today }), null, today)).svg;
  let svg = svgOf('2026-10-19');
  const bar = svg.match(/data-node="a" transform="translate\(([\d.]+) [\d.]+\)">[\s\S]*?<rect class="tbar[^"]*" width="([\d.]+)"/);
  const pbX = Number(svg.match(/<rect class="buf-rect" x="([\d.]+)"/)[1]);
  assert.equal(pbX, Number(bar[1]) + Number(bar[2]));
  assert.doesNotMatch(svg, /proj-line/);
  baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: '2026-10-19' }), '2026-10-19'));
  network.updateTask(d, 'a', { status: 'doing', startedOn: '2026-10-19', remaining: 5 });
  svg = svgOf('2026-10-22');
  assert.match(svg, /class="proj-line late"/);
});

test('ネットワーク図: 前提がすべて完了したマイルストーンは、完了した作業と同じく到達済みとして示し、チェーンでも強調しない', () => {
  const doc = project.normalize(sample('2026-10-12'));
  const svgOf = () => require('../src/presentation/network-view').render(
    require('../src/presentation/view-context').createViewContext(doc, schedule.analyze(doc, { today: '2026-10-12' }), null, '2026-10-12')).svg;
  /** 要素の始まりから次の </g> までを切り出し、その中で class に cls を含む要素のクラス（属性や要素の並びに頼らない） */
  const classesIn = (svg, start, cls) => {
    const from = svg.indexOf(start), part = svg.slice(from, svg.indexOf('</g>', from));
    const m = [...part.matchAll(/class="([^"]*)"/g)].map((x) => x[1].split(' ')).find((c) => c.includes(cls));
    return m || [];
  };
  const msClass = (svg) => classesIn(svg, 'data-node="ms1"', 'node');
  const edgeClass = (svg) => classesIn(svg, 'data-edge="ms1&gt;t4"', 'edge');
  let svg = svgOf();
  assert.ok(!msClass(svg).includes('reached'));
  assert.ok(!edgeClass(svg).includes('done'));

  doc.links.filter((l) => l.to === 'ms1').forEach((l) => { project.findTask(doc, l.from).status = 'done'; });
  svg = svgOf();
  assert.ok(msClass(svg).includes('reached'));
  assert.ok(!msClass(svg).includes('crit'));
  assert.ok(edgeClass(svg).includes('done'), '到達したマイルストーンから出る線にも完了の印を付ける');
  assert.ok(!edgeClass(svg).includes('crit'));
});

test('日程・担当者別: 日付の近いマイルストーンの名前は段を分け、重ねない（その分だけ下の行を下げる）', () => {
  const { createViewContext } = require('../src/presentation/view-context');
  const views = { timeline: require('../src/presentation/timeline-view'), resource: require('../src/presentation/resource-view') };
  const doc = project.normalize(sample('2026-10-12'));
  const svgOf = (view) => view.render(createViewContext(doc, schedule.analyze(doc, { today: '2026-10-12' }), null, '2026-10-12')).svg;
  const labels = (svg) => [...svg.matchAll(/<text class="ms-label" x="([\d.]+)" y="([\d.]+)">([^<]*)<\/text>/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]), text: m[3] }));
  // 作業の帯は g の transform="translate(x y)" で置く
  const firstBarY = (svg) => Math.min(...[...svg.matchAll(/data-node="t\d+" transform="translate\([\d.]+ ([\d.]+)\)"/g)].map((m) => Number(m[1])));
  const before = { timeline: svgOf(views.timeline), resource: svgOf(views.resource) };

  // ms1 と同じ前提・同じ後続で、同じ日に到達するマイルストーンを足す
  doc.tasks.push(project.coerceTask({ id: 'ms2', no: 99, kind: 'milestone', title: '同じ日に到達するもう 1 つの到達点' }));
  doc.links.filter((l) => l.to === 'ms1' || l.from === 'ms1').map((l) => ({ from: l.from === 'ms1' ? 'ms2' : l.from, to: l.to === 'ms1' ? 'ms2' : l.to }))
    .forEach((l) => doc.links.push(l));

  for (const [name, view] of Object.entries(views)) {
    const svg = svgOf(view), ls = labels(svg);
    assert.equal(ls.length, 2, name);
    assert.equal(ls[0].x, ls[1].x, name + ': 同じ日');
    assert.notEqual(ls[0].y, ls[1].y, name + ': 名前は別の段');
    if (name === 'timeline') assert.ok(firstBarY(svg) > firstBarY(before.timeline), '作業の帯は名前の段の分だけ下がる');
  }
  assert.equal(new Set(labels(before.timeline).map((l) => l.y)).size, 1, '重ならなければ 1 段のまま');
});

// ---------- ネットワーク図: 完了を隠す ----------
const NV = require('../src/presentation/network-view');
const { createViewContext } = require('../src/presentation/view-context');
function networkOf(doc, opts) {
  opts = opts || {};
  const an = schedule.analyze(doc, { today: '2026-10-26' });
  return NV.render(createViewContext(doc, an, opts.sel || null, '2026-10-26', null, { hideDone: !!opts.hideDone }));
}
const nodesIn = (svg) => [...svg.matchAll(/data-node="([^"]+)"/g)].map((m) => m[1]);
/** テスト用の計画。tasks: [id, 種類（t: 作業 / d: 完了した作業 / m: マイルストーン / g: ゴール）]、links: 'a>b' */
function planOf(tasks, links) {
  const kinds = { t: { kind: 'task', duration: 1 }, d: { kind: 'task', duration: 1, status: 'done' }, m: { kind: 'milestone' }, g: { kind: 'goal' } };
  return project.normalize({ schema: project.SCHEMA, project: { name: 't', startDate: '2026-10-01' },
    tasks: tasks.map(([id, k]) => Object.assign({ id, title: id.toUpperCase() }, kinds[k])),
    links: links.map((l) => { const [from, to] = l.split('>'); return { from, to }; }) });
}

test('ネットワーク図: 完了を隠すと、完了した作業と到達したマイルストーンを外し、ゴールは残す', () => {
  // d1（完了） → m（到達） → b → g、a → b
  const doc = planOf([['g', 'g'], ['b', 't'], ['m', 'm'], ['d1', 'd'], ['a', 't']], ['d1>m', 'm>b', 'b>g', 'a>b']);
  const out = networkOf(doc, { hideDone: true });
  assert.deepEqual(nodesIn(out.svg).sort(), ['a', 'b', 'g']);
  assert.equal(out.hidden, 2, '完了した作業と、到達したマイルストーン');
  assert.equal(networkOf(doc).hidden, 0, '隠さなければ 0');
  assert.deepEqual(nodesIn(networkOf(doc).svg).sort(), ['a', 'b', 'd1', 'g', 'm']);
});

test('ネットワーク図: 選んでいる作業と、選んでいるつながりの両端は、済んでいても隠さずに印を付ける', () => {
  const doc = planOf([['g', 'g'], ['b', 't'], ['x', 'd'], ['y', 'd']], ['y>x', 'x>b', 'b>g']);
  const task = networkOf(doc, { hideDone: true, sel: { kind: 'task', id: 'x' } });
  assert.deepEqual(nodesIn(task.svg).sort(), ['b', 'g', 'x']);
  assert.deepEqual([task.hidden, task.keptDone], [1, 1]);
  assert.match(task.svg, /class="nodeg[^"]* kept-done[^"]*" data-node="x"[^>]*><title>完了（選んでいるので/);
  const link = networkOf(doc, { hideDone: true, sel: { kind: 'link', from: 'y', to: 'x' } });
  assert.deepEqual(nodesIn(link.svg).sort(), ['b', 'g', 'x', 'y'], '選んでいるつながりの両端を残す');
  assert.match(link.svg, /data-edge="y&gt;x"|data-edge="y>x"/, '選んでいるつながりを描く');
  assert.equal(link.keptDone, 2);
});

test('ネットワーク図: 完了を隠すと段を数え直して詰め、隠した箱を飛ばしてつないだ線は一点鎖線で選べない', () => {
  // a → x1（完了） → x2（完了） → b → g。y（完了） → b
  const doc = planOf([['g', 'g'], ['b', 't'], ['x2', 'd'], ['x1', 'd'], ['a', 't'], ['y', 'd']], ['a>x1', 'x1>x2', 'x2>b', 'b>g', 'y>b']);
  const all = networkOf(doc), hide = networkOf(doc, { hideDone: true });
  assert.deepEqual(nodesIn(hide.svg).sort(), ['a', 'b', 'g']);
  assert.equal((hide.svg.match(/ bridge"/g) || []).length, 1, '完了が 2 つ続いても、飛ばすつながりは 1 本');
  assert.doesNotMatch(hide.svg, /data-edge="a&gt;b"|data-edge="a>b"/, '飛ばしたつながりは選べない');
  assert.ok(hide.pos.b.x - hide.pos.a.x < all.pos.b.x - all.pos.a.x, '段を数え直すので、a は b のすぐ前の段に寄る');
  assert.ok(hide.bounds.w < all.bounds.w, '空いた段を詰める');
});

test('ネットワーク図: 飛ばしたつながりは、両端がチェーン上でも赤くせず、プロジェクトバッファを通さない', () => {
  // a → r → g がチェーン。a → h（完了） → g
  const doc = planOf([['g', 'g'], ['r', 't'], ['h', 'd'], ['a', 't']], ['a>r', 'r>g', 'a>h', 'h>g']);
  const hide = networkOf(doc, { hideDone: true });
  assert.match(hide.svg, / bridge"/);
  assert.doesNotMatch(hide.svg, /class="edge crit[^"]* bridge"/);
});

test('ネットワーク図: マイルストーンを選ぶと、そこまでのチェーンをクリティカルチェーンと同じ赤で描く（済んだものは赤くしない）', () => {
  // g ← ms ← a(3) ← b(2)、ms ← c(1)、g ← e(9)。全体のチェーンは e、ms までのチェーンは b → a → ms
  const doc = project.normalize({
    schema: 2,
    project: { name: 't', bufferRatio: 0.5 },
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'ms', kind: 'milestone' }, { id: 'a', duration: 3 }, { id: 'b', duration: 2 }, { id: 'c', duration: 1 }, { id: 'e', duration: 9 }],
    links: [{ from: 'ms', to: 'g' }, { from: 'a', to: 'ms' }, { from: 'b', to: 'a' }, { from: 'c', to: 'ms' }, { from: 'e', to: 'g' }]
  });
  const svgOf = (sel) => require('../src/presentation/network-view').render(
    require('../src/presentation/view-context').createViewContext(doc, schedule.analyze(doc, { today: '2026-10-12' }), sel, '2026-10-12')).svg;
  const classesIn = (svg, start, cls) => {
    const from = svg.indexOf(start), part = svg.slice(from, svg.indexOf('</g>', from));
    const m = [...part.matchAll(/class="([^"]*)"/g)].map((x) => x[1].split(' ')).find((c) => c.includes(cls));
    return m || [];
  };
  const node = (svg, id) => classesIn(svg, 'data-node="' + id + '"', 'node');
  const edge = (svg, f, t) => classesIn(svg, 'data-edge="' + f + '&gt;' + t + '"', 'edge');

  let svg = svgOf(null);
  assert.ok(!node(svg, 'a').includes('crit'));
  assert.ok(!edge(svg, 'a', 'ms').includes('crit'));

  svg = svgOf({ kind: 'task', id: 'ms' });
  assert.ok(node(svg, 'a').includes('crit') && node(svg, 'b').includes('crit'));
  assert.ok(!node(svg, 'c').includes('crit'));
  assert.ok(edge(svg, 'b', 'a').includes('crit'));
  assert.ok(edge(svg, 'a', 'ms').includes('crit') && !edge(svg, 'a', 'ms').includes('hl'), '選んだ箱へのつながりも選択の色にせず赤');
  assert.ok(edge(svg, 'c', 'ms').includes('hl') && !edge(svg, 'c', 'ms').includes('crit'));

  svg = svgOf({ kind: 'task', id: 'a' });
  assert.ok(!node(svg, 'b').includes('crit'), '作業を選んだときは描かない');

  project.findTask(doc, 'b').status = 'done';
  svg = svgOf({ kind: 'task', id: 'ms' });
  assert.ok(!node(svg, 'b').includes('crit') && !edge(svg, 'b', 'a').includes('crit'), '済んだ作業とそこから出る線は赤くしない');
});

test('ネットワーク図: 実行中は、ゴールとマイルストーンの箱にバッファの状態の丸を付ける（計画中・到達済みには付けない）', () => {
  const baseline = require('../src/domain/baseline');
  const doc = project.normalize(sample('2026-10-12'));
  const svgOf = (today) => {
    const an = schedule.analyze(doc, { today });
    return { an, svg: require('../src/presentation/network-view').render(require('../src/presentation/view-context').createViewContext(doc, an, null, today)).svg };
  };
  const dotIn = (svg, id) => {
    const from = svg.indexOf('data-node="' + id + '"'), part = svg.slice(from, svg.indexOf('</g>', from));
    const m = part.match(/class="n-zone (\w+)"/);
    return m ? m[1] : null;
  };
  let { svg } = svgOf('2026-10-12');
  assert.equal(dotIn(svg, 'g1'), null, '計画中は付けない');
  assert.equal(dotIn(svg, 'ms1'), null);

  baseline.commit(doc, baseline.create(doc, schedule.analyze(doc, { today: '2026-10-12' }), '2026-10-12'));
  const r = svgOf('2026-10-20');
  assert.equal(dotIn(r.svg, 'g1'), r.an.progress.zone, 'ゴールは全体のバッファの状態');
  assert.equal(dotIn(r.svg, 'ms1'), r.an.tasks.ms1.fever.zone, 'マイルストーンはそこまでのバッファの状態');
  assert.equal(dotIn(r.svg, 't1'), null, '作業には付けない');

  doc.links.filter((l) => l.to === 'ms1').forEach((l) => { project.findTask(doc, l.from).status = 'done'; });
  assert.equal(dotIn(svgOf('2026-10-20').svg, 'ms1'), null, '到達済みには付けない');
});
