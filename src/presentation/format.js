/*
 * 表示層: 表示用の書式（エスケープ、日付、数値）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/dates'));
  else (root.Toc = root.Toc || {}).format = factory(root.Toc.dates);
})(typeof self !== 'undefined' ? self : this, function (dates) {
  'use strict';

  var WEEK = ['日', '月', '火', '水', '木', '金', '土'];
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  function date(iso, withWeek) {
    var d = dates.parse(iso);
    if (!d) return '';
    return (d.getMonth() + 1) + '/' + d.getDate() + (withWeek === false ? '' : '(' + WEEK[d.getDay()] + ')');
  }
  function days(n) { return (Math.round(n * 10) / 10) + '日'; }
  /*
   * 見積のない作業（イシューから組み立てた計画）。見せる文字はいつも「見積なし」、説明はマウスを重ねたときだけ（title）。
   * 組み立ては見積のない作業に 1 日を入れる（docs/github-format.md）
   */
  var NO_ESTIMATE = '見積なし', NO_ESTIMATE_TIP = '見積がないので、1 日として計算しています';
  /** 見積の代わりに出す「見積なし」（HTML） */
  function noEstimate() { return '<span class="no-est" title="' + NO_ESTIMATE_TIP + '">' + NO_ESTIMATE + '</span>'; }
  /** 仮の見積から来た数（残りを書いていない作業の残り）を薄く出す（HTML。text はエスケープ済みのもの） */
  function guessed(text) { return '<span class="guessed" title="' + NO_ESTIMATE_TIP + '">' + text + '</span>'; }
  function pct(r) { return isFinite(r) ? Math.round(r * 100) + '%' : '—'; }
  function time(d) { d = d || new Date(); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); }
  /** SVG の文字幅の目安（全角 = 1em、半角 = 0.6em） */
  function textWidth(s, size) {
    var w = 0;
    for (var i = 0; i < s.length; i++) w += s.charCodeAt(i) > 255 ? size : size * 0.6;
    return w;
  }
  function curve(x1, y1, x2, y2) {
    var dx = Math.max(28, (x2 - x1) / 2);
    return 'M' + x1 + ' ' + y1 + ' C' + (x1 + dx) + ' ' + y1 + ' ' + (x2 - dx) + ' ' + y2 + ' ' + x2 + ' ' + y2;
  }

  /** バッファの状態（schedule の feverZone）の呼び名 */
  var ZONE_TEXT = { green: '順調', yellow: '注意', red: '要対策' };

  return { ZONE_TEXT: ZONE_TEXT, esc: esc, date: date, days: days, NO_ESTIMATE: NO_ESTIMATE, NO_ESTIMATE_TIP: NO_ESTIMATE_TIP, noEstimate: noEstimate, guessed: guessed, pct: pct, time: time, textWidth: textWidth, curve: curve };
});
