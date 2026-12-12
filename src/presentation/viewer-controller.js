/*
 * 表示層: 見るだけのページ（GitHub ビュー版）のコントローラー
 *
 * 組み立てた計画を読み、ファイル版と同じビュー（ネットワーク・日程・担当者別・カンバン・サマリー・一覧）で見せる。
 * 編集・保存・元に戻す・ファイル同期の部品は持たない。直すのは GitHub のイシュー。
 * 計算はいつも計画中（今日から、残りの作業で組み直す）。組み立てた計画は確定した計画（baseline）を持たない。
 */
(function (root) {
  'use strict';

  var T = root.Toc;
  var EVERY = 30 * 1000; // 組み立て直した計画を確かめる間隔

  /**
   * @param {object} deps
   * @param {object} deps.reader  アプリケーション層の、組み立てた計画を読むサービス（plan-reader-service）
   * @param {Window} deps.window
   * @param {object} [deps.app]   { version, reload }
   */
  function createViewerController(deps) {
    var reader = deps.reader, win = deps.window, document = win.document;
    var $ = function (s, r) { return (r || document).querySelector(s); };
    var fmt = T.format, panelView = T.viewerPanel;

    var panel = $('#panel');
    var shell = T.shell.createShell(document);

    var ui = { fixed: true }; // 編集の取っ手を描かない（カンバンのドラッグ、ネットワーク図の＋）。ほかの項目は plan-view が埋める

    // ---------- 描画（描き分け・選択・押した所は、ファイル版と共通の plan-view） ----------
    var view = T.planView.createPlanView({
      window: win, ui: ui,
      current: function () { return reader.current(); },
      analysis: function () { return reader.analysis(); },
      renderHeader: renderHeader, renderPanel: renderPanel,
      unestimated: function () { return panelView.unestimatedIds(reader.current(), reader.build()); },
      networkHint: function () {
        return '矢印は「これがないとできない」' + (panelView.fromFile(reader.build()) ? '' : '（イシューの blocked by）') + '。箱や線を選ぶと詳細を見られます。ドラッグで移動、<kbd>Ctrl</kbd>+ホイールで拡大縮小。';
      }
    });
    var viewport = view.viewport, render = view.render, select = view.select, context = view.context, isHtmlView = view.isHtmlView;

    function renderHeader(ctx) {
      $('#projTitle').textContent = ctx.doc.project.name;
      document.title = ctx.doc.project.name + ' · TOC-CCPM（GitHub ビュー版）';
      $('#metrics').innerHTML = T.header.metrics(ctx.an);
      var build = reader.build();
      $('#builtAt').textContent = build ? panelView.when(build.builtAt) + (panelView.fromFile(build) ? ' に配った計画' : ' に組み立て') : '';
    }

    function renderPlanPicker() {
      var sel = $('#planPicker');
      var list = reader.plans(), name = reader.name();
      // 開こうとした計画が一覧にないときも、選び直せるように出す
      if (name && !list.some(function (p) { return p.name === name; })) list = [{ name: name, title: name + '（見つかりません）' }].concat(list);
      $('#planPickerCtl').hidden = list.length < 2;
      sel.innerHTML = list.map(function (p) {
        return '<option value="' + fmt.esc(p.name) + '"' + (p.name === name ? ' selected' : '') + '>' + fmt.esc(p.title || p.name) + '</option>';
      }).join('');
    }

    function renderPanel(ctx) {
      ctx = ctx || context();
      var sel = ui.sel;
      if (sel && sel.kind === 'task') panel.innerHTML = panelView.taskPanel(ctx, ctx.task(sel.id), reader.build());
      else if (sel && sel.kind === 'link') panel.innerHTML = panelView.linkPanel(ctx, sel, reader.build());
      else panel.innerHTML = panelView.projectPanel(ctx, reader.build());
    }

    panel.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.go) select({ kind: 'task', id: b.dataset.go });
      else if (b.dataset.act === 'close') select(null);
      else if (b.dataset.cmd === 'export') openExport();
    });
    document.addEventListener('keydown', function (e) {
      if (shell.isModalOpen()) { if (e.key === 'Escape') shell.closeModal(); return; }
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.key === 'Escape' && ui.sel) select(null);
      else if (e.key === 'f' && !e.ctrlKey && !e.metaKey && !isHtmlView()) viewport.fit();
    });

    // ---------- 書き出し ----------
    var exportUrl = null;
    function fileName() { return (reader.name() || 'toc-network') + '.json'; }
    function openExport() {
      var json = JSON.stringify(reader.current(), null, 2);
      if (exportUrl) URL.revokeObjectURL(exportUrl); // 前に開いた分（Esc や背景で閉じたとき）を放す
      exportUrl = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      shell.openModal('JSON を書き出す',
        '<p class="help">ファイル版の「ファイル」→「JSON を読み込む」か「ファイルを開いて同期…」で開くと、計画を確定して CCPM で進められます。書き出したあとは、そのファイルが計画の正本になります（イシューとは同期しません）。</p>' +
        '<p class="help">見積のない作業は 1 日として入っています。確定する前に、ファイル版で見積を入れてください（バッファは見積から決まります）。</p>' +
        '<textarea id="exportText" readonly>' + fmt.esc(json) + '</textarea>' +
        '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button><button type="button" class="btn" data-m="copy">コピー</button>' +
        '<a class="btn primary" href="' + exportUrl + '" download="' + fmt.esc(fileName()) + '">ファイルとして保存</a></div>',
        function (m) {
          if (m === 'close') { shell.closeModal(); return; }
          if (m === 'copy') {
            var ta = $('#exportText');
            if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(function () { shell.toast('コピーしました。'); });
            else { ta.focus(); ta.select(); shell.toast('選択しました。Ctrl+C でコピーしてください。'); }
          }
        });
    }

    // ---------- 計画を読む（決まりは reader。ここは結果を見せるだけ） ----------
    function planFromUrl() {
      var m = /[?&]plan=([^&]+)/.exec(win.location.search);
      try { return m ? decodeURIComponent(m[1]) : null; } catch (e) { return null; }
    }

    /** 計画が 2 つ以上あるときと、一覧の先頭でない計画を開いたときだけ、URL に計画名を出す */
    function setUrlPlan(name) {
      if (!win.history || !win.history.replaceState) return;
      var list = reader.plans();
      var q = list.length > 1 || !list[0] || list[0].name !== name ? '?plan=' + encodeURIComponent(name) : '';
      win.history.replaceState(null, '', win.location.pathname + q);
    }

    /** 見せる計画がない。前の計画の表示を残さない */
    var empty = true; // 計画を見せていない（次に見せるときは全体が見えるようにする）
    function nothing(title, text) {
      empty = true;
      ui.sel = null;
      $('#projTitle').textContent = title;
      document.title = title + ' · TOC-CCPM（GitHub ビュー版）';
      $('#metrics').innerHTML = '';
      $('#builtAt').textContent = '';
      view.clear();
      panel.innerHTML = '<div class="pn"><p class="help">' + fmt.esc(text) + '</p></div>';
      shell.banner('warn', text, [['retry', '読み直す']], function () { shell.hideBanner(); start(); });
    }

    var NO_PLAN = 'ダッシュボードのリポジトリで計画を組み立てるワークフローを動かすか、手元なら scripts/github-plan.js で組み立ててください。組み立てられると自動で開きます。';

    /** 読んだ結果を見せる。first: 開いた・切り替えた（全体が見えるようにする） */
    function shown(r, first) {
      if (r.stale) return; // あとから始めた読み込みに追い越された
      renderPlanPicker();
      if (r.missing) { nothing('計画がありません', '計画「' + r.name + '」が見つかりません。' + NO_PLAN); return; }
      if (r.newer) {
        if (!r.again) nothing('新しい版で組み立てられた計画です', 'この計画は、このページより新しい版のツールで組み立てられています。ページを読み直してください。');
        return;
      }
      if (!r.changed && !first) { renderHeader(context()); return; } // 中身は同じ。組み立て時刻だけ直す
      shell.hideBanner();
      render({ fit: first || empty });
      if (!first) shell.toast('組み立て直した内容を取り込みました。');
      empty = false;
    }

    function failed(err) {
      nothing('計画を読めません', '計画を読めませんでした: ' + (err && err.message) + '（このページは、組み立てた計画と同じ場所から http で開きます）');
    }

    function open(name) {
      ui.sel = null;
      setUrlPlan(name);
      return reader.open(name).then(function (r) { shown(r, true); }, failed);
    }

    function start() {
      return reader.list().then(function (list) {
        var name = planFromUrl() || (list[0] && list[0].name);
        renderPlanPicker();
        if (!name) { nothing('計画がありません', '組み立てた計画がまだありません。' + NO_PLAN); return; }
        return open(name);
      }, failed);
    }

    /** 組み立て直されていれば取り込む。日付が変わっていれば描き直す（開いたまま日をまたいだとき） */
    function refresh() {
      if (document.hidden) return;
      if (!reader.name()) { reader.list().then(function (list) { if (list.length) start(); }, function () {}); return; }
      reader.refresh().then(function (r) {
        shown(r, false);
        if (reader.current() && T.dates.today() !== ui.day) render({ panel: false });
      }, function () { /* 次の回に確かめる */ });
    }

    $('#planPicker').addEventListener('change', function (e) { open(e.target.value); });
    $('#btnReload').addEventListener('click', function () {
      if (!reader.name()) { start(); return; }
      reader.refresh().then(function (r) {
        if (r.ok && !r.changed) { renderHeader(context()); shell.toast('変わっていません。イシューを直したあとは、組み立て直すと届きます。'); return; }
        shown(r, false);
      }, function (err) { shell.toast('読めませんでした: ' + (err && err.message)); });
    });
    document.addEventListener('visibilitychange', refresh);

    var app = deps.app || { version: null, reload: null };
    return {
      start: function () {
        if (app.version) $('#appVersion').textContent = '版 ' + app.version;
        start();
        win.setInterval(refresh, EVERY);
      },
      offerUpdate: function (version) {
        if (!app.reload) return;
        shell.banner('', '新しい版（' + version + '）を配りました。読み直すと使えます（今は ' + app.version + '）。', [['reload', '読み直す'], ['dismiss', 'あとで']],
          function (a) { shell.hideBanner(); if (a === 'reload') app.reload(); }, { later: true });
      }
    };
  }

  (root.Toc = root.Toc || {}).viewerController = { createViewerController: createViewerController };
})(typeof self !== 'undefined' ? self : this);
