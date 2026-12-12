/*
 * 表示層: 一覧（見込みの早い順の表）。ゴールの終了は計画（プロジェクトバッファ込み）の完了予定
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'));
  else { var T = root.Toc; T.listView = factory(T.format); }
})(typeof self !== 'undefined' ? self : this, function (fmt) {
  'use strict';

  /** @returns {string} 表の HTML */
  function render(ctx) {
    var an = ctx.an, sel = ctx.sel;
    var tasks = ctx.doc.tasks.slice().sort(function (a, b) {
      if ((a.kind === 'goal') !== (b.kind === 'goal')) return a.kind === 'goal' ? 1 : -1;
      var ra = an.tasks[a.id], rb = an.tasks[b.id];
      return (ra.fStart || 0) - (rb.fStart || 0) || (ra.fFinish || 0) - (rb.fFinish || 0);
    });
    var stLabel = { todo: '未着手', doing: '作業中', done: '完了' };
    var rows = tasks.map(function (t) {
      var r = an.tasks[t.id], isGoal = t.kind === 'goal', isMs = t.kind === 'milestone', point = isGoal || isMs;
      // 見積のない作業（イシューから組み立てた計画）は、仮の 1 日を見積のように見せない。残りも書いていなければ仮の値
      var noEst = ctx.unestimated(t.id);
      var pre = ctx.preds(t.id).map(function (id) { return '#' + ctx.task(id).no; }).join(' ');
      var dateCell = function (iso, d) { return iso ? fmt.date(iso) : (d != null ? d + '日目' : ''); };
      var rowCls = [];
      if (sel && sel.kind === 'task' && sel.id === t.id) rowCls.push('selected');
      if (r.unassigned) rowCls.push('unassigned');
      return '<tr data-node="' + fmt.esc(t.id) + '"' + (rowCls.length ? ' class="' + rowCls.join(' ') + '"' : '') + '>' +
        '<td class="r num no">#' + t.no + '</td>' +
        '<td>' + (isGoal ? '<span class="chip goal">ゴール</span>' : isMs ? '<span class="chip milestone">◆ ' + (r.reached ? '到達' : 'マイルストーン') + '</span>' : '<span class="chip ' + t.status + '">' + stLabel[t.status] + '</span>') + '</td>' +
        '<td class="t-title">' + (r.critical && !isGoal ? '<span class="cc" title="クリティカルチェーン">● </span>' : '') + fmt.esc(ctx.label(t)) + '</td>' +
        '<td class="r num">' + (point ? '' : noEst ? fmt.noEstimate() : t.duration) + '</td>' +
        '<td class="r num">' + (point ? '' : ctx.remainingGuessed(t) ? fmt.guessed(ctx.remainingOf(t)) : ctx.remainingOf(t)) + '</td>' +
        '<td>' + (r.unassigned ? '<span class="chip unassigned">⚠ 担当未定</span>' : fmt.esc(ctx.ownerName(t.ownerId))) + '</td>' +
        '<td class="num">' + (point || r.preStart ? '' : dateCell(r.fStartDate, r.fStart)) + '</td>' +
        '<td class="num">' + (r.preStart ? '開始前' : isGoal ? dateCell(r.finishDate, r.finish) : dateCell(r.fFinishDate, r.fFinish)) + '</td>' +
        '<td class="r num">' + (isGoal || r.slack == null ? '' : r.critical ? '<span class="cc">0</span>' : r.slack) + '</td>' +
        '<td class="t-pre">' + fmt.esc(pre) + '</td></tr>';
    }).join('');
    return '<table class="tbl"><thead><tr><th class="r">No.</th><th>状態</th><th>やること</th><th class="r">見積(日)</th><th class="r">残り(日)</th><th>担当</th><th>開始（見込み）</th><th>終了（見込み）</th><th class="r">余裕(日)</th><th>前工程</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  return { render: render };
});
