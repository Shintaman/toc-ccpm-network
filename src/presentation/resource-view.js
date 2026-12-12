/*
 * 表示層: 担当者別の日程
 * 担当者ごとに区切り、その人の作業だけを日程と同じ目盛りで並べる。
 * 同じ時期に重なっている作業は段を分けて縦に積み、重なっている日を赤い帯で示す。
 * 固定日の縦線と、固定日を越えた帯の部分は日程と同じ。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/dates'), require('./format'), require('./gantt-parts'));
  else { var T = root.Toc; T.resourceView = factory(T.dates, T.format, T.ganttParts); }
})(typeof self !== 'undefined' ? self : this, function (dates, fmt, G) {
  'use strict';

  var ROWH = G.ROWH, TOP = G.TOP, LEFT = G.LEFT;
  var HEAD = 30, GAP = 12, EPS = 1e-6;

  /** 担当者ごとの作業を、時期が重ならないように段に分ける */
  function lanesOf(ctx, tasks) {
    var an = ctx.an, laneEnd = [], lanes = [];
    tasks.slice().sort(function (a, b) { return an.tasks[a.id].fStart - an.tasks[b.id].fStart || an.tasks[a.id].fFinish - an.tasks[b.id].fFinish; })
      .forEach(function (t) {
        var r = an.tasks[t.id], lane = 0;
        while (laneEnd[lane] !== undefined && laneEnd[lane] > r.fStart + EPS) lane++;
        laneEnd[lane] = Math.max(r.fFinish, r.fStart + 6 / G.pxd(ctx));
        (lanes[lane] = lanes[lane] || []).push(t);
      });
    return lanes;
  }

  /** @returns {{ svg: string, bounds }} */
  function render(ctx) {
    var an = ctx.an, doc = ctx.doc, out = [];
    if (an.cycle) {
      return { svg: '<text class="col-label" x="20" y="40">依存関係が循環しているため日程を出せません。循環を外すと表示されます。</text>', bounds: { x: 0, y: 0, w: 600, h: 80 } };
    }
    var S = G.scale(ctx), X = S.X, xs = S.xs, xe = S.xe, PXD = G.pxd(ctx);
    var last = an.span;
    doc.tasks.forEach(function (t) { if (an.tasks[t.id].fFinish != null) last = Math.max(last, an.tasks[t.id].fFinish); });
    var days = Math.ceil(S.endDay(last)) + 2, chainEnd = an.chainEnd;
    an.deadlines.forEach(function (d) { days = Math.max(days, G.fixedDay(ctx, d.fixedOn) + 1); });
    var overlap = G.overlapIds(an), load = G.dailyLoad(ctx, days);

    // 区切り: 登録順の担当者、最後に担当未定
    // 使い始める前に終わっていた作業は出さない
    var planned = doc.tasks.filter(function (t) { return t.kind === 'task' && !an.tasks[t.id].preStart; });
    var groups = doc.members.map(function (m) {
      return { id: m.id, name: m.name, tasks: planned.filter(function (t) { return t.ownerId === m.id; }) };
    });
    var unassigned = planned.filter(function (t) { return !t.ownerId; });
    if (unassigned.length) groups.push({ id: null, name: '担当未定', tasks: unassigned });

    // マイルストーンの名前が重なるときは段を分け、その分だけ担当者の行を下げる
    var milestones = doc.tasks.filter(function (t) { return t.kind === 'milestone'; });
    var msLabels = G.milestoneLabels(ctx, milestones, function (m) { return xe(an.tasks[m.id].fFinish); });
    var y = TOP + msLabels.extra, body = [];
    groups.forEach(function (g, gi) {
      var lanes = lanesOf(ctx, g.tasks), h = HEAD + Math.max(1, lanes.length) * ROWH;
      var total = g.tasks.reduce(function (s, t) { return s + t.duration; }, 0);
      var left = g.tasks.reduce(function (s, t) { return s + ctx.remainingOf(t); }, 0);
      var overDays = g.id && load[g.id] ? load[g.id].filter(function (c) { return c.v > 1 + EPS; }).length : 0;
      body.push('<rect class="rv-band' + (gi % 2 ? ' alt' : '') + (!g.id && g.tasks.some(function (t) { return an.tasks[t.id].unassigned; }) ? ' unassigned' : '') + '" x="0" y="' + (y - 4) + '" width="' + (X(days) + LEFT) + '" height="' + (h + GAP - 4) + '"></rect>');
      // 重なっている日の赤い帯
      if (g.id && load[g.id]) {
        load[g.id].forEach(function (c, d) {
          if (c.v > 1 + EPS) body.push('<rect class="rv-over" x="' + X(d) + '" y="' + (y + HEAD - 4) + '" width="' + PXD + '" height="' + (h - HEAD + 2) + '"><title>' + fmt.esc(g.name) + 'の作業が重なっている日</title></rect>');
        });
      }
      // 担当未定の区切り: 終わっていない作業があれば注意の色で、担当を決めるよう促す
      var open = g.id ? 0 : g.tasks.filter(function (t) { return an.tasks[t.id].unassigned; }).length;
      body.push('<text class="rv-name' + (g.id ? '' : ' none') + (open ? ' unassigned' : '') + '" x="' + LEFT + '" y="' + (y + 16) + '">' + fmt.esc(g.name) +
        (open ? '<tspan class="rv-stat unassigned" dx="8">担当を決めてください（' + open + ' 件）</tspan>' : '') +
        '<tspan class="rv-stat" dx="10">' + g.tasks.length + ' 件・見積 ' + Math.round(total * 10) / 10 + ' 日・残り ' + Math.round(left * 10) / 10 + ' 日' +
        (overDays ? '</tspan><tspan class="rv-stat over" dx="8">重なり ' + overDays + ' 日' : '') + '</tspan></text>');
      if (!g.tasks.length) body.push('<text class="rv-empty" x="' + LEFT + '" y="' + (y + HEAD + 16) + '">担当している作業はありません</text>');
      lanes.forEach(function (lane, li) {
        lane.forEach(function (t, i) {
          var r = an.tasks[t.id], next = lane[i + 1];
          // 同じ段の次の作業にかからない幅で名前を出す
          var maxW = next ? Math.max(G.minLabelWidth(ctx), xs(an.tasks[next.id].fStart) - xs(r.fStart) - 8) : Infinity;
          body.push(G.barSVG(ctx, t, { x: xs(r.fStart), y: y + HEAD + li * ROWH, maxW: maxW, overlap: overlap[t.id], owner: false }));
        });
      });
      y += h + GAP;
    });
    var height = y + 8;

    out.push(G.axisSVG(ctx, { X: X, days: days, height: height, chainEndX: xe(chainEnd) }));
    out.push(body.join(''));

    // マイルストーンは全員に関わるので、縦の点線と名前だけ出す
    msLabels.items.forEach(function (it) {
      var m = it.m;
      out.push('<line class="ms-line" x1="' + it.x + '" y1="44" x2="' + it.x + '" y2="' + height + '"></line>' +
        '<g class="nodeg tl" data-node="' + fmt.esc(m.id) + '"><title>' + fmt.esc('マイルストーン ' + ctx.ref(m)) + '</title><text class="ms-label" x="' + (it.x + 4) + '" y="' + it.y + '">' + fmt.esc(it.label) + '</text></g>');
    });

    // 固定日の縦線（越えた作業の帯は、越えた部分が赤い）
    out.push(G.fixedLinesSVG(ctx, msLabels.fixed, height));

    return { svg: out.join(''), bounds: { x: 0, y: 0, w: X(days) + LEFT, h: height } };
  }

  return { render: render, lanesOf: lanesOf };
});
