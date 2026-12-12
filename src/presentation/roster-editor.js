/*
 * 表示層: 名簿のエディタ（resources.html）の画面
 *
 * 名簿のサービス（アプリケーション層の roster-service）の結果を描き、ボタンを操作につなぐだけ。
 * 名簿の決まり（名前の重なり、退いた人は直す人にできない など）はドメイン層、保存の直前の読み直しはサービスとインフラ層に任せる。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'), require('./shell'));
  else (root.Toc = root.Toc || {}).rosterEditor = factory(root.Toc.format, root.Toc.shell);
})(typeof self !== 'undefined' ? self : this, function (fmt, shellMod) {
  'use strict';

  var esc = fmt.esc;

  /** 名簿の中身の HTML（開いていないときの案内も） */
  function renderBody(state) {
    var r = state.roster;
    if (!state.supported) {
      return '<section class="rs-card"><h2>このブラウザでは名簿を開けません</h2>'
        + '<p>名簿のファイルを直接読み書きするので、パソコンの Chrome か Edge で開いてください。</p></section>';
    }
    if (!r) {
      var last = state.last ? '<button type="button" class="btn primary" data-act="reopen-last">前回の名簿「' + esc(state.last.name) + '」を開く</button>' : '';
      return '<section class="rs-card"><h2>名簿を開く</h2>'
        + '<p>組織（計画を集めるフォルダ）で共有する人の一覧です。計画を集めるフォルダの中の <code>' + esc(state.location) + '</code> を開きます。</p>'
        + '<div class="btn-row start">' + last
        + '<button type="button" class="btn' + (last ? '' : ' primary') + '" data-act="open">名簿を開く…</button>'
        + (state.canCreate ? '<button type="button" class="btn" data-act="create">新しく作る…</button>' : '') + '</div>'
        + (state.canCreate ?
          '<p class="rs-note">新しく作るときは、計画を集めるフォルダを選びます。その中に <code>' + esc(state.location) + '</code> を作ります（既に名簿があれば、作らずにそれを開きます）。</p>' :
          '<p class="rs-note">このブラウザではフォルダを選べないので、新しく作れません（名簿を開いて直すことはできます）。</p>')
        + '</section>';
    }
    var active = r.people.filter(function (p) { return !p.retired; });
    var retired = r.people.filter(function (p) { return p.retired; });
    var editors = {};
    r.editors.forEach(function (id) { editors[id] = true; });
    var names = state.editorNames;

    var head = '<section class="rs-card rs-editors">'
      + '<p class="rs-editor-line"><b>直す人:</b> ' + (names.length ? esc(names.join('、')) : '決めていません（誰でも直せます）') + '</p>'
      + (names.length ? '<p class="rs-note">直す人でなければ、直す前に直す人に相談してください（このページは止めません）。</p>' : '')
      + '<p class="rs-note">組織の ID: <span class="num">' + esc(r.org) + '</span></p>'
      + '</section>';

    var add = '<section class="rs-card"><form class="rs-add" id="rsAdd">'
      + '<label class="field grow"><span>人を足す</span><input type="text" id="rsNewName" autocomplete="off" placeholder="名前（名字と名前など、見分けられる名前）"></label>'
      + '<button type="submit" class="btn primary">足す</button></form></section>';

    function row(p) {
      var actions = '<button type="button" class="btn small" data-act="rename" data-id="' + esc(p.id) + '">名前を変える</button>'
        + (p.retired ?
          '<button type="button" class="btn small" data-act="restore" data-id="' + esc(p.id) + '">戻す</button>' :
          '<button type="button" class="btn small danger" data-act="retire" data-id="' + esc(p.id) + '">退かせる</button>');
      var check = p.retired ? '<td class="rs-check"></td>' :
        '<td class="rs-check"><label><input type="checkbox" data-editor="' + esc(p.id) + '"' + (editors[p.id] ? ' checked' : '') + '> 直す人</label></td>';
      return '<tr' + (p.retired ? ' class="rs-retired"' : '') + '><td class="rs-name">' + esc(p.name) + '</td>' + check
        + '<td class="rs-actions">' + actions + '</td></tr>';
    }
    function table(title, list, empty) {
      return '<section class="rs-card"><h2>' + esc(title) + '（' + list.length + ' 人）</h2>'
        + (list.length ? '<table class="rs-table"><tbody>' + list.map(row).join('') + '</tbody></table>' : '<p class="rs-note">' + esc(empty) + '</p>')
        + '</section>';
    }
    return head + add
      + table('いる人', active, 'まだいません。上の「人を足す」から足してください。')
      + (retired.length ? table('退いた人', retired, '') : '')
      + '<p class="rs-note">人は消さずに「退かせる」にします（計画に写した担当者が指す先を残すため）。退かせた人は直す人からも外れ、戻しても直す人には戻りません。</p>';
  }

  /**
   * @param opts.service 名簿のサービス（アプリケーション層）
   * @param opts.window  ブラウザの window（document・確認の窓に使う）
   * @param opts.app     { version }
   */
  function createRosterEditor(opts) {
    var service = opts.service, win = opts.window, doc = win.document;
    var shell = shellMod.createShell(doc);
    var el = function (id) { return doc.getElementById(id); };
    var body = el('rosterBody');
    var last = null;
    var savedAt = null;

    function render() {
      var r = service.current();
      el('fileName').textContent = r ? service.label() : '';
      el('btnSave').disabled = !r || service.isSaving();
      el('btnClose').hidden = !r;
      el('btnNew').hidden = !service.canCreate();
      el('saveState').textContent = !r ? '' : service.isSaving() ? '保存しています…' :
        service.isDirty() ? '保存していない変更があります' : savedAt ? fmt.time(savedAt) + ' に保存しました' : '';
      // 描き直しで「人を足す」に入力中の名前を消さない（保存が終わったときなど、入力の途中で描き直すことがある）
      var input = el('rsNewName'), typing = input ? input.value : '';
      var focusAdd = doc.activeElement && doc.activeElement.id === 'rsNewName';
      body.innerHTML = renderBody({ supported: service.isSupported(), roster: r, last: last, editorNames: service.editorNames(),
        location: service.location(), canCreate: service.canCreate() });
      input = el('rsNewName');
      if (input && typing) input.value = typing;
      if (input && focusAdd) input.focus();
    }

    function fail(e) {
      if (e && e.name === 'AbortError') return; // ファイルを選ぶのをやめた
      shell.banner('warn', (e && e.message) || String(e), [['close', '閉じる']], function () { shell.hideBanner(); });
    }

    function opened(r) {
      savedAt = null;
      shell.hideBanner();
      if (r.fixes && r.fixes.length) {
        shell.banner('warn', '読み込みで直したところがあります（保存すると名簿に残ります）: ' + r.fixes.map(function (f) { return f.text; }).join(' '),
          [['close', '閉じる']], function () { shell.hideBanner(); });
      } else {
        shell.toast('「' + r.label + '」を開きました');
      }
    }

    /** 保存していない変更があれば、捨ててよいか尋ねてから fn を行う */
    function guard(fn) {
      if (!service.isDirty()) { fn(); return; }
      shell.openModal('保存していない変更があります',
        '<p>保存していない変更は消えます。続けますか？</p><div class="btn-row"><button type="button" class="btn" data-m="cancel">やめる</button>'
        + '<button type="button" class="btn danger" data-m="ok">変更を捨てて続ける</button></div>',
        function (m) { shell.closeModal(); if (m === 'ok') fn(); });
    }

    function save() {
      if (!service.current() || service.isSaving()) return;
      service.save().then(function (r) {
        if (r.stale) return; // 保存の途中でほかの名簿に切り替えた
        if (r.ok) { savedAt = new Date(); shell.hideBanner(); shell.toast('保存しました'); render(); return; }
        if (r.conflict) {
          shell.banner('warn', r.message, [['reload', '読み直す'], ['close', '閉じる']], function (a) {
            shell.hideBanner();
            if (a === 'reload') service.reload().then(function (o) { opened(o); }).catch(fail);
          });
          return;
        }
        shell.banner('warn', r.message, [['close', '閉じる']], function () { shell.hideBanner(); });
      }).catch(fail);
    }

    function rename(id) {
      var p = service.current() && service.current().people.filter(function (x) { return x.id === id; })[0];
      if (!p) return;
      shell.openModal('名前を変える',
        '<label class="field"><span>新しい名前</span><input type="text" id="rsRename" autocomplete="off" value="' + esc(p.name) + '"></label>'
        + '<p class="rs-note">計画に写した担当者の名前は、計画に取り込み直すまで前のままです。</p>'
        + '<p class="rs-error" id="rsRenameMsg" aria-live="polite"></p>'
        + '<div class="btn-row"><button type="button" class="btn" data-m="cancel">やめる</button><button type="button" class="btn primary" data-m="ok">変える</button></div>',
        function (m) {
          if (m !== 'ok') { shell.closeModal(); return; }
          var r = service.rename(id, el('rsRename').value);
          if (r.ok) shell.closeModal();
          else el('rsRenameMsg').textContent = r.reason;
        });
      var input = el('rsRename');
      input.focus();
      input.select();
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doc.querySelector('#modal [data-m="ok"]').click(); }
      });
    }

    function act(name, id) {
      if (name === 'open') guard(function () { service.open().then(opened).catch(fail); });
      else if (name === 'reopen-last' && last) service.reopen(last.handle).then(opened).catch(fail);
      else if (name === 'create') {
        guard(function () {
          savedAt = null;
          service.create().then(function (r) {
            if (r.opened) { opened(r); shell.toast('名簿がもうあったので、新しくは作らずに開きました'); return; }
            savedAt = new Date();
            render();
            shell.hideBanner();
            shell.toast('「' + r.folder + '/' + service.location() + '」に新しい名簿を作りました');
          }).catch(fail);
        });
      }
      else if (name === 'rename') rename(id);
      else if (name === 'retire' || name === 'restore') {
        var r = service[name](id);
        if (!r.ok) shell.toast(r.reason);
      }
    }

    return {
      start: function () {
        el('appVersion').textContent = 'v' + opts.app.version;
        service.onChange(render);
        el('btnOpen').addEventListener('click', function () { act('open'); });
        el('btnNew').addEventListener('click', function () { act('create'); });
        el('btnSave').addEventListener('click', save);
        el('btnClose').addEventListener('click', function () {
          guard(function () { savedAt = null; shell.hideBanner(); service.close().then(function () { return service.lastFile(); }).then(function (l) { last = l; render(); }); });
        });
        body.addEventListener('click', function (e) {
          var b = e.target.closest('[data-act]');
          if (b) act(b.dataset.act, b.dataset.id);
        });
        body.addEventListener('change', function (e) {
          var c = e.target.closest('[data-editor]');
          if (!c) return;
          var r = service.setEditor(c.dataset.editor, c.checked);
          if (!r.ok) { shell.toast(r.reason); render(); }
        });
        body.addEventListener('submit', function (e) {
          if (e.target.id !== 'rsAdd') return;
          e.preventDefault();
          var input = el('rsNewName');
          var r = service.add(input.value);
          if (!r.ok) { shell.toast(r.reason); return; }
          el('rsNewName').value = '';
          el('rsNewName').focus();
        });
        doc.addEventListener('keydown', function (e) {
          if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); save(); }
          else if (e.key === 'Escape' && shell.isModalOpen()) shell.closeModal();
        });
        win.addEventListener('beforeunload', function (e) {
          if (!service.isDirty()) return;
          e.preventDefault();
          e.returnValue = '';
        });
        render();
        service.lastFile().then(function (l) { last = l; if (!service.current()) render(); });
      }
    };
  }

  return { renderBody: renderBody, createRosterEditor: createRosterEditor };
});
