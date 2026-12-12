/*
 * 表示層: 上部の指標（チェーン長、バッファ、完了予定、バッファ消費）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'), require('../domain/schedule'));
  else { var T = root.Toc; T.header = factory(T.format, T.schedule); }
})(typeof self !== 'undefined' ? self : this, function (fmt, schedule) {
  'use strict';

  var ZONE_TEXT = fmt.ZONE_TEXT;

  function metric(k, v, cls, title) {
    return '<div class="metric ' + (cls || '') + '"' + (title ? ' title="' + fmt.esc(title) + '"' : '') + '><span class="k">' + k + '</span><span class="v">' + v + '</span></div>';
  }

  /** @returns {string} 指標の HTML */
  function metrics(an) {
    var p = an.progress, html = '';
    if (an.cycle) return '<span class="zone red">依存関係が循環しています</span>';
    var bl = an.baseline;
    html += '<div class="metric"><span class="k">状態</span><span class="v"><span class="mode-badge ' + an.mode + '" title="' +
      (bl ? fmt.esc(bl.committedOn) + ' に確定した計画で進み具合を見ています' : '計画を毎回、今日から残りの作業で組み直しています') + '">' +
      (bl ? '実行中' : '計画中') + '</span></span></div>';
    // チェーン・バッファは、実行中でも今の計画（確定時の日数で組み直したもの）。約束は確定時の 1 つの日付で別に出す
    var e = schedule.ends(an), now = bl ? '今の計画の、' : '';
    html += metric('クリティカルチェーン', an.chainLength + '<small>日</small>', 'crit', now + '最も長い作業のつながり（担当者の重なりも考慮）');
    html += metric('プロジェクトバッファ', an.projectBuffer + '<small>日</small>', 'buf', now + 'チェーンの見積から外した安全余裕をまとめたもの');
    var planEnd = e.plan.end ? fmt.date(e.plan.end) : e.plan.span + '<small>日後</small>';
    if (!e.promise) html += metric('完了予定', planEnd, '', 'チェーン＋プロジェクトバッファ');
    else {
      var p0 = e.promise;
      html += metric('約束の完了日', p0.end ? fmt.date(p0.end) : '—', '', p0.committedOn + ' に確定したときの約束（チェーン ' + p0.chainLength + '日＋プロジェクトバッファ ' + p0.projectBuffer + '日）' +
        (p0.end ? '' : '。開始日がないまま確定したので、日付で持っていません'));
      if (e.moved || !p0.end) {
        html += metric('計画の完了予定', planEnd, '', e.moved ? '確定後に作業・つながり・担当・休みなどが変わり、約束から動いています。今の内容で約束し直すなら、計画を確定し直します' : '今の計画の完了予定');
      }
    }
    if (p && p.projectedEnd) {
      html += metric('今の見込み', fmt.date(p.projectedEnd), '', '完了した作業は実績、残りの作業は今日から残り日数で積み直した完了見込み（バッファ使用前）');
      // バッファ消費は確定した計画と比べるので、実行中だけ出す
      if (bl) html += metric('バッファ消費', (p.bufferUsed < 0 ? '−' + fmt.days(-p.bufferUsed) : fmt.pct(p.bufferRate)) + ' <span class="zone ' + p.zone + '">' + ZONE_TEXT[p.zone] + '</span>', '', 'チェーン進捗 ' + fmt.pct(p.chainDone) + ' に対する、今の計画のバッファの減り方' + (p.bufferUsed < 0 ? '（計画より早い）' : ''));
    }
    if (p) {
      html += metric('完了', p.doneCount + '<small>/' + p.taskCount + '</small>', '',
        p.preStartCount ? '使い始める前に終わっていた作業 ' + p.preStartCount + ' 件は数えていません' : '');
    }
    return html;
  }

  return { metrics: metrics };
});
