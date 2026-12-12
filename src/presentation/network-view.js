/*
 * 表示層: 逆算ネットワーク図（ゴールを右端に、前提を左へ遡って並べる SVG）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/network'), require('./format'), require('./node-card'), require('./network-layout'));
  else { var T = root.Toc; T.networkView = factory(T.network, T.format, T.nodeCard, T.networkLayout); }
})(typeof self !== 'undefined' ? self : this, function (network, fmt, cards, L) {
  'use strict';

  var NW = L.NODE_W, NH = L.NODE_H, GX = L.GAP_X, PAD = L.PAD;

  /** 通り道の点列を線にする。段の中は直線、段と段のすき間は曲線 */
  function pathOf(pts) {
    var d = 'M' + pts[0].x + ' ' + pts[0].y;
    for (var k = 1; k < pts.length; k++) {
      var p = pts[k - 1], q = pts[k];
      if (p.y === q.y && q.x - p.x === NW) d += ' L' + q.x + ' ' + q.y;
      else d += ' ' + fmt.curve(p.x, p.y, q.x, q.y).replace(/^M[^C]*/, '');
    }
    return d;
  }

  function pillWidth(label, days) { return Math.min(GX - 10, fmt.textWidth(label + ' ' + days + '日', 11.5) + 18); }

  function bufferPill(cx, cy, label, days, title) {
    var w = pillWidth(label, days), h = 24;
    return '<g class="buf"><title>' + fmt.esc(title) + '</title>' +
      '<rect class="buf-rect" x="' + (cx - w / 2) + '" y="' + (cy - h / 2) + '" width="' + w + '" height="' + h + '" rx="12"></rect>' +
      '<text class="buf-label" x="' + cx + '" y="' + (cy + 4) + '" text-anchor="middle">' + fmt.esc(label) + ' <tspan class="n">' + days + '</tspan>日</text></g>';
  }

  /**
   * 濃く表示する範囲。
   * - タスクを選んでいれば、そこへ至る前提の全体（上流）と、そこから先の結果の全体（下流）。
   * - つながりを選んでいれば、その両端。
   * - 何も選ばずに担当者で絞り込んでいれば、その担当者の作業と、そこに出入りするつながり。
   */
  function focusOf(ctx) {
    var sel = ctx.sel;
    if (!sel && ctx.ownerFilter) {
      var mine = {};
      ctx.doc.tasks.forEach(function (t) { if (ctx.matchesOwner(t.id)) mine[t.id] = true; });
      return { id: null, ids: mine, onChain: function (f, t) { return !!(mine[f] || mine[t]); } };
    }
    if (!sel) return null;
    if (sel.kind === 'link') {
      var lids = {}; lids[sel.from] = lids[sel.to] = true;
      return { id: null, ids: lids, onChain: function (f, t) { return f === sel.from && t === sel.to; } };
    }
    if (sel.kind !== 'task' || !ctx.task(sel.id)) return null;
    function walk(start, next) {
      var seen = {}, stack = [start];
      while (stack.length) {
        var x = stack.pop();
        next(x).forEach(function (y) { if (!seen[y]) { seen[y] = true; stack.push(y); } });
      }
      return seen;
    }
    var up = walk(sel.id, ctx.preds), down = walk(sel.id, ctx.succs), ids = {};
    up[sel.id] = down[sel.id] = true;
    Object.keys(up).concat(Object.keys(down)).forEach(function (id) { ids[id] = true; });
    return {
      id: sel.id, ids: ids, up: up, down: down,
      // 選んだタスクを通る道の上にあるつながりか（上流どうし、または下流どうし）
      onChain: function (f, t) { return (up[f] && up[t]) || (down[f] && down[t]); }
    };
  }

  /**
   * 完了を隠すときに見せるもの（表示だけ。文書は変えない）。
   * 済んだもの（an.tasks[id].done）を外す。ゴールと、選んでいるもの（作業、つながりの両端）は残す（選択を勝手に外さない）。
   * 隠した箱だけを通って届いていた残りどうしは飛ばしてつなぎ（network.contract）、残りだけで段を数え直して詰める（network.levels）。
   * @returns {{ doc, an, bridges, hidden: number, keptDone: { id: true } }} keptDone: 済んでいるが選んでいるので残したもの
   */
  function withoutDone(ctx) {
    var doc = ctx.doc, an = ctx.an, sel = ctx.sel, keep = {}, keptDone = {}, hidden = 0;
    var selected = {};
    if (sel && sel.kind === 'task') selected[sel.id] = true;
    if (sel && sel.kind === 'link') selected[sel.from] = selected[sel.to] = true;
    doc.tasks.forEach(function (t) {
      if (t.kind === 'goal' || !an.tasks[t.id].done) keep[t.id] = true;
      else if (selected[t.id]) keep[t.id] = keptDone[t.id] = true;
      else hidden++;
    });
    var c = network.contract(doc, keep);
    var tasks = doc.tasks.filter(function (t) { return keep[t.id]; }), ids = tasks.map(function (t) { return t.id; });
    var pred = {}, succ = {};
    ids.forEach(function (id) { pred[id] = []; succ[id] = []; });
    c.links.forEach(function (l) { succ[l.from].push(l.to); pred[l.to].push(l.from); });
    var lv = network.levels(ids, pred, succ), ts = Object.assign({}, an.tasks);
    ids.forEach(function (id) { ts[id] = Object.assign({}, an.tasks[id], { level: lv.level[id] }); });
    return {
      doc: Object.assign({}, doc, { tasks: tasks, links: c.links }), an: Object.assign({}, an, { tasks: ts, maxLevel: lv.maxLevel }),
      bridges: c.bridges, hidden: hidden, keptDone: keptDone
    };
  }

  /** 箱の左右の「前工程を追加」「後工程を追加」のボタン（ファイル版だけ。ゴールには後工程を足せない） */
  function addButtons(t) {
    return '<g class="node-add add-pred" data-add-pred="' + fmt.esc(t.id) + '" transform="translate(-14 ' + NH / 2 + ')" role="button" tabindex="0" aria-label="前工程を追加"><title>前工程を追加（これを実現するには何が必要？）</title><circle r="11"></circle><path d="M-5 0H5M0 -5V5"></path></g>' +
      (network.canPrecede(t) ? '<g class="node-add add-succ" data-add-succ="' + fmt.esc(t.id) + '" transform="translate(' + (NW + 14) + ' ' + NH / 2 + ')" role="button" tabindex="0" aria-label="後工程を追加"><title>後工程を追加（これができると何ができる？）</title><circle r="11"></circle><path d="M-5 0H5M0 -5V5"></path></g>' : '');
  }

  /**
   * ctx.hideDone なら、完了した作業と到達したマイルストーンを隠して詰める（withoutDone）。
   * @param ui { fixed: 箱に「前工程を追加」「後工程を追加」のボタンを描かない（見るだけのページ） }
   * @returns {{ svg: string, bounds, pos, hidden: number, keptDone: number }} hidden: 隠した数、keptDone: 選んでいるので残した済んだもの
   */
  function render(ctx, ui) {
    ui = ui || {};
    var an = ctx.an, doc = ctx.doc, out = [];
    /** 済んだもの（完了した作業・前提がすべて完了して到達したマイルストーン）。そこから出る線はチェーンとして赤くしない */
    function isDone(id) { return !!an.tasks[id].done; }
    var shown = ctx.hideDone ? withoutDone(ctx) : null;
    var lo = shown ? L.layout(shown.doc, shown.an) : L.layout(doc, an), pos = lo.nodes;
    var sel = ctx.sel, related = {};
    if (sel && sel.kind === 'task') {
      ctx.preds(sel.id).concat(ctx.succs(sel.id)).forEach(function (id) { related[id] = true; });
    }
    var focus = focusOf(ctx);
    // マイルストーンを選んでいれば、そのマイルストーンまでのチェーン（最も長い流れ）を、クリティカルチェーンと同じ赤で描く
    var msc = sel && sel.kind === 'task' && an.tasks[sel.id] && an.tasks[sel.id].msChain, msNode = {}, msLink = {};
    if (msc) {
      msc.ids.forEach(function (id) { msNode[id] = true; });
      msc.links.forEach(function (l) { msLink[l.from + '>' + l.to] = true; });
    }
    /** 選んだマイルストーンまでのチェーンに乗るつながりか（済んだものから出る・済んだものへ入るつながりは、チェーンでも赤くしない） */
    function onMsChain(from, to) { return !!msLink[from + '>' + to] && !isDone(from) && !isDone(to); }
    /** 選んでいるときに、関係のないものを薄くするクラス */
    function edgeFocus(from, to) {
      if (!focus) return '';
      if (from === focus.id || to === focus.id) return ' hl';
      return focus.onChain(from, to) ? '' : ' dim';
    }
    function nodeFocus(id) { return focus && !focus.ids[id] ? ' dim' : ''; }

    // 段の見出し
    lo.columns.forEach(function (c) {
      out.push('<text class="col-label" x="' + (c.x + NW / 2) + '" y="' + (PAD - 4) + '" text-anchor="middle">' + (c.level === 0 ? 'ゴール' : '← ' + c.level + ' 段前') + '</text>');
    });

    // リソース依存（同じ担当者の作業の順番）
    an.resourceLinks.forEach(function (rl) {
      var a = pos[rl.from], b = pos[rl.to];
      if (!a || !b || isDone(rl.from) || isDone(rl.to)) return; // 終わった作業の順番は描かない
      var d, lx, ly, anchor = 'middle';
      if (Math.abs(a.x - b.x) < 1) {
        // 同じ段: ノードの右側に弧を描く
        var ex = a.x + NW, bx = ex + 34 + Math.min(40, Math.abs(a.cy - b.cy) * 0.15);
        d = 'M' + ex + ' ' + a.cy + ' C' + bx + ' ' + a.cy + ' ' + bx + ' ' + b.cy + ' ' + ex + ' ' + b.cy;
        lx = ex + 6 + (bx - ex) * 0.75; ly = (a.cy + b.cy) / 2 + 4; anchor = 'start';
      } else {
        var mx = (a.cx + b.cx) / 2, my = (a.cy + b.cy) / 2;
        var dx = b.cx - a.cx, dy = b.cy - a.cy, len = Math.hypot(dx, dy) || 1;
        var bend = Math.min(90, 30 + len * 0.15);
        var qx = mx - dy / len * bend, qy = my + dx / len * bend;
        d = 'M' + a.cx + ' ' + a.cy + ' Q' + qx + ' ' + qy + ' ' + b.cx + ' ' + b.cy;
        lx = 0.25 * a.cx + 0.5 * qx + 0.25 * b.cx; ly = 0.25 * a.cy + 0.5 * qy + 0.25 * b.cy - 4;
      }
      var arcMs = onMsChain(rl.from, rl.to);
      var arcDim = !arcMs && focus && (focus.id ? rl.from !== focus.id && rl.to !== focus.id : !(focus.ids[rl.from] && focus.ids[rl.to]));
      out.push('<g class="res-arc' + (arcDim ? ' dim' : '') + '"><title>担当「' + fmt.esc(ctx.ownerName(rl.ownerId)) + '」の作業が重なるため、「' + fmt.esc(ctx.titleOf(rl.from)) + '」を先に終える</title>' +
        '<path class="edge res' + (arcMs ? ' ms-chain' : '') + '" d="' + d + '"></path>' +
        '<text class="res-label" x="' + lx + '" y="' + ly + '" text-anchor="' + anchor + '">' + fmt.esc(ctx.ownerName(rl.ownerId)) + 'の順番</text></g>');
    });

    // つながり（前提 → 結果）
    var pb = {};   // ゴールごとのプロジェクトバッファの位置
    lo.edges.forEach(function (e) {
      var tb = ctx.task(e.to);
      if (shown && shown.bridges[e.from + '>' + e.to]) return;
      if (tb.kind === 'goal' && an.tasks[e.from].critical && an.tasks[e.to].critical && !isDone(e.from) && !pb[e.to]) pb[e.to] = e.points[e.points.length - 1].y;
    });
    var pbDrawn = {};
    lo.edges.forEach(function (e) {
      var ra = an.tasks[e.from], rb = an.tasks[e.to], tb = ctx.task(e.to), b = pos[e.to];
      var done = isDone(e.from), bridge = !!(shown && shown.bridges[e.from + '>' + e.to]);
      var crit = ra.critical && rb.critical && !done && !isDone(e.to) && !bridge; // 飛ばしたつながりは、途中がチェーンでないかもしれないので赤くしない
      var ms = !bridge && onMsChain(e.from, e.to), red = crit || ms;
      var isSel = sel && sel.kind === 'link' && sel.from === e.from && sel.to === e.to;
      var fc = edgeFocus(e.from, e.to);
      // 選んだマイルストーンまでのチェーンは、選んだ箱につながっていても選択の色にしない（赤のまま）
      var cls = 'edge' + (red ? ' crit' : '') + (done ? ' done' : '') + (ctx.redundantOn(e.from, e.to) ? ' redundant' : '') + (isSel ? ' sel' : '') + (fc === ' hl' && !ms ? ' hl' : '');
      var marker = isSel || (fc === ' hl' && !red) ? 'url(#arrowSel)' : red ? 'url(#arrowCrit)' : 'url(#arrow)';
      var pts = e.points, last = pts[pts.length - 1], prev = pts[pts.length - 2];
      if (bridge) {
        // 隠した完了の箱を飛ばしたつながり。本当のつながりではないので、選べないようにする（data-edge を付けない）
        var bd = pathOf(pts.slice(0, -1).concat([{ x: last.x - 2, y: last.y }]));
        out.push('<g class="edge-group' + (fc === ' dim' ? ' dim' : '') + '"><title>完了した作業を隠したので、その先とつないでいます</title>' +
          '<path class="' + cls + ' bridge" d="' + bd + '" marker-end="' + marker + '"></path></g>');
        return;
      }
      var head = pts.slice(0, -1), group = '<g class="edge-group' + (fc === ' dim' ? ' dim' : '') + '" data-edge="' + fmt.esc(e.from + '>' + e.to) + '">';
      var px = b.x - GX / 2, fb = ctx.feedingOn(e.from, e.to);

      if (crit && tb.kind === 'goal' && an.projectBuffer > 0) {
        // チェーンの最後はプロジェクトバッファを通ってゴールへ
        var y = pb[e.to], w = pillWidth('PB', an.projectBuffer);
        var d = pathOf(head) + ' ' + fmt.curve(prev.x, prev.y, px - w / 2, y).replace(/^M[^C]*/, '');
        out.push(group + '<path class="edge-hit" d="' + d + '"></path><path class="' + cls + '" d="' + d + '"></path></g>');
        if (!pbDrawn[e.to]) {
          pbDrawn[e.to] = true;
          out.push('<g class="' + (nodeFocus(e.to) ? 'dim' : '') + '"><path class="edge crit" d="M' + (px + w / 2) + ' ' + y + ' L' + (last.x - 2) + ' ' + y + '" marker-end="url(#arrowCrit)"></path>' +
            bufferPill(px, y, 'PB', an.projectBuffer, 'プロジェクトバッファ: チェーンの各作業から外した安全余裕をゴールの手前にまとめたもの') + '</g>');
        }
        return;
      }
      if (fb) {
        // 合流の手前に合流バッファ
        var fy = (prev.y + last.y) / 2;
        if (pb[e.to] !== undefined && Math.abs(fy - pb[e.to]) < 28) fy = pb[e.to] + (prev.y >= pb[e.to] ? 28 : -28);
        var fw = pillWidth('FB', fb.buffer);
        var d1 = pathOf(head) + ' ' + fmt.curve(prev.x, prev.y, px - fw / 2, fy).replace(/^M[^C]*/, '');
        var d2 = fmt.curve(px + fw / 2, fy, last.x - 2, last.y);
        out.push(group + '<path class="edge-hit" d="' + d1 + ' ' + d2 + '"></path>' +
          '<path class="' + cls + '" d="' + d1 + '"></path><path class="' + cls + '" d="' + d2 + '" marker-end="' + marker + '"></path>' +
          bufferPill(px, fy, 'FB', fb.buffer, '合流バッファ: クリティカルチェーンに合流する作業（計' + fb.length + '日）の遅れを吸収する余裕') + '</g>');
        return;
      }
      var dd = pathOf(pts.slice(0, -1).concat([{ x: last.x - 2, y: last.y }]));
      out.push(group + '<path class="edge-hit" d="' + dd + '"></path><path class="' + cls + '" d="' + dd + '" marker-end="' + marker + '"></path></g>');
    });

    // ノード
    (shown ? shown.doc : doc).tasks.forEach(function (t) {
      var p = pos[t.id];
      var isSel = sel && sel.kind === 'task' && sel.id === t.id;
      var kept = shown && shown.keptDone[t.id];
      out.push('<g class="nodeg' + (isSel ? ' selected' : '') + (related[t.id] ? ' linked' : '') + (kept ? ' kept-done' : '') + nodeFocus(t.id) + '" data-node="' + fmt.esc(t.id) + '" transform="translate(' + p.x + ' ' + p.y + ')">' +
        (kept ? '<title>完了（選んでいるので、隠さずに出しています）</title>' : '') +
        '<foreignObject width="' + NW + '" height="' + NH + '">' + cards.nodeHTML(ctx, t, msNode[t.id] && !isDone(t.id) ? 'crit' : '') + '</foreignObject>' +
        (ui.fixed ? '' : addButtons(t)) +
        '</g>');
    });
    return { svg: out.join(''), bounds: lo.bounds, pos: pos, hidden: shown ? shown.hidden : 0, keptDone: shown ? Object.keys(shown.keptDone).length : 0 };
  }

  return { render: render, NODE_W: NW, NODE_H: NH };
});
