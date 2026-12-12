/*
 * 表示層: タスクのカード（ネットワーク図のノードと日程の帯で共用）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'));
  else { var T = root.Toc; T.nodeCard = factory(T.format); }
})(typeof self !== 'undefined' ? self : this, function (fmt) {
  'use strict';

  /**
   * ゴール・マイルストーンの箱に付けるバッファの状態の丸（緑・黄・赤）。右パネルのバッファ傾向グラフと同じ値で、
   * グラフを出す実行中だけ付ける。ゴールはプロジェクトバッファ（チェーンにつながったゴールだけ）、マイルストーンは
   * そこまでのバッファ。到達済みのマイルストーンと、確定前に終わった作業の振り返り（retro。記録で手を打つ先がない）には付けない
   */
  function zoneDot(ctx, t) {
    var an = ctx.an, r = an.tasks[t.id], f = null;
    if (an.cycle || !an.baseline) return '';
    if (t.kind === 'goal' && r.critical && an.progress && an.progress.zone) f = an.progress;
    else if (t.kind === 'milestone' && r.fever && !r.fever.retro && !r.reached) f = r.fever;
    if (!f) return '';
    var used = f.bufferUsed < 0 ? '計画より ' + fmt.days(-f.bufferUsed) + '早い' : 'バッファ消費 ' + fmt.pct(Math.max(0, f.bufferRate));
    return '<span class="n-zone ' + f.zone + '" role="img" aria-label="バッファ ' + fmt.ZONE_TEXT[f.zone] + '" title="' + used + '・' + fmt.ZONE_TEXT[f.zone] + '（進捗 ' + fmt.pct(f.chainDone) + '）"></span>';
  }

  function nodeHTML(ctx, t, extraCls, compact) {
    var an = ctx.an, r = an.tasks[t.id], cls = ['node'];
    if (t.kind === 'goal') cls.push('goal');
    if (t.kind === 'milestone') cls.push('milestone');
    if (r.critical && !r.done) cls.push('crit'); // 済んだもの（完了した作業・到達したマイルストーン）はチェーンでも強調しない
    if (t.kind === 'task') cls.push(t.status);
    if (r.reached) cls.push('reached');
    var rank = ctx.readyRank ? ctx.readyRank(t.id) : 0;
    if (rank) cls.push('ready');
    if (r.overflow) cls.push('overflow'); // 固定日をはみ出す作業
    if (an.cycle && an.cycle.indexOf(t.id) >= 0) cls.push('cyc');
    else if (t.kind !== 'goal' && !ctx.succs(t.id).length) cls.push('warn');
    if (extraCls) cls.push(extraCls);
    var title = t.title ? fmt.esc(t.title) : (t.kind === 'task' ? 'やることを書く' : '達成したい状態を書く');
    var fixed = fixedChip(ctx, t), zone = zoneDot(ctx, t);
    var meta;
    if (t.kind === 'goal') {
      // 固定日があるときは、カードの幅に収まるよう日付の曜日を省く
      meta = '<span class="n-no">#' + t.no + '</span>' + zone + '<span>ゴール</span>' + (r.finishDate ? '<span class="n-dur">' + fmt.date(r.finishDate, !fixed) + '</span>' : '') + fixed;
    } else if (t.kind === 'milestone') {
      // 固定日があるときは、カードの幅に収まるよう「マイルストーン」の文字と曜日を省く
      meta = '<span class="n-no">#' + t.no + '</span>' + zone + '<span class="n-ms"' + (fixed ? ' title="マイルストーン">◆' : '>◆ マイルストーン') + '</span>' +
        (r.finishDate ? '<span class="n-dur">' + fmt.date(r.finishDate, !fixed) + '</span>' : r.finish != null ? '<span class="n-dur">' + r.finish + '日目</span>' : '') +
        fixed + (r.reached ? '<span class="n-st">到達</span>' : '');
    } else {
      var rem = ctx.remainingOf(t);
      // 見積のない作業（イシューから組み立てた計画）は、仮の日数を見積のように見せない。残りも書いていなければ仮の値として薄く出す
      var noEst = ctx.unestimated(t.id), left = ctx.remainingGuessed(t) ? fmt.guessed(rem + '日') : rem + '日';
      var st = t.status === 'done' ? '完了' : t.status === 'doing' ? (compact ? '残' + left : '作業中 残' + left) : '';
      meta = '<span class="n-no">#' + t.no + '</span><span class="n-dur">' + (noEst ? fmt.noEstimate() : t.duration + '日') + '</span>' + (t.ownerId ? '<span class="n-owner">' + fmt.esc(ctx.ownerName(t.ownerId)) + '</span>' : r.unassigned ? '<span class="n-owner unassigned">担当未定</span>' : '') +
        (st ? '<span class="n-st">' + st + '</span>' : rank && !compact ? '<span class="n-st n-ready" title="前工程がそろった。手をつける順で ' + rank + ' 番目">着手可能 ' + rank + '</span>' : '');
    }
    var style = '';
    if (t.status === 'doing' && t.duration > 0 && !ctx.unestimated(t.id)) { // 見積がなければ割る相手がない
      style = ' style="--pg:' + Math.max(0, Math.min(100, (1 - rem / t.duration) * 100)) + '%"';
    }
    if (compact) cls.push('bar');
    var tip = ctx.label(t) + ctx.overflowTip(t.id);
    return '<div xmlns="http://www.w3.org/1999/xhtml" class="' + cls.join(' ') + '"' + style + ' title="' + fmt.esc(tip) + '">' +
      '<div class="n-title' + (t.title ? '' : ' empty') + '">' + title + '</div><div class="n-meta">' + meta + '</div></div>';
  }

  /** 到達点の固定日の印（「固定 12/1」）。見込みがはみ出せば赤、バッファに食い込めば黄（日数は言葉の説明に）。固定日がなければ空 */
  function fixedChip(ctx, t) {
    if (t.kind === 'task' || !t.fixedOn) return '';
    var d = ctx.deadline(t.id), st = ctx.deadlineClass(t.id);
    var tip = '固定日 ' + fmt.date(t.fixedOn) + (d ? '。' + ctx.deadlineText(t.id) : '');
    return '<span class="n-fixed ' + st + '" title="' + fmt.esc(tip) + '">固定 ' + fmt.date(t.fixedOn, false) + '</span>';
  }

  return { nodeHTML: nodeHTML };
});
