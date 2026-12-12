/*
 * 表示層: カンバン（待ち / 着手可能 / 作業中 / 完了）
 *
 * 未着手の作業は、前提（つながり）がすべて終わっていれば「着手可能」、まだなら「待ち」に分ける。
 * 列の中は CCPM の優先順（クリティカルチェーン上 → 余裕の少ない順 → 計画の開始が早い順 → 番号の小さい順）に並べる。
 * どちらの判定もドメイン（schedule の waitingOn / byPriority）にあり、ここは使うだけ。
 * マイルストーンとゴールはカードにせず、上の帯に到達の状況だけ出す。使い始める前に終わっていた作業は出さない。
 * カードは列の間でドラッグでき、落とした列に合わせて状態を変える（受け持ちはコントローラー）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'), require('../domain/schedule'));
  else { var T = root.Toc; T.kanbanView = factory(T.format, T.schedule); }
})(typeof self !== 'undefined' ? self : this, function (fmt, schedule) {
  'use strict';

  var COLUMNS = [
    { key: 'waiting', name: '待ち', status: 'todo', note: '前工程がまだ終わっていない' },
    { key: 'ready', name: '着手可能', status: 'todo', note: '前工程がそろった。上から順に手をつける' },
    { key: 'doing', name: '作業中', status: 'doing', note: '' },
    { key: 'done', name: '完了', status: 'done', note: '' }
  ];
  var DONE_SHOWN = 8; // 完了の列で最初に見せる数

  // 着手できるか（waitingOn）と手をつける順（byPriority）はドメインの解析が決める。ここは列に分けて並べるだけ
  function columnOf(ctx, t) {
    if (t.status === 'done') return 'done';
    if (t.status === 'doing') return 'doing';
    return ctx.an.tasks[t.id].waitingOn.length ? 'waiting' : 'ready';
  }
  /** 完了は新しく終わった順 */
  function byFinished(a, b) { return String(b.finishedOn || '').localeCompare(String(a.finishedOn || '')) || b.no - a.no; }

  /**
   * 列ごとのカード。{ waiting: [task], ready: [...], doing: [...], done: [...] }
   * 循環しているときは計算結果がないので null。
   */
  function board(ctx) {
    var an = ctx.an;
    if (an.cycle) return null;
    var cols = { waiting: [], ready: [], doing: [], done: [] };
    ctx.doc.tasks.forEach(function (t) {
      if (t.kind !== 'task' || an.tasks[t.id].preStart) return;
      cols[columnOf(ctx, t)].push(t);
    });
    var prio = schedule.byPriority(an);
    cols.waiting.sort(prio);
    cols.ready.sort(prio);
    cols.doing.sort(prio);
    cols.done.sort(byFinished);
    return cols;
  }

  /** 担当者ごとの作業中の数（2 件以上はマルチタスク） */
  function doingCount(ctx) {
    var n = {};
    ctx.doc.tasks.forEach(function (t) {
      if (t.kind === 'task' && t.status === 'doing' && t.ownerId) n[t.ownerId] = (n[t.ownerId] || 0) + 1;
    });
    return n;
  }

  function cardHTML(ctx, t, col, multi, fixed) {
    var an = ctx.an, r = an.tasks[t.id], rem = ctx.remainingOf(t);
    var cls = ['kb-card', t.status];
    if (r.critical && t.status !== 'done') cls.push('crit');
    if (ctx.isSelectedTask(t.id)) cls.push('selected');
    var late = t.status === 'todo' && r.startDate && r.startDate < ctx.today;
    var meta = [];
    meta.push('<span class="kb-owner' + (t.ownerId ? '' : ' none') + (r.unassigned ? ' unassigned' : '') + (multi ? ' multi' : '') + '"' + (multi ? ' title="この人は作業中の作業を複数抱えています"' : '') + '>' + fmt.esc(ctx.ownerName(t.ownerId)) + '</span>');
    // 見積のない作業（イシューから組み立てた計画）は、仮の 1 日を見積のように見せない
    var noEst = ctx.unestimated(t.id);
    if (t.status === 'done') {
      meta.push('<span class="num">' + (t.actual != null ? '実績 ' + t.actual + '日' : noEst ? fmt.noEstimate() : '見積 ' + t.duration + '日') + '</span>');
      if (t.finishedOn) meta.push('<span class="num">' + fmt.date(t.finishedOn) + ' 完了</span>');
    } else {
      var left = ctx.remainingGuessed(t) ? fmt.guessed(rem + '日') : rem + '日';
      meta.push('<span class="num">' + (noEst ? fmt.noEstimate() : '見積 ' + t.duration + '日') + (t.status === 'doing' ? '・残り ' + left : '') + '</span>');
      if (r.startDate) meta.push('<span class="num' + (late ? ' late' : '') + '"' + (late ? ' title="計画の開始日を過ぎています"' : '') + '>' + fmt.date(r.startDate) + ' 開始予定</span>');
    }
    var wait = col === 'waiting' ? r.waitingOn : [];
    var pg = '';
    // 進み具合は見積に対する残りの比。見積がなければ割る相手がないので出さない
    if (t.status === 'doing' && t.duration > 0 && !noEst) pg = '<i class="kb-pg" style="width:' + Math.max(0, Math.min(100, (1 - rem / t.duration) * 100)) + '%"></i>';
    return '<div class="' + cls.join(' ') + '" data-node="' + fmt.esc(t.id) + '"' + (fixed ? '' : ' draggable="true"') + ' tabindex="0">' +
      '<div class="kb-head"><span class="kb-no num">#' + t.no + '</span>' + (r.critical && t.status !== 'done' ? '<span class="kb-cc" title="クリティカルチェーン">チェーン</span>' : '') +
      (!r.critical && t.status !== 'done' && r.slack != null ? '<span class="kb-slack num" title="余裕">余裕 ' + r.slack + '日</span>' : '') + '</div>' +
      '<div class="kb-title' + (t.title ? '' : ' empty') + '">' + fmt.esc(ctx.label(t)) + '</div>' +
      '<div class="kb-meta">' + meta.join('') + '</div>' +
      (wait.length ? '<div class="kb-wait">待っている前工程: ' + wait.map(function (id) {
        return '<button type="button" class="go" data-go="' + fmt.esc(id) + '" title="' + fmt.esc(ctx.refOf(id)) + '">#' + ctx.task(id).no + '</button>';
      }).join(' ') + '</div>' : '') + pg + '</div>';
  }

  /** 列の中身。done は数が多いので畳む */
  function cellHTML(ctx, list, col, multiOf, ui) {
    var shown = col === 'done' && !ui.kanbanAllDone ? list.slice(0, DONE_SHOWN) : list;
    var h = shown.map(function (t) { return cardHTML(ctx, t, col, multiOf(t), ui.fixed); }).join('');
    if (shown.length < list.length) h += '<button type="button" class="btn small kb-more" data-act="kanbanAllDone">ほか ' + (list.length - shown.length) + ' 件を表示</button>';
    if (!list.length) h += '<p class="kb-empty">なし</p>';
    return h;
  }

  /**
   * @param ui { kanbanLanes: 担当者ごとに分けるか, kanbanAllDone: 完了をすべて出すか, fixed: カードを動かせない（見るだけのページ） }
   * @returns {string} HTML
   */
  function render(ctx, ui) {
    ui = ui || {};
    var cols = board(ctx);
    if (!cols) return '<p class="kb-empty">依存関係が循環しているためカンバンを出せません。循環を外すと表示されます。</p>';
    var doc = ctx.doc, an = ctx.an, n = doingCount(ctx);
    var multiOf = function (t) { return t.status === 'doing' && t.ownerId && n[t.ownerId] > 1; };

    var h = '<div class="kb">';
    h += '<div class="kb-bar"><label class="check"><input type="checkbox" id="kbLanes"' + (ui.kanbanLanes ? ' checked' : '') + '> 担当者ごとに分ける</label>';
    var ms = doc.tasks.filter(function (t) { return t.kind === 'milestone'; });
    if (ms.length) {
      h += '<div class="kb-ms">' + ms.map(function (m) {
        var reached = an.tasks[m.id].reached;
        return '<button type="button" class="chip milestone' + (reached ? ' reached' : '') + '" data-go="' + fmt.esc(m.id) + '" title="' + fmt.esc(ctx.ref(m)) + '">◆ #' + m.no + (reached ? ' 到達' : '') + '</button>';
      }).join('') + '</div>';
    }
    h += '</div>';

    // 担当者の行: 登録順、最後に担当未定。分けないときは 1 行
    var lanes = ui.kanbanLanes ? doc.members.map(function (m) { return { id: m.id, name: m.name }; }).concat([{ id: null, name: '担当未定' }]) : [{ id: undefined }];
    h += '<div class="kb-grid' + (ui.kanbanLanes ? ' lanes' : '') + '">';
    COLUMNS.forEach(function (c) {
      var count = cols[c.key].length;
      h += '<div class="kb-colhead" data-col="' + c.key + '"><b>' + c.name + '</b><span class="num">' + count + '</span>' + (c.note ? '<small>' + c.note + '</small>' : '') + '</div>';
    });
    lanes.forEach(function (lane) {
      var pick = function (list) { return lane.id === undefined ? list : list.filter(function (t) { return (t.ownerId || null) === lane.id; }); };
      if (lane.id !== undefined) {
        var total = COLUMNS.reduce(function (s, c) { return s + pick(cols[c.key]).length; }, 0);
        if (lane.id === null && !total) return;
        var wip = lane.id ? n[lane.id] || 0 : 0;
        h += '<div class="kb-lane' + (wip > 1 ? ' over' : '') + '"><b>' + fmt.esc(lane.name) + '</b>' +
          (wip > 1 ? '<span class="kb-wip">作業中 ' + wip + ' 件（マルチタスク）</span>' : '') + '</div>';
      }
      COLUMNS.forEach(function (c) {
        h += '<div class="kb-col" data-col="' + c.key + '" data-status="' + c.status + '"' + (lane.id !== undefined ? ' data-owner="' + fmt.esc(lane.id || '') + '"' : '') + '>' +
          cellHTML(ctx, pick(cols[c.key]), c.key, multiOf, ui) + '</div>';
      });
    });
    h += '</div></div>';
    return h;
  }

  return { render: render, board: board, COLUMNS: COLUMNS };
});
