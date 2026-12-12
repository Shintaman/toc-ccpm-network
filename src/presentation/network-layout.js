/*
 * 表示層: 逆算ネットワーク図の配置と配線（DOM を使わない幾何計算）
 *
 * - ゴールを右端の段 0 に置き、前提を左の段へ並べる。
 * - 2 段以上をまたぐつながりは、途中の段に「通り道」（幅のない仮の点）を確保して、
 *   ほかのタスクの下をくぐらないようにする。
 * - 1 つのタスクに出入りする線は、相手の上下の位置順に、辺の上で少しずつずらして出入りさせる
 *   （同じ点に集まって重なり、本数が分からなくなるのを防ぐ）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).networkLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NW = 200, NH = 76, GX = 128, GY = 22, PAD = 48, TOP = 18;
  var LANE = 12;      // 通り道どうしの間隔
  var PORT_MARGIN = 14;

  /**
   * @param {object} doc 文書
   * @param {object} an  解析結果（an.tasks[id].level / critical を使う）
   * @returns {{ nodes, edges, columns, bounds }}
   *   nodes[id] = { x, y, w, h, cx, cy }
   *   edges = [{ from, to, points: [{x,y}, ...] }]  先頭が出口、末尾が入口。途中は通り道の出入り口
   */
  function layout(doc, an) {
    var maxL = an.maxLevel;
    var colX = function (lv) { return PAD + (maxL - lv) * (NW + GX); };
    var order = {}, items = {}, byLevel = {};

    function addItem(it) {
      items[it.id] = it;
      (byLevel[it.level] = byLevel[it.level] || []).push(it);
    }
    doc.tasks.forEach(function (t, i) {
      order[t.id] = i;
      addItem({ id: t.id, task: t, level: an.tasks[t.id].level, h: NH, next: [], real: true, crit: an.tasks[t.id].critical, rank: i });
    });

    // つながりを段ごとの区間に分け、途中の段には通り道を置く
    var routes = [];
    doc.links.forEach(function (lk, k) {
      var a = items[lk.from], b = items[lk.to];
      if (!a || !b) return;
      var chain = [a.id];
      for (var lv = a.level - 1; lv > b.level; lv--) {
        var did = 'via:' + k + ':' + lv;
        addItem({ id: did, level: lv, h: 0, next: [], real: false, crit: a.crit && b.crit, rank: order[lk.from] });
        chain.push(did);
      }
      chain.push(b.id);
      for (var i = 0; i < chain.length - 1; i++) items[chain[i]].next.push(chain[i + 1]);
      routes.push({ from: lk.from, to: lk.to, chain: chain });
    });

    // 縦の位置: ゴール側（段 0）から左へ、つながる先の平均の高さに寄せて並べる
    var cy = {};
    for (var l = 0; l <= maxL; l++) {
      var arr = (byLevel[l] || []).map(function (it) {
        var ns = it.next.filter(function (n) { return cy[n] !== undefined; });
        var want = ns.length ? ns.reduce(function (s, n) { return s + cy[n]; }, 0) / ns.length : null;
        return { it: it, want: want };
      });
      // 行き先のないもの（ゴールや孤立したタスク）は最後に、元の順で
      arr.sort(function (a, b) {
        if (a.want === null || b.want === null) {
          if (a.want === null && b.want === null) return (b.it.task && b.it.task.kind === 'goal' ? 1 : 0) - (a.it.task && a.it.task.kind === 'goal' ? 1 : 0) || a.it.rank - b.it.rank;
          return a.want === null ? 1 : -1;
        }
        return (a.want - b.want) || ((b.it.crit ? 1 : 0) - (a.it.crit ? 1 : 0)) || (a.it.rank - b.it.rank);
      });
      var prevBottom = null, prevReal = false;
      arr.forEach(function (o) {
        var gap = prevBottom === null ? 0 : (o.it.real && prevReal ? GY : LANE);
        var top = o.want === null ? (prevBottom === null ? 0 : prevBottom + gap) : o.want - o.it.h / 2;
        if (prevBottom !== null) top = Math.max(top, prevBottom + gap);
        cy[o.it.id] = top + o.it.h / 2;
        prevBottom = top + o.it.h;
        prevReal = o.it.real;
      });
    }

    var minY = Infinity, maxY = -Infinity;
    Object.keys(items).forEach(function (id) {
      minY = Math.min(minY, cy[id] - items[id].h / 2);
      maxY = Math.max(maxY, cy[id] + items[id].h / 2);
    });
    if (minY === Infinity) { minY = 0; maxY = NH; }
    var shift = PAD + TOP - minY;
    Object.keys(cy).forEach(function (id) { cy[id] += shift; });

    var nodes = {};
    doc.tasks.forEach(function (t) {
      var x = colX(items[t.id].level), y = cy[t.id] - NH / 2;
      nodes[t.id] = { x: x, y: y, w: NW, h: NH, cx: x + NW / 2, cy: cy[t.id] };
    });

    // 出入り口: 相手側の高さの順に、辺の上で均等にずらす
    var outs = {}, ins = {};
    routes.forEach(function (r) {
      (outs[r.from] = outs[r.from] || []).push(r);
      (ins[r.to] = ins[r.to] || []).push(r);
    });
    function spread(list, node, otherY) {
      list.sort(function (a, b) { return otherY(a) - otherY(b) || a.from.localeCompare(b.from); });
      var n = list.length, span = NH - PORT_MARGIN * 2;
      list.forEach(function (r, i) {
        r._port = n === 1 ? node.cy : node.y + PORT_MARGIN + span * i / (n - 1);
      });
    }
    Object.keys(outs).forEach(function (id) {
      spread(outs[id], nodes[id], function (r) { return cy[r.chain[1]]; });
      outs[id].forEach(function (r) { r.outY = r._port; });
    });
    Object.keys(ins).forEach(function (id) {
      spread(ins[id], nodes[id], function (r) { return r.chain.length > 2 ? cy[r.chain[r.chain.length - 2]] : r.outY; });
      ins[id].forEach(function (r) { r.inY = r._port; });
    });

    var edges = routes.map(function (r) {
      var a = nodes[r.from], b = nodes[r.to];
      var pts = [{ x: a.x + NW, y: r.outY }];
      for (var i = 1; i < r.chain.length - 1; i++) {
        var x = colX(items[r.chain[i]].level), y = cy[r.chain[i]];
        pts.push({ x: x, y: y }, { x: x + NW, y: y });
      }
      pts.push({ x: b.x, y: r.inY });
      return { from: r.from, to: r.to, points: pts };
    });

    var columns = [];
    for (var lv = 0; lv <= maxL; lv++) columns.push({ level: lv, x: colX(lv) });

    return {
      nodes: nodes, edges: edges, columns: columns,
      bounds: { x: 0, y: 0, w: PAD * 2 + (maxL + 1) * NW + maxL * GX, h: maxY - minY + PAD * 2 + TOP }
    };
  }

  return { layout: layout, NODE_W: NW, NODE_H: NH, GAP_X: GX, PAD: PAD };
});
