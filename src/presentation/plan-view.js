/*
 * 表示層: ビューの描き分け（ファイル版と見るだけのページで共通）
 *
 * タブと凡例を描き、タブ・担当者の絞り込み・選択・押した所（tap）・拡大縮小と、一覧・カンバンのクリックを受け持つ。
 * ページごとに違うこと（ヘッダー・パネル・案内の文・選んだときの後始末・ファイル版だけの操作）は、引数で受け取る。
 * 画面だけの状態（ui）はページと同じものを使う。文書には入れない。
 */
(function (root) {
  'use strict';

  var T = root.Toc;

  /** ビューのタブ。アイコンだけを見せ、名前は title（マウスを重ねたとき）と aria-label（読み上げ）で伝える */
  var VIEWS = [
    { id: 'network', name: '逆算ネットワーク', icon: '<circle cx="5" cy="6" r="2"></circle><circle cx="5" cy="18" r="2"></circle><circle cx="19" cy="12" r="2.5"></circle><path d="M7 6.8 16.6 11M7 17.2l9.6-4.2"></path>' },
    { id: 'timeline', name: '日程', icon: '<rect x="4" y="5" width="16" height="15" rx="2"></rect><path d="M4 10h16M9 3v4M15 3v4"></path>' },
    { id: 'resource', name: '担当者別', icon: '<circle cx="9" cy="8" r="3"></circle><path d="M3.5 19a5.5 5.5 0 0 1 11 0M16 5.3a3 3 0 0 1 0 5.4M17.5 14.2a5.5 5.5 0 0 1 3 4.8"></path>' },
    { id: 'kanban', name: 'カンバン', icon: '<rect x="4" y="4" width="4.5" height="15" rx="1"></rect><rect x="10" y="4" width="4.5" height="10" rx="1"></rect><rect x="16" y="4" width="4.5" height="12" rx="1"></rect>' },
    { id: 'summary', name: 'サマリー', icon: '<path d="M4 20V11M10 20V5M16 20v-6M21 20H3"></path>' },
    { id: 'list', name: '一覧', icon: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"></path>' }
  ];

  function tabsHtml(view) {
    return VIEWS.map(function (v) {
      return '<button type="button" role="tab" data-view="' + v.id + '" aria-selected="' + (v.id === view) + '" title="' + v.name + '" aria-label="' + v.name + '">' +
        '<svg viewBox="0 0 24 24" aria-hidden="true">' + v.icon + '</svg></button>';
    }).join('');
  }

  /** 線の見本は図と同じ class（.edge.res・.edge.bridge）で描き、破線の間隔を CSS の 1 か所にまとめる */
  function lineSample(cls) { return '<svg class="lg-line" viewBox="0 0 24 4"><line class="edge ' + cls + '" x1="0" y1="2" x2="24" y2="2"></line></svg>'; }

  /** 凡例。見本の色と模様で伝え、文字は短い名前だけ。補足は title に入れる */
  function legendHtml() {
    return '<span title="クリティカルチェーン（線と枠の色）"><i class="lg-crit"></i>クリティカルチェーン</span>' +
      '<span title="バッファ（PB は全体、FB は合流の手前、MB は固定日のあるマイルストーンの固定日の手前）"><i class="lg-buf"></i>バッファ</span>' +
      '<span title="マイルストーン（途中の到達点。チェーン上なら枠が赤い。サマリー・日程では ◆）"><i class="lg-ms"></i>マイルストーン</span>' +
      '<span title="リソース依存（同じ担当者の作業を重ねないための順番。山崩しで付く）">' + lineSample('res') + 'リソース依存</span>' +
      '<span id="legendBridge" hidden>' + lineSample('bridge') + '完了を飛ばしたつながり</span>' +
      '<span><i class="lg-doing"></i>作業中</span>' +
      '<span title="着手可能（数字は手をつける順。左端の帯は作業中・着手可能の印）"><i class="lg-ready"></i>着手可能</span>';
  }

  /**
   * @param {object} o
   * @param {Window} o.window
   * @param {object} [o.ui]          画面だけの状態。ページと共有する。ここが受け持つ項目（view・sel・ownerFilter・kanbanLanes・
   *                                 kanbanAllDone・day）は、なければ既定値を埋める。ページだけの項目（見るだけのページの fixed など）はページが入れておく
   * @param {function} o.current     今の計画（まだなければ null。描かない）
   * @param {function} o.analysis    今の計算
   * @param {function} o.renderHeader (ctx) 上部（題名・指標）
   * @param {function} o.renderPanel  (ctx) 右のパネル
   * @param {function} o.networkHint (ctx) ネットワーク図の下に出す案内の HTML（ほかのビューの案内はここで持つ）
   * @param {function} [o.unestimated] () 見積がなく仮の日数で計算している作業の id の配列（見るだけのページ。省くと空）
   * @param {function} [o.beforeView]  (ctx) 描き分ける前（ファイル版の山崩しの切り替えなど）
   * @param {function} [o.afterRender] (ctx) 描いたあと（ファイル版の閲覧・編集の切り替え、元に戻すなど）
   * @param {function} [o.onSelect]    (sel) 選んだとき、描く前（ファイル版の追加の入力欄をたたむなど）
   * @param {function} [o.tapFirst]    (target) 押した所を選ぶより先に扱う。扱ったら true（ファイル版の「前工程を追加」）
   */
  function createPlanView(o) {
    var win = o.window, document = win.document;
    var ui = o.ui || {};
    // hideDone: ネットワーク図で完了を隠す。覚えておかない（開き直したら、いつも全部を見せる）
    // timeScale: 日程・担当者別・サマリーの横の縮尺（day / week / month）。ビューを切り替えても保つ
    var DEFAULTS = { view: 'network', sel: null, ownerFilter: null, hideDone: false, kanbanLanes: false, kanbanAllDone: false, day: null, timeScale: 'day' };
    Object.keys(DEFAULTS).forEach(function (k) { if (!(k in ui)) ui[k] = DEFAULTS[k]; });
    var $ = function (s, r) { return (r || document).querySelector(s); };
    var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
    var fmt = T.format;

    $('.tabs').innerHTML = tabsHtml(ui.view);
    $('.legend').innerHTML = legendHtml();
    var svg = $('#canvas'), layer = $('#viewport'), listView = $('#listView'), kanbanView = $('#kanbanView');
    var viewport = T.viewport.createViewport(svg, layer, $('#stage'), tap);
    var positions = {};

    /** 図ではなく HTML で描くビュー（拡大縮小しない） */
    function isHtmlView() { return ui.view === 'list' || ui.view === 'kanban'; }

    /** 図のビューの下に出す案内。ビューの意味の説明はどちらのページでも同じ。山崩しの有無は計算から書き分ける */
    function hintOf(view, ctx) {
      if (view === 'network') return o.networkHint(ctx);
      var leveled = ctx.an.leveling;
      if (view === 'summary') return 'ゴールはクリティカルチェーンとプロジェクトバッファを 1 本に、チェーンに合流するマイルストーンは合流バッファとつなげて示します。固定日のあるマイルストーンは、固定日の手前にマイルストーンバッファを置きます（合流が ◆ の後ろで、マイルストーンバッファより前に来るなら、合流からそこまでの破線が固定日までの余裕）。線がバッファに食い込んだ分が消費です。';
      if (view === 'resource') return '担当者ごとに' + (leveled ? '、山崩しした' : '') + '作業を並べています。同じ時期に重なる作業は段を分けて積み、重なっている日は赤い帯で示します。';
      return (leveled ? '山崩しした日程です。' : '山崩しをしていない日程です。') +
        '前工程がそろう最も遅い日程（ALAP）に並べ、合流する作業は合流バッファの分だけ前倒ししています。下の負荷グラフの赤は、担当者の作業が重なっている日です。';
    }

    /** 計画を見せていないとき（見つからない・読めない）に、前の計画の図・一覧・カンバンを残さない */
    function clear() {
      layer.innerHTML = '';
      listView.innerHTML = '';
      kanbanView.innerHTML = '';
    }

    function context() {
      var network = ui.view === 'network'; // 担当者の絞り込みと完了を隠すのは、ネットワーク図だけ
      return T.viewContext.createViewContext(o.current(), o.analysis(), ui.sel, T.dates.today(), network ? ui.ownerFilter : null, {
        hideDone: network && ui.hideDone, timeScale: ui.timeScale, unestimated: o.unestimated ? o.unestimated() : []
      });
    }

    function render(opts) {
      opts = opts || {};
      var doc = o.current();
      if (!doc) return;
      ui.day = T.dates.today();
      if (ui.sel && ui.sel.kind === 'task' && !T.project.findTask(doc, ui.sel.id)) ui.sel = null;
      if (ui.sel && ui.sel.kind === 'link' && !T.network.hasLink(doc, ui.sel.from, ui.sel.to)) ui.sel = null;
      // 消えた担当者の絞り込みは外す。担当者がいなくなれば絞り込み自体を外す（選んだまま隠れると解除できない）
      if (ui.ownerFilter && (!doc.members.length ||
        ui.ownerFilter !== T.viewContext.OWNER_NONE && !doc.members.some(function (m) { return m.id === ui.ownerFilter; }))) ui.ownerFilter = null;
      var ctx = context();
      o.renderHeader(ctx);
      renderView(ctx, opts.fit);
      if (opts.panel !== false) o.renderPanel(ctx);
      if (o.afterRender) o.afterRender(ctx);
    }

    function renderView(ctx, fit) {
      $$('.tabs [data-view]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.view === ui.view)); });
      var isList = isHtmlView();
      svg.toggleAttribute('hidden', isList); // SVG 要素には hidden プロパティがない
      listView.hidden = ui.view !== 'list';
      kanbanView.hidden = ui.view !== 'kanban';
      $('#zoomCtl').hidden = isList;
      $('#scaleCtl').hidden = isList || ui.view === 'network';
      $$('#scaleCtl [data-scale]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.scale === ui.timeScale)); });
      if (o.beforeView) o.beforeView(ctx);
      renderOwnerFilter(ctx.doc);
      $('#hideDoneCtl').hidden = ui.view !== 'network';
      $('#hideDoneCtl').classList.toggle('on', !!ui.hideDone);
      $('#hideDone').checked = !!ui.hideDone;
      $('#legendBridge').hidden = ui.view !== 'network' || !ui.hideDone;
      $('#jumpCtl').hidden = ui.view !== 'network';
      if (ui.view !== 'network') $('#jumpMsg').textContent = ''; // 戻ったときに前の「ありません」を残さない
      var hint = $('#stageHint');
      hint.hidden = isList || win.matchMedia('(hover: none)').matches;
      if (ui.view === 'list') { listView.innerHTML = T.listView.render(ctx); return; }
      if (ui.view === 'kanban') {
        // 作り直すとカードが入れ替わるので、キーボードで選んでいたカードにフォーカスを戻す（戻さないと body に落ちて場所を見失う）
        var scroll = kanbanView.scrollTop, a = document.activeElement;
        var focused = a && a.closest && kanbanView.contains(a) && a.closest('.kb-card') ? a.closest('.kb-card').dataset.node : null;
        kanbanView.innerHTML = T.kanbanView.render(ctx, ui);
        kanbanView.scrollTop = scroll;
        if (focused) {
          var card = $$('.kb-card', kanbanView).filter(function (c) { return c.dataset.node === focused; })[0];
          if (card) card.focus({ preventScroll: true });
        }
        return;
      }
      var out;
      if (ui.view === 'network') {
        out = T.networkView.render(ctx, ui);
        positions = out.pos;
        $('#hideDoneCount').textContent = !ui.hideDone ? '' :
          '（' + out.hidden + ' 件' + (out.keptDone ? '。選んでいる ' + out.keptDone + ' 件は出しています' : '') + '）';
      } else if (ui.view === 'summary') out = T.summaryView.render(ctx);
      else if (ui.view === 'resource') out = T.resourceView.render(ctx);
      else out = T.timelineView.render(ctx);
      hint.innerHTML = hintOf(ui.view, ctx);
      layer.innerHTML = out.svg;
      viewport.show(ui.view, out.bounds, fit);
    }

    /**
     * ネットワーク図の担当者の絞り込み（消えた担当者の選択は render で外している）。
     * 件数は終わっていない作業の数（「残り」）。選ぶと完了した作業も含めて濃くする。
     * 中身が変わったときだけ作り直す（開いているプルダウンを、取り込みや保存の描き直しで閉じないように）。
     */
    function renderOwnerFilter(doc) {
      var NONE = T.viewContext.OWNER_NONE, sel = $('#ownerFilter');
      $('#ownerFilterCtl').classList.toggle('on', !!ui.ownerFilter);
      $('#ownerFilterCtl').hidden = ui.view !== 'network' || !doc.members.length;
      if ($('#ownerFilterCtl').hidden) return;
      var left = {}, unowned = 0;
      doc.tasks.forEach(function (t) {
        if (t.kind !== 'task') return;
        if (!t.ownerId) unowned++;
        if (t.status !== 'done') { var k = t.ownerId || NONE; left[k] = (left[k] || 0) + 1; }
      });
      var opts = [['', 'すべて']].concat(doc.members.map(function (m) { return [m.id, m.name + '（残り ' + (left[m.id] || 0) + '）']; }));
      if (unowned || ui.ownerFilter === NONE) opts.push([NONE, '担当未定（残り ' + (left[NONE] || 0) + '）']);
      var html = opts.map(function (x) {
        return '<option value="' + fmt.esc(x[0]) + '"' + ((ui.ownerFilter || '') === x[0] ? ' selected' : '') + '>' + fmt.esc(x[1]) + '</option>';
      }).join('');
      if (sel.dataset.html !== html && document.activeElement !== sel) { sel.innerHTML = html; sel.dataset.html = html; }
    }

    // ---------- 選ぶ ----------
    function select(sel) {
      ui.sel = sel;
      if (o.onSelect) o.onSelect(sel);
      render();
      if (sel && sel.kind === 'task') reveal(sel.id);
    }

    /** ネットワーク図で、作業の箱が見えるところまで動かす */
    function reveal(id) {
      if (ui.view !== 'network' || !positions[id]) return;
      var p = positions[id];
      viewport.reveal(p.x, p.y, T.networkView.NODE_W, T.networkView.NODE_H);
    }

    /**
     * 番号（「45」「#45」）の箱を選んで、画面の中に出す（ネットワーク図だけ）。
     * 完了を隠していても、選んだものは隠さずに出す（network-view の withoutDone）ので、そのまま選べる。
     * @returns {string} 'shown'（選んだ）・'missing'（その番号がない）・'invalid'（番号の形でない）・'empty'
     */
    function jump(text) {
      var doc = o.current(), msg = $('#jumpMsg');
      if (!doc) return 'empty';
      if (!String(text || '').trim()) { msg.textContent = ''; return 'empty'; }
      var no = T.project.parseNo(text);
      if (no === null) { msg.textContent = '#45 のように番号で入れてください'; return 'invalid'; }
      var t = T.project.findByNo(doc, no);
      if (!t) { msg.textContent = '#' + no + ' はありません'; return 'missing'; }
      msg.textContent = '';
      select({ kind: 'task', id: t.id });
      return 'shown';
    }

    function tap(target) {
      if (!target.closest) target = target.parentNode;
      if (o.tapFirst && o.tapFirst(target)) return;
      var n = target.closest('[data-node]');
      if (n) { select({ kind: 'task', id: n.getAttribute('data-node') }); return; }
      var rc = target.closest('.res-cell[data-ids]');
      if (rc) { select({ kind: 'task', id: rc.getAttribute('data-ids').split(',')[0] }); return; }
      var e = target.closest('[data-edge]');
      if (e) {
        var parts = e.getAttribute('data-edge').split('>');
        select({ kind: 'link', from: parts[0], to: parts[1] });
        return;
      }
      if (ui.sel) select(null);
    }

    $('#zoomCtl').addEventListener('click', function (e) {
      var b = e.target.closest('[data-zoom]');
      if (!b) return;
      if (b.dataset.zoom === 'fit') viewport.fit();
      else viewport.zoom(b.dataset.zoom === 'in' ? 1.2 : 1 / 1.2);
    });
    // 横の縮尺を変えたら、全体が見えるようにする（幅が大きく変わるので、今の位置を保っても意味がない）
    $('#scaleCtl').addEventListener('click', function (e) {
      var b = e.target.closest('[data-scale]');
      if (!b || b.dataset.scale === ui.timeScale) return;
      ui.timeScale = b.dataset.scale;
      render({ panel: false, fit: true });
    });
    var jumpNo = $('#jumpNo');
    jumpNo.addEventListener('keydown', function (e) {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (jump(jumpNo.value) === 'shown') jumpNo.select(); // 続けて別の番号を打てるように、入力欄に残る
      } else if (e.key === 'Escape') { jumpNo.value = ''; $('#jumpMsg').textContent = ''; if (jumpNo.blur) jumpNo.blur(); }
    });
    jumpNo.addEventListener('input', function () { $('#jumpMsg').textContent = ''; });
    // 「/」か「#」で番号の入力欄へ（入力中・窓を開いているとき・ほかのビューでは何もしない）
    document.addEventListener('keydown', function (e) {
      // Alt（Option）は見ない。Option+3 で「#」を打つキー配置があるため（Windows の AltGr は ctrlKey も立つので外れる）
      if ((e.key !== '/' && e.key !== '#') || e.ctrlKey || e.metaKey) return;
      var el = e.target;
      if (el && (/INPUT|TEXTAREA|SELECT/.test(el.tagName) || el.isContentEditable)) return;
      if (ui.view !== 'network' || $('#jumpCtl').hidden || document.querySelector('.modal-back:not([hidden])')) return;
      e.preventDefault();
      jumpNo.value = e.key === '#' ? '#' : jumpNo.value;
      jumpNo.focus();
      if (e.key === '/') jumpNo.select();
    });
    $('.tabs').addEventListener('click', function (e) {
      var b = e.target.closest('[data-view]');
      if (!b || b.dataset.view === ui.view) return;
      ui.view = b.dataset.view;
      render({ panel: false });
      if (ui.sel && ui.sel.kind === 'task') reveal(ui.sel.id);
    });
    $('#hideDone').addEventListener('change', function (e) {
      ui.hideDone = !!e.target.checked;
      render({ panel: false, fit: true }); // 箱の並びが変わるので、全体が見えるようにする
    });
    $('#ownerFilter').addEventListener('change', function (e) {
      ui.ownerFilter = e.target.value || null;
      if (ui.sel) ui.sel = null; // 選択の強調より絞り込みを見せる
      render();
    });
    listView.addEventListener('click', function (e) {
      var tr = e.target.closest('[data-node]');
      if (tr) select({ kind: 'task', id: tr.getAttribute('data-node') });
    });
    kanbanView.addEventListener('click', function (e) {
      var b = e.target.closest('[data-go], [data-act], [data-node]');
      if (!b) return;
      if (b.dataset.go) { select({ kind: 'task', id: b.dataset.go }); return; }
      if (b.dataset.act === 'kanbanAllDone') { ui.kanbanAllDone = true; render({ panel: false }); return; }
      if (b.dataset.node) select({ kind: 'task', id: b.dataset.node });
    });
    kanbanView.addEventListener('keydown', function (e) {
      var card = e.target.closest && e.target.closest('.kb-card');
      if (card && (e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); e.stopPropagation(); select({ kind: 'task', id: card.dataset.node }); }
    });
    kanbanView.addEventListener('change', function (e) {
      if (e.target.id === 'kbLanes') { ui.kanbanLanes = e.target.checked; render({ panel: false }); }
    });
    var resizeTimer = null;
    win.addEventListener('resize', function () {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () { if (!isHtmlView()) viewport.reapply(); }, 100);
    });

    return { render: render, select: select, jump: jump, reveal: reveal, clear: clear, context: context, isHtmlView: isHtmlView, viewport: viewport };
  }

  (root.Toc = root.Toc || {}).planView = { createPlanView: createPlanView, VIEWS: VIEWS, tabsHtml: tabsHtml, legendHtml: legendHtml };
})(typeof self !== 'undefined' ? self : this);
