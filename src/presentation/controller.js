/*
 * 表示層: コントローラー
 *
 * 画面の出来事（クリック・入力・キー操作）をユースケースの呼び出しに変え、
 * ユースケースから変更の知らせを受けたら描き直す。
 * 画面だけの状態（どの表示か、何を選んでいるか）はここで持ち、文書には入れない。
 */
(function (root) {
  'use strict';

  var T = root.Toc;

  /**
   * @param {object} deps
   * @param {object} deps.service   アプリケーション層のプロジェクトサービス
   * @param {object} deps.sync      アプリケーション層の同期サービス
   * @param {object} [deps.backups] アプリケーション層の以前の版の控え
   * @param {object} deps.fileSync  アプリケーション層のファイル同期（開く・新しく保存・つなぎ直す・最近のファイル）
   * @param {function} deps.sample  サンプル文書を作る
   * @param {Window} deps.window
   * @param {function} [deps.tabUrl] そのファイル（最近のファイルの id）を新しいタブで開くアドレス。なければ新しいタブで開く操作を出さない
   */
  function createController(deps) {
    var service = deps.service, sync = deps.sync, fileSync = deps.fileSync, win = deps.window, document = win.document;
    var $ = function (s, r) { return (r || document).querySelector(s); };
    var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
    var fmt = T.format, inspector = T.inspector;

    var svg = $('#canvas'), panel = $('#panel'), kanbanView = $('#kanbanView');
    var shell = T.shell.createShell(document);
    var rosterWatch = deps.rosterWatch || null; // 名簿を読み、見張る（アプリケーション層の roster-watch-service。なければ名簿を扱わない）
    /** 名簿の様子（roster-watch-service の status） */
    function rosterStatus() { return rosterWatch ? rosterWatch.status() : { mode: 'none', name: '', source: undefined }; }

    // 画面だけの状態。ここに書くのはファイル版だけの項目（ビュー・選択・絞り込みなどは plan-view が埋める）
    var ui = { newPredOf: null, newSuccOf: null, addingOwner: false };
    var downloads = null;

    // ---------- 閲覧モードと編集モード ----------
    // 閲覧モードではデータを変える操作をすべて止める（本当の歯止めは service。ここは知らせて、入口を閉じる）
    var lastModeToast = 0;
    function readOnly() { return service.isReadOnly(); }
    /** 編集できれば true。閲覧モードなら知らせて false */
    function canEdit() {
      if (!readOnly()) return true;
      var now = Date.now();
      if (now - lastModeToast > 2500) {
        lastModeToast = now;
        shell.toast(inspector.VIEW_ONLY_NOTE);
      }
      return false;
    }
    function setMode(edit) {
      service.setReadOnly(!edit);
      if (edit) shell.toast('編集モードにしました。終わったら「閲覧」に戻すと、うっかり変える心配がありません。');
    }
    function renderMode() {
      var ro = readOnly();
      document.body.classList.toggle('mode-view', ro);
      document.body.classList.toggle('mode-edit', !ro);
      $$('#modeToggle [data-mode]').forEach(function (b) { b.setAttribute('aria-pressed', String((b.dataset.mode === 'view') === ro)); });
      $('#projName').readOnly = ro;
    }
    $('#modeToggle').addEventListener('click', function (e) {
      var b = e.target.closest('[data-mode]');
      if (b && !reloading) setMode(b.dataset.mode === 'edit');
    });

    // ---------- 描画（描き分け・選択・押した所は、見るだけのページと共通の plan-view） ----------
    /** ネットワーク図の案内（閲覧と編集で操作が違う）。ほかのビューの案内は plan-view が持つ */
    function networkHint() {
      return readOnly() ?
        '閲覧モードです。タスクや線を選ぶと、つながりと詳細を見られます。ドラッグで移動、<kbd>Ctrl</kbd>+ホイールで拡大縮小。変えるときは右上の「編集」へ。' :
        'ゴールから左へ遡ります。タスクを選んで <kbd>Enter</kbd> で前工程を追加（<kbd>Shift</kbd>+<kbd>Enter</kbd> で後工程を追加）、線を選んで <kbd>Enter</kbd> で間に挿入、<kbd>Delete</kbd> で削除。ドラッグで移動、<kbd>Ctrl</kbd>+ホイールで拡大縮小。';
    }
    var view = T.planView.createPlanView({
      window: win, ui: ui,
      current: function () { return service.current(); },
      analysis: function () { return service.analysis(); },
      renderHeader: renderHeader, renderPanel: renderPanel, networkHint: networkHint,
      beforeView: function (ctx) {
        $('#levelCtl').hidden = ui.view !== 'timeline' && ui.view !== 'resource';
        $('#levelToggle').checked = ctx.doc.project.leveling !== false;
      },
      afterRender: function () {
        renderMode();
        $('#btnUndo').disabled = !service.canUndo();
        $('#btnRedo').disabled = !service.canRedo();
      },
      onSelect: function () { ui.newPredOf = null; ui.newSuccOf = null; ui.addingOwner = false; },
      tapFirst: function (target) {
        var add = target.closest('[data-add-pred], [data-add-succ]');
        if (add) addFrom(add);
        return !!add;
      }
    });
    var viewport = view.viewport, render = view.render, select = view.select, reveal = view.reveal, context = view.context, isHtmlView = view.isHtmlView;

    function renderHeader(ctx) {
      var name = $('#projName');
      if (document.activeElement !== name) name.value = ctx.doc.project.name;
      document.title = ctx.doc.project.name + ' · AI エージェントと進める TOC-CCPM';
      $('#metrics').innerHTML = T.header.metrics(ctx.an);
    }

    function storageInfo() {
      return sync.remoteInfo() || { kind: 'browser', label: '' };
    }

    function renderPanel(ctx) {
      ctx = ctx || context();
      var sel = ui.sel;
      if (sel && sel.kind === 'task') panel.innerHTML = inspector.taskPanel(ctx, ctx.task(sel.id), ui);
      else if (sel && sel.kind === 'link') panel.innerHTML = inspector.linkPanel(ctx, sel);
      else panel.innerHTML = inspector.projectPanel(ctx, ui, { rosterNote: T.membersWindow.note(ctx.doc, rosterStatus()) });
      if (readOnly()) lockPanel();
      $$('textarea.odsc-item', panel).forEach(fitHeight);
    }
    /** 入力欄の高さを中身に合わせる（CSS の field-sizing に対応していないブラウザのため） */
    var fieldSizing = !!(win.CSS && win.CSS.supports && win.CSS.supports('field-sizing', 'content'));
    function fitHeight(el) {
      if (fieldSizing) return;
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + el.offsetHeight - el.clientHeight + 'px'; // 枠線の分を足す（border-box）
    }

    /** 閲覧モードのパネル: 見る・移る操作（閉じる、前工程や後工程を開く、書き出し、担当者と名簿の窓、名簿を読み直す）だけ残し、入力と変更のボタンを止める */
    var VIEW_COMMANDS = { 'export': true, members: true, rosterReload: true };
    function viewOnly(el) {
      var ds = el.dataset;
      return !!(ds.go || ds.act === 'close' || VIEW_COMMANDS[ds.cmd]);
    }
    function lockPanel() {
      $$('input, textarea, select, button', panel).forEach(function (el) { if (!viewOnly(el)) el.disabled = true; });
      var head = $('.pn-head', panel);
      if (head && !$('.pn-mode', panel)) head.insertAdjacentHTML('afterend', '<p class="pn-mode">' + inspector.VIEW_ONLY_NOTE + '</p>');
    }

    /**
     * パネルの中でマウス（指）を押している間は、入力を終えたことによる描き直しを、押した操作のあとまで待たせる。
     * 入力欄から別のボタンやチェックへ移るとき、先に描き直すと押した先が消えて、クリックが効かなくなるため
     * （ボタンにフォーカスが移らないブラウザもあるので、フォーカスの行き先では決めない）
     */
    var pressing = false, renderAfterPress = false;
    panel.addEventListener('pointerdown', function (e) {
      // プルダウンは開いている間 pointerup が届かないことがあり、待たせると開いた一覧を描き直しで閉じてしまうので待たせない
      pressing = e.button === 0 && !e.target.closest('select');
    }, true);
    /** 押す操作が終わった（離した・取り消した・右クリックのメニュー・ウィンドウを離れた）。待たせた描き直しをする */
    function released() {
      if (!pressing) return;
      pressing = false;
      // click・change はこのあと同じ流れで届くので、描き直しはそのあと
      setTimeout(function () {
        if (!renderAfterPress) return;
        renderAfterPress = false;
        // 押した先が入力欄・プルダウンなら、そこで入力が始まっているので描き直さない（入力を終えたときに描き直す）
        var a = document.activeElement;
        if (!(panel.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.type !== 'checkbox')) renderPanel();
      }, 0);
    }
    document.addEventListener('pointerup', released, true);
    document.addEventListener('pointercancel', released, true);
    document.addEventListener('contextmenu', released, true);
    win.addEventListener('blur', released);

    service.subscribe(function (change) {
      // 入力中はパネルを描き直さない（カーソルが飛ばないように）
      var hold = change.quiet && (panel.contains(document.activeElement) || pressing);
      if (hold && pressing) renderAfterPress = true;
      render({ panel: !service.isEditing() && !hold });
      renderMembers();
      if (change.reason === 'remote') {
        shell.toast('ほかの人の変更を取り込みました。');
        showFixes(change.fixes);
      }
    });

    /** 読み込みで直した内容（壊れたつながり・重なった ID など）を知らせる。外で書き換えたファイルを取り込んだときに、何が落ちたか分かるように */
    function showFixes(fixes) {
      if (!fixes || !fixes.length) return;
      shell.banner('warn', '読み込むときに、データの壊れていたところを ' + fixes.length + ' 件直しました（保存すると直した内容になります）。',
        [['detail', '内容を見る'], ['dismiss', '閉じる']],
        function (a) {
          shell.hideBanner();
          if (a !== 'detail') return;
          shell.openModal('読み込むときに直したところ',
            '<ul class="fix-list">' + fixes.map(function (f) { return '<li>' + fmt.esc(f.text) + '</li>'; }).join('') + '</ul>' +
            '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button></div>',
            function () { shell.closeModal(); });
        });
    }

    // ---------- 選択と操作 ----------
    function focusTitle() {
      var el = $('#f-title');
      if (el) { el.focus(); el.select(); }
    }

    function report(result) {
      if (result && result.ok === false && result.reason) shell.toast(result.reason);
      return result;
    }

    /** つないだあと: 遠回りでも届くようになったつながりがあれば知らせる（削除のつなぎ直しと同じ「ほかの道で届く線は要らない」規則） */
    function linked(r) {
      if (!r || !r.ok) return report(r);
      if (!r.redundant || !r.redundant.length) return r;
      var doc = service.current(), no = function (id) { var t = T.project.findTask(doc, id); return t ? '#' + t.no : id; };
      var l = r.redundant[0];
      shell.toast('つながり ' + no(l.from) + ' → ' + no(l.to) + ' は ' + l.via.slice(1, -1).map(no).join(' → ') + ' を通っても届くので、なくても同じです' +
        (r.redundant.length > 1 ? '（ほか ' + (r.redundant.length - 1) + ' 本）' : '') + '。何も選ばずに右の「不要なつながりを外す」で外せます。');
      return r;
    }

    function addPredecessor(id) {
      if (!canEdit()) return;
      var r = service.addPredecessor(id);
      if (!r.ok) return report(r);
      ui.sel = { kind: 'task', id: r.task.id };
      ui.newPredOf = id;
      ui.newSuccOf = null;
      ui.addingOwner = false;
      render();
      reveal(r.task.id);
      focusTitle();
    }

    /** 選んだタスクの後工程となる新しいタスクを足す */
    function addSuccessor(id) {
      if (!canEdit()) return;
      var r = service.addSuccessor(id);
      if (!r.ok) return report(r);
      ui.sel = { kind: 'task', id: r.task.id };
      ui.newPredOf = null;
      ui.newSuccOf = id;
      ui.addingOwner = false;
      render();
      reveal(r.task.id);
      focusTitle();
    }

    /** ノードの＋ボタンから: 左は前工程、右は後工程を足す */
    function addFrom(btn) {
      if (btn.hasAttribute('data-add-pred')) addPredecessor(btn.getAttribute('data-add-pred'));
      else addSuccessor(btn.getAttribute('data-add-succ'));
    }

    /** 選んだつながりの間にタスクを挿入する */
    function insertOnLink(sel) {
      if (!canEdit()) return;
      var r = service.insertTask(sel.from, sel.to);
      if (!r.ok) return report(r);
      ui.sel = { kind: 'task', id: r.task.id };
      ui.newPredOf = null;
      ui.newSuccOf = null;
      ui.addingOwner = false;
      render();
      reveal(r.task.id);
      focusTitle();
    }

    function addFree(kind) {
      if (!canEdit()) return;
      var r = kind === 'goal' ? service.addGoal() : kind === 'milestone' ? service.addMilestone() : service.addTask({});
      ui.sel = { kind: 'task', id: r.task.id };
      render();
      reveal(r.task.id);
      focusTitle();
    }

    /** 遠回りでも届くつながりをまとめて外す */
    function tidyLinks() {
      if (!canEdit()) return;
      var r = service.removeRedundantLinks();
      render();
      shell.toast(r.removed.length ? 'つながりを ' + r.removed.length + ' 本外しました。元に戻すで戻せます。' : '外せるつながりはありません。');
    }

    /** 選んだ作業を直列 / 並列に分ける。分けた 1 つめ（元の作業）を選んだままにする */
    function splitSelection(mode) {
      var sel = ui.sel, count = $('#f-splitCount');
      if (!sel || !canEdit()) return;
      var r = service.splitTask(sel.id, mode, { count: count ? Number(count.value) : 2 });
      if (!r.ok) return report(r);
      render();
      shell.toast((mode === 'serial' ? '直列' : '並列') + 'に ' + r.tasks.length + ' つに分けました（' + r.tasks.map(function (t) { return '#' + t.no; }).join('・') +
        '）。それぞれのタイトルと見積を直してください。元に戻すで戻せます。');
    }

    /** otherId を keepId にまとめる */
    function mergeInto(keepId, otherId) {
      var r = service.mergeTasks(keepId, otherId);
      if (!r.ok) { report(r); renderPanel(); return; }
      shell.toast('「' + r.merged + '」をまとめました。見積は足し合わせています。' +
        (r.redundant.length ? '遠回りでも届くつながりが ' + r.redundant.length + ' 本できました（何も選ばずに右の「不要なつながりを外す」で外せます）。' : '') + '元に戻すで戻せます。');
    }

    function deleteSelection() {
      var sel = ui.sel;
      if (!sel || !canEdit()) return;
      if (sel.kind === 'task') {
        var r = service.removeTask(sel.id);
        if (!r.ok) return report(r);
        ui.sel = r.next ? { kind: 'task', id: r.next } : null;
        render();
        shell.toast('「' + r.title + '」を削除しました。' + (r.bridged.length ? '前後を ' + r.bridged.length + ' 本つなぎ直しました。' : '') + '元に戻すで戻せます。');
      } else {
        service.unlink(sel.from, sel.to);
        ui.sel = null;
        render();
      }
    }

    svg.addEventListener('dblclick', function (e) {
      if (e.target.closest && e.target.closest('[data-node]')) focusTitle();
    });
    svg.addEventListener('keydown', function (e) {
      var add = e.target.closest && e.target.closest('[data-add-pred], [data-add-succ]');
      if (add && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); addFrom(add); }
    });
    $('#levelToggle').addEventListener('change', function (e) { setLeveling(e.target.checked); });

    function setLeveling(on) {
      if (!canEdit()) { $('#levelToggle').checked = service.current().project.leveling !== false; return; }
      service.setLeveling(on);
      var n = service.analysis().overloads.length;
      shell.toast(on ? '山崩しをしました。同じ担当者の作業が重ならないように並べ直しています。' :
        '山崩しを外しました。' + (n ? '作業が重なっている所が ' + n + ' か所あります（負荷グラフの赤）。' : '重なっている所はありません。'));
    }


    // ---------- カンバン ----------
    var dragId = null;
    kanbanView.addEventListener('dragstart', function (e) {
      var card = e.target.closest('.kb-card');
      if (!card) return;
      if (!canEdit()) { e.preventDefault(); return; }
      dragId = card.dataset.node;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragId);
      card.classList.add('dragging');
    });
    kanbanView.addEventListener('dragend', function () {
      dragId = null;
      $$('.kb-card.dragging, .kb-col.drop', kanbanView).forEach(function (x) { x.classList.remove('dragging', 'drop'); });
    });
    kanbanView.addEventListener('dragover', function (e) {
      var col = e.target.closest('.kb-col');
      if (!col || !dragId) return;
      e.preventDefault();
      $$('.kb-col.drop', kanbanView).forEach(function (x) { if (x !== col) x.classList.remove('drop'); });
      col.classList.add('drop');
    });
    kanbanView.addEventListener('drop', function (e) {
      var col = e.target.closest('.kb-col');
      if (!col || !dragId) return;
      e.preventDefault();
      moveCard(dragId, col.dataset.status);
    });
    /** カードを落とした列に合わせて状態を変える。待ち・着手可能はどちらも未着手 */
    function moveCard(id, status) {
      if (!canEdit()) return;
      var t = T.project.findTask(service.current(), id);
      if (!t || t.status === status) return;
      var ctx = context(), wait = (ctx.an.tasks[id] && ctx.an.tasks[id].waitingOn) || []; // 循環していれば判定しない
      service.updateTask(id, { status: status });
      var names = { todo: '未着手', doing: '作業中', done: '完了' };
      shell.toast('「' + T.project.taskRef(t) + '」を' + names[status] + 'にしました。' +
        (status !== 'todo' && wait.length ? '前工程 ' + wait.map(function (p) { return '#' + ctx.task(p).no; }).join(' ') + ' がまだ終わっていません。' : ''));
    }

    // ---------- パネルの入力 ----------
    var TASK_FIELDS = { 'f-title': 'title', 'f-dur': 'duration', 'f-rem': 'remaining', 'f-act': 'actual', 'f-started': 'startedOn', 'f-finished': 'finishedOn', 'f-note': 'note', 'f-objective': 'objective', 'f-fixed': 'fixedOn' };
    var NO_EDIT = { 'f-owner-new': true };

    panel.addEventListener('focusin', function (e) {
      // ODSC の文は入力中を編集中にし、ほかの人の変更の取り込みを待たせる
      if (/INPUT|TEXTAREA/.test(e.target.tagName) && !NO_EDIT[e.target.id] && !e.target.classList.contains('odsc-met')) service.beginEdit();
    });
    panel.addEventListener('focusout', function (e) {
      if (!/INPUT|TEXTAREA/.test(e.target.tagName)) return;
      service.endEdit();
      $('#btnUndo').disabled = !service.canUndo();
      // 状態によって出す欄が変わるので、入力を終えたらパネルを描き直す（パネルの中を押している間は押した操作のあと）
      setTimeout(function () {
        if (pressing) renderAfterPress = true;
        else if (!panel.contains(document.activeElement)) renderPanel();
      }, 0);
    });

    panel.addEventListener('input', function (e) {
      if (e.target.classList.contains('odsc-item')) fitHeight(e.target);
      if (readOnly()) return;
      var el = e.target, id = ui.sel && ui.sel.kind === 'task' ? ui.sel.id : null;
      if (id && TASK_FIELDS[el.id]) {
        if (el.id === 'f-dur' && el.value === '') return;
        var patch = {};
        patch[TASK_FIELDS[el.id]] = el.value;
        service.updateTask(id, patch);
      }
    });

    panel.addEventListener('change', function (e) {
      if (readOnly()) { renderPanel(); return; }
      var el = e.target, id = ui.sel && ui.sel.id;
      if (el.id === 'f-owner') {
        if (el.value === inspector.NEW_OWNER) {
          ui.addingOwner = true;
          renderPanel();
          $('#f-owner-new').focus();
        } else {
          ui.addingOwner = false;
          service.updateTask(id, { ownerId: el.value || null });
        }
      } else if (el.id === 'f-linkPred' && el.value) {
        linked(service.link(el.value, id));
      } else if (el.id === 'f-linkSucc' && el.value) {
        linked(service.link(id, el.value));
      } else if (el.id === 'f-merge' && el.value) {
        mergeInto(id, el.value);
      } else if (el.classList.contains('odsc-item')) {
        commitOdscItem(el);
      } else if (el.classList.contains('odsc-met')) {
        if (!report(editOdsc(el, { type: 'met', met: el.checked })).ok) renderPanel();
      }
    });

    // ---------- プロジェクト設定（ファイルメニューから開く窓） ----------
    var SETTING_NO_EDIT = { 'p-level': true, 'p-weekends': true, 'p-national': true };
    function openSettings() {
      shell.openModal('プロジェクト設定', inspector.settingsForm(context(), readOnly()) +
        '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button></div>',
        function (m) { if (m === 'close') shell.closeModal(); });
    }
    var modalBody = $('#modalBody');
    function inSettings(el) { return !!el.closest('.settings'); }
    // 文字の入力は、入力中を編集中にして 1 回分の履歴にする（パネルの入力欄と同じ）
    modalBody.addEventListener('focusin', function (e) {
      var el = e.target;
      if (inSettings(el) && /INPUT|TEXTAREA/.test(el.tagName) && !SETTING_NO_EDIT[el.id]) service.beginEdit();
    });
    modalBody.addEventListener('focusout', function (e) {
      if (!inSettings(e.target) || !/INPUT|TEXTAREA/.test(e.target.tagName)) return;
      service.endEdit();
      $('#btnUndo').disabled = !service.canUndo();
    });
    modalBody.addEventListener('input', function (e) {
      var el = e.target;
      if (!inSettings(el) || readOnly()) return;
      if (el.id === 'p-start') service.setStartDate(el.value);
      else if (el.id === 'p-ratio' && el.value !== '') service.setBufferRatio(Number(el.value) / 100);
    });
    modalBody.addEventListener('change', function (e) {
      var el = e.target;
      if (!inSettings(el) || readOnly()) return;
      if (el.id === 'p-level') setLeveling(el.checked);
      else if (el.id === 'p-weekends' || el.id === 'p-national') service.setNonWorking(el.id === 'p-weekends' ? { weekends: el.checked } : { national: el.checked });
      else if (el.id === 'p-extra') {
        service.setNonWorking({ extra: el.value });
        if (T.calendar.invalidExtra(el.value).length) shell.toast('日付として読めない行を外しました。「2026-12-29」か「2026-12-29〜2027-01-03」の形で書いてください。');
      }
    });

    // ---------- 担当者と名簿（ファイルメニューから開く窓。中身は members-window.js、規則はドメイン、名簿を読むのは rosterWatch） ----------
    var membersUi = { confirm: null, stale: false }; // confirm: 外すのを確かめている名簿の人の ID、stale: 入力中に描き直しを待たせた
    function membersOpen() { return shell.isModalOpen() && !!$('.members-win', modalBody); }
    function membersHtml() {
      return T.membersWindow.render(service.current(), rosterStatus(), { readOnly: readOnly(), confirm: membersUi.confirm, viewOnlyNote: inspector.VIEW_ONLY_NOTE }) +
        '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button></div>';
    }
    function openMembers() {
      membersUi.confirm = null;
      shell.openModal('担当者と名簿', membersHtml(), membersAction);
      if (rosterWatch) rosterWatch.refresh(); // 開いたときに読み直す
    }
    /** 開いていれば描き直す（文書・名簿・モードが変わったとき）。名前を入力している間は、入力を終えるまで待たせる */
    function renderMembers(force) {
      if (!membersOpen()) return;
      var a = document.activeElement;
      if (!force && modalBody.contains(a) && a.tagName === 'INPUT') { membersUi.stale = true; return; }
      membersUi.stale = false;
      modalBody.innerHTML = membersHtml();
    }
    function addMemberInWindow() {
      var input = $('#mw-new', modalBody), name = input ? input.value : '';
      if (!report(service.addMember(name)).ok) return;
      renderMembers(true); // 追加欄にフォーカスがあっても描き直す（足した人を出し、欄を空にする）
      var next = $('#mw-new', modalBody);
      if (next) next.focus();
    }
    function removeMemberInWindow(id) {
      var name = T.members.nameOf(service.current(), id);
      var r = service.removeMember(id);
      if (r.ok) shell.toast('「' + name + '」をこの計画から外しました。' + (r.unassigned ? r.unassigned + ' 件のタスクが未定になりました。' : '') + '元に戻すで戻せます。');
    }
    /** 名簿を使う操作の前に: 名簿を読めていれば名簿（roster.normalize 済み）、なければ知らせて null */
    function rosterInHand() {
      var src = rosterStatus().source, why = T.rosterImport.unavailable(src);
      if (why) { shell.toast(src ? why : '名簿を選んでください。'); return null; }
      return src.roster;
    }
    /** 名簿を取り込む（1 人を入れる・つなぐ・名前を合わせる）。opts は rosterImport.importRoster の opts */
    function importFromRoster(opts, done) {
      var r = rosterInHand();
      if (!r) return;
      var res = report(service.importRoster(r, opts));
      if (res.ok) done(res);
    }
    function pickRoster() {
      if (!rosterWatch) return;
      if (!rosterWatch.canPick()) { $('#rosterInput').click(); return; }
      rosterWatch.choose().then(function (r) {
        if (!r.ok) { shell.toast(r.reason); return; }
        shell.toast('名簿「' + r.name + '」を読みました。' + (r.remembered ? 'この計画と一緒に覚え、次に開いたときも読み直します。' : ''));
      }, function (err) {
        if (err && err.name === 'AbortError') return;
        shell.toast((err && err.message) || '名簿を読めませんでした。');
      });
    }
    function reloadRoster() {
      if (!rosterWatch) return;
      rosterWatch.reload().then(function (r) {
        shell.toast(r.ok ? '名簿「' + r.name + '」を読み直しました。' : r.reason);
      });
    }
    $('#rosterInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f || !rosterWatch) return;
      f.text().then(function (text) {
        var r = rosterWatch.useText(f.name, text);
        shell.toast(r.ok ? '名簿「' + r.name + '」を読みました。' : r.reason);
      });
    });
    /** 名簿の人（ID）の、この計画との関わり（rosterImport.people の 1 人分）。名簿を読めていなければ null */
    function standing(id) {
      var src = rosterStatus().source;
      if (!src || !src.roster) return null;
      return T.rosterImport.people(service.current(), src.roster).people.filter(function (x) { return x.id === id; })[0] || null;
    }
    /** 窓の中のボタン（data-m）。見るだけの操作（閉じる・名簿を読み直す）のほかは、編集のときだけ */
    function membersAction(m, b) {
      var id = b && b.dataset.id;
      if (m === 'close') { shell.closeModal(); return; }
      if (m === 'rosterReload') { reloadRoster(); return; }
      if (!canEdit()) return;
      var p = T.membersWindow.person(rosterStatus(), id);
      switch (m) {
        case 'memberUp': service.moveMember(id, -1); break;
        case 'memberDel': removeMemberInWindow(id); break;
        case 'memberAdd': addMemberInWindow(); break;
        case 'rosterPick': pickRoster(); break;
        case 'rosterSync':
          importFromRoster({}, function (r) {
            shell.toast(r.renamed.length ? '名簿の名前に合わせました（' + r.renamed.map(function (x) { return x.from + ' → ' + x.to; }).join('、') + '）。元に戻すで戻せます。' : '名前はもう名簿と同じです。');
          });
          break;
        case 'rosterAdd':
          if (p) importFromRoster({ add: [p.name], sync: false }, function () { shell.toast('「' + p.name + '」をこの計画に入れました。元に戻すで戻せます。'); });
          break;
        case 'rosterLink':
          if (p) importFromRoster({ link: [p.name], sync: false }, function () { shell.toast('「' + p.name + '」を名簿の人としてつなぎました（担当はそのまま）。元に戻すで戻せます。'); });
          break;
        case 'rosterRemove': {
          var v = standing(id);
          if (!v || !v.memberId) return;
          if (v.assigned) { membersUi.confirm = id; renderMembers(); return; } // 担当が未定に戻るので、件数を見せて確かめる
          removeMemberInWindow(v.memberId);
          break;
        }
        case 'rosterRemoveYes': {
          membersUi.confirm = null;
          var w = standing(id);
          if (w && w.memberId) removeMemberInWindow(w.memberId);
          else renderMembers();
          break;
        }
        case 'rosterRemoveNo': membersUi.confirm = null; renderMembers(); break;
      }
    }
    function inMembers(el) { return !!el.closest('.members-win'); }
    modalBody.addEventListener('change', function (e) {
      var el = e.target;
      if (!inMembers(el) || !el.dataset.member) return;
      if (readOnly()) { renderMembers(); return; }
      // 担当者の名前は確定（change）のたびに 1 回分の履歴にする
      var r = service.renameMember(el.dataset.member, el.value);
      if (!r.ok) { report(r); el.value = T.members.nameOf(service.current(), el.dataset.member); }
    });
    modalBody.addEventListener('keydown', function (e) {
      var el = e.target;
      if (!inMembers(el) || e.key !== 'Enter' || e.isComposing) return;
      if (el.id === 'mw-new') { e.preventDefault(); if (canEdit()) addMemberInWindow(); } else if (el.dataset.member) { e.preventDefault(); el.blur(); }
    });
    modalBody.addEventListener('focusout', function (e) {
      if (!inMembers(e.target) || !membersUi.stale) return;
      // 窓の中のボタンへ移ったときは描き直さない（押す前に描き直すと、押した先が消えてクリックが効かない。押した操作のあとで描き直す）
      if (e.relatedTarget && modalBody.contains(e.relatedTarget)) return;
      // 入力を終えたら、待たせた描き直しをする（ほかの入力欄へ移ったときは、そこを離れるまで待つ）
      setTimeout(function () { if (membersUi.stale) renderMembers(); }, 0);
    });
    if (rosterWatch) {
      rosterWatch.subscribe(function () {
        if (!ui.sel && !panel.contains(document.activeElement)) renderPanel();
        renderMembers();
      });
    }

    /**
     * ODSC の一覧の 1 行（el はその行の要素）を変える。規則はドメイン（odsc.editList）とサービスに任せる。
     * 番号は描いたときのものなので、その行の文（textarea の defaultValue）を添えて、並びが変わっていても同じ行に当てる
     */
    function odscRow(el) {
      var li = el.closest('li'), item = li && li.querySelector('.odsc-item');
      return { key: el.dataset.odscList || (item && item.dataset.odscList), i: Number(el.dataset.i), was: item ? item.defaultValue : undefined };
    }
    function editOdsc(el, op) {
      var row = odscRow(el);
      return service.editOdsc(ui.sel.id, row.key, Object.assign({ i: row.i, was: row.was }, op));
    }
    /**
     * 1 行の文を確定する（入力中のまま呼ばれる）。その行の文だけが変わった（サービスの inPlace）ならパネルを描き直さない:
     * 続けて押したチェックやボタンが描き直しで消えて、押しても効かなくなるのを避ける
     */
    function commitOdscItem(el) {
      var r = report(editOdsc(el, { type: 'set', text: el.value }));
      if (r.ok && r.inPlace) {
        el.value = el.defaultValue = el.value.trim();
        fitHeight(el);
      } else {
        // 消えた・分かれた・ほかの行とまとまった・断られた: 並びが変わるので描き直す。入力欄ごと消えるので、ここで編集を閉じる
        service.endEdit();
        $('#btnUndo').disabled = !service.canUndo();
        renderPanel();
      }
    }
    /** 一覧の末尾に足す（何行かまとめて渡したら 1 行ずつ）。続けて足せるよう、足す欄に戻る */
    function addOdsc(key, text) {
      service.endEdit();
      if (!report(service.editOdsc(ui.sel.id, key, { type: 'add', text: text })).ok) return;
      $('#btnUndo').disabled = !service.canUndo();
      renderPanel();
      var input = panel.querySelector('.odsc-new[data-odsc-list="' + key + '"]');
      if (input) input.focus();
    }
    /**
     * 成果物の名前で、選んでいる到達点の前提にマイルストーンを足す（選んだままにする）。
     * 成果物はたいてい複数の作業の結果なので、作業ではなく到達点として置き、その前提を遡ってもらう
     */
    function deliverableToPred(el) {
      var t = T.project.findTask(service.current(), ui.sel.id), row = odscRow(el);
      var at = T.odsc.locate(t.deliverables, 'deliverables', row.i, row.was);
      if (at < 0) { shell.toast('成果物の一覧が変わったので、やめました。もう一度押してください。'); renderPanel(); return; }
      var title = t.deliverables[at];
      var r = service.addPredecessor(t.id, { title: title, kind: 'milestone' });
      if (!report(r).ok) return;
      shell.toast('「' + title + '」をマイルストーン #' + r.task.no + ' として前工程に足しました。そこから必要な作業を遡ってください。');
    }

    function addOwnerFromPanel() {
      var input = $('#f-owner-new'), name = input ? input.value.trim() : '';
      if (!name) { shell.toast('名前を入力してください。'); return; }
      var r = service.assignNewMember(ui.sel.id, name);
      if (!r.ok) return report(r);
      ui.addingOwner = false;
      renderPanel();
      shell.toast('「' + name + '」を担当にしました。');
    }

    function commitPlan() {
      var r = report(service.commitPlan());
      if (!r.ok) return;
      shell.toast((r.again ? '今の内容で確定し直しました。' : '計画を確定しました。実行中です。') +
        (r.end ? '約束の完了日は ' + fmt.date(r.end) + ' です。' : '') + '元に戻すで取り消せます。');
    }

    panel.addEventListener('keydown', function (e) {
      var id = e.target.id;
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      if (e.isComposing) return;
      if (id === 'f-owner-new') {
        e.preventDefault();
        if (e.key === 'Enter') addOwnerFromPanel();
        else { ui.addingOwner = false; renderPanel(); }
      } else if (e.target.classList.contains('odsc-new') && e.key === 'Enter') {
        e.preventDefault();
        addOdsc(e.target.dataset.odscList, e.target.value);
      } else if ((id === 'f-title' && !e.shiftKey || e.target.classList.contains('odsc-item')) && e.key === 'Enter') {
        e.preventDefault();
        e.target.blur();
      }
    });

    // 1 行の入力欄は改行を捨てるので、何行かの貼り付けは 1 行ずつ足す
    panel.addEventListener('paste', function (e) {
      if (!e.target.classList.contains('odsc-new') || readOnly()) return;
      var text = (e.clipboardData || win.clipboardData).getData('text');
      if (!/\n/.test(text.trim())) return;
      e.preventDefault();
      addOdsc(e.target.dataset.odscList, text);
    });

    // 進め方をたたんだかを覚え、パネルを描き直しても保つ（toggle は伝わらないので、捕まえる段で受ける）
    panel.addEventListener('toggle', function (e) {
      if (e.target.classList && e.target.classList.contains('pn-howto')) ui.howtoClosed = !e.target.open;
    }, true);
    panel.addEventListener('click', function (e) {
      var b = e.target.closest('button, li[data-ids], li[data-link]');
      if (!b) return;
      var sel = ui.sel, ds = b.dataset;
      if (readOnly() && b.tagName === 'BUTTON' && !viewOnly(b)) { canEdit(); return; }
      if (ds.status && sel) { service.updateTask(sel.id, { status: ds.status }); return; }
      if (ds.kind && sel) { report(service.setKind(sel.id, ds.kind)); return; }
      if (ds.go) { select({ kind: 'task', id: ds.go }); return; }
      if (ds.unlink) { var p = ds.unlink.split('>'); service.unlink(p[0], p[1]); return; }
      if (ds.link) { var lk = ds.link.split('>'); select({ kind: 'link', from: lk[0], to: lk[1] }); return; }
      if (ds.ids) { select({ kind: 'task', id: ds.ids.split(',')[0] }); return; }
      if (ds.cmd) { runCommand(ds.cmd); return; }
      if (ds.odscAct && sel) {
        if (ds.odscAct === 'add') addOdsc(ds.odscList, panel.querySelector('.odsc-new[data-odsc-list="' + ds.odscList + '"]').value);
        else if (ds.odscAct === 'pred') deliverableToPred(b);
        else if (!report(editOdsc(b, ds.odscAct === 'del' ? { type: 'remove' } : { type: 'move', by: -1 })).ok) renderPanel();
        return;
      }
      switch (ds.act) {
        case 'close': select(null); break;
        case 'addPred': addPredecessor(sel.id); break;
        case 'addSucc': addSuccessor(sel.id); break;
        case 'insertSel': if (sel && sel.kind === 'link') insertOnLink(sel); break;
        case 'delete': case 'unlinkSel': deleteSelection(); break;
        case 'addGoal': addFree('goal'); break;
        case 'addMilestone': addFree('milestone'); break;
        case 'addTask': addFree('task'); break;
        case 'ownerNewAdd': addOwnerFromPanel(); break;
        case 'ownerNewCancel': ui.addingOwner = false; renderPanel(); break;
        case 'clearFixed': if (sel) report(service.updateTask(sel.id, { fixedOn: null })); break;
        case 'splitSerial': splitSelection('serial'); break;
        case 'splitParallel': splitSelection('parallel'); break;
        case 'tidyLinks': tidyLinks(); break;
        case 'commitPlan': commitPlan(); break;
        case 'releasePlan':
          service.releasePlan();
          shell.toast('計画中に戻しました。計画を今日から組み直しています。元に戻すで実行中に戻せます。');
          break;
      }
    });

    // ---------- 上部バー ----------
    var projName = $('#projName');
    projName.addEventListener('focus', function () { service.beginEdit(); });
    projName.addEventListener('input', function () { if (canEdit()) service.renameProject(projName.value); });
    projName.addEventListener('blur', function () {
      service.endEdit();
      projName.value = service.current().project.name;
      $('#btnUndo').disabled = !service.canUndo();
    });
    projName.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing) projName.blur(); });
    $('#btnUndo').addEventListener('click', function () { if (canEdit()) service.undo(); });
    $('#btnRedo').addEventListener('click', function () { if (canEdit()) service.redo(); });

    var menu = $('#menu'), menuBtn = $('#btnMenu');
    function setMenu(open) {
      menu.hidden = !open;
      menuBtn.setAttribute('aria-expanded', String(open));
      if (open) {
        $$('[data-needs-fs]', menu).forEach(function (b) { b.hidden = !fileSync.isSupported(); });
        $$('[data-needs-file]', menu).forEach(function (b) {
          // 隠さずに押せなくする（どこにあるか分かるように）
          b.disabled = storageInfo().kind !== 'file';
          b.title = b.disabled ? 'ファイルと同期していません。' : '';
        });
        $$('[data-needs-edit]', menu).forEach(function (b) {
          b.disabled = readOnly();
          b.title = readOnly() ? '閲覧モードでは使えません。「編集」に切り替えてください。' : '';
        });
      }
    }
    menuBtn.addEventListener('click', function (e) { e.stopPropagation(); setMenu(menu.hidden); });
    menu.addEventListener('click', function (e) {
      var b = e.target.closest('[data-cmd]');
      if (!b) return;
      setMenu(false);
      runCommand(b.dataset.cmd);
    });
    document.addEventListener('click', function (e) { if (!menu.hidden && !e.target.closest('.menu-wrap')) setMenu(false); });

    // ---------- コマンド ----------
    function fileName() { return (service.current().project.name || 'toc-network').replace(/[\\/:*?"<>|]+/g, '_') + '.json'; }

    /** 内容が丸ごと変わったあと: 選択を外し、全体が見えるように描き直す */
    function resetView() {
      ui.sel = null;
      ui.newPredOf = null;
      ui.newSuccOf = null;
      render({ fit: true });
    }

    /**
     * 内容を差し替えて知らせる（同期中のファイルは先に閉じる。fileSync が行う）。done は差し替えたあと。
     * 前のファイルに保存できていなければ、保存せずに続けるかを選ばせる
     */
    function replaceWith(raw, message, done, opts) {
      fileSync.replace(raw, opts).then(function (r) {
        if (!r.ok) { shell.toast(r.reason); return; }
        shell.hideBanner();
        resetView();
        shell.toast(replacedMessage(r, message));
        if (done) done(r);
      }).catch(function (err) {
        fileError(err, function () { replaceWith(raw, message, done, { discard: err.discard }); });
      });
    }

    /** 差し替えたことの知らせ。ファイルを閉じたときは、元に戻すではなく控えで戻せる */
    function replacedMessage(r, message) {
      return r.closed ? '「' + r.closed + '」を閉じました。' + message + '閉じる前の内容は「以前の版に戻す」に残しています。' :
        message + '元に戻すで前の内容に戻せます。';
    }

    var EDIT_COMMANDS = { 'new': true, sample: true, 'import': true };
    function runCommand(cmd) {
      if (EDIT_COMMANDS[cmd] && !canEdit()) return;
      switch (cmd) {
        case 'new':
          replaceWith(T.project.create(), '新しいプロジェクトを作りました。', function () {
            select({ kind: 'task', id: service.current().tasks[0].id });
            focusTitle();
          });
          break;
        case 'sample':
          replaceWith(deps.sample(T.dates.today()), 'サンプルを開きました。');
          break;
        case 'export': openExport(); break;
        case 'import': openImport(); break;
        case 'backups': openBackups(); break;
        case 'settings': openSettings(); break;
        case 'members': openMembers(); break;
        case 'rosterReload': reloadRoster(); break;
        case 'fileOpen': openFile(); break;
        case 'fileSaveAs':
          fileSync.saveAs(fileName()).then(function (r) {
            // 保存できなかったとき（衝突・失敗・切り替え）は、保存状態の表示とバナーで知らせる
            if (r.ok) {
              shell.hideBanner(); // 前のファイルについてのバナー（保存せずに続けるなど）はもう効かない
              shell.toast('「' + r.label + '」に保存しました。以後の変更も自動で保存されます。');
            }
            renderPanel();
            refreshFileSwitch();
            rosterFollow();
          }).catch(fileError);
          break;
        case 'fileRecent': openRecentFiles(); break;
        case 'fileClose': closeFile(); break;
      }
    }

    /** ファイルを選んで開き、同期する（opts.discard: 前のファイルに保存できていなくても切り替える） */
    function openFile(opts) {
      fileSync.open(opts).then(function (r) { fileOpened(r, 'を開きました'); })
        .catch(function (err) { fileError(err, function () { openFile({ discard: err.discard }); }); });
    }

    function closeFile(opts) {
      fileSync.close(opts).then(function (r) {
        shell.hideBanner();
        resetView();
        shell.toast('「' + r.label + '」を閉じました。表示していた内容は「以前の版に戻す」に残しています。');
        refreshFileSwitch();
        rosterFollow();
      }).catch(function (err) { fileError(err, function () { closeFile({ discard: err.discard }); }); });
    }

    /** ファイルと同期を始めたあと（取り込みと同期は fileSync が行う）。内容が切り替わったら描き直して知らせる */
    function fileOpened(r, verb) {
      var msg = '「' + r.label + '」' + verb + '。';
      if (r.replaced) {
        resetView();
        msg += '表示していた内容は「以前の版に戻す」に残しています。';
      }
      shell.toast(msg + (readOnly() ? '閲覧モードです。変更するには「編集」に切り替えてください。' : '以後の変更はこのファイルに保存されます。'));
      showFixes(r.fixes);
      renderPanel();
      refreshFileSwitch();
      rosterFollow();
    }
    /** 同期するファイルが変わった: 名簿をすぐ選び直す（次の見回りまで、前の計画の名簿を使わないように） */
    function rosterFollow() { if (rosterWatch) rosterWatch.refresh(); }

    /** 前回のファイルとつながっていなければ知らせ、1 クリックでつなぎ直せるようにする */
    function offerReconnect() {
      fileSync.pendingReconnect().then(function (last) {
        if (!last) return;
        if (last.missing) {
          $('#saveState').textContent = 'ファイルと同期していません';
          shell.banner('warn', last.message, [['dismiss', '閉じる']], function () { shell.hideBanner(); });
          return;
        }
        $('#saveState').textContent = '「' + last.name + '」と同期していません';
        shell.banner('warn', '前回は「' + last.name + '」と同期していました。今はファイルと同期していません。',
          [['reconnect', '「' + last.name + '」と同期する'], ['dismiss', 'このまま使う']],
          function (a) {
            shell.hideBanner();
            if (a === 'reconnect') fileSync.reconnect().then(function (r) { fileOpened(r, 'と同期を再開しました'); }).catch(fileError);
          });
      });
    }

    /** 最近同期したファイルの一覧から選んで同期し直す */
    function openRecentFiles() {
      fileSync.recent().then(function (list) {
        var rows = list.length ? '<ul class="backup-list">' + list.map(function (f) {
          return '<li><div class="grow"><b>' + fmt.esc(f.name) + '</b>' + (f.current ? ' <span class="chip">同期中</span>' : '') +
            '<div class="help">' + fmt.esc(f.project || '（プロジェクト名なし）') + (f.at ? '・最後に開いたのは ' + fmt.esc(backupWhen(f.at)) : '') + '</div></div>' +
            '<button type="button" class="btn" data-m="remove" data-id="' + fmt.esc(f.id) + '">一覧から外す</button>' +
            (f.current || !deps.tabUrl ? '' : '<button type="button" class="btn" data-m="tab" data-id="' + fmt.esc(f.id) + '">新しいタブで開く</button>') +
            '<button type="button" class="btn primary" data-m="open" data-id="' + fmt.esc(f.id) + '">同期する</button></li>';
        }).join('') + '</ul>' : '<p class="help">まだありません。「ファイルを開いて同期…」か「ファイルに保存して同期…」で使ったファイルが、ここに並びます。</p>';
        shell.openModal('最近のファイルと同期',
          '<p class="help">このブラウザで同期したファイルです（新しい順に最大10件）。選ぶと、書き込みの許可を確かめてから同期します。ファイルの中身が今の表示と違えば、ファイルの内容に切り替えます（今の内容は「以前の版に戻す」に残ります）。' +
          (deps.tabUrl ? '「新しいタブで開く」と、このタブはそのままに、別のタブでその計画を開きます（2 つの計画を並べて見られます）。' : '') + '</p>' +
          rows + '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button></div>',
          function (m, b) {
            if (m === 'close') { shell.closeModal(); return; }
            var f = list.filter(function (x) { return x.id === (b && b.dataset.id); })[0];
            if (!f) return;
            if (m === 'remove') { fileSync.removeRecent(f.id).then(function () { openRecentFiles(); refreshFileSwitch(); }); return; }
            if (m === 'tab') { shell.closeModal(); openInNewTab(f); return; }
            if (m === 'open') openRecent(f);
          });
      });
    }

    function openRecent(f, opts) {
      fileSync.openRecent(f.id, opts).then(function (r) {
        shell.closeModal();
        shell.hideBanner();
        fileOpened(r, 'と同期しました');
      }).catch(function (err) {
        refreshFileSwitch(); // 切り替えから選んだときは、選ぶ前のファイルに戻す
        if (err && err.name === 'NotFoundError') { shell.toast('「' + f.name + '」が見つかりません。移動か削除された可能性があります。'); return; }
        if (err && err.unsaved) shell.closeModal();
        fileError(err, function () { openRecent(f, { discard: err.discard }); });
      });
    }

    /** 最近のファイルを新しいタブで開く（deps.tabUrl(id): そのファイルを開くアドレス。開いたタブは、そのファイルとつなぎ直すよう勧める） */
    function openInNewTab(f) {
      if (!win.open(deps.tabUrl(f.id), '_blank')) shell.toast('新しいタブを開けませんでした。ブラウザがポップアップを止めていないか確かめてください。');
    }

    // ---------- 計画の切り替え（ヘッダー） ----------
    // 最近のファイルから選んで、このタブで同期する。最後の項目で、別の計画を新しいタブで開ける
    // 選択肢の値: ファイルは 'file:' + id、ほかは id と重ならない印
    var fileSwitch = $('#fileSwitch'), fileSwitchList = [], fileSwitchSeq = 0;
    var NOT_SYNCED = '', NEW_TAB = 'tab', FILE = 'file:';
    function refreshFileSwitch() {
      if (!fileSync.isSupported()) return;
      var seq = ++fileSwitchSeq;
      fileSync.recent().then(function (list) {
        if (seq !== fileSwitchSeq) return; // 後から頼んだ読み込みが先に届いていれば、古い一覧で上書きしない
        fileSwitchList = list;
        var cur = list.filter(function (f) { return f.current; })[0];
        var other = sync.remoteInfo() && sync.remoteInfo().kind !== 'file'; // 共有サーバーを使っている間は出さない
        $('#fileSwitchCtl').hidden = !list.length || !!other;
        fileSwitch.innerHTML = (cur ? '' : '<option value="' + NOT_SYNCED + '">（ファイルと同期していません）</option>') +
          list.map(function (f) {
            var label = f.project ? f.project + '（' + f.name + '）' : f.name;
            return '<option value="' + fmt.esc(FILE + f.id) + '"' + (f.current ? ' selected' : '') + '>' + fmt.esc(label) + '</option>';
          }).join('') +
          (deps.tabUrl ? '<option value="' + NEW_TAB + '">別の計画を新しいタブで開く…</option>' : '');
        fileSwitch.value = cur ? FILE + cur.id : NOT_SYNCED;
        fileSwitch.title = cur ? '同期中: ' + cur.name : 'ファイルと同期していません';
      });
    }
    fileSwitch.addEventListener('change', function () {
      var v = fileSwitch.value;
      if (v === NEW_TAB) { refreshFileSwitch(); openRecentFiles(); return; }
      var f = fileSwitchList.filter(function (x) { return FILE + x.id === v; })[0];
      if (f) openRecent(f);
    });

    /**
     * ファイルを扱えなかったことを知らせる。前のファイルに保存できず切り替えなかったとき（err.unsaved）は、
     * discard で保存せずに続けられるようにする。衝突なら、先にどちらを残すかのバナーで選んでもらう
     */
    function fileError(err, discard) {
      if (err && err.name === 'AbortError') return;
      if (err && err.unsaved) {
        if (err.conflict || !discard) { shell.toast(err.message); return; }
        shell.banner('warn', err.message + '保存せずに続けると、保存できていない変更はファイルに入りません（今の内容は「以前の版に戻す」に残ります）。',
          [['discard', '保存せずに続ける'], ['dismiss', 'やめる']],
          function (a) { shell.hideBanner(); if (a === 'discard') discard(); });
        return;
      }
      if (err && err.newer) { newerBanner(err.message); return; }
      shell.toast('ファイルを扱えませんでした: ' + (err && err.message));
    }

    // ---------- 版 ----------
    // deps.app: { version, reload }（main.js が渡す。reload は新しい版で読み直す。なければ読み直しを勧めない）
    var app = deps.app || { version: null, reload: null };
    var reloading = false; // 新しい版を読み込み始めた（もう編集させない）

    /**
     * 新しい版で読み直す。編集を止め、保存待ちの変更は保存を済ませてから（sync.settle）。
     * 保存できなければ読み直さず、編集できる状態に戻す（読み直すと保存できていない変更が消えるため）
     */
    function reloadToLatest() {
      if (!app.reload || reloading) return;
      // 先に編集を止める: 入力中の文を確定させ、閲覧モードにする。保存を待つ間や、読み直すまでの間（スクリプトの取り直し）に
      // 入力した変更は保存されずに消えるため
      var wasEdit = !service.isReadOnly();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      service.endEdit();
      reloading = true;
      service.setReadOnly(true);
      sync.settle().then(function (r) {
        if (!r || !r.ok) {
          reloading = false;
          if (wasEdit) service.setReadOnly(false);
          shell.toast('保存が済んでいないので、読み直しをやめました。保存できてから、もう一度押してください。');
          return;
        }
        shell.toast('新しい版を読み込んでいます…');
        app.reload();
      });
    }

    /** 新しい版のツールで保存されたデータを開けなかったときの知らせ。前の版が残っているだけのことが多いので、読み直しを勧める */
    function newerBanner(text) {
      var hint = app.reload ? 'GitHub Pages などで開いているなら、読み直すと最新の版になります。' : '';
      shell.banner('warn', text + hint, (app.reload ? [['reload', '読み直す']] : []).concat([['dismiss', '閉じる']]),
        function (a) { shell.hideBanner(); if (a === 'reload') reloadToLatest(); });
    }

    // ---------- 書き出し・読み込み ----------
    if (win.claude && typeof win.claude.use === 'function') {
      // Claude のアーティファクトとして開いたときは、ファイル保存をビューアー経由で行う
      win.claude.use('downloads').then(function (d) { downloads = d; }, function () {});
    }
    var inFrame = (function () { try { return win.self !== win.top; } catch (e) { return true; } })();

    function openExport() { openExportOf(service.current()); }

    function openExportOf(current) {
      var json = JSON.stringify(current, null, 2);
      var saveBtn = '';
      if (downloads) saveBtn = '<button type="button" class="btn primary" data-m="save">ファイルとして保存</button>';
      else if (!inFrame) saveBtn = '<a class="btn primary" href="' + URL.createObjectURL(new Blob([json], { type: 'application/json' })) + '" download="' + fmt.esc(fileName()) + '">ファイルとして保存</a>';
      shell.openModal('JSON を書き出す',
        '<p class="help">この JSON がプロジェクトのすべてです。「JSON を読み込む」でいつでも開けます。共有フォルダ（Google ドライブ、Dropbox、社内のファイルサーバーなど）に置けば、チームで同じファイルを使えます。</p>' +
        '<textarea id="exportText" readonly>' + fmt.esc(json) + '</textarea>' +
        (!saveBtn ? '<p class="help">ここではファイルとして保存できないので、コピーしてテキストファイルに貼り付け、.json で保存してください。</p>' : '') +
        '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button><button type="button" class="btn" data-m="copy">コピー</button>' + saveBtn + '</div>',
        function (m) {
          var ta = $('#exportText');
          if (m === 'close') shell.closeModal();
          else if (m === 'copy') copyText(ta);
          else if (m === 'save' && downloads) {
            downloads.save({ filename: fileName(), data: ta.value }).then(function () { shell.toast('保存しました。'); }, function (err) {
              if (err && err.code !== 'declined') shell.toast('保存できませんでした。コピーを使ってください。');
            });
          }
        });
    }

    // ---------- 以前の版 ----------
    var BACKUP_REASONS = {
      open: '開いた時点', auto: '自動（30分ごと）', replace: '置き換える前',
      remote: 'ほかの人の変更を取り込む前', restore: '以前の版に戻す前'
    };

    function backupWhen(iso) {
      var d = new Date(iso);
      var day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      return fmt.date(day) + ' ' + fmt.time(d);
    }

    function backupRows(list, src) {
      if (!list.length) return '<p class="help">まだ控えはありません。</p>';
      return '<ul class="backup-list">' + list.map(function (b) {
        return '<li><div class="grow"><b>' + fmt.esc(backupWhen(b.at)) + '</b> ' +
          (b.reason ? '<span class="chip">' + fmt.esc(BACKUP_REASONS[b.reason] || b.reason) + '</span>' : '<span class="chip">版 ' + fmt.esc(b.version) + '</span>') +
          '<div class="help">' + fmt.esc(b.name || '（名前なし）') + '・タスク ' + b.tasks + ' 件</div></div>' +
          '<button type="button" class="btn" data-m="export" data-src="' + src + '" data-id="' + fmt.esc(b.id) + '">書き出す</button>' +
          (b.other ? '' : '<button type="button" class="btn primary" data-m="restore" data-src="' + src + '" data-id="' + fmt.esc(b.id) + '"' +
            (readOnly() ? ' disabled title="閲覧モードでは戻せません。「編集」に切り替えてください。"' : '') + '>この版に戻す</button>') + '</li>';
      }).join('') + '</ul>';
    }

    /** このブラウザの控え。ほかのファイル（別のタブで同期した計画など）の控えは分けて並べ、書き出しだけにする */
    function browserBackupRows(list) {
      var mine = list.filter(function (b) { return !b.other; }), others = list.filter(function (b) { return b.other; });
      return backupRows(mine, 'browser') + (others.length ?
        '<h3 class="backup-h">ほかのファイルの控え</h3>' +
        '<p class="help">今の内容とは別のファイル（またはファイルと同期していないとき）の控えです。別の計画で上書きしないよう、今の内容には戻せません。' +
          '書き出すか、そのファイルを開いて（同期していないときの控えはファイルを閉じて）戻してください。</p>' +
        backupRows(others, 'browser') : '');
    }

    function openBackups() {
      var backups = deps.backups;
      var remote = sync.remoteInfo();
      var server = !!(remote && remote.hasHistory);
      var serverPart = server ? '<h3 class="backup-h">共有サーバーの過去の版</h3>' +
        '<p class="help">チーム全員の保存から、1時間に1つ（直近24時間はすべて、それより前は1日1つを30日分）残しています。戻すと全員の画面に反映されます。</p>' +
        '<div id="serverBackups"><p class="help">読み込んでいます…</p></div>' +
        '<h3 class="backup-h">このブラウザの控え</h3>' : '';
      shell.openModal('以前の版に戻す',
        serverPart +
        '<p class="help">開いたとき、編集中は30分ごと、読み込みや取り込みで内容が置き換わる前に、このブラウザに控えを残しています（同期しているファイルごとに、新しい順に最大30件）。戻しても、今の内容は控えに残り、元に戻すでも戻せます。</p>' +
        browserBackupRows(backups ? backups.list() : []) + '<div class="btn-row"><button type="button" class="btn" data-m="close">閉じる</button></div>',
        function (m, b) {
          if (m === 'close') { shell.closeModal(); return; }
          if (m !== 'export' && m !== 'restore') return;
          var id = b.dataset.id;
          var server = b.dataset.src === 'server';
          var load = server ? sync.historyDoc(id) : Promise.resolve(backups.get(id));
          load.then(function (doc) {
            if (!doc) { shell.toast('その控えが見つかりません。'); return; }
            if (m === 'export') { shell.closeModal(); openExportOf(doc); return; }
            var r = server ? backups.restoreDoc(doc) : backups.restore(id); // このブラウザの控えは、今のファイルのものだけ戻せる
            if (!r.ok) { shell.toast(r.reason); return; }
            shell.closeModal();
            shell.hideBanner();
            resetView();
            shell.toast('以前の版に戻しました。元に戻すで戻す前の内容に戻せます。');
          }, function (err) { shell.toast(err && err.message); });
        });
      if (server) {
        sync.history().then(function (list) {
          var el = $('#serverBackups');
          if (el) el.innerHTML = backupRows(list, 'server');
        }, function (err) {
          var el = $('#serverBackups');
          if (el) el.innerHTML = '<p class="help">' + fmt.esc(err && err.message) + '</p>';
        });
      }
    }

    function copyText(ta) {
      var fallback = function () { ta.focus(); ta.select(); shell.toast('選択しました。Ctrl+C でコピーしてください。'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(ta.value).then(function () { shell.toast('コピーしました。テキストファイルに貼り付けて .json で保存してください。'); }, fallback);
      } else fallback();
    }

    function openImport() {
      shell.openModal('JSON を読み込む',
        '<p class="help">書き出した JSON ファイルを選ぶか、内容を貼り付けてください。読み込むと今の内容は置き換わります（元に戻すで戻せます）。</p>' +
        '<div class="btn-row" style="justify-content:flex-start"><button type="button" class="btn" data-m="pick">ファイルを選ぶ…</button></div>' +
        '<textarea id="importText" placeholder="ここに JSON を貼り付け"></textarea>' +
        '<p class="help" id="importErr" style="color:var(--bad)"></p>' +
        '<div class="btn-row"><button type="button" class="btn" data-m="close">キャンセル</button><button type="button" class="btn primary" data-m="load">読み込む</button></div>',
        function (m) {
          if (m === 'close') shell.closeModal();
          else if (m === 'pick') $('#fileInput').click();
          else if (m === 'load') loadText($('#importText').value);
        });
    }

    /** 読み込む（同期中のファイルは先に閉じる。形式がだめなら閉じずに断る） */
    function loadText(text, opts) {
      function fail(ex) {
        var msg = ex instanceof SyntaxError ? 'JSON として読めませんでした。ファイルの中身を確かめてください。' : ex.message;
        var err = $('#importErr');
        if (err) err.textContent = msg; else shell.toast(msg);
      }
      var raw;
      try { raw = JSON.parse(text); } catch (ex) { fail(ex); return; }
      fileSync.replace(raw, opts).then(function (r) {
        if (!r.ok) { fail(new Error(r.reason)); return; }
        shell.closeModal();
        shell.hideBanner();
        resetView();
        var doc = service.current();
        shell.toast(replacedMessage(r, '「' + doc.project.name + '」を読み込みました（タスク ' + doc.tasks.length + ' 件）。'));
        showFixes(r.fixes);
      }).catch(function (ex) {
        if (!(ex && ex.unsaved)) { fail(ex); return; }
        shell.closeModal();
        fileError(ex, function () { loadText(text, { discard: ex.discard }); });
      });
    }

    $('#fileInput').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      f.text().then(function (text) {
        if (!shell.isModalOpen()) openImport();
        $('#importText').value = text;
        loadText(text);
      });
      e.target.value = '';
    });

    // ---------- 保存状態の表示 ----------
    sync.onStatus(function (s) {
      var where = s.target === 'file' ? '「' + s.label + '」' : s.target === 'server' ? '共有サーバー' : 'このブラウザ';
      var text = {
        saving: '保存しています…',
        saved: where + 'に保存しました ' + fmt.time(s.at),
        connected: s.target === 'server' ? '共有サーバーにつながっています' : where + 'と同期しています',
        received: 'ほかの人の変更を取り込みました ' + fmt.time(s.at),
        conflict: 'ほかの人の保存と重なりました',
        error: '保存できませんでした: ' + (s.message || ''),
        readError: '読み込めませんでした: ' + (s.message || ''),
        blocked: '同期を止めました（新しい版のツールで保存されたため）'
      }[s.state];
      $('#saveState').textContent = text || '';
      if (s.state === 'blocked') {
        shell.banner('warn', s.message + ' ここでの編集はこのブラウザにだけ保存されます。', [['dismiss', '閉じる']], function () { shell.hideBanner(); });
        renderPanel();
      }
    });
    sync.onConflict(function () {
      shell.banner('warn', 'ほかの人（または AI エージェント）が先に保存していました。どちらの内容を残すか選んでください。',
        [['theirs', '相手の内容を読み込む'], ['mine', '自分の内容で上書きする']],
        function (choice) {
          shell.hideBanner();
          sync.resolveConflict(choice).then(function () {
            if (choice === 'theirs') shell.toast('相手の内容を読み込みました。自分の変更は元に戻すで確認できます（次にほかの変更を取り込むまで）。');
          });
        });
    });

    // ---------- 日付が変わったら ----------
    // 開いたまま日をまたぐと、今日の位置や遅れの判定が古くなる。タブに戻ったときと 1 分ごとに確かめる
    function renderIfNewDay() {
      if (document.hidden || T.dates.today() === ui.day) return;
      render({ panel: !panel.contains(document.activeElement) });
    }
    document.addEventListener('visibilitychange', renderIfNewDay);
    setInterval(renderIfNewDay, 60000);

    // ---------- キーボード ----------
    document.addEventListener('keydown', function (e) {
      var typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable;
      var mod = e.ctrlKey || e.metaKey;
      if (shell.isModalOpen()) {
        // 閉じる前に入力欄を確定する（消した欄には change も focusout も届かず、書いた値と編集中の印が残るため）
        if (e.key === 'Escape') { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); service.endEdit(); shell.closeModal(); }
        return;
      }
      if (mod && !typing && e.key.toLowerCase() === 'z') { e.preventDefault(); if (!canEdit()) return; if (e.shiftKey) service.redo(); else service.undo(); return; }
      if (mod && !typing && e.key.toLowerCase() === 'y') { e.preventDefault(); if (canEdit()) service.redo(); return; }
      if (typing) { if (e.key === 'Escape') e.target.blur(); return; }
      if (e.target.closest && e.target.closest('button, a, [role="button"]') && (e.key === 'Enter' || e.key === ' ')) return;
      if (e.key === 'Escape') { setMenu(false); if (ui.sel) select(null); }
      else if (e.key === 'Enter' && e.shiftKey && ui.sel && ui.sel.kind === 'task') { e.preventDefault(); addSuccessor(ui.sel.id); }
      else if (e.key === 'Enter' && ui.sel && ui.sel.kind === 'task') { e.preventDefault(); addPredecessor(ui.sel.id); }
      else if (e.key === 'Enter' && ui.sel && ui.sel.kind === 'link' && !isHtmlView()) { e.preventDefault(); insertOnLink(ui.sel); }
      else if ((e.key === 'Delete' || e.key === 'Backspace') && ui.sel) { e.preventDefault(); deleteSelection(); }
      else if (e.key === 'f' && !mod && !isHtmlView()) viewport.fit();
    });

    return {
      /** 配っている場所に新しい版があった（main.js が見つける） */
      offerUpdate: function (version) {
        if (!app.reload) return;
        // 急がない知らせ: 保存の衝突や新しい形式のデータの知らせが出ていれば、それが閉じられてから出す
        shell.banner('', '新しい版（' + version + '）を配りました。読み直すと使えます（今は ' + app.version + '）。', [['reload', '読み直す'], ['dismiss', 'あとで']],
          function (a) { shell.hideBanner(); if (a === 'reload') reloadToLatest(); }, { later: true });
      },
      start: function (opts) {
        if (app.version) $('#appVersion').textContent = '版 ' + app.version + '・データ形式 ' + T.project.SCHEMA;
        refreshFileSwitch();
        render({ fit: true });
        if (rosterWatch) rosterWatch.start(); // 名簿を読み、4 秒ごとに読み直す（共有サーバーにつないでから）
        if (opts && opts.firstRun) {
          shell.banner('', 'サンプルのプロジェクトを閲覧モードで表示しています。「新しく始める」か「サンプルのまま試す」を押すと編集モードになり、編集内容はこのブラウザに自動保存されます。',
            [['fresh', '新しく始める'], ['dismiss', 'サンプルのまま試す']],
            function (a) { shell.hideBanner(); service.setReadOnly(false); if (a === 'fresh') runCommand('new'); });
        }
        if (opts && opts.newer) {
          var where = opts.newer === 'server' ? '共有サーバーのデータ' : 'このブラウザに保存されたデータ';
          newerBanner(where + 'は、新しい版のツールで保存されています。この版で開いて保存すると新しい版で入れた情報が消えるため、開かずにサンプルを表示しています（ここでの編集は保存されません）。ツールを最新にしてから開き直してください。');
          $('#saveState').textContent = '保存していません（新しい版のデータを守っています）';
          return;
        }
        if (!sync.remoteInfo()) {
          $('#saveState').textContent = 'このブラウザに保存しています';
          if (!(opts && opts.firstRun)) offerReconnect();
        }
      }
    };
  }

  (root.Toc = root.Toc || {}).controller = { createController: createController };
})(typeof self !== 'undefined' ? self : this);
