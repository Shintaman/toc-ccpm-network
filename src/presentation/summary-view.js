/*
 * 表示層: サマリー（ゴールとマイルストーンを 1 本ずつのラインで示す日程）
 *
 * 行はゴール → 固定日のあるマイルストーン → 固定日のないマイルストーンの順に並べ、その中は遠い順（終わりの遅いものを上）。
 * ゴール: クリティカルチェーンの線とプロジェクトバッファを 1 本につなぎ、端にゴールの◆を置く。
 * マイルストーン: 前提の作業の最も早い開始から◆まで。固定日があれば固定日の手前にマイルストーンバッファを、
 * なければ合流バッファが出ていれば続けて描く。
 * 線は見込み（作業の帯と同じ位置）、バッファは日程と同じ位置に置く。線がバッファに食い込んだ分が消費。
 * ゴールの線は見込みの完了まで: 早まればバッファの手前で止まり、約束の完了を越えれば◆の先まで伸びる。
 * 言葉の説明（title）には、日付に続けて成功の基準を出す。
 * 固定日のあるゴール・マイルストーンは、行に固定日の印を置き、見込みが固定日を越えた分の線を赤くする。
 * 行の下に、固定日をはみ出す作業（固定日ごと）を並べる。
 * その下に担当者別の進捗（完了・作業中・未着手の件数と、受け持ったタスクのうち完了した件数の割合）を出す。
 * 件数の数え方はドメイン（members.statusByOwner）で決める。使い始める前に終わっていた作業は数えない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/members'), require('../domain/schedule'), require('./format'), require('./gantt-parts'));
  else { var T = root.Toc; T.summaryView = factory(T.members, T.schedule, T.format, T.ganttParts); }
})(typeof self !== 'undefined' ? self : this, function (members, schedule, fmt, G) {
  'use strict';

  var TOP = G.TOP, LEFT = G.LEFT;
  var ROW = 62, LINE_Y = 24, LINE_H = 10, EPS = 1e-6;
  var PG_GAP = 34, PG_HEAD = 28, PG_ROW = 26, PG_BAR = 240; // 担当者別の進捗
  var OF_HEAD = 28, OF_GROUP = 24, OF_ROW = 22; // 固定日をはみ出す作業

  /** id の前提をたどった作業（id 自身を含む） */
  function ancestors(ctx, id) {
    var seen = {}, out = [], stack = [id];
    while (stack.length) {
      var x = stack.pop();
      if (seen[x]) continue;
      seen[x] = true;
      out.push(x);
      ctx.preds(x).forEach(function (p) { stack.push(p); });
    }
    return out;
  }

  /** 作業の流れの最も早い見込みの開始（使い始める前に終わっていた作業は除く）。なければ null */
  function earliestStart(ctx, ids) {
    var an = ctx.an, s = null;
    ids.forEach(function (id) {
      var t = ctx.task(id), r = an.tasks[id];
      if (!t || t.kind !== 'task' || r.preStart) return;
      if (s === null || r.fStart < s) s = r.fStart;
    });
    return s;
  }

  /**
   * サマリーの行。
   * { kind: 'goal' | 'milestone', id, crit, start, end, at, buffer }
   * start / end は線の範囲（稼働日）、at は◆の位置。buffer は線に続けて描くバッファ
   * { from, to, days, into, feeding }（プロジェクトバッファは into・feeding が null）。
   * mergeInto: 固定日のあるマイルストーンが合流もするときの合流バッファ（行の説明に合流先を出す。描くかは feed で決める）。
   * feed: 固定日のあるマイルストーンが合流もし、合流が ◆ の後ろでマイルストーンバッファより前に終わるときの合流バッファ
   * （buffer は固定日の手前のマイルストーンバッファ）。マイルストーンの位置を決めているのが合流（固定日より先にチェーンへ
   * 届く必要がある）ので、◆ の後ろに合流バッファが続き、マイルストーンバッファとの間は固定日までの余裕になる。
   * 固定日のほうが先（マイルストーンバッファが合流より前・重なる）か、合流先がもう始まっているときは描かない（合流先は説明に出す）。
   * feed の終わりはマイルストーンバッファの始まりより前なので、行の終わり・目盛りの幅・当たり判定は buffer で足りる
   */
  function rowsOf(ctx) {
    var an = ctx.an, doc = ctx.doc, rows = [], fbOf = {};
    an.feeding.forEach(function (f) { (fbOf[f.from] = fbOf[f.from] || []).push(f); });
    function fbBuffer(f) {
      var r = G.feedingRange(an, f);
      return { kind: 'FB', from: r.from, to: r.to, days: f.buffer, into: f.to, feeding: f };
    }
    // 見込みの完了（開始日がなければ見込みを出さないので、計画のチェーンの終わり）
    var projected = an.progress && an.progress.projectedEnd ? an.progress.projected : an.chainEnd;
    doc.tasks.filter(function (t) { return t.kind === 'goal'; }).forEach(function (g) {
      var r = an.tasks[g.id], s = earliestStart(ctx, ancestors(ctx, g.id));
      if (r.critical) {
        rows.push({ kind: 'goal', id: g.id, crit: true, start: s === null ? an.chainEnd : s, end: projected,
          buffer: an.projectBuffer > 0 ? { kind: 'PB', from: an.chainEnd, to: an.span, days: an.projectBuffer, into: null, feeding: null } : null, at: an.span });
      } else {
        rows.push({ kind: 'goal', id: g.id, crit: false, start: s === null ? r.fFinish : s, end: r.fFinish, buffer: null, at: r.fFinish });
      }
    });
    doc.tasks.filter(function (t) { return t.kind === 'milestone'; }).forEach(function (m) {
      var r = an.tasks[m.id], s = earliestStart(ctx, ancestors(ctx, m.id));
      // 合流先が 2 つ以上あれば、先に合流する方（バッファの日数は同じ）
      var fbs = (fbOf[m.id] || []).slice().sort(function (a, b) { return an.tasks[a.to].fStart - an.tasks[b.to].fStart; });
      // 固定日があれば、固定日の手前のマイルストーンバッファを描く。合流もするなら、合流バッファも ◆ の後ろに描く（feed）
      var dl = ctx.deadline(m.id), mb = dl && dl.bufferKind === 'milestone' ?
        { kind: 'MB', from: dl.mbFrom, to: dl.mbTo, days: dl.milestoneBuffer, into: null, feeding: null } : null;
      var fb = fbs.length ? fbBuffer(fbs[0]) : null;
      var feed = mb && fb && fb.to <= mb.from + EPS && fb.to >= r.fFinish - EPS ? fb : null;
      rows.push({ kind: 'milestone', id: m.id, crit: r.critical, start: s === null ? r.fFinish : s, end: r.fFinish, at: r.fFinish,
        buffer: mb || fb, mergeInto: mb && fb ? fb : null, feed: feed });
    });
    // 並び: ゴール → 固定日のあるマイルストーン → 固定日のないマイルストーン。その中は遠い順（終わり（バッファの終わり・
    // 合流点）の遅いものを上に）、同じなら始まりの早いもの
    function endOf(row) { return row.buffer ? row.buffer.to : row.at; }
    function group(row) { return row.kind === 'goal' ? 0 : ctx.task(row.id).fixedOn ? 1 : 2; }
    return rows.map(function (row, i) { return { row: row, i: i }; }).sort(function (a, b) {
      return group(a.row) - group(b.row) || endOf(b.row) - endOf(a.row) || a.row.start - b.row.start || a.i - b.i;
    }).map(function (x) { return x.row; });
  }

  /** 担当者別の進捗の欄。list は members.statusByOwner の結果。進捗率は完了 ÷ 受け持ったタスク */
  function progressSVG(ctx, list, top) {
    var out = [], nameW = 0;
    list = list.map(function (p) { return Object.assign({ name: p.id ? ctx.ownerName(p.id) : '担当未定' }, p); });
    list.forEach(function (p) { nameW = Math.max(nameW, fmt.textWidth(p.name, 12)); });
    var barX = LEFT + nameW + 16;
    out.push('<text class="res-title" x="' + LEFT + '" y="' + (top + 14) + '">担当者別の進捗<tspan class="res-note" dx="10">完了 / 作業中 / 未着手（件）　進捗率 = 完了 ÷ 受け持ったタスク</tspan></text>');
    list.forEach(function (p, i) {
      var y = top + PG_HEAD + i * PG_ROW, rate = p.total ? p.done / p.total : 0;
      var text = p.total ? p.done + '/' + p.doing + '/' + p.todo + '　' + fmt.pct(rate) : '受け持ちなし';
      var tip = p.name + ': ' + (p.total ? '完了 ' + p.done + '件・作業中 ' + p.doing + '件・未着手 ' + p.todo + '件（進捗率 ' + fmt.pct(rate) + '）' : '受け持ちなし');
      var doneW = rate > 0 ? Math.max(10, PG_BAR * rate) : 0, doingW = p.total ? PG_BAR * p.doing / p.total : 0;
      // 縮小すると線も文字も細いので、行全体で言葉の説明が出るようにする
      out.push('<g class="sm-pg' + (p.id ? '' : ' unassigned') + '"><title>' + fmt.esc(tip) + '</title>' +
        '<rect class="tl-hit" x="' + (LEFT - 4) + '" y="' + (y - 7) + '" width="' + (barX + PG_BAR + 10 + fmt.textWidth(text, 11.5) + 8 - LEFT) + '" height="' + PG_ROW + '"></rect>' +
        '<text class="sm-pg-name" x="' + LEFT + '" y="' + (y + 10) + '">' + fmt.esc(p.name) + '</text>' +
        '<rect class="sm-pg-track" x="' + barX + '" y="' + (y + 1) + '" width="' + PG_BAR + '" height="10" rx="5"></rect>' +
        // 作業中の分を完了の後ろに続け、完了を上に重ねる
        (doingW > 0 ? '<rect class="sm-pg-bar doing" x="' + barX + '" y="' + (y + 1) + '" width="' + Math.min(PG_BAR, doneW + Math.max(10, doingW)) + '" height="10" rx="5"></rect>' : '') +
        (doneW > 0 ? '<rect class="sm-pg-bar" x="' + barX + '" y="' + (y + 1) + '" width="' + doneW + '" height="10" rx="5"></rect>' : '') +
        '<text class="sm-pg-n" x="' + (barX + PG_BAR + 10) + '" y="' + (y + 10) + '">' + text + '</text></g>');
    });
    return { svg: out.join(''), height: PG_HEAD + list.length * PG_ROW, width: barX + PG_BAR + 120 };
  }

  /**
   * 固定日をはみ出す作業の欄。固定日ごとに、到達点の見出しと、はみ出す作業（番号・担当・名前・見込み・はみ出す日数）を並べる。
   * はみ出す固定日がなければ null
   */
  function overflowListSVG(ctx, top) {
    var an = ctx.an, late = an.deadlines.filter(function (d) { return d.state === 'late'; });
    if (!late.length) return null;
    var out = [], y = top + OF_HEAD, width = 0;
    out.push('<text class="res-title" x="' + LEFT + '" y="' + (top + 14) + '">固定日をはみ出す作業<tspan class="res-note" dx="10">見込みの完了が固定日を越える、終わっていない前工程の作業</tspan></text>');
    late.forEach(function (d) {
      var p = ctx.task(d.id), head = (p.kind === 'goal' ? 'ゴール ' : '◆ ') + ctx.ref(p) + '　固定 ' + fmt.date(d.fixedOn) + '・見込み ' + fmt.date(d.reachDate) + '（' + fmt.days(d.over) + 'はみ出し）';
      out.push('<g class="nodeg sm-of-head" data-node="' + fmt.esc(d.id) + '"><title>' + fmt.esc(ctx.ref(p)) + '</title>' +
        '<text class="sm-of-head" x="' + LEFT + '" y="' + (y + 14) + '">' + fmt.esc(head) + '</text></g>');
      width = Math.max(width, LEFT + fmt.textWidth(head, 12.5) + 20);
      y += OF_GROUP;
      if (!d.overflow.length) {
        out.push('<text class="sm-of-none" x="' + (LEFT + 16) + '" y="' + (y + 12) + '">はみ出す作業はありません（作業中の作業の残りか、完了の記録で遅れています）</text>');
        y += OF_ROW;
      }
      d.overflow.forEach(function (id) {
        var t = ctx.task(id), r = an.tasks[id];
        // はみ出す日数は、作業の見込みの完了と固定日の終わりの差（稼働日）
        var text = '#' + t.no + '　' + (t.ownerId ? ctx.ownerName(t.ownerId) : '担当未定') + '　' + ctx.label(t) +
          '　見込み ' + fmt.date(r.fStartDate) + '〜' + fmt.date(r.fFinishDate) + '（' + fmt.days(Math.round((r.fFinish - d.limit) * 10) / 10) + 'はみ出し）' + (r.critical ? '　★チェーン' : '');
        out.push('<g class="nodeg sm-of" data-node="' + fmt.esc(id) + '"><title>' + fmt.esc(ctx.ref(t) + ctx.overflowTip(id)) + '</title>' +
          '<rect class="tl-hit" x="' + (LEFT + 8) + '" y="' + y + '" width="' + (fmt.textWidth(text, 12) + 24) + '" height="' + OF_ROW + '"></rect>' +
          '<text class="sm-of" x="' + (LEFT + 16) + '" y="' + (y + 15) + '">' + fmt.esc(text) + '</text></g>');
        width = Math.max(width, LEFT + 16 + fmt.textWidth(text, 12) + 24);
        y += OF_ROW;
      });
      y += 6;
    });
    return { svg: out.join(''), height: y - top, width: width };
  }

  function diamond(x, y, r, cls) {
    return '<path class="' + cls + '" d="M' + x + ' ' + (y - r) + ' l' + r + ' ' + r + ' ' + (-r) + ' ' + r + ' ' + (-r) + ' ' + (-r) + 'z"></path>';
  }

  /** @returns {{ svg: string, bounds }} */
  function render(ctx) {
    var an = ctx.an, doc = ctx.doc, out = [];
    if (an.cycle) {
      return { svg: '<text class="col-label" x="20" y="40">依存関係が循環しているため日程を出せません。循環を外すと表示されます。</text>', bounds: { x: 0, y: 0, w: 600, h: 80 } };
    }
    var S = G.scale(ctx), X = S.X, xs = S.xs, xe = S.xe, cal = an.calendar;
    var rows = rowsOf(ctx);
    var last = an.span;
    rows.forEach(function (row) { last = Math.max(last, row.end, row.buffer ? row.buffer.to : 0); });
    var days = Math.ceil(S.endDay(last)) + 2;
    an.deadlines.forEach(function (d) { days = Math.max(days, G.fixedDay(ctx, d.fixedOn) + 1); });
    // ゴールがなければ、ゴールの行の場所に知らせを出し、マイルストーンはその下から
    var skip = rows.some(function (r) { return r.kind === 'goal'; }) ? 0 : 1;
    var height = TOP + (rows.length + skip) * ROW + 8;
    var linesBottom = height;
    var width = X(days) + LEFT;

    out.push(G.axisSVG(ctx, { X: X, days: days, height: height, chainEndX: null }));
    if (skip) {
      out.push('<text class="col-label" x="' + LEFT + '" y="' + (TOP + 24) + '">ゴールがありません。到達したい状態をゴールとして追加すると、ここに日程が出ます。</text>');
    }

    var sel = ctx.sel;
    function startDate(w) { return cal.startOf(w); }
    function endDate(w) { return cal.endOf(w); }
    rows.forEach(function (row, i) {
      var t = ctx.task(row.id), y = TOP + (i + skip) * ROW, ly = y + LINE_Y, mid = ly + LINE_H / 2;
      var isSel = sel && sel.kind === 'task' && sel.id === row.id;
      var x1 = xs(row.start), x2 = Math.max(x1 + 2, xe(row.end));
      var lineCls = 'sm-line ' + row.kind + (row.crit ? ' crit' : '');
      var g = [], tip;

      // 名前（線の上）
      var head = row.kind === 'goal' ? 'ゴール' : '◆ #' + t.no;
      var name = ctx.label(t);
      if (name.length > 40) name = name.slice(0, 39) + '…';
      // マイルストーンの後ろに合流バッファが続くときは、右端に合流の日を出すので、到達の見込みは名前に添える
      var merge = row.feed || (row.buffer && row.buffer.into ? row.buffer : null);
      var msDate = row.kind === 'milestone' && merge && doc.project.startDate ? fmt.date(endDate(row.end)) : '';
      g.push('<text class="sm-label" x="' + x1 + '" y="' + (y + 16) + '"><tspan class="sm-kind ' + row.kind + '">' + fmt.esc(head) + '</tspan><tspan dx="6">' + fmt.esc(name) + '</tspan>' +
        (msDate ? '<tspan class="sm-date end" dx="8">' + msDate + '</tspan>' : '') + '</text>');
      width = Math.max(width, x1 + fmt.textWidth(head + ' ' + name + ' ' + msDate, 12) + 24);

      // バッファを先に描き、線が食い込んだ分を上に重ねて見せる
      function spanOf(buf) {
        return buf.kind === 'FB' ? G.feedingSpan(ctx, buf.feeding) :
          buf.kind === 'MB' ? { x1: xs(buf.from), x2: xe(buf.to) } : G.projectBufferSpan(ctx);
      }
      // 帯の下の文字（帯の中央に置く）が占める左右の端
      function labelSpan(buf) {
        var sp = spanOf(buf), c = sp.x1 + Math.max(2, sp.x2 - sp.x1) / 2, w = fmt.textWidth(buf.kind + ' ' + buf.days + '日', 11);
        return { x1: c - w / 2, x2: c + w / 2 };
      }
      function drawBuffer(buf, noLabel) {
        var sp = spanOf(buf);
        var bx1 = sp.x1, bx2 = sp.x2, bw = Math.max(2, bx2 - bx1);
        var bufName = { PB: 'プロジェクトバッファ', FB: '合流バッファ', MB: 'マイルストーンバッファ' }[buf.kind];
        g.push('<g><title>' + fmt.esc(bufName + ' ' + buf.days + '日' + (buf.into ? '（' + (doc.project.startDate ? fmt.date(startDate(buf.to)) + ' に ' : '') + ctx.refOf(buf.into) + ' へ合流）' : '')) + '</title>' +
          '<rect class="buf-rect" x="' + bx1 + '" y="' + (ly - 3) + '" width="' + bw + '" height="' + (LINE_H + 6) + '" rx="3"></rect></g>');
        if (buf.into) g.push('<line class="sm-merge" x1="' + bx2 + '" y1="' + (ly - 7) + '" x2="' + bx2 + '" y2="' + (ly + LINE_H + 7) + '"></line>');
        var bl = buf.kind + ' ' + buf.days + '日';
        // 週・月では帯が短く、文字が開始日の文字に重なるので、帯に入らなければ出さない（帯の説明 title に同じことがある）
        if (!noLabel && (!G.compact(ctx) || fmt.textWidth(bl, 11) <= bw)) {
          g.push('<text class="sm-date buf" x="' + (bx1 + bw / 2) + '" y="' + (ly + LINE_H + 16) + '" text-anchor="middle">' + bl + '</text>');
        }
        return sp;
      }
      // 合流してから固定日のマイルストーンバッファまでは、固定日までの余裕（破線。合流の日の文字が入れば、その後ろから引く）
      var slackSeg = null, SLACK_MIN = 8; // 余裕の破線の最短（これより短いと破線の点 1 つにしか見えないので描かない）
      if (row.feed) {
        // 2 つの帯の文字が重なるなら、合流バッファの文字は出さない（帯の説明 title にある）
        var fsp = drawBuffer(row.feed, labelSpan(row.feed).x2 + 6 > labelSpan(row.buffer).x1), msp = drawBuffer(row.buffer);
        if (msp.x1 > fsp.x2) slackSeg = { x1: fsp.x2, x2: msp.x1, days: Math.round((row.buffer.from - row.feed.to) * 10) / 10 };
      } else if (row.buffer) {
        drawBuffer(row.buffer);
      }
      g.push('<rect class="' + lineCls + '" x="' + x1 + '" y="' + ly + '" width="' + (x2 - x1) + '" height="' + LINE_H + '" rx="' + LINE_H / 2 + '"></rect>');

      // 固定日: 行に縦の印を置き、見込みが越えた分の線を赤くする
      var dl = ctx.deadline(row.id);
      if (dl) {
        var fx = G.fixedX(ctx, dl.fixedOn), dc = ctx.deadlineClass(row.id), st = dc ? ' ' + dc : '';
        if (dl.state === 'late' && x2 > fx + 0.5) {
          var ox1 = Math.max(x1, fx);
          g.push('<rect class="sm-over" x="' + ox1 + '" y="' + (ly - 4) + '" width="' + (x2 - ox1) + '" height="' + (LINE_H + 8) + '" rx="4"></rect>');
        }
        // 名前は線の先の日付の後ろに出す（線の上は行の名前と重なるため）
        g.push('<g class="fixed-mark' + st + '"><line class="fixed-line" x1="' + fx + '" y1="' + (ly - 8) + '" x2="' + fx + '" y2="' + (ly + LINE_H + 8) + '"></line></g>');
        width = Math.max(width, fx + 20);
      }

      // 端の印と日付
      var atX = row.kind === 'goal' && row.crit ? xe(row.at) : x2;
      // 見込みが約束の完了（◆）を越えた: ◆の日付は線の下（◆の右。ゴール名や PB の文字と重ならない所）に移し、
      // 線の先に見込みの日付を出す。計画中は毎回組み直すので越えない（確定した計画でだけ起きる）
      var over = row.kind === 'goal' && row.crit && row.end > row.at + EPS;
      if (row.kind === 'goal') g.push(diamond(atX, mid, 11, 'sm-goal'));
      else g.push(diamond(atX, mid, 8, 'ms-mark' + (an.tasks[row.id].reached ? ' reached' : '')));
      if (doc.project.startDate) {
        g.push('<text class="sm-date" x="' + x1 + '" y="' + (ly + LINE_H + 16) + '">' + fmt.date(startDate(row.start)) + '</text>');
        // 右端: バッファがなければ線の終わり（ゴールは PB の終わり）、合流するなら合流する日
        var endText = merge ? '合流 ' + fmt.date(startDate(merge.to)) : fmt.date(endDate(row.kind === 'goal' ? row.at : row.end));
        var endX = merge ? xe(merge.to) + 6 : atX + 14;
        // 合流バッファとマイルストーンバッファを両方描くとき: 合流の日は余裕の破線の中に入るときだけ出す（マイルストーンバッファの
        // 後ろに出すと、そのあとに合流するように読める。合流先と日は帯と行の説明 title にある）
        var noEnd = false;
        // 合流の日を出すのは、その後ろに余裕の破線も引けるときだけ（文字だけになると、1 日ずれて破線が出る行と描き方が変わる）
        if (row.feed && endX + fmt.textWidth(endText, 11) + 4 + SLACK_MIN > xs(row.buffer.from)) { noEnd = true; endX = xe(row.buffer.to) + 6; }
        else if (slackSeg) slackSeg.x1 = endX + fmt.textWidth(endText, 11) + 4;
        if (over) {
          // ◆は今の計画の完了予定。確定時の約束から動いているとき（約束を日付で持たないときも）は「計画」と書き分ける
          var e = schedule.ends(an), word = e.promise && (e.moved || !e.promise.end) ? '計画 ' : '約束 ';
          g.push('<text class="sm-date end" x="' + (atX + 6) + '" y="' + (ly + LINE_H + 16) + '">' + word + endText + '</text>');
          endText = '見込み ' + fmt.date(endDate(row.end));
          endX = x2 + 8;
        }
        if (noEnd) endText = '';
        else g.push('<text class="sm-date end' + (over ? ' late' : '') + '" x="' + endX + '" y="' + (mid + 4) + '">' + endText + '</text>');
        width = Math.max(width, endX + fmt.textWidth(endText, 11) + 20);
        if (dl) {
          var fText = '固定 ' + fmt.date(dl.fixedOn, false), fX = Math.max(endX + (endText ? fmt.textWidth(endText, 11) + 10 : 0), G.fixedX(ctx, dl.fixedOn) + 6);
          g.push('<g class="fixed-mark' + st + '"><text class="fixed-label" x="' + fX + '" y="' + (mid + 4) + '">' + fText + '</text></g>');
          width = Math.max(width, fX + fmt.textWidth(fText, 11) + 20);
        }
      }

      if (slackSeg && slackSeg.x2 >= slackSeg.x1 + SLACK_MIN) {
        g.push('<g><title>' + fmt.esc('固定日までの余裕 ' + slackSeg.days + '日（' + ctx.refOf(row.feed.into) + ' への合流のあと、マイルストーンバッファまで）') + '</title>' +
          '<line class="sm-slack" x1="' + slackSeg.x1 + '" y1="' + mid + '" x2="' + slackSeg.x2 + '" y2="' + mid + '"></line></g>');
      }

      if (row.kind === 'goal' && row.crit) {
        var ends = schedule.ends(an), pr = ends.promise;
        tip = 'ゴール ' + ctx.ref(t) + (row.buffer ? '\n' + (pr ? '今の計画: ' : '') + 'チェーン ' + an.chainLength + '日 + プロジェクトバッファ ' + an.projectBuffer + '日' : '') +
          (pr ? '\n約束の完了日 ' + (pr.end ? fmt.date(pr.end) : '—') : '') +
          (ends.plan.end && (!pr || ends.moved || !pr.end) ? '\n' + (pr ? '計画の完了予定 ' : '完了予定 ') + fmt.date(ends.plan.end) : '') +
          (an.progress && an.progress.projectedEnd ? '\n見込み ' + fmt.date(an.progress.projectedEnd) : '');
      } else if (row.kind === 'goal') {
        // チェーンにつながっていないゴール: プロジェクト全体ではなく、このゴールの日付
        tip = 'ゴール ' + ctx.ref(t) + (an.tasks[row.id].fFinishDate ? '\n見込み ' + fmt.date(an.tasks[row.id].fFinishDate) : '');
      } else {
        tip = 'マイルストーン ' + ctx.ref(t) + (an.tasks[row.id].fFinishDate ? '\n見込み ' + fmt.date(an.tasks[row.id].fFinishDate) : '') +
          (an.tasks[row.id].reached ? '（到達）' : '') + (row.crit ? '\nクリティカルチェーン上' : '') +
          (merge || row.mergeInto ? '\n合流バッファ ' + (merge || row.mergeInto).days + '日 → ' + ctx.refOf((merge || row.mergeInto).into) : '');
      }
      if (dl) {
        tip += '\n固定日 ' + fmt.date(dl.fixedOn) + ': ' + ctx.deadlineText(row.id) +
          (dl.overflow.length ? '\nはみ出す作業: ' + dl.overflow.map(function (id) { return ctx.refOf(id); }).join('、') : '');
      }
      if (t.successCriteria.length) {
        tip += '\n成功の基準（' + t.successCriteria.filter(function (c) { return c.met; }).length + ' / ' + t.successCriteria.length + ' 満たした）:\n' +
          t.successCriteria.map(function (c) { return (c.met ? '☑ ' : '☐ ') + c.text; }).join('\n');
      }
      out.push('<g class="nodeg sm' + (isSel ? ' selected' : '') + '" data-node="' + fmt.esc(row.id) + '"><title>' + fmt.esc(tip) + '</title>' +
        '<rect class="tl-hit" x="' + (x1 - 4) + '" y="' + (y + 2) + '" width="' + (Math.max(x2, row.buffer ? xe(row.buffer.to) : 0, atX + 12) - x1 + 8) + '" height="' + (ROW - 6) + '"></rect>' +
        g.join('') + '</g>');
    });

    out.push(G.projectedLineSVG(ctx, linesBottom - 8));

    var below = linesBottom;
    var of = overflowListSVG(ctx, below + PG_GAP);
    if (of) {
      out.push('<line class="res-sep" x1="' + LEFT + '" y1="' + (below + PG_GAP / 2) + '" x2="' + X(days) + '" y2="' + (below + PG_GAP / 2) + '"></line>');
      out.push(of.svg);
      below += PG_GAP + of.height;
      height = below + 8;
      width = Math.max(width, of.width);
    }

    var counts = members.statusByOwner(doc);
    if (counts.length) {
      out.push('<line class="res-sep" x1="' + LEFT + '" y1="' + (below + PG_GAP / 2) + '" x2="' + X(days) + '" y2="' + (below + PG_GAP / 2) + '"></line>');
      var pg = progressSVG(ctx, counts, below + PG_GAP);
      out.push(pg.svg);
      height = below + PG_GAP + pg.height + 8;
      width = Math.max(width, pg.width);
    }
    return { svg: out.join(''), bounds: { x: 0, y: 0, w: width, h: height } };
  }

  return { render: render, rowsOf: rowsOf, overflowListSVG: overflowListSVG };
});
