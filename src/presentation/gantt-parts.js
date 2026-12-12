/*
 * 表示層: 日程（ガント）と担当者別ビューで共用する部品
 * 日付の目盛り、2 段のバー（上にバー、下に「#番号 担当 タスク名」）、担当者ごとの 1 日の負荷、
 * 固定日の縦線と、固定日をはみ出した帯の部分。
 *
 * 横軸は暦の日付（1 日 = pxd(ctx)。横の縮尺 ctx.timeScale が日・週・月で変わる）。計算結果は稼働日なので、scale で画面上の位置に直す。
 * 休みの日をまたぐ作業の帯は、休みの分だけ長く描く。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/dates'), require('./format'));
  else { var T = root.Toc; T.ganttParts = factory(T.dates, T.format); }
})(typeof self !== 'undefined' ? self : this, function (dates, fmt) {
  'use strict';

  // 1 行は 2 段: 上の段にバー（BARH）、下の段に文字
  var PXD = 40, ROWH = 48, BARH = 18, LABEL_Y = BARH + 15, TOP = 58, LEFT = 24;
  var FS = 12; // 下の段の文字の大きさ
  // 横の縮尺（1 日の幅）。日は 1 日ずつ、週は月曜ごと、月は月初めごとに目盛りを付ける
  var SCALES = { day: PXD, week: 12, month: 4 };

  /** 横の縮尺の名前（知らない値は日） */
  function timeScaleOf(ctx) { return SCALES[ctx.timeScale] ? ctx.timeScale : 'day'; }
  /** 1 日の幅（px） */
  function pxd(ctx) { return SCALES[timeScaleOf(ctx)]; }
  /** 週・月の縮尺か（帯が細いので、文字を帯に収める・省く）。日の縮尺の描き方は縮尺を足す前と同じにする */
  function compact(ctx) { return timeScaleOf(ctx) !== 'day'; }
  /**
   * 帯の下の名前に、せまくても残す幅の下限（px）。日の縮尺では、短い作業でも番号と担当が読めるよう 30px は残す。
   * 週・月では帯が細く、下限を残すと隣の名前と重なるので、帯の幅に収める（入らなければ名前を出さない）
   */
  function minLabelWidth(ctx) { return compact(ctx) ? 0 : 30; }

  /**
   * 稼働日 → 画面上の x。xs は作業の始まり、xe は作業の終わり（休みの前の日の終わり）。
   * X は開始日からの暦の日数 → x。
   */
  function scale(ctx) {
    if (ctx._scale) return ctx._scale;
    var cal = ctx.an.calendar, px = pxd(ctx);
    var X = function (d) { return LEFT + d * px; };
    ctx._scale = {
      X: X,
      xs: function (w) { return X(cal ? cal.startOffset(w) : w); },
      xe: function (w) { return X(cal ? cal.endOffset(w) : w); },
      /** 稼働日 w の終わりの、開始日からの暦の日数 */
      endDay: function (w) { return cal ? cal.endOffset(w) : w; }
    };
    return ctx._scale;
  }

  /** 負荷の集計で、担当未定の作業をまとめる行のキー */
  var UNASSIGNED = '__unassigned__';

  function ownerText(ctx, t) { return t.ownerId ? ctx.ownerName(t.ownerId) : '担当未定'; }

  /** 下の段の文字の幅。opts.owner === false なら担当を省く */
  function labelWidth(ctx, t, opts) {
    var showOwner = !opts || opts.owner !== false;
    return fmt.textWidth('#' + t.no, FS) + (showOwner ? fmt.textWidth(ownerText(ctx, t), FS) + 6 : 0) + fmt.textWidth(ctx.label(t), FS) + 10;
  }

  /** 下の段: 「#12 田中 拠点ごとの問い合わせ窓口を決める」。maxW を超えるときはタスク名を詰める */
  function labelSVG(ctx, t, x, y, maxW, overlap, opts) {
    var showOwner = !opts || opts.owner !== false;
    var no = '#' + t.no, owner = ownerText(ctx, t), title = ctx.label(t);
    var fixed = fmt.textWidth(no, FS) + (showOwner ? fmt.textWidth(owner, FS) + 6 : 0) + 10;
    if (fixed + fmt.textWidth(title, FS) > maxW) {
      while (title.length > 1 && fixed + fmt.textWidth(title + '…', FS) > maxW) title = title.slice(0, -1);
      title = fixed + fmt.textWidth(title + '…', FS) > maxW ? '' : title + '…';
    }
    return '<text class="tl-label" x="' + x + '" y="' + y + '">' +
      '<tspan class="tl-no">' + fmt.esc(no) + '</tspan>' +
      (showOwner ? '<tspan class="tl-owner' + (t.ownerId ? '' : ' none') + (ctx.an.tasks[t.id].unassigned ? ' unassigned' : '') + (overlap ? ' overlap' : '') + '" dx="6">' + fmt.esc(owner) + '</tspan>' : '') +
      (title ? '<tspan class="tl-title" dx="6">' + fmt.esc(title) + '</tspan>' : '') + '</text>';
  }

  /**
   * 作業 1 つ分の 2 段表示（クリックで選べる）。位置と長さは見込み（fStart / fFinish）。
   * o: { x, y, maxW, overlap, owner(false で担当を省く) }
   */
  function barSVG(ctx, t, o) {
    var an = ctx.an, r = an.tasks[t.id], S = scale(ctx), w = Math.max(6, S.xe(r.fFinish) - S.xs(r.fStart)), sel = ctx.sel;
    var isSel = sel && sel.kind === 'task' && sel.id === t.id;
    var maxW = o.maxW == null ? Infinity : o.maxW; // 0 も「入る幅がない」として扱う
    // 週・月では、幅が足りなければ担当を省き、番号も入らなければ名前を出さない（帯の説明 title に全部ある）
    var noW = fmt.textWidth('#' + t.no, FS) + 4, showLabel = !compact(ctx) || noW <= maxW;
    if (compact(ctx) && showLabel && o.owner !== false && noW + fmt.textWidth(ownerText(ctx, t), FS) + 6 > maxW) o = Object.assign({}, o, { owner: false });
    var lw = showLabel ? Math.min(labelWidth(ctx, t, o), maxW) : 0;
    var cls = 'tbar' + (r.critical ? ' crit' : '') + ' ' + t.status + (o.overlap ? ' overlap' : '') + (r.unassigned ? ' unassigned' : '') + (r.overflow ? ' overflow' : '');
    var rem = ctx.remainingOf(t);
    var pg = '';
    // 作業中: 今日までに進めた部分を下に線で示す（今日の線と同じ、暦の今日の頭まで）
    if (t.status === 'doing' && an.now !== null) {
      var todayX = S.X(dates.daysBetween(ctx.doc.project.startDate, ctx.today));
      pg = '<rect class="tbar-pg" x="0" y="' + (BARH - 4) + '" width="' + Math.max(0, Math.min(w, todayX - S.xs(r.fStart))) + '" height="4"></rect>';
    }
    var inBar = t.status === 'done' ? '完了' : t.status === 'doing' ? '残' + rem + '日' : rem + '日';
    // 縮小しても気づけるよう、帯の中にも出す（入りきらなければ印だけ）
    if (r.unassigned) inBar = fmt.textWidth('⚠ 担当未定 ' + inBar, 10.5) + 12 <= w ? '⚠ 担当未定 ' + inBar : '⚠ ' + inBar;
    var tip = ctx.ref(t) + (t.ownerId ? '（' + ctx.ownerName(t.ownerId) + '）' : '') + '\n' + (ctx.unestimated(t.id) ? fmt.NO_ESTIMATE : '見積 ' + t.duration + '日') +
      (t.status === 'done' ? (t.actual !== null ? '・実績 ' + t.actual + '日' : '') + '・完了' : '・残り ' + rem + '日') +
      (ctx.unestimated(t.id) ? '\n' + fmt.NO_ESTIMATE_TIP : '') + // 棒の説明は title なので、説明もここに入れる
      ctx.overflowTip(t.id);
    return '<g class="nodeg tl' + (isSel ? ' selected' : '') + '" data-node="' + fmt.esc(t.id) + '" transform="translate(' + o.x + ' ' + o.y + ')">' +
      '<title>' + fmt.esc(tip) + '</title>' +
      '<rect class="tl-hit" x="-2" y="-2" width="' + (Math.max(w, lw) + 4) + '" height="' + (ROWH - 6) + '"></rect>' +
      '<rect class="' + cls + '" width="' + w + '" height="' + BARH + '" rx="4"></rect>' + overflowPartSVG(ctx, t) + pg +
      (w >= 34 ? '<text class="tbar-in" x="6" y="' + (BARH / 2 + 4) + '">' + inBar + '</text>' : '') +
      (showLabel ? labelSVG(ctx, t, 0, LABEL_Y, maxW, o.overlap, o) : '') + '</g>';
  }

  /**
   * 日付の目盛り、休みの日の帯（祝日は名前つき）、チェーン終了の線、今日の線。g: { X, days, height, chainEndX }
   * 縮尺が日なら 1 日ずつ日付を出す。週は月曜に日付と目盛り、月は月初めに目盛りだけ（月の名前は年つき）。
   * 月の縮尺では休みの帯を描かない（細すぎて縞になる）
   */
  function axisSVG(ctx, g) {
    var X = g.X, out = [], sd = ctx.doc.project.startDate, cal = ctx.an.calendar, unit = timeScaleOf(ctx), px = pxd(ctx);
    var yearNext = false; // 先頭の月名を省いたので、次の月名に年を付ける
    for (var d = 0; d <= g.days; d++) {
      var x = X(d), tick = null;
      if (sd) {
        var iso = dates.addDays(sd, d), date = dates.parse(iso), off = cal.kind(iso), why = cal.reason(iso);
        var first = d === 0 || date.getDate() === 1;
        if (off && unit !== 'month') {
          out.push('<rect class="weekend' + (off !== 'weekend' ? ' holiday' : '') + '" x="' + x + '" y="' + (TOP - 8) + '" width="' + px + '" height="' + (g.height - TOP) + '"><title>' + fmt.esc(fmt.date(iso) + ' ' + why) + '</title></rect>');
        }
        if (first) {
          var month = (date.getMonth() + 1) + '月', withYear = unit !== 'day' && (d === 0 || date.getMonth() === 0 || yearNext);
          if (withYear) month = date.getFullYear() + '年' + month;
          yearNext = false;
          var toNext = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate() - date.getDate() + 1; // 次の月の 1 日までの日数
          if (d === 0 && date.getDate() !== 1 && toNext * px < fmt.textWidth(month, 11) + 8) yearNext = withYear;
          else out.push('<text class="axis-label month" x="' + (x + 2) + '" y="16">' + month + '</text>');
        }
        if (unit === 'day') {
          out.push('<text class="axis-label" x="' + (x + px / 2) + '" y="36" text-anchor="middle">' + date.getDate() + '</text>');
          tick = d % 7 === 0 ? 48 : 45;
        } else if (unit === 'week') {
          if (date.getDay() === 1) {
            out.push('<text class="axis-label" x="' + (x + 2) + '" y="36">' + date.getDate() + '</text>');
            tick = 48;
          }
        } else if (first) tick = 48;
      } else {
        var step = unit === 'day' ? 5 : unit === 'week' ? 10 : 30;
        if (d % step === 0) out.push('<text class="axis-label" x="' + x + '" y="36">' + d + '日</text>');
        tick = unit === 'day' || d % step === 0 ? 48 : null;
      }
      if (tick !== null) out.push('<line class="axis-line" x1="' + x + '" y1="42" x2="' + x + '" y2="' + tick + '"></line>');
    }
    out.push('<line class="axis-line" x1="' + LEFT + '" y1="42" x2="' + X(g.days) + '" y2="42"></line>');
    if (g.chainEndX != null) out.push('<line class="chain-end" x1="' + g.chainEndX + '" y1="44" x2="' + g.chainEndX + '" y2="' + g.height + '"></line>');
    if (sd) {
      var el = dates.daysBetween(sd, ctx.today);
      if (el >= 0 && el <= g.days) {
        out.push('<line class="today-line" x1="' + X(el) + '" y1="22" x2="' + X(el) + '" y2="' + g.height + '"></line>');
        out.push('<text class="today-label" x="' + (X(el) + 4) + '" y="27">今日</text>');
      }
    }
    return out.join('');
  }

  /**
   * 担当者ごと・1 日ごとの負荷（見込みの日程で、その日に抱えている作業の量。1 を超えると重なり）。
   * 添え字は開始日からの暦の日数。休みの日は 0。完了した作業は数えない。
   */
  function dailyLoad(ctx, days) {
    var an = ctx.an, load = {}, S = scale(ctx);
    function row() { var a = []; for (var d = 0; d < days; d++) a.push({ v: 0, ids: [] }); return a; }
    ctx.doc.members.forEach(function (m) { load[m.id] = row(); });
    ctx.doc.tasks.forEach(function (t) {
      var r = an.tasks[t.id];
      // 重なりの警告と合わせて、終わった作業は数えない。担当未定の作業は UNASSIGNED の行にまとめる
      var key = t.ownerId || (r.unassigned ? UNASSIGNED : null);
      if (t.kind !== 'task' || t.status === 'done' || !key || !(r.fFinish > r.fStart)) return;
      if (key === UNASSIGNED && !load[key]) load[key] = row();
      if (!load[key]) return;
      for (var w = Math.max(0, Math.floor(r.fStart)); w < Math.ceil(r.fFinish); w++) {
        var part = Math.min(w + 1, r.fFinish) - Math.max(w, r.fStart), d = Math.floor(S.endDay(w + 1) - 1e-6);
        if (part > 1e-6 && d >= 0 && d < days) { load[key][d].v += part; load[key][d].ids.push(t.id); }
      }
    });
    return load;
  }

  /** 合流バッファの範囲（稼働日）: 合流先の作業の見込みの開始（合流点）の手前、バッファの日数分。{ from, to } */
  function feedingRange(an, f) {
    var at = an.tasks[f.to].fStart;
    return { from: Math.max(0, at - f.buffer), to: at };
  }

  /** 合流バッファの画面上の範囲 { x1, x2 } */
  function feedingSpan(ctx, f) {
    var S = scale(ctx), r = feedingRange(ctx.an, f);
    return { x1: S.xs(r.from), x2: S.xe(r.to) };
  }

  /** プロジェクトバッファの画面上の範囲 { x1, x2 }。計画の位置に固定し、チェーンの終わり（休みの前の日の終わり）からすき間なく続ける */
  function projectBufferSpan(ctx) {
    var S = scale(ctx);
    return { x1: S.xe(ctx.an.chainEnd), x2: S.xe(ctx.an.span) };
  }

  /** 見込みの完了の縦線（バッファに食い込んだ所まで）。計画のチェーンの終わりと同じなら描かない。bottom は線の下端 */
  function projectedLineSVG(ctx, bottom) {
    var an = ctx.an, p = an.progress;
    if (!p || !p.projectedEnd || Math.abs(p.projected - an.chainEnd) <= 1e-6) return '';
    var late = p.projected > an.chainEnd, x = scale(ctx).xe(p.projected);
    return '<line class="proj-line' + (late ? ' late' : '') + '" x1="' + x + '" y1="22" x2="' + x + '" y2="' + bottom + '"></line>' +
      '<text class="proj-label' + (late ? ' late' : '') + '" x="' + (x + 4) + '" y="27">見込み ' + fmt.date(p.projectedEnd) + '</text>';
  }

  var MS_LABEL_Y = 54, MS_LANE = 14, MS_FS = 11;
  /**
   * マイルストーンの名前と固定日の名前（目盛りのすぐ下）の置き場所。横に重なるものは、下の段へずらす。
   * マイルストーンの名前は◆の右、固定日の名前は縦線の左に出すので、どちらも文字の範囲で比べて段を決める。
   * xOf(m) は◆の位置。-> { items: [{ m, x, y, label }], fixed: [{ d, x, y, label }], extra }。
   * extra は 2 段め以降の分だけ増える見出しの高さ（作業はその分下げる）
   */
  function milestoneLabels(ctx, milestones, xOf) {
    var laneEnd = [];
    var items = milestones.map(function (m) {
      var label = '◆ #' + m.no + ' ' + ctx.label(m);
      if (label.length > 18) label = label.slice(0, 17) + '…';
      var x = xOf(m), w = fmt.textWidth(label, MS_FS);
      return { m: m, x: x, label: label, s: x + 4, e: x + 4 + w };
    });
    var fixed = ctx.doc.project.startDate ? ctx.an.deadlines.map(function (d) {
      var t = ctx.task(d.id), label = '固定 ' + (t.kind === 'goal' ? 'ゴール' : '◆ #' + t.no) + ' ' + fmt.date(d.fixedOn, false);
      var x = fixedX(ctx, d.fixedOn), w = fmt.textWidth(label, MS_FS);
      return { d: d, x: x, label: label, s: x - 4 - w, e: x - 4 };
    }) : [];
    items.concat(fixed).sort(function (a, b) { return a.s - b.s || a.e - b.e; }).forEach(function (it) {
      var lane = 0;
      while (laneEnd[lane] !== undefined && laneEnd[lane] > it.s) lane++;
      laneEnd[lane] = it.e + 8;
      it.y = MS_LABEL_Y + lane * MS_LANE;
    });
    items.sort(function (a, b) { return a.x - b.x || a.m.no - b.m.no; });
    return { items: items, fixed: fixed, extra: Math.max(0, laneEnd.length - 1) * MS_LANE };
  }

  /** 固定日の画面上の x（その日の終わり） */
  function fixedX(ctx, iso) {
    return scale(ctx).X(dates.daysBetween(ctx.doc.project.startDate, iso) + 1);
  }

  /** 固定日の終わりの、開始日からの暦の日数（目盛りをそこまで伸ばすため） */
  function fixedDay(ctx, iso) { return dates.daysBetween(ctx.doc.project.startDate, iso) + 1; }

  /**
   * 固定日の縦線と、その左の名前（「固定 ◆ #3 12/1」）。間に合わない固定日は赤。
   * labels は milestoneLabels の fixed（名前の段。マイルストーンの名前と重ならない高さ）。bottom は線の下端
   */
  function fixedLinesSVG(ctx, labels, bottom) {
    return labels.map(function (it) {
      var d = it.d, t = ctx.task(d.id), cls = ctx.deadlineClass(d.id), bad = cls ? ' ' + cls : '';
      var tip = '固定日 ' + fmt.date(d.fixedOn) + '（' + ctx.ref(t) + '）\n' + ctx.deadlineText(d.id);
      return '<g class="fixed-mark' + bad + '"><title>' + fmt.esc(tip) + '</title>' +
        '<line class="fixed-line" x1="' + it.x + '" y1="44" x2="' + it.x + '" y2="' + bottom + '"></line>' +
        '<text class="fixed-label" x="' + (it.x - 4) + '" y="' + it.y + '" text-anchor="end">' + fmt.esc(it.label) + '</text></g>';
    }).join('');
  }

  /** 作業の帯のうち、固定日（はみ出している中で最も早いもの）を越えた部分。帯の左端からの位置で返す。はみ出していなければ空 */
  function overflowPartSVG(ctx, t) {
    var an = ctx.an, r = an.tasks[t.id];
    if (!r.overflow || !ctx.doc.project.startDate) return '';
    var S = scale(ctx), x0 = S.xs(r.fStart), limitX = Infinity;
    r.overflow.forEach(function (p) { limitX = Math.min(limitX, fixedX(ctx, ctx.deadline(p).fixedOn)); });
    var x1 = Math.max(x0, limitX), x2 = Math.max(x0 + 6, S.xe(r.fFinish));
    if (x2 <= x1 + 0.5) return '';
    return '<rect class="overflow-part" x="' + (x1 - x0) + '" y="0" width="' + (x2 - x1) + '" height="' + BARH + '" rx="4"></rect>';
  }

  /** 重なりに関わっている作業の id 集合 */
  function overlapIds(an) {
    var ids = {};
    an.overloads.forEach(function (o) { o.ids.forEach(function (id) { ids[id] = true; }); });
    return ids;
  }

  return {
    SCALES: SCALES, timeScaleOf: timeScaleOf, pxd: pxd, compact: compact, minLabelWidth: minLabelWidth, ROWH: ROWH, BARH: BARH, LABEL_Y: LABEL_Y, TOP: TOP, LEFT: LEFT, FS: FS,
    scale: scale, UNASSIGNED: UNASSIGNED, ownerText: ownerText, labelWidth: labelWidth, labelSVG: labelSVG, barSVG: barSVG,
    axisSVG: axisSVG, dailyLoad: dailyLoad, overlapIds: overlapIds, milestoneLabels: milestoneLabels,
    feedingRange: feedingRange, feedingSpan: feedingSpan, projectBufferSpan: projectBufferSpan, projectedLineSVG: projectedLineSVG,
    fixedX: fixedX, fixedDay: fixedDay, fixedLinesSVG: fixedLinesSVG, overflowPartSVG: overflowPartSVG
  };
});
