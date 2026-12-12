/*
 * 表示層: 描画に必要なものを 1 つにまとめる（文書・解析結果・選択と、よく使う引き方）
 * ビューはこれだけを受け取り、アプリケーション層を直接は呼ばない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../domain/project'), require('../domain/network'), require('../domain/members'), require('../domain/schedule'), require('./format'));
  } else {
    var T = root.Toc;
    T.viewContext = factory(T.project, T.network, T.members, T.schedule, T.format);
  }
})(typeof self !== 'undefined' ? self : this, function (project, network, members, schedule, fmt) {
  'use strict';

  /** 担当者での絞り込みで「担当未定」を表す値 */
  var OWNER_NONE = '__none__';

  /**
   * @param ownerFilter 担当者での絞り込み（null: すべて / 担当者の id / OWNER_NONE: 担当未定）
   * @param [opts] { hideDone: ネットワーク図で、済んだもの（完了した作業・到達したマイルストーン）を隠す,
   *                  unestimated: 見積がなく、仮の日数で計算している作業の id（イシューから組み立てた計画。ほかは空） }
   */
  function createViewContext(doc, an, sel, today, ownerFilter, opts) {
    var byId = {};
    doc.tasks.forEach(function (t) { byId[t.id] = t; });
    var redundant = network.redundantLinks(doc), redundantByKey = {};
    redundant.forEach(function (r) { redundantByKey[r.from + '>' + r.to] = r; });
    var unestimated = {};
    ((opts && opts.unestimated) || []).forEach(function (id) { unestimated[id] = true; });
    var deadlineById = {};
    (an.deadlines || []).forEach(function (d) { deadlineById[d.id] = d; });
    var readyRank = {};
    schedule.readyOrder(doc, an).forEach(function (id, i) { readyRank[id] = i + 1; });
    var ctx = {
      doc: doc, an: an, sel: sel, today: today, ownerFilter: ownerFilter || null, hideDone: !!(opts && opts.hideDone),
      timeScale: opts && opts.timeScale, // 日程系の横の縮尺。知らない値・なしは日（gantt-parts の timeScaleOf が決める）
      /** 担当者での絞り込みに当てはまる作業か（絞り込んでいなければ常に true） */
      matchesOwner: function (id) {
        if (!ownerFilter) return true;
        var t = byId[id];
        if (!t || t.kind !== 'task') return false;
        return ownerFilter === OWNER_NONE ? !t.ownerId : t.ownerId === ownerFilter;
      },
      task: function (id) { return byId[id] || null; },
      label: project.taskLabel,
      titleOf: function (id) { return byId[id] ? project.taskLabel(byId[id]) : ''; },
      /** 番号つきの呼び名（#3 操作マニュアルを作る） */
      refOf: function (id) { return byId[id] ? project.taskRef(byId[id]) : ''; },
      ref: project.taskRef,
      /** 見積がなく、仮の日数（duration）で計算している作業か（作業だけ）。ビューは見積を本物の値のように出さない */
      unestimated: function (id) { return !!unestimated[id] && !!byId[id] && byId[id].kind === 'task'; },
      /** 残り（remainingOf）が仮の見積から来ているか（見積がなく、終わっておらず、残りも書いていない） */
      remainingGuessed: function (t) { return ctx.unestimated(t.id) && t.status !== 'done' && t.remaining == null; },
      /** 残り日数（未入力なら見積、完了なら 0） */
      remainingOf: project.remainingOf,
      preds: function (id) { return network.predecessors(doc, id); },
      succs: function (id) { return network.successors(doc, id); },
      ownerName: function (id) { return members.nameOf(doc, id); },
      feedingOn: function (from, to) {
        for (var i = 0; i < an.feeding.length; i++) if (an.feeding[i].from === from && an.feeding[i].to === to) return an.feeding[i];
        return null;
      },
      /** 遠回りでも届くので不要なつながり [{ from, to, via }] */
      redundant: redundant,
      redundantOn: function (from, to) { return redundantByKey[from + '>' + to] || null; },
      /** 道筋を番号でつないだ表記（#7 → #4 → #3） */
      pathRef: function (ids) { return ids.map(function (id) { return byId[id] ? '#' + byId[id].no : '?'; }).join(' → '); },
      /** 着手可能なら手をつける順（1 から）、そうでなければ 0 */
      readyRank: function (id) { return readyRank[id] || 0; },
      isSelectedTask: function (id) { return !!sel && sel.kind === 'task' && sel.id === id; },
      /** 到達点の固定日と見込みの比べ（schedule の deadlines の 1 件）。固定日がない・比べられなければ null */
      deadline: function (id) { return deadlineById[id] || null; },
      /**
       * 固定日の状態の色のクラス（'late' 赤 / 'buffer' 黄 / 'ok' 間に合う・到達済み / ''）。日程・サマリー・カード・右パネルで共通。
       * 'ok' の色は右パネルだけが付ける（図とカードは間に合うときに色を付けない）
       */
      deadlineClass: function (id) {
        var d = deadlineById[id];
        return !d ? '' : d.state === 'late' || d.state === 'buffer' ? d.state : 'ok';
      },
      /** 固定日の比べを 1 行の言葉に（日程・サマリー・右パネル・カードで共通）。固定日がなければ空 */
      deadlineText: function (id) {
        var d = deadlineById[id];
        if (!d) return '';
        var at = '見込み ' + fmt.date(d.reachDate);
        if (d.state === 'reached') return '到達済み';
        if (d.state === 'late') return at + '・' + fmt.days(d.over) + 'はみ出す（はみ出す作業 ' + d.overflow.length + ' 件）';
        if (d.state === 'buffer' && d.bufferKind === 'milestone') return at + '・マイルストーンバッファ ' + fmt.days(d.milestoneBuffer) + 'のうち ' + fmt.days(d.bufferUsed) + 'に食い込む';
        if (d.state === 'buffer') return at + '・間に合うが、プロジェクトバッファが ' + fmt.days(d.bufferOver) + 'はみ出す';
        return at + '・間に合う' + (d.bufferKind === 'milestone' ? '・マイルストーンバッファ ' + fmt.days(d.milestoneBuffer) : '');
      },
      /** 固定日をはみ出す作業の説明（言葉の説明に足す。改行で始まる）。はみ出していなければ空 */
      overflowTip: function (id) {
        var r = an.tasks[id];
        if (!r || !r.overflow) return '';
        return r.overflow.map(function (p) {
          return '\n⚠ ' + ctx.refOf(p) + ' の固定日 ' + fmt.date(deadlineById[p].fixedOn) + ' をはみ出す（見込みの完了 ' + fmt.date(r.fFinishDate) + '）';
        }).join('');
      }
    };
    return ctx;
  }

  return { createViewContext: createViewContext, OWNER_NONE: OWNER_NONE };
});
