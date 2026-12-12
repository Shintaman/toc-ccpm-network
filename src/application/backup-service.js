/*
 * アプリケーション層: 以前の版の控え
 *
 * 不具合や操作の誤りで内容がおかしくなっても戻せるように、文書の控えを残す。
 * 元に戻す（履歴）は開いている間だけのもの。こちらはブラウザを閉じても残る。
 *
 * 控えを取るとき:
 *   open    開いた時点（ツールを更新したあとに中身が変わっても、開く前の内容に戻せる）
 *   auto    編集が続いている間、一定の間隔ごと
 *   replace 新規作成・サンプル・読み込み・同期するファイルを開く・閉じるで置き換える前
 *   remote  ほかの人の変更を取り込む前
 *   restore 以前の版に戻す前
 * 直前の控えと同じ中身なら取らない。数が上限を超えたら古いものから消す。
 *
 * 控えは同期しているファイルごとに分ける（opts.scope、file-scope）。置き場はタブの間で 1 つなので、
 * 2 つのタブで別々のファイルと同期すると、ほかのファイルの控えも並ぶ。それを今のファイルに戻すと、
 * ほかの計画でこのファイルを上書きしてしまうため、戻せるのは今のファイルの控えだけにする（書き出しはできる）。
 * 数の上限はファイルごと。全体にも上限を置き、一覧から外れたファイルの控えがいつまでも残らないようにする。
 *
 * 控えの置き場が満たす約束: load() -> 控えの配列 | null、save(配列) -> 保存できなければ false
 * 控えは { id, at, reason, name, tasks, file, doc }（file: どのファイルの内容か。ファイルと同期していなければ ''）。新しいものが先頭。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/project'));
  else (root.Toc = root.Toc || {}).backupService = factory(root.Toc.project);
})(typeof self !== 'undefined' ? self : this, function (project) {
  'use strict';

  var MAX = 30, TOTAL = 100;
  // 内容を丸ごと置き換える変更の理由 → 置き換える前に取る控えの理由（fileOpen / fileClose: 同期するファイルを開く・閉じる）
  var REPLACED = { replace: 'replace', remote: 'remote', fileOpen: 'replace', fileClose: 'replace' };
  var INTERVAL_MS = 30 * 60 * 1000;

  function createBackupService(opts) {
    var service = opts.service, store = opts.store;
    var now = opts.now || function () { return new Date(); };
    var max = opts.max || MAX, total = opts.total || TOTAL;
    var scope = opts.scope || { id: function () { return null; } };
    var intervalMs = opts.intervalMs == null ? INTERVAL_MS : opts.intervalMs;
    var last = JSON.stringify(service.current()); // 直前の変更のあとの中身（置き換える前の控えに使う）
    var lastFile = here();                        // 差し替える前の内容がどのファイルのものか（file-scope は差し替える直前に変わるため）
    var lastAutoAt = now().getTime();
    var nextReason = null;
    var ignored = null; // 控えにしない中身（ファイルの中身が入るまで空で待っている内容）

    function here() { return scope.id() || ''; }
    function fileOf(e) { return e.file || ''; }

    function entries() {
      var list = store.load();
      return Array.isArray(list) ? list.filter(function (e) { return e && e.id && e.doc; }) : [];
    }

    function take(json, reason, file) {
      if (json === ignored) return null;
      var list = entries();
      var doc = JSON.parse(json);
      var prev = list.filter(function (e) { return fileOf(e) === file; })[0];
      if (prev && project.sameContent(prev.doc, doc)) return null;
      var at = now();
      var entry = {
        id: at.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
        at: at.toISOString(),
        reason: reason,
        name: (doc.project && doc.project.name) || '',
        tasks: (doc.tasks || []).filter(function (t) { return t.kind === 'task'; }).length,
        file: file,
        doc: doc
      };
      list.unshift(entry);
      var count = {};
      list = list.filter(function (e) { var f = fileOf(e); count[f] = (count[f] || 0) + 1; return count[f] <= max; }).slice(0, total);
      // 入りきらなければ（ブラウザの容量）古いものから消して入れ直す
      while (store.save(list) === false) {
        if (list.length <= 1) return null;
        list.pop();
      }
      return entry;
    }

    // 内容はそのままで属するファイルだけ変わったら（新しく保存した・同期をやめた）、次に差し替える前の控えもそのファイルに付ける。
    // 差し替える直前の切り替え（keep でない）は、差し替える前の内容のファイルを lastFile に残す
    if (scope.subscribe) scope.subscribe(function (id, o) { if (o && o.keep) lastFile = id || ''; });

    service.subscribe(function (change) {
      var prev = last, prevFile = lastFile;
      last = JSON.stringify(service.current());
      lastFile = here();
      if (REPLACED[change.reason]) {
        take(prev, nextReason || REPLACED[change.reason], prevFile);
        nextReason = null;
        return;
      }
      if (!change.local) return;
      var t = now().getTime();
      if (t - lastAutoAt >= intervalMs) {
        lastAutoAt = t;
        take(last, 'auto', here());
      }
    });

    return {
      /** 開いた時点の控えを取る */
      start: function () { return take(last, 'open', here()); },
      /** 今の中身は控えにしない（ファイルの中身が入るまでの空の内容。戻すとファイルを空にしてしまう） */
      ignoreCurrent: function () { ignored = last; },
      /** 控えの一覧（新しい順。中身は含めない）。other: ほかのファイルの控え（今の内容には戻せない） */
      list: function () {
        var file = here();
        return entries().map(function (e) {
          return { id: e.id, at: e.at, reason: e.reason, name: e.name, tasks: e.tasks, other: fileOf(e) !== file };
        });
      },
      get: function (id) {
        var e = entries().filter(function (x) { return x.id === id; })[0];
        return e ? JSON.parse(JSON.stringify(e.doc)) : null;
      },
      /** 控えの内容に戻す。戻す前の内容も控えに残し、元に戻すでも戻せる */
      restore: function (id) {
        var e = this.list().filter(function (x) { return x.id === id; })[0];
        if (!e) return { ok: false, reason: 'その控えが見つかりません。' };
        if (e.other) return { ok: false, reason: 'ほかのファイルの控えには戻せません。書き出して使ってください。' };
        return this.restoreDoc(this.get(id));
      },
      /**
       * ほかの場所（共有サーバー）の過去の版に戻す。戻す前の内容は控えに残す。
       * 共有サーバーの版だけに使う（このブラウザの控えは restore で戻す。ほかのファイルの控えを断るのはそちら）
       */
      restoreDoc: function (doc) {
        nextReason = 'restore';
        var r;
        try {
          r = service.replace(doc);
        } catch (e) {
          r = { ok: false, reason: e && e.newer ? e.message : '控えを読み込めませんでした: ' + (e && e.message) };
        }
        if (!r.ok) nextReason = null;
        return r.ok ? { ok: true } : r;
      }
    };
  }

  return { createBackupService: createBackupService };
});
