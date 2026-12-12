/*
 * 表示層: 見るだけのページ（GitHub ビュー版）の右側のパネル
 *
 * 入力欄と変更のボタンを持たない。直すのは GitHub のイシューなので、そこへのリンクを出す。
 * HTML を組み立てて返すだけ。
 *
 * build: 組み立てたときの記録（<計画名>.build.json）{ repo, server, actions, builtAt, warnings, inferred, unestimated }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/network'), require('./format'));
  else { var T = root.Toc; T.viewerPanel = factory(T.network, T.format); }
})(typeof self !== 'undefined' ? self : this, function (network, fmt) {
  'use strict';

  var LEVEL = { bad: '問題', warn: '注意', info: '情報' };
  var STATUS = { todo: '未着手', doing: '作業中', done: '完了' };

  var WEB = /^https?:\/\/[^\s"'<>]+$/, REPO = /^[\w.-]+\/[\w.-]+$/;

  /** http(s) の URL だけを通す（組み立ての記録が壊れていても、javascript: などをリンクにしない） */
  function webUrl(u) { return typeof u === 'string' && WEB.test(u) ? u.replace(/\/+$/, '') : null; }

  /** イシューの番号から GitHub の画面の URL。リポジトリやサーバーの形がおかしければ null */
  function issueUrl(build, no) {
    var repo = build && build.repo, server = webUrl((build && build.server) || 'https://github.com');
    if (!repo || !REPO.test(repo) || !server || !/^\d+$/.test(String(no))) return null;
    return server + '/' + repo + '/issues/' + no;
  }

  /**
   * 文の中の「#番号」をイシューへのリンクにする（ほかは文としてエスケープする）。
   * 「o/other#2」のように前に名前が付いた番号は、ほかのリポジトリなのでリンクにしない。
   * issues があれば、その番号だけをリンクにする
   */
  function linkify(text, build, issues) {
    var re = /(^|[^\w\/.-])#(\d+)/g, out = '', last = 0, m;
    text = String(text == null ? '' : text);
    while ((m = re.exec(text))) {
      var at = m.index + m[1].length, n = Number(m[2]);
      out += fmt.esc(text.slice(last, at));
      out += !issues || !issues.length || issues.indexOf(n) >= 0 ? issueLink(build, n, '#' + n) : '#' + n;
      last = at + 1 + m[2].length;
    }
    return out + fmt.esc(text.slice(last));
  }

  function issueLink(build, no, text) {
    var url = issueUrl(build, no);
    return url ? '<a href="' + fmt.esc(url) + '" target="_blank" rel="noopener">' + text + '</a>' : text;
  }

  function relList(ctx, ids, empty, crit) {
    return '<ul class="rel">' + (ids.length ? ids.map(function (id) {
      return '<li' + (crit(id) ? ' class="crit"' : '') + '><button type="button" class="go" data-go="' + fmt.esc(id) + '">' + fmt.esc(ctx.refOf(id)) + '</button></li>';
    }).join('') : '<li class="none">' + empty + '</li>') + '</ul>';
  }

  /** ゴール・マイルストーンの ODSC（読むだけ） */
  function odsc(t) {
    var h = '<section class="pn-sec"><h3>ODSC（目的・成果物・成功の基準）</h3>';
    if (!t.objective && !t.deliverables.length && !t.successCriteria.length) {
      return h + '<p class="help">まだ決めていません。イシューの本文のブロックに、目的・成果物・成功の基準を書いてください。</p></section>';
    }
    h += '<dl class="facts"><dt>目的</dt><dd class="text">' + (t.objective ? fmt.esc(t.objective) : '<span class="none">まだありません</span>') + '</dd></dl>';
    h += '<h4 class="pn-sub">成果物</h4>' + (t.deliverables.length ?
      '<ul class="odsc-read">' + t.deliverables.map(function (d) { return '<li>' + fmt.esc(d) + '</li>'; }).join('') + '</ul>' : '<p class="help">まだありません</p>');
    var met = t.successCriteria.filter(function (c) { return c.met; }).length;
    h += '<h4 class="pn-sub">成功の基準' + (t.successCriteria.length ? '<small class="odsc-count">' + met + ' / ' + t.successCriteria.length + ' 満たした</small>' : '') + '</h4>' +
      (t.successCriteria.length ? '<ul class="odsc-read checks">' + t.successCriteria.map(function (c) {
        return '<li class="' + (c.met ? 'met' : '') + '"><span aria-label="' + (c.met ? '満たした' : 'まだ') + '">' + (c.met ? '☑' : '☐') + '</span>' + fmt.esc(c.text) + '</li>';
      }).join('') + '</ul>' : '<p class="help">まだありません</p>');
    return h + '</section>';
  }

  /** 計算した日程（計画中の計算） */
  function facts(ctx, t, r) {
    var an = ctx.an, isMs = t.kind === 'milestone', isTask = t.kind === 'task';
    if (an.cycle) return '';
    var h = '<dl class="facts">';
    if (isMs) {
      h += '<dt>到達予定</dt><dd>' + (r.finishDate ? fmt.date(r.finishDate) : r.finish + ' 日目') + '</dd>';
      h += '<dt>状態</dt><dd>' + (r.reached ? '到達（前工程がすべて完了）' : '未到達') + '</dd>';
      h += '<dt>余裕</dt>' + (r.critical ? '<dd class="crit">なし（クリティカルチェーン上）</dd>' : '<dd>' + fmt.days(r.slack) + '</dd>');
    } else if (isTask && r.preStart) {
      h += '<dt>計画</dt><dd>使い始める前に完了（日程には出していません）</dd>';
    } else if (isTask) {
      var range = function (s, f, sd, fd) { return sd ? fmt.date(sd) + ' 〜 ' + fmt.date(fd) : s + ' 〜 ' + f + ' 日目'; };
      h += '<dt>計画</dt><dd>' + range(r.start, r.finish, r.startDate, r.finishDate) + '</dd>';
      h += '<dt>余裕</dt>' + (r.critical ? '<dd class="crit">なし（クリティカルチェーン）</dd>' : '<dd>' + fmt.days(r.slack) + '</dd>');
      if (r.feedLength && !r.critical) {
        var fb = an.feeding.filter(function (f) { return f.from === t.id; })[0];
        if (fb) h += '<dt>合流バッファ</dt><dd>' + fmt.days(fb.buffer) + '（' + fmt.esc(ctx.refOf(fb.to)) + 'へ）</dd>';
      }
    } else if (r.finishDate) {
      h += '<dt>完了予定</dt><dd>' + fmt.date(r.finishDate) + '</dd>';
    }
    return h + '</dl>';
  }

  /** ファイル版の計画の JSON をそのまま置いたサイトか（イシューから組み立てたのではない） */
  function fromFile(build) { return !!build && build.source === 'file'; }

  /**
   * 見積がなく 1 日を入れた作業の id（組み立ての記録の unestimated はイシューの番号）。作業だけに絞るのは view-context。
   * ファイル版の計画はいつも見積があるので空。この項目がない古い記録も空（組み立て直すと付く）
   */
  function unestimatedIds(doc, build) {
    if (!doc || !build || fromFile(build) || !Array.isArray(build.unestimated)) return [];
    return doc.tasks.filter(function (t) { return build.unestimated.indexOf(t.no) >= 0; }).map(function (t) { return t.id; });
  }

  /** メモ。「チケット: <URL>」の行（docs/agent-guide.md の決まり）は、チケットへのリンクにする */
  function note(t) {
    if (!t.note) return '';
    var ticket = null;
    var lines = String(t.note).split('\n').map(function (line) {
      var m = /^チケット[:：]\s*(\S+)\s*$/.exec(line);
      if (m && webUrl(m[1])) { ticket = ticket || webUrl(m[1]); return null; }
      return line;
    }).filter(function (l) { return l !== null; });
    var text = lines.join('\n').trim();
    return (ticket ? '<div class="btn-row start"><a class="btn primary" href="' + fmt.esc(ticket) + '" target="_blank" rel="noopener">チケットを開く</a></div>' : '') +
      (text ? '<section class="pn-sec"><h3>メモ</h3><p class="help" style="white-space:pre-wrap">' + fmt.esc(text) + '</p></section>' : '');
  }

  /** タスク（ゴール・マイルストーン）の詳細 */
  function taskPanel(ctx, t, build) {
    var file = fromFile(build);
    var an = ctx.an, r = an.tasks[t.id], isTask = t.kind === 'task';
    var inferred = isTask && t.status === 'doing' && build && (build.inferred || []).indexOf(t.no) >= 0;
    var noEst = ctx.unestimated(t.id);
    var ps = ctx.preds(t.id), ss = ctx.succs(t.id);
    var h = '<div class="pn">';
    h += '<div class="pn-head"><span class="pn-no" title="' + (file ? '番号' : 'イシューの番号') + '">#' + t.no + '</span><span class="chip ' + (isTask ? t.status : t.kind) + '">' +
      (isTask ? STATUS[t.status] : network.KIND_NAMES[t.kind]) + '</span>' +
      (r.critical && t.kind !== 'goal' ? '<span class="chip cc">クリティカルチェーン</span>' : '') +
      '<span style="flex:1"></span><button type="button" class="icon-btn" data-act="close" aria-label="選択を解除" title="選択を解除（Esc）">×</button></div>';
    h += '<h2 class="pn-title">' + fmt.esc(ctx.label(t)) + '</h2>';
    // ファイル版の計画でも、イシューから書き出した作業は ID が「持ち主/リポジトリ#番号」のままなので、そのイシューを開ける
    var fromIssue = file && /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t.id);
    var url = fromIssue ? issueUrl({ repo: fromIssue[1], server: build.server }, Number(fromIssue[2])) : issueUrl(build, t.no);
    if (url) h += '<div class="btn-row start"><a class="btn primary" href="' + fmt.esc(url) + '" target="_blank" rel="noopener">GitHub でイシューを開く</a></div>';
    if (file) h += note(t);

    if (isTask) {
      h += '<dl class="facts">' +
        '<dt>状態</dt><dd>' + STATUS[t.status] + (inferred ? '<span class="chip guess" title="サブイシューが閉じ始めた、ブランチや PR がつながったので、作業中と推し量りました">推し量った</span>' : '') + '</dd>' +
        '<dt>見積</dt><dd>' + (noEst ? fmt.noEstimate() : fmt.days(t.duration)) + '</dd>' +
        (t.status === 'doing' ? '<dt>残り</dt><dd>' + (ctx.remainingGuessed(t) ? fmt.guessed(fmt.days(ctx.remainingOf(t))) :
          fmt.days(ctx.remainingOf(t)) + (t.remaining == null ? '（見積と同じ）' : '')) + '</dd>' : '') +
        (t.status === 'done' && t.finishedOn ? '<dt>完了日</dt><dd>' + fmt.date(t.finishedOn) + '</dd>' : '') +
        '<dt>担当</dt><dd>' + fmt.esc(ctx.ownerName(t.ownerId)) + '</dd></dl>';
    } else {
      h += odsc(t);
    }
    h += facts(ctx, t, r);

    var crit = function (id) { return an.tasks[id].critical && r.critical; };
    h += '<section class="pn-sec"><h3>前工程（これがないとできない）</h3>' + relList(ctx, ps, 'ありません', crit) + '</section>';
    if (network.canPrecede(t)) h += '<section class="pn-sec"><h3>後工程（これができると進められる）</h3>' + relList(ctx, ss, 'ゴールにつながっていません', crit) + '</section>';

    if (file) h += '<p class="help">直すのは PM がファイル版で行います。</p>';
    else h += '<p class="help">直すときは GitHub のイシューで。' + (isTask ?
      '見積と残りは本文の「計画（TOC-CCPM）」のブロック、担当は Assignees、状態はイシューを閉じる・PR をつなぐ、前工程は blocked by です。' :
      'ODSC は本文の「計画（TOC-CCPM）」のブロック、前工程は blocked by です。') + '</p>';
    return h + '</div>';
  }

  /** つながりの詳細 */
  function linkPanel(ctx, sel, build) {
    var from = ctx.task(sel.from), to = ctx.task(sel.to);
    var h = '<div class="pn"><div class="pn-head"><h2>つながり</h2><span style="flex:1"></span><button type="button" class="icon-btn" data-act="close" aria-label="選択を解除">×</button></div>';
    h += '<p>「<b>' + fmt.esc(ctx.refOf(sel.to)) + '</b>」は「<b>' + fmt.esc(ctx.refOf(sel.from)) + '</b>」がないとできません。</p>';
    var feed = ctx.feedingOn(sel.from, sel.to);
    if (feed) h += '<p class="help">クリティカルチェーンへの合流です。合流バッファ ' + fmt.days(feed.buffer) + 'を置いています。</p>';
    h += '<div class="btn-row start"><button type="button" class="btn" data-go="' + fmt.esc(from.id) + '">#' + from.no + ' を見る</button>' +
      '<button type="button" class="btn" data-go="' + fmt.esc(to.id) + '">#' + to.no + ' を見る</button></div>';
    if (!fromFile(build)) h += '<p class="help">つながりは、#' + to.no + ' のイシューの blocked by で直します。</p>';
    return h + '</div>';
  }

  /** 何も選んでいないとき: 見方、組み立ての警告、書き出し */
  function projectPanel(ctx, build) {
    var h = '<div class="pn">';
    var file = fromFile(build);
    h += '<section class="pn-sec"><h3>この画面について</h3>' + (file
      ? '<p class="help">PM がファイル版で進めている計画を、見るだけの画面です。直すのは PM がファイル版で行い、ここでは変えられません。</p>' +
        '<p class="help">' + (ctx.an.mode === 'execution'
          ? '確定した計画なので、ファイル版と同じく、バッファの減り方と完了の見込みを出しています。'
          : 'まだ確定していない計画です。日程は「今日から、残りの作業で」組み直した予想です（計画中）。') + '</p>'
      : '<p class="help">GitHub のイシューから組み立てた計画を、見るだけの画面です。' +
        'つながりは blocked by、状態はイシューの開け閉め、見積・残り・ODSC は本文のブロックから読んでいます。直すのは GitHub のイシューで、ここでは変えられません。</p>' +
        '<p class="help">日程はいつも「今日から、残りの作業で」組み直した予想です（計画中）。担当と見積が入っていないと、予想は当てになりません。</p>') + '</section>';

    if (build) {
      h += '<section class="pn-sec"><h3>' + (file ? '配った計画' : '組み立て') + '</h3><dl class="facts"><dt>' + (file ? '最後に配った時刻' : '最後に組み立てた時刻') + '</dt><dd>' + fmt.esc(when(build.builtAt)) + '</dd>' +
        (build.repo ? '<dt>イシューのあるリポジトリ</dt><dd>' + fmt.esc(build.repo) + '</dd>' : '') + '</dl>' +
        (webUrl(build.actions) ? '<p class="help">' + (file ? 'PM が計画を送ると、配り直されます。' : 'イシューを直してすぐに反映したいときは、Actions の画面で組み立て直してください。') + '</p>' +
          '<div class="btn-row start"><a class="btn" href="' + fmt.esc(webUrl(build.actions)) + '" target="_blank" rel="noopener">Actions を開く</a></div>' : '') + '</section>';
      var ws = build.warnings || [];
      h += '<section class="pn-sec"><h3>' + (file ? '警告' : '組み立ての警告') + (ws.length ? '（' + ws.length + ' 件）' : '') + '</h3>';
      if (!ws.length) h += '<p class="help">警告はありません。</p>';
      else {
        h += '<ul class="warns">' + ws.map(function (w) {
          var text = linkify(w.text, build, w.issues);
          return '<li class="' + fmt.esc(w.level) + '"><b class="lv">' + (LEVEL[w.level] || '') + '</b> ' + text + '</li>';
        }).join('') + '</ul>';
      }
      h += '</section>';
    }

    h += file
      ? '<section class="pn-sec"><h3>計画の JSON</h3><p class="help">この計画の JSON を書き出して、手元のファイル版で開いて見ることもできます（正本は PM のファイルのままです）。</p>' +
        '<div class="btn-row start"><button type="button" class="btn" data-cmd="export">JSON を書き出す</button></div></section>'
      : '<section class="pn-sec"><h3>CCPM で進める</h3><p class="help">計画を確定して、バッファの減り方を見ながら進めたくなったら、JSON に書き出してファイル版で開きます。書き出した時点で、計画の正本はイシューからそのファイルに移ります。PM が確定した計画は、この画面に配ってチームに見せ続けられます。</p>' +
        '<div class="btn-row start"><button type="button" class="btn" data-cmd="export">JSON を書き出す</button></div></section>';
    return h + '</div>';
  }

  function when(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return '不明';
    var day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    return fmt.date(day) + ' ' + fmt.time(d);
  }

  return { fromFile: fromFile, unestimatedIds: unestimatedIds, taskPanel: taskPanel, linkPanel: linkPanel, projectPanel: projectPanel, issueUrl: issueUrl, linkify: linkify, when: when };
});
