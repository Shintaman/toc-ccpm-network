/*
 * 表示層: 右側のパネル（選んだタスク・つながりの詳細、プロジェクトの設定、担当者の件数。担当者の管理は members-window.js の窓）
 * HTML を組み立てて返すだけ。入力の扱いはコントローラーが受け持つ。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/network'), require('../domain/members'), require('./format'));
  else { var T = root.Toc; T.inspector = factory(T.network, T.members, T.format); }
})(typeof self !== 'undefined' ? self : this, function (network, members, fmt) {
  'use strict';


  var NEW_OWNER = '__new__';

  /** 担当のプルダウン: 未定 / 登録済みの担当者 / 新しく追加 */
  function ownerField(doc, t, ui) {
    var opts = '<option value="">未定</option>' + doc.members.map(function (m) {
      return '<option value="' + fmt.esc(m.id) + '"' + (m.id === t.ownerId && !ui.addingOwner ? ' selected' : '') + '>' + fmt.esc(m.name) + '</option>';
    }).join('') + '<option value="' + NEW_OWNER + '"' + (ui.addingOwner ? ' selected' : '') + '>＋ 新しい担当者を追加…</option>';
    return '<label class="field"><span>担当</span><select id="f-owner">' + opts + '</select></label>';
  }

  /**
   * ゴール・マイルストーンの ODSC（目的・成果物・成功の基準）。成果物と成功の基準は 1 件ずつのリスト。
   * 成果物は前工程にまだない名前なら「＋前工程」（その名前のマイルストーンを前工程に足す）を出す。成功の基準は満たしたらチェックする
   */
  function odscFields(ctx, t, isGoal) {
    var predTitles = ctx.preds(t.id).map(function (id) { return ctx.task(id).title.trim(); });
    function item(list, i, text, extra) {
      var at = ' data-odsc-list="' + list + '" data-i="' + i + '"';
      return '<li>' + (extra.before || '') +
        // 長い文も折り返して全部見えるよう、1 行から伸びる入力欄にする（改行は入れない: Enter で確定）
        '<textarea class="odsc-item" rows="1"' + at + ' aria-label="' + (list === 'deliverables' ? '成果物' : '成功の基準') + ' ' + (i + 1) + '">' + fmt.esc(text) + '</textarea>' +
        (extra.after || '') +
        '<button type="button" class="x" data-odsc-act="up"' + at + ' aria-label="上へ" title="上へ"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="x del" data-odsc-act="del"' + at + ' aria-label="削除" title="削除">×</button></li>';
    }
    function addRow(list, ph) {
      return '<div class="inline-add"><input class="odsc-new" data-odsc-list="' + list + '" placeholder="' + ph + '" aria-label="' + ph + '" autocomplete="off">' +
        '<button type="button" class="btn small" data-odsc-act="add" data-odsc-list="' + list + '">追加</button></div>';
    }
    var h = '<section class="pn-sec"><h3>ODSC（目的・成果物・成功の基準）</h3>';
    h += '<label class="field"><span>目的（なぜ目指すのか）</span><textarea id="f-objective" rows="2" placeholder="' +
      (isGoal ? '例: 受注の手入力をなくし、出荷までの日数を縮める' : '例: 全拠点に展開する前に、通しの流れで問題を出し切る') + '">' + fmt.esc(t.objective) + '</textarea></label>';

    h += '<div class="field"><span>成果物</span><ul class="odsc-list">' + t.deliverables.map(function (d, i) {
      var inPreds = predTitles.indexOf(d) >= 0;
      return item('deliverables', i, d, {
        after: inPreds ? '<span class="odsc-tag" title="同じ名前の前工程があります">前工程あり</span>'
          : '<button type="button" class="btn small" data-odsc-act="pred" data-odsc-list="deliverables" data-i="' + i + '" title="この名前のマイルストーンを前工程に足す">＋前工程</button>'
      });
    }).join('') + '</ul>' + addRow('deliverables', '成果物を足す（Enter）') + '</div>';

    var met = t.successCriteria.filter(function (c) { return c.met; }).length;
    h += '<div class="field"><span>成功の基準' + (t.successCriteria.length ? '<small class="odsc-count">' + met + ' / ' + t.successCriteria.length + ' 満たした</small>' : '') + '</span>' +
      '<ul class="odsc-list">' + t.successCriteria.map(function (c, i) {
        return item('successCriteria', i, c.text, {
          before: '<input type="checkbox" class="odsc-met" data-i="' + i + '"' + (c.met ? ' checked' : '') + ' aria-label="満たした" title="満たした">'
        });
      }).join('') + '</ul>' + addRow('successCriteria', '成功の基準を足す（Enter）') + '</div>';
    h += '<p class="help">成果物は、遡るときの前工程の候補です（＋前工程 でその名前のマイルストーンを前工程に足します）。成功の基準は「' + (isGoal ? '達成した' : '到達した') + '」と言える条件で、満たしたらチェックします。何行かまとめて貼り付けると、1 行ずつ足します。</p>';
    return h + '</section>';
  }

  /**
   * ゴール・マイルストーンの固定日（この日までに到達すると決めた日）。見込みと比べて
   * はみ出しと、はみ出す作業（押すとその作業を選ぶ）を出す
   */
  function fixedField(ctx, t, isGoal) {
    var d = ctx.deadline(t.id), sd = ctx.doc.project.startDate;
    var h = '<section class="pn-sec"><h3>固定日</h3>';
    h += '<div class="inline-add"><input id="f-fixed" type="date" value="' + fmt.esc(t.fixedOn || '') + '" aria-label="固定日">' +
      (t.fixedOn ? '<button type="button" class="btn small" data-act="clearFixed">外す</button>' : '') + '</div>';
    if (t.fixedOn && !sd) {
      h += '<p class="help">開始日がないので、見込みと比べられません。</p>';
    } else if (d) {
      var text = ctx.deadlineText(t.id);
      h += '<p class="fixed-state ' + ctx.deadlineClass(t.id) + '">' + fmt.esc(text) + '</p>';
      if (d.overflow.length) {
        h += '<div class="field"><span>はみ出す作業（' + d.overflow.length + ' 件）</span><ul class="rel">' + d.overflow.map(function (id) {
          var r = ctx.an.tasks[id];
          return '<li class="crit"><button type="button" class="go" data-go="' + fmt.esc(id) + '">' + fmt.esc(ctx.refOf(id)) + '</button>' +
            '<small class="of-when">〜' + fmt.date(r.fFinishDate, false) + '</small></li>';
        }).join('') + '</ul></div>';
      }
    }
    h += '<p class="help">' + (isGoal ? '達成' : '到達') + 'すると決めている日（外への約束など）。' + (isGoal ? 'チェーンのゴールなら、プロジェクトバッファの終わりをこの日に合わせ、計画をこの日から逆算して組みます。' : '固定日の手前にマイルストーンバッファ（ここまでの流れ × バッファ率）を置き、前工程の作業（チェーン上も）を、その手前までに終わるよう前へ寄せます。') + 'はみ出す前工程の作業は日程・担当者別・サマリーに赤で出します。</p>';
    return h + '</section>';
  }

  /** 担当者の件数と、「担当者と名簿…」の窓を開くボタン（管理は窓で行う: members-window.js） */
  function membersSection(doc) {
    var n = doc.members.length, fromRoster = doc.members.filter(members.fromRoster).length;
    return '<section class="pn-sec" id="membersSection"><h3>担当者</h3><div class="members-sum">' +
      '<span>' + (n ? n + ' 人' + (fromRoster ? '（名簿から ' + fromRoster + ' 人）' : '') : 'まだ登録されていません') + '</span>' +
      '<button type="button" class="btn small" data-cmd="members">開く</button></div></section>';
  }

  /** 「気になる点」に出す名簿の 1 行（members-window.js の note）。押すと窓を開く・名簿を読み直す */
  function rosterNoteItem(n) {
    return '<li class="' + n.level + ' roster-note"><span>' + fmt.esc(n.text) + '</span>' +
      '<button type="button" class="btn small" data-cmd="' + fmt.esc(n.cmd) + '">' + fmt.esc(n.label) + '</button></li>';
  }

  function relItem(ctx, id, unlinkKey, crit) {
    return '<li' + (crit ? ' class="crit"' : '') + '><button type="button" class="go" data-go="' + fmt.esc(id) + '">' + fmt.esc(ctx.refOf(id)) + '</button>' +
      '<button type="button" class="x" data-unlink="' + fmt.esc(unlinkKey) + '" aria-label="つながりを外す" title="つながりを外す">×</button></li>';
  }

  /** タスク（ゴール）の詳細。ui.newPredOf: 直前に「前工程を追加」した後工程側タスク、ui.newSuccOf: 直前に「後工程を追加」した前工程側タスク、ui.addingOwner: 担当者の追加欄を開いているか */
  function taskPanel(ctx, t, ui) {
    var an = ctx.an, r = an.tasks[t.id], isGoal = t.kind === 'goal', isMs = t.kind === 'milestone', isTask = t.kind === 'task', doc = ctx.doc;
    var ps = ctx.preds(t.id), ss = ctx.succs(t.id);
    var newFor = ui.newPredOf && ss.indexOf(ui.newPredOf) >= 0 ? ui.newPredOf : null;
    var newAfter = ui.newSuccOf && ps.indexOf(ui.newSuccOf) >= 0 ? ui.newSuccOf : null;
    var predCands = network.predecessorCandidates(doc, t.id);
    var succCands = network.successorCandidates(doc, t.id);
    var opt = function (x) { return '<option value="' + fmt.esc(x.id) + '">' + fmt.esc(ctx.ref(x)) + '</option>'; };

    var h = '<div class="pn">';
    h += '<div class="pn-head"><span class="pn-no" title="タスク番号">#' + t.no + '</span><span class="chip ' + (isTask ? t.status : t.kind) + '">' + network.KIND_NAMES[t.kind] + '</span>' +
      (r.critical && !isGoal ? '<span class="chip cc">クリティカルチェーン</span>' : '') +
      '<span style="flex:1"></span><button type="button" class="icon-btn" data-act="close" aria-label="選択を解除" title="選択を解除（Esc）">×</button></div>';
    if (newFor) h += '<p class="qa">「<b>' + fmt.esc(ctx.titleOf(newFor)) + '</b>」を実現するには、何が必要ですか？</p>';
    if (newAfter) h += '<p class="qa">「<b>' + fmt.esc(ctx.titleOf(newAfter)) + '</b>」ができると、何ができるようになりますか？</p>';
    // 種類の切り替え（ゴールは前提にできないので、結果側があるときは選べない）
    h += '<div class="field"><span>種類</span><div class="seg" id="f-kind">' +
      ['task', 'milestone', 'goal'].map(function (k) {
        var dis = k === 'goal' && ss.length && !isGoal;
        return '<button type="button" data-kind="' + k + '" aria-pressed="' + (t.kind === k) + '"' + (dis ? ' disabled title="ほかの前工程になっているので、ゴールにはできません"' : '') + '>' + network.KIND_NAMES[k] + '</button>';
      }).join('') + '</div></div>';
    if (isMs) h += '<p class="help">マイルストーンは途中の到達点（サブゴール）です。日数は持たず、前工程がすべて完了すると「到達」になります。</p>';
    h += '<label class="field"><span>' + (isTask ? 'やること' : '達成したい状態') + '</span><textarea id="f-title" class="title" rows="2" placeholder="' +
      (isGoal ? '例: 新しい受発注フローで全拠点が業務を回せている' : isMs ? '例: 新システムで受注から出荷まで通しで動いている' : newFor ? '「' + fmt.esc(ctx.titleOf(newFor)) + '」のために必要なこと' : newAfter ? '「' + fmt.esc(ctx.titleOf(newAfter)) + '」があればできること' : '例: 受入テストで合格') + '">' + fmt.esc(t.title) + '</textarea></label>';

    if (!isTask) h += fixedField(ctx, t, isGoal);
    if (isMs) h += milestoneBufferSection(ctx, t);
    if (!isTask) h += odscFields(ctx, t, isGoal);

    if (isTask) {
      h += '<div class="row"><label class="field"><span>見積（日）</span><input id="f-dur" type="number" min="0" step="0.5" inputmode="decimal" value="' + t.duration + '"></label>' +
        ownerField(doc, t, ui) + '</div>';
      if (ui.addingOwner) {
        h += '<div class="inline-add"><input id="f-owner-new" placeholder="新しい担当者の名前" aria-label="新しい担当者の名前" autocomplete="off">' +
          '<button type="button" class="btn small primary" data-act="ownerNewAdd">追加</button><button type="button" class="btn small" data-act="ownerNewCancel">やめる</button></div>';
      }
      h += '<p class="help">見積は半分くらいの確率で終わる日数で。安全のための余裕は各作業に持たせず、バッファにまとめます。着手したら残り日数を更新すると、計画とバッファも今日から組み直します。</p>';
      h += '<div class="field"><span>状態</span><div class="seg" id="f-status">' +
        [['todo', '未着手'], ['doing', '作業中'], ['done', '完了']].map(function (s) {
          return '<button type="button" data-status="' + s[0] + '" aria-pressed="' + (t.status === s[0]) + '">' + s[1] + '</button>';
        }).join('') + '</div></div>';
      var dateInput = function (id, label, v) {
        return '<label class="field"><span>' + label + '</span><input id="' + id + '" type="date" value="' + fmt.esc(v || '') + '"></label>';
      };
      if (t.status === 'done') {
        h += '<div class="row"><label class="field"><span>実際にかかった日数</span><input id="f-act" type="number" min="0" step="0.5" inputmode="decimal" value="' + (t.actual != null ? t.actual : '') + '" placeholder="' + t.duration + '"></label>' +
          dateInput('f-finished', '完了日', t.finishedOn) + '</div>';
        h += '<p class="help">完了日が開始日より前なら、使い始める前に終わっていた作業として日程に出しません。</p>';
      } else if (t.status === 'doing') {
        h += '<div class="row"><label class="field"><span>残り日数（今日時点）</span><input id="f-rem" type="number" min="0" step="0.5" inputmode="decimal" value="' + (t.remaining != null ? t.remaining : '') + '" placeholder="' + t.duration + '"></label>' +
          dateInput('f-started', '着手日', t.startedOn) + '</div>';
      }
    }

    if (!an.cycle) {
      h += '<dl class="facts">';
      if (isMs) {
        h += '<dt>到達予定</dt><dd>' + (r.finishDate ? fmt.date(r.finishDate) : r.finish + ' 日目') + '</dd>';
        if (r.fFinish !== r.finish) h += '<dt>見込み</dt><dd>' + (r.fFinishDate ? fmt.date(r.fFinishDate) : r.fFinish + ' 日目') + '</dd>';
        h += '<dt>状態</dt><dd>' + (r.reached ? '到達（前工程がすべて完了）' : '未到達') + '</dd>';
        h += '<dt>余裕</dt>' + (r.critical ? '<dd class="crit">なし（クリティカルチェーン上）</dd>' : '<dd>' + fmt.days(r.slack) + '</dd>');
      } else if (isTask && r.preStart) {
        h += '<dt>計画</dt><dd>使い始める前に完了（日程には出していません）</dd>';
      } else if (isTask) {
        var range = function (s, f, sd, fd) { return sd ? fmt.date(sd) + ' 〜 ' + fmt.date(fd) : s + ' 〜 ' + f + ' 日目'; };
        h += '<dt>計画</dt><dd>' + range(r.start, r.finish, r.startDate, r.finishDate) + '</dd>';
        if (an.baseline) {
          var bd = doc.project.baseline.days[t.id];
          h += '<dt>確定時の日数</dt><dd>' + (bd === undefined ? '確定後に追加・分割・統合（見積 ' + fmt.days(t.duration) + 'で計画）'
            : fmt.days(bd) + (t.status === 'todo' && bd !== t.duration ? '<span class="chip doing">見積を ' + fmt.days(t.duration) + 'に変更済み</span>' : '')) + '</dd>';
        }
        if (r.fStart !== r.start || r.fFinish !== r.finish) {
          h += '<dt>' + (t.status === 'done' ? '実績' : '見込み') + '</dt><dd>' + range(r.fStart, r.fFinish, r.fStartDate, r.fFinishDate) + '</dd>';
        }
        h += '<dt>余裕</dt>' + (r.critical ? '<dd class="crit">なし（クリティカルチェーン）</dd>' : '<dd>' + fmt.days(r.slack) + '</dd>');
        (r.overflow || []).forEach(function (p) {
          h += '<dt>固定日</dt><dd class="crit">' + fmt.esc(ctx.refOf(p)) + ' の ' + fmt.date(ctx.deadline(p).fixedOn) + ' をはみ出す</dd>';
        });
        if (r.feedLength && !r.critical) {
          var fb = an.feeding.filter(function (f) { return f.from === t.id; })[0];
          if (fb) h += '<dt>合流バッファ</dt><dd>' + fmt.days(fb.buffer) + '（' + fmt.esc(ctx.refOf(fb.to)) + 'へ）</dd>';
        }
      } else if (r.finishDate) {
        h += '<dt>完了予定</dt><dd>' + fmt.date(r.finishDate) + '</dd>';
      }
      h += '</dl>';
    }

    h += '<section class="pn-sec"><h3>前工程（これがないとできない）</h3>';
    h += '<p class="help">「' + fmt.esc(ctx.label(t)) + '」のために、先に済んでいないといけないことは？</p>';
    h += '<ul class="rel">' + (ps.length ? ps.map(function (p) { return relItem(ctx, p, p + '>' + t.id, an.tasks[p].critical && r.critical); }).join('') : '<li class="none">まだありません</li>') + '</ul>';
    if (predCands.length) h += '<select class="sel-add" id="f-linkPred" aria-label="前工程タスクを選ぶ"><option value="">前工程タスクを選ぶ…</option>' + predCands.map(opt).join('') + '</select>';
    h += '<div class="btn-row"><button type="button" class="btn" data-act="addPred">＋ 前工程を追加</button></div>';
    h += '</section>';

    if (network.canPrecede(t)) {
      h += '<section class="pn-sec"><h3>後工程（これができると進められる）</h3>';
      h += '<ul class="rel">' + (ss.length ? ss.map(function (s) { return relItem(ctx, s, t.id + '>' + s, an.tasks[s].critical && r.critical); }).join('') : '<li class="none">ゴールにつながっていません</li>') + '</ul>';
      if (succCands.length) h += '<select class="sel-add" id="f-linkSucc" aria-label="後工程タスクを選ぶ"><option value="">後工程タスクを選ぶ…</option>' + succCands.map(opt).join('') + '</select>';
      h += '<div class="btn-row"><button type="button" class="btn" data-act="addSucc">＋ 後工程を追加</button></div>';
      h += '</section>';
    }

    var mergeCands = network.mergeCandidates(doc, t.id), canSplit = network.canSplit(doc, t.id).ok;
    if (canSplit || mergeCands.length) {
      h += '<section class="pn-sec"><h3>分ける・まとめる</h3>';
      if (canSplit) {
        h += '<div class="inline-add"><select id="f-splitCount" aria-label="分ける数">' + [2, 3, 4, 5].map(function (n) { return '<option value="' + n + '">' + n + ' つに</option>'; }).join('') + '</select>' +
          '<button type="button" class="btn small" data-act="splitSerial">直列に分ける</button><button type="button" class="btn small" data-act="splitParallel">並列に分ける</button></div>';
        h += '<p class="help">直列は順に進める作業（前工程 → 1 → 2 → 後工程）、並列は同時に進められる作業（どれも同じ前工程と後工程）に分けます。見積は等分するので、分けたあとで直してください。</p>';
      }
      if (mergeCands.length) {
        h += '<select class="sel-add" id="f-merge" aria-label="ほかの' + network.KIND_NAMES[t.kind] + 'をこれにまとめる"><option value="">ほかの' + network.KIND_NAMES[t.kind] + 'をこれにまとめる…</option>' + mergeCands.map(opt).join('') + '</select>';
        h += '<p class="help">選んだものを取り込んで 1 つにします。前工程と後工程は両方を引き継ぎ、見積は足し合わせます。</p>';
      }
      h += '</section>';
    }

    h += '<label class="field"><span>メモ</span><textarea id="f-note" rows="3" placeholder="なぜ必要か、完了の条件など">' + fmt.esc(t.note) + '</textarea></label>';
    h += '<div class="btn-row"><button type="button" class="btn danger" data-act="delete">' + (isGoal ? 'このゴールを削除' : 'このタスクを削除') + '</button></div>';
    h += '</div>';
    return h;
  }

  /** つながりの詳細 */
  function linkPanel(ctx, sel) {
    var an = ctx.an, a = an.tasks[sel.from], b = an.tasks[sel.to];
    var fb = ctx.feedingOn(sel.from, sel.to);
    var h = '<div class="pn"><div class="pn-head"><h2>つながり</h2><button type="button" class="icon-btn" data-act="close" aria-label="選択を解除">×</button></div>';
    h += '<p>「<b>' + fmt.esc(ctx.refOf(sel.from)) + '</b>」がなければ、「<b>' + fmt.esc(ctx.refOf(sel.to)) + '</b>」はできない。</p>';
    if (a.critical && b.critical) h += '<p class="help">クリティカルチェーン上のつながりです。</p>';
    var rd = ctx.redundantOn(sel.from, sel.to);
    if (rd) h += '<p class="note-redundant">' + fmt.esc(ctx.pathRef(rd.via)) + ' の道でも届くので、このつながりはなくても同じ意味です。</p>';
    if (fb) h += '<p class="help">ここで合流するため、手前に合流バッファ ' + fmt.days(fb.buffer) + 'を置いています。</p>';
    h += '<div class="btn-row"><button type="button" class="btn" data-go="' + fmt.esc(sel.from) + '">前工程を開く</button><button type="button" class="btn" data-go="' + fmt.esc(sel.to) + '">後工程を開く</button></div>';
    h += '<div class="btn-row"><button type="button" class="btn primary" data-act="insertSel">＋ この間にタスクを挿入</button></div>';
    h += '<p class="help">「' + fmt.esc(ctx.refOf(sel.from)) + '」→ 新しいタスク →「' + fmt.esc(ctx.refOf(sel.to)) + '」につなぎ直します（<kbd>Enter</kbd> でも挿入できます）。</p>';
    h += '<div class="btn-row"><button type="button" class="btn danger" data-act="unlinkSel">このつながりを外す</button></div></div>';
    return h;
  }

  /** バッファ傾向グラフ。p: { chainDone, bufferRate, zone }（ゴールは progress、マイルストーンは schedule の tasks[id].fever）。xLabel: 横軸の名前 */
  function feverSVG(p, xLabel) {
    var W = 300, H = 190, l = 36, r = 10, t = 10, b = 30, pw = W - l - r, ph = H - t - b, top = 1.2;
    var X = function (c) { return l + c * pw; };
    var Y = function (v) { return t + ph - Math.min(top, Math.max(0, v)) / top * ph; };
    var poly = function (pts) { return pts.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1); }).join(' '); };
    var g1 = [[X(0), Y(0)], [X(1), Y(0)], [X(1), Y(0.7)], [X(0), Y(0.1)]];
    var y1 = [[X(0), Y(0.1)], [X(1), Y(0.7)], [X(1), Y(0.9)], [X(0), Y(0.3)]];
    var r1 = [[X(0), Y(0.3)], [X(1), Y(0.9)], [X(1), Y(top)], [X(0), Y(top)]];
    var s = '<svg class="fever" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="バッファ傾向グラフ">';
    s += '<polygon class="z-g" points="' + poly(g1) + '"></polygon><polygon class="z-y" points="' + poly(y1) + '"></polygon><polygon class="z-r" points="' + poly(r1) + '"></polygon>';
    s += '<line class="ax" x1="' + l + '" y1="' + (t + ph) + '" x2="' + (l + pw) + '" y2="' + (t + ph) + '"></line><line class="ax" x1="' + l + '" y1="' + t + '" x2="' + l + '" y2="' + (t + ph) + '"></line>';
    [0, 0.5, 1].forEach(function (v) {
      s += '<text x="' + (l - 4) + '" y="' + (Y(v) + 3) + '" text-anchor="end">' + v * 100 + '%</text>';
      s += '<text x="' + X(v) + '" y="' + (t + ph + 13) + '" text-anchor="middle">' + v * 100 + '%</text>';
    });
    s += '<text x="' + (l + pw / 2) + '" y="' + (H - 2) + '" text-anchor="middle">' + fmt.esc(xLabel || 'クリティカルチェーンの進捗') + '</text>';
    s += '<text x="10" y="' + (t + ph / 2) + '" text-anchor="middle" transform="rotate(-90 10 ' + (t + ph / 2) + ')">バッファ消費</text>';
    if (p && p.zone) s += '<circle class="dot" cx="' + X(p.chainDone) + '" cy="' + Y(p.bufferRate) + '" r="6"></circle>';
    return s + '</svg>';
  }

  /**
   * マイルストーンのバッファの状況（マイルストーンを選んでいるとき）。ゴールと同じく実行中だけグラフを出す。
   * バッファはそこまでの最も長い流れ × バッファ率、消費は計画の到達からの遅れ（schedule の tasks[id].fever）。
   * 固定日に間に合うかは「固定日」の欄で別に見る
   */
  function milestoneBufferSection(ctx, t) {
    var an = ctx.an, r = an.tasks[t.id], f = r.fever;
    if (an.cycle || !ctx.doc.project.startDate) return '';
    var h = '<section class="pn-sec"><h3>バッファの状況</h3>';
    if (!f) {
      var why = {
        ratio: 'バッファ率が 0% なので、',
        done: an.baseline ? '前工程の作業は確定した時点で終わっていたので、' : '前工程の作業はもう終わっているので、',
        small: 'そこまでの流れが短く、バッファが 0.1 日に満たないので、',
        none: '前工程に日数のある作業がないので、'
      }[r.noBuffer] || '';
      var miss = r.retroMissing || [];
      return h + '<p class="help">' + why + 'このマイルストーンまでのバッファはありません' + (r.reached ? '（到達済み）' : '') + '。' +
        (miss.length ? '着手日・完了日のない作業（' + miss.map(function (id) { return fmt.esc(ctx.refOf(id)); }).join('、') + '）があるので、見積に対する振り返りも出せません。' : '') +
        (r.reopened ? '前工程に、今は終わっていない作業があります。確定し直すと、その作業も追えます。' : '') + '</p></section>';
    }
    if (f.retro) {
      var rmsg = { green: '見積に対して順調に着きました。', yellow: '見積よりやや遅れて着きました（注意の範囲）。', red: '見積に対してバッファを超えるほど遅れて着きました。' }[f.zone];
      return h + (an.baseline ? feverSVG(f, 'このマイルストーンまでの進捗') : '') +
        '<p class="help">' + (an.baseline ? '前工程の作業は確定した時点で終わっていたので' : '前工程の作業はもう終わっているので') +
        '、見積と着手日・完了日から振り返った値です（到達済み）。見積の流れ × バッファ率のバッファ ' + fmt.days(f.buffer) + 'のうち、' +
        (f.bufferUsed < 0 ? '見積より ' + fmt.days(-f.bufferUsed) + '早く着きました。' : fmt.days(f.bufferUsed) + '（' + fmt.pct(Math.max(0, f.bufferRate)) + '）を使いました。' + rmsg) + '</p></section>';
    }
    if (!an.baseline) {
      return h + '<p class="help">このマイルストーンまでのバッファ ' + fmt.days(f.buffer) + '（そこまでの最も長い流れ × バッファ率）。バッファ傾向グラフは、計画を確定して実行中になると出します。</p></section>';
    }
    var msg = r.reached ? '到達済みです。' : { green: '順調です。', yellow: '注意。バッファの減りが進捗より速めです。対策を準備しましょう。', red: '要対策。このマイルストーンまでの遅れが、バッファで吸収できる分を超えそうです。' }[f.zone];
    return h + feverSVG(f, 'このマイルストーンまでの進捗') +
      '<p class="help">進捗 ' + fmt.pct(f.chainDone) + '、バッファ消費 ' + fmt.pct(Math.max(0, f.bufferRate)) + '（' +
      (f.bufferUsed < 0 ? '計画より ' + fmt.days(-f.bufferUsed) + '早い' : fmt.days(f.bufferUsed) + ' / ' + fmt.days(f.buffer)) + '）。' + msg + '</p>' +
      '<p class="help">バッファはこのマイルストーンまでの最も長い流れ × バッファ率で、計画の到達からの遅れを消費として数えます。' +
      (t.fixedOn ? '固定日に間に合うかは、上の「固定日」で見ます。' : '') + '何も選ばないと、ゴール（プロジェクトバッファ）のグラフに戻ります。</p></section>';
  }

  /** 計画中 / 実行中の切り替えと、確定の記録 */
  function modeSection(ctx) {
    var an = ctx.an, doc = ctx.doc, bl = an.baseline, hist = doc.project.baselineHistory || [];
    var h = '<section class="pn-sec" id="modeSection"><h3>計画の確定</h3>';
    if (!bl) {
      h += '<p><span class="mode-badge planning">計画中</span></p>' +
        '<p class="help">計画は毎回、今日から残りの作業で組み直しています。見積と段取りが固まったら確定してください。確定すると実行中になり、そのときのバッファと完了予定を固定して、残り日数の更新でバッファの減り方を見られます。</p>' +
        '<div class="btn-row"><button type="button" class="btn primary" data-act="commitPlan"' + (an.cycle ? ' disabled' : '') + '>計画を確定して実行を始める</button></div>';
    } else {
      h += '<p><span class="mode-badge execution">実行中</span> ' + fmt.date(bl.committedOn) + ' に確定</p>' +
        '<dl class="facts"><dt>約束の完了日</dt><dd>' + (bl.end ? fmt.date(bl.end) : '—') + '</dd>' +
        '<dt>確定時のチェーン</dt><dd>' + fmt.days(doc.project.baseline.chainLength) + '（プロジェクトバッファ ' + fmt.days(doc.project.baseline.projectBuffer) + '）</dd></dl>' +
        '<p class="help">計画とバッファは確定時の日数で固定しています。見積を変えても計画は動きません。作業を足した・段取りを大きく変えたときは確定し直してください。</p>' +
        '<div class="btn-row"><button type="button" class="btn" data-act="commitPlan"' + (an.cycle ? ' disabled' : '') + '>今の内容で確定し直す</button>' +
        '<button type="button" class="btn" data-act="releasePlan">計画中に戻す</button></div>';
    }
    if (hist.length) {
      h += '<details class="mode-hist"><summary>確定の記録（' + hist.length + ' 回）</summary><ul>' + hist.slice().reverse().map(function (x) {
        return '<li><span class="num">' + fmt.date(x.committedOn) + '</span> 確定　約束の完了日 <span class="num">' + (x.end ? fmt.date(x.end) : '—') + '</span>（チェーン ' + fmt.days(x.chainLength) + '・PB ' + fmt.days(x.projectBuffer) + '）</li>';
      }).join('') + '</ul></details>';
    }
    return h + '</section>';
  }

  /** 閲覧モードで、入力欄を止めたパネルと窓に添える文 */
  var VIEW_ONLY_NOTE = '閲覧モードです。変更するには右上の「編集」に切り替えてください。';

  /** プロジェクトの設定（ファイルメニューの「プロジェクト設定…」の窓）。作り始めに決め、あとはほとんど変えないもの。readOnly なら入力欄を止める */
  function settingsForm(ctx, readOnly) {
    var doc = ctx.doc, nw = doc.project.nonWorking, off = readOnly ? ' disabled' : '';
    return '<div class="settings">' + (readOnly ? '<p class="pn-mode">' + VIEW_ONLY_NOTE + '</p>' : '') + '<section class="pn-sec"><h3>計画</h3>' +
      '<div class="row"><label class="field"><span>開始日</span><input id="p-start" type="date"' + off + ' value="' + fmt.esc(doc.project.startDate || '') + '"></label>' +
      '<label class="field"><span>バッファ率（%）</span><input id="p-ratio" type="number"' + off + ' min="0" max="200" step="5" value="' + Math.round(doc.project.bufferRatio * 100) + '"></label></div>' +
      '<p class="help">バッファ率はチェーンの長さに対するバッファの割合です。CCPM では 50% がよく使われます。</p>' +
      '<label class="check"><input type="checkbox" id="p-level"' + off + (doc.project.leveling !== false ? ' checked' : '') + '> 山崩し（同じ担当者の作業を重ねない）</label>' +
      '</section><section class="pn-sec"><h3>休み</h3>' +
      '<label class="check"><input type="checkbox" id="p-weekends"' + off + (nw.weekends ? ' checked' : '') + '> 土日を休みにする</label>' +
      '<label class="check"><input type="checkbox" id="p-national"' + off + (nw.national ? ' checked' : '') + '> 日本の祝日を休みにする（振替休日を含む）</label>' +
      '<label class="field"><span>ほかの休み（年末年始・創立記念日など）</span><textarea id="p-extra" rows="3"' + off + ' placeholder="1 行に 1 つ。例: 2026-12-29〜2027-01-03">' + fmt.esc(nw.extra.join('\n')) + '</textarea></label>' +
      '<p class="help">日数（見積・残り・バッファ）は休みを除いた稼働日で数えます。日程では休みの日を網掛けし、休みをまたぐ作業はその分長く描きます。</p>' +
      '</section></div>';
  }

  /**
   * 何も選んでいないとき: 進め方（ui.howtoClosed でたたむ）、確定、バッファ、気になる点、つながりの整理、追加、担当者。
   * extra.rosterNote: 気になる点に出す名簿の 1 行（members-window.js の note。なければ出さない）
   */
  function projectPanel(ctx, ui, extra) {
    var rosterNote = extra && extra.rosterNote;
    var an = ctx.an, p = an.progress, doc = ctx.doc;
    var h = '<div class="pn">';
    h += '<details class="pn-sec pn-howto"' + (ui.howtoClosed ? '' : ' open') + '><summary><h3>進め方</h3></summary><ol class="steps">' +
      '<li><b>ゴール</b>を「達成したい状態」で書く</li>' +
      '<li>ゴールを選んで <b>＋ 前工程を追加</b>。「これを実現するには何が必要？」と遡って書き出す</li>' +
      '<li>各タスクに<b>見積日数</b>と<b>担当</b>を入れると、クリティカルチェーンとバッファが出ます</li>' +
      '<li>着手したら<b>状態</b>と<b>残り日数</b>を更新し、バッファの減り方を見る</li></ol></details>';

    h += modeSection(ctx);

    if (p && p.zone && an.baseline) {
      var msg = { green: '順調です。', yellow: '注意。バッファの減りが進捗より速めです。対策を準備しましょう。', red: '要対策。このままだと完了予定に間に合いません。' }[p.zone];
      h += '<section class="pn-sec"><h3>バッファの状況</h3>' + feverSVG(p) +
        '<p class="help">チェーン進捗 ' + fmt.pct(p.chainDone) + '、バッファ消費 ' + fmt.pct(Math.max(0, p.bufferRate)) + '（' +
        (p.bufferUsed < 0 ? '計画より ' + fmt.days(-p.bufferUsed) + '早い' : fmt.days(p.bufferUsed) + ' / ' + fmt.days(an.projectBuffer)) + '）。' + msg + '</p></section>';
    }

    if (an.warnings.length || rosterNote) {
      h += '<section class="pn-sec"><h3>気になる点</h3><ul class="warns">' + (rosterNote ? rosterNoteItem(rosterNote) : '') + an.warnings.map(function (w) {
        // list: 対象の作業を番号つきで並べ、押すとその作業を選ぶ
        if (w.list) {
          return '<li class="' + w.level + ' has-list">' + fmt.esc(w.text) + '<ul class="warn-items">' + w.ids.map(function (id) {
            var crit = an.tasks[id].critical;
            return '<li><button type="button" class="go' + (crit ? ' crit' : '') + '" data-go="' + fmt.esc(id) + '">' + fmt.esc(ctx.refOf(id)) + '</button>' +
              (crit ? '<span class="cc" title="クリティカルチェーン">チェーン</span>' : '') + '</li>';
          }).join('') + '</ul></li>';
        }
        return '<li class="' + w.level + '"' + (w.ids ? ' data-ids="' + fmt.esc(w.ids.join(',')) + '"' : '') + '>' + fmt.esc(w.text) + '</li>';
      }).join('') + '</ul></section>';
    }

    var nr = ctx.redundant.length;
    h += '<section class="pn-sec"><h3>つながりの整理</h3>' +
      (nr ? '<p class="help">遠回りでも届くので、なくても意味が変わらないつながりが ' + nr + ' 本あります（図では点線）。</p>' +
        '<ul class="redundant-list">' + ctx.redundant.map(function (r) {
          return '<li data-link="' + fmt.esc(r.from + '>' + r.to) + '"><b>#' + ctx.task(r.from).no + ' → #' + ctx.task(r.to).no + '</b>' +
            '<span>' + fmt.esc(ctx.pathRef(r.via)) + ' で届く</span></li>';
        }).join('') + '</ul>'
        : '<p class="help">遠回りでも届く不要なつながりはありません。できたときはここに表示し、図では点線にします。</p>') +
      '<div class="btn-row"><button type="button" class="btn primary" data-act="tidyLinks"' + (nr ? '' : ' disabled') + '>不要なつながりを外す</button></div></section>';

    h += '<section class="pn-sec"><h3>追加</h3>' +
      '<div class="btn-row"><button type="button" class="btn" data-act="addGoal">＋ ゴールを追加</button><button type="button" class="btn" data-act="addMilestone">＋ マイルストーンを追加</button><button type="button" class="btn" data-act="addTask">＋ つながりのないタスクを追加</button></div></section>';

    h += membersSection(doc);

    h += '</div>';
    return h;
  }

  return { taskPanel: taskPanel, linkPanel: linkPanel, projectPanel: projectPanel, settingsForm: settingsForm, VIEW_ONLY_NOTE: VIEW_ONLY_NOTE, NEW_OWNER: NEW_OWNER };
});
