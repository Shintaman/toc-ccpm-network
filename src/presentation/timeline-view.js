/*
 * 表示層: 日程（前提がそろう最も遅い日程に並べたガントチャート）と、その下の担当者ごとの負荷グラフ
 *
 * 作業の帯は見込み（完了は実績、残りは今日から残り日数で積み直した位置）に置く。
 * プロジェクトバッファは今の計画の位置（計画の完了予定。実行中は確定時の日数で組み直したもの）に固定する。
 * 確定後に作業やつながりを変えると、確定時の約束の完了日とはずれる（約束は上部の指標に別に出す。schedule.ends）。合流バッファは合流先の作業の見込みの開始の手前に置く。
 * どちらも、遅れた作業の帯がバッファに食い込んだ分が消費になる。
 * 固定日のあるゴール・マイルストーンは、固定日に縦線を引く。固定日を越えた作業の帯は、越えた部分を赤くする（gantt-parts）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/dates'), require('./format'), require('./gantt-parts'));
  else { var T = root.Toc; T.timelineView = factory(T.dates, T.format, T.ganttParts); }
})(typeof self !== 'undefined' ? self : this, function (dates, fmt, G) {
  'use strict';

  // 負荷グラフ: 1 日の幅がこれより狭いと、棒のすき間（LOAD_GAP_MIN）と重なりの数字（LOAD_NUM_MIN）を省く
  var LOAD_GAP_MIN = 10, LOAD_NUM_MIN = 24;
  var ROWH = G.ROWH, BARH = G.BARH, TOP = G.TOP, LEFT = G.LEFT;
  var labelWidth = G.labelWidth, dailyLoad = G.dailyLoad;
  var RES_GAP = 34, RES_HEAD = 26, RES_ROW = 46, RES_UNIT = 22; // 負荷グラフ: 1 人分の作業 = RES_UNIT の高さ

  /** @returns {{ svg: string, bounds }} */
  function render(ctx) {
    var an = ctx.an, doc = ctx.doc, out = [];
    if (an.cycle) {
      return { svg: '<text class="col-label" x="20" y="40">依存関係が循環しているため日程を出せません。循環を外すと表示されます。</text>', bounds: { x: 0, y: 0, w: 600, h: 80 } };
    }
    var S = G.scale(ctx), X = S.X, xs = S.xs, xe = S.xe, PXD = G.pxd(ctx);
    var chainEnd = an.chainEnd, span = an.span;
    var fbByFrom = {}, fbLeft = {};
    an.feeding.forEach(function (f) {
      var sp = G.feedingSpan(ctx, f);
      fbByFrom[f.from] = Math.max(fbByFrom[f.from] || 0, sp.x2);
      fbLeft[f.from] = Math.min(fbLeft[f.from] === undefined ? Infinity : fbLeft[f.from], sp.x1);
    });

    // 行の割り当て: 0 行目はクリティカルチェーン
    var row = {}, laneEnd = [];
    // 使い始める前に終わっていた作業は出さない
    var tasks = doc.tasks.filter(function (t) { return t.kind === 'task' && !an.tasks[t.id].preStart; });
    var milestones = doc.tasks.filter(function (t) { return t.kind === 'milestone'; });
    var placedItems = tasks.concat(milestones);
    placedItems.forEach(function (t) { if (an.tasks[t.id].critical) row[t.id] = 0; });
    placedItems.filter(function (t) { return !an.tasks[t.id].critical; })
      .sort(function (a, b) { return an.tasks[a.id].fStart - an.tasks[b.id].fStart || an.tasks[a.id].fFinish - an.tasks[b.id].fFinish; })
      .forEach(function (t) {
        // 段は画面上の位置（px）で詰める
        // 合流バッファは合流点の手前に置くので、作業の帯より左にはみ出すことがある
        var r = an.tasks[t.id], lane = 0, s = Math.min(xs(r.fStart), xs(r.start), fbLeft[t.id] === undefined ? Infinity : fbLeft[t.id]);
        var fbEnd = fbByFrom[t.id] || 0;
        var end = t.kind === 'milestone' ? Math.max(xe(r.fFinish) + PXD / 2, fbEnd) :
          Math.max(xe(r.fFinish), fbEnd, xs(r.fStart) + labelWidth(ctx, t) + 12);
        while (laneEnd[lane] !== undefined && laneEnd[lane] > s + 0.5) lane++;
        laneEnd[lane] = end + PXD * 0.3;
        row[t.id] = lane + 1;
      });
    var rows = Math.max(1, laneEnd.length + 1);
    // マイルストーンの名前が重なるときは段を分け、その分だけ作業を下げる
    var msLabels = G.milestoneLabels(ctx, milestones, function (m) { return xe(an.tasks[m.id].fFinish); });
    var Y = function (r) { return TOP + msLabels.extra + r * ROWH; };
    var last = span;
    placedItems.forEach(function (t) { last = Math.max(last, an.tasks[t.id].fFinish); });
    var days = Math.ceil(S.endDay(last)) + 2;
    // 固定日が計画の先にあっても、その線まで目盛りを伸ばす
    an.deadlines.forEach(function (d) { days = Math.max(days, G.fixedDay(ctx, d.fixedOn) + 1); });
    var members = doc.members;
    var ganttBottom = Y(rows) + 16;
    var resTop = ganttBottom + RES_GAP;
    // 負荷グラフの行: 担当者と、担当未定の作業があれば「担当未定」
    var loadRows = members.map(function (m) { return { id: m.id, name: m.name }; });
    if (tasks.some(function (t) { return an.tasks[t.id].unassigned; })) loadRows.push({ id: G.UNASSIGNED, name: '⚠ 担当未定', unassigned: true });
    var width = X(days) + LEFT, height = loadRows.length ? resTop + RES_HEAD + loadRows.length * RES_ROW + 8 : ganttBottom;
    var overlapIds = G.overlapIds(an);

    // 目盛り
    out.push(G.axisSVG(ctx, { X: X, days: days, height: height, chainEndX: xe(chainEnd) }));

    // つながり
    var goalX = xe(span);
    doc.links.forEach(function (lk) {
      var tf = ctx.task(lk.from), tt = ctx.task(lk.to);
      if (!tf || !tt || an.tasks[lk.from].preStart || an.tasks[lk.to].preStart) return;
      var rf = an.tasks[lk.from], rt = an.tasks[lk.to];
      var x1 = xe(rf.fFinish), y1 = Y(row[lk.from] || 0) + BARH / 2;
      if (tf.kind === 'milestone') x1 += 9;
      var x2 = tt.kind === 'goal' ? goalX - 9 : (tt.kind === 'milestone' ? xe(rt.fFinish) - 9 : xs(rt.fStart)), y2 = tt.kind === 'goal' ? Y(0) + BARH / 2 : Y(row[lk.to] || 0) + BARH / 2;
      var crit = rf.critical && rt.critical;
      if (tt.kind === 'goal' && crit) return; // PB の帯がつなぐ
      var fb = ctx.feedingOn(lk.from, lk.to);
      if (fb) x1 = Math.max(x1, G.feedingSpan(ctx, fb).x2); // 合流バッファの帯の先から
      var d = Math.abs(y1 - y2) < 1 ? 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2 : fmt.curve(x1, y1, Math.max(x2, x1 + 1), y2);
      out.push('<path class="edge' + (crit ? ' crit' : '') + '" d="' + d + '" marker-end="url(#' + (crit ? 'arrowCrit' : 'arrow') + ')" opacity="' + (crit ? 1 : 0.7) + '"></path>');
    });
    an.resourceLinks.forEach(function (rl) {
      var x1 = xe(an.tasks[rl.from].fFinish), y1 = Y(row[rl.from] || 0) + BARH;
      var x2 = xs(an.tasks[rl.to].fStart), y2 = Y(row[rl.to] || 0) + BARH;
      out.push('<path class="edge res" d="M' + x1 + ' ' + y1 + ' C' + x1 + ' ' + (y1 + 14) + ' ' + x2 + ' ' + (y2 + 14) + ' ' + x2 + ' ' + y2 + '"><title>' + fmt.esc(ctx.ownerName(rl.ownerId)) + 'の作業が重なるため順番に実施</title></path>');
    });

    // バッファ（計画の位置）
    if (an.projectBuffer > 0) {
      var pb = G.projectBufferSpan(ctx), pbX = pb.x1, pbW = pb.x2 - pb.x1;
      out.push('<g><title>プロジェクトバッファ ' + an.projectBuffer + '日</title><rect class="buf-rect" x="' + pbX + '" y="' + Y(0) + '" width="' + pbW + '" height="' + BARH + '" rx="4"></rect>' +
        (pbW > 70 ? '<text class="buf-label" x="' + (pbX + 8) + '" y="' + (Y(0) + BARH / 2 + 4) + '">PB <tspan class="n">' + an.projectBuffer + '</tspan>日</text>' : '') + '</g>');
    }
    an.feeding.forEach(function (f) {
      var sp = G.feedingSpan(ctx, f), fx = sp.x1, w = sp.x2 - sp.x1;
      out.push('<g><title>合流バッファ ' + f.buffer + '日（「' + fmt.esc(ctx.titleOf(f.to)) + '」へ合流）</title><rect class="buf-rect" x="' + fx + '" y="' + (Y(row[f.from]) + 2) + '" width="' + w + '" height="' + (BARH - 4) + '" rx="3"></rect>' +
        (w > 50 ? '<text class="buf-label" x="' + (fx + 6) + '" y="' + (Y(row[f.from]) + BARH / 2 + 4) + '">FB <tspan class="n">' + f.buffer + '</tspan>日</text>' : '') + '</g>');
    });

    // マイルストーンバッファ（固定日の手前。マイルストーンの行に置く）
    an.deadlines.forEach(function (d) {
      if (d.bufferKind !== 'milestone' || row[d.id] === undefined) return;
      var mx = xs(d.mbFrom), w = Math.max(2, xe(d.mbTo) - mx), my = Y(row[d.id]);
      out.push('<g><title>マイルストーンバッファ ' + d.milestoneBuffer + '日（「' + fmt.esc(ctx.titleOf(d.id)) + '」の固定日 ' + fmt.date(d.fixedOn) + ' の手前）</title><rect class="buf-rect" x="' + mx + '" y="' + (my + 2) + '" width="' + w + '" height="' + (BARH - 4) + '" rx="3"></rect>' +
        (w > 50 ? '<text class="buf-label" x="' + (mx + 6) + '" y="' + (my + BARH / 2 + 4) + '">MB <tspan class="n">' + d.milestoneBuffer + '</tspan>日</text>' : '') + '</g>');
    });

    // 見込みの完了（バッファに食い込んだ所まで）と、固定日
    out.push(G.projectedLineSVG(ctx, ganttBottom - 8));
    out.push(G.fixedLinesSVG(ctx, msLabels.fixed, ganttBottom - 8));

    // 作業の帯（上の段）と、番号・担当・タスク名（下の段）
    var sel = ctx.sel;
    tasks.forEach(function (t) {
      var r = an.tasks[t.id], w = Math.max(6, xe(r.fFinish) - xs(r.fStart));
      // クリティカルチェーンの行は作業が隙間なく続くので、文字はバーの幅に収める
      out.push(G.barSVG(ctx, t, { x: xs(r.fStart), y: Y(row[t.id]), maxW: row[t.id] === 0 ? Math.max(w - 2, G.minLabelWidth(ctx)) : Infinity, overlap: overlapIds[t.id] }));
    });
    // マイルストーン: 行の上に◆、日付の位置に縦の点線、名前は目盛りのすぐ下（重なるものは下の段）に出す
    msLabels.items.forEach(function (it) {
      var m = it.m, r = an.tasks[m.id], mx = it.x, my = Y(row[m.id]) + BARH / 2;
      var isSel = sel && sel.kind === 'task' && sel.id === m.id;
      var label = it.label;
      out.push('<line class="ms-line" x1="' + mx + '" y1="44" x2="' + mx + '" y2="' + (ganttBottom - 8) + '"></line>');
      out.push('<g class="nodeg tl' + (isSel ? ' selected' : '') + '" data-node="' + fmt.esc(m.id) + '"><title>' + fmt.esc('マイルストーン ' + ctx.ref(m) + (r.fFinishDate ? '（見込み ' + fmt.date(r.fFinishDate) + '）' : '') + (r.reached ? ' 到達' : '')) + '</title>' +
        '<rect class="tl-hit" x="' + (mx - 10) + '" y="' + (my - 12) + '" width="20" height="24"></rect>' +
        '<path class="ms-mark' + (r.reached ? ' reached' : '') + '" d="M' + mx + ' ' + (my - 9) + ' l9 9 -9 9 -9 -9z"></path>' +
        '<text class="ms-label" x="' + (mx + 4) + '" y="' + it.y + '">' + fmt.esc(label) + '</text></g>');
    });

    doc.tasks.filter(function (t) { return t.kind === 'goal'; }).forEach(function (g, i) {
      var r = an.tasks[g.id], gx = xe(r.finish), gy = Y(0) + BARH / 2 + i * 0;
      var isSel = sel && sel.kind === 'task' && sel.id === g.id;
      var label = ctx.label(g);
      if (label.length > 22) label = label.slice(0, 21) + '…';
      out.push('<g class="nodeg' + (isSel ? ' selected' : '') + '" data-node="' + fmt.esc(g.id) + '" style="cursor:pointer"><title>' + fmt.esc(ctx.label(g)) + '</title>' +
        '<path d="M' + gx + ' ' + (gy - 11) + ' l11 11 -11 11 -11 -11z" fill="var(--crit)" stroke="var(--surface)" stroke-width="2"></path>' +
        '<text class="buf-label" x="' + (gx + 16) + '" y="' + (gy - 2) + '">' + fmt.esc(label) + '</text>' +
        (r.finishDate ? '<text class="axis-label" x="' + (gx + 16) + '" y="' + (gy + 13) + '">' + fmt.date(r.finishDate) + '</text>' : '') + '</g>');
      width = Math.max(width, gx + 16 + fmt.textWidth(label, 11.5) + 20);
    });

    if (loadRows.length) out.push(resourceGraph(ctx, { X: X, days: days, top: resTop, ganttBottom: ganttBottom, rows: loadRows }));

    return { svg: out.join(''), bounds: { x: 0, y: 0, w: width, h: height } };
  }

  /** ガントと同じ日付の目盛りで、担当者ごとの 1 日の負荷を棒で描く。重なった日は赤。 */
  function resourceGraph(ctx, g) {
    var X = g.X, out = [], load = dailyLoad(ctx, g.days), sd = ctx.doc.project.startDate;
    var PXD = G.pxd(ctx), inset = PXD >= LOAD_GAP_MIN ? 2 : 0; // 週・月の縮尺では 1 日の棒が細いので、すき間を空けない
    var y0 = g.top;
    out.push('<line class="res-sep" x1="' + LEFT + '" y1="' + (g.ganttBottom + RES_GAP / 2) + '" x2="' + X(g.days) + '" y2="' + (g.ganttBottom + RES_GAP / 2) + '"></line>');
    out.push('<text class="res-title" x="' + LEFT + '" y="' + (y0 + 14) + '">担当者ごとの負荷' +
      '<tspan class="res-note" dx="10">' + (ctx.an.leveling ? '山崩し: オン' : '山崩し: オフ') + '　点線 = 1 人分、赤 = 作業が重なっている日</tspan></text>');
    g.rows.forEach(function (m, i) {
      var top = y0 + RES_HEAD + i * RES_ROW, base = top + RES_ROW - 8;
      out.push('<line class="res-base" x1="' + LEFT + '" y1="' + base + '" x2="' + X(g.days) + '" y2="' + base + '"></line>');
      out.push('<line class="res-cap" x1="' + LEFT + '" y1="' + (base - RES_UNIT) + '" x2="' + X(g.days) + '" y2="' + (base - RES_UNIT) + '"></line>');
      load[m.id].forEach(function (c, d) {
        if (c.v < 1e-6) return;
        // 担当未定は人ではないので、重なっても赤にしない
        var over = !m.unassigned && c.v > 1 + 1e-6, h = Math.min(c.v, 1.6) * RES_UNIT;
        var when = sd ? fmt.date(dates.addDays(sd, d)) : (d + 1) + '日目';
        var tip = when + ' ' + m.name + ': ' + c.ids.map(function (id) { return ctx.refOf(id); }).join('、') + (over ? '（重なり）' : '');
        out.push('<g class="res-cell' + (over ? ' over' : '') + (m.unassigned ? ' unassigned' : '') + '" data-ids="' + fmt.esc(c.ids.join(',')) + '"><title>' + fmt.esc(tip) + '</title>' +
          '<rect x="' + (X(d) + inset) + '" y="' + (base - h) + '" width="' + (PXD - inset * 2) + '" height="' + h + '" rx="' + (inset ? 2 : 0) + '"></rect>' +
          (over && PXD >= LOAD_NUM_MIN ? '<text class="res-n" x="' + (X(d) + PXD / 2) + '" y="' + (base - h - 3) + '" text-anchor="middle">' + Math.round(c.v * 10) / 10 + '</text>' : '') + '</g>');
      });
      // 名前は棒に隠れないよう、行の左上に背景つきで置く
      var nw = fmt.textWidth(m.name, 12) + 12;
      out.push('<g class="res-name' + (m.unassigned ? ' unassigned' : '') + '"><rect x="' + LEFT + '" y="' + (top - 2) + '" width="' + nw + '" height="18" rx="4"></rect>' +
        '<text x="' + (LEFT + 6) + '" y="' + (top + 11) + '">' + fmt.esc(m.name) + '</text></g>');
    });
    return out.join('');
  }

  return { render: render, dailyLoad: dailyLoad };
});
