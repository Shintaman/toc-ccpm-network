/*
 * 組み立て（コンポジションルート）
 *
 * 各層の部品をここでつなぐ。依存の向きは 表示層 → アプリケーション層 → ドメイン層 で、
 * インフラ層（保存先）はアプリケーション層が決めた約束を満たす形でここから渡す。
 */
(function (root) {
  'use strict';

  var T = root.Toc;
  var FILE_PARAM = 'file'; // 新しいタブで開くファイル（?file=<最近のファイルの id>）

  function memoryStorage() {
    var m = {};
    return {
      getItem: function (k) { return k in m ? m[k] : null; },
      setItem: function (k, v) { m[k] = String(v); },
      removeItem: function (k) { delete m[k]; }
    };
  }

  function browserStorage(name) {
    try { var s = root[name || 'localStorage']; s.getItem('x'); return s; } catch (e) { return memoryStorage(); }
  }

  /**
   * このタブの内容がどのファイルのものか。新しいタブで開くとき（?file=<最近のファイルの id>）はそれを使い、
   * 読み直しで繰り返さないようにアドレスから外す（タブごとの置き場に残る）
   */
  function fileScope() {
    var id = null;
    try {
      var url = new root.URL(root.location.href);
      id = url.searchParams.get(FILE_PARAM);
      if (id) {
        url.searchParams.delete(FILE_PARAM);
        root.history.replaceState(null, '', url.href);
      }
    } catch (e) { /* アドレスを読めなければ、タブごとの置き場だけを使う */ }
    return T.fileScope.createFileScope({
      store: T.browserCache.createBrowserCache(browserStorage('sessionStorage'), 'toc-backward-network:tab-file:v1'),
      id: id
    });
  }

  /**
   * 最初に開く文書。共有サーバーかこのブラウザの保存が、このツールより新しい形式なら開かない（newer）。
   * そのときは保存先を触らずにサンプルで始める（この版で保存し直すと、新しい版で入れた情報が消えるため）。
   */
  function initialDocument(remote, cache, scope) {
    var sample = function (newer) {
      return { doc: T.project.normalize(T.sampleProject(T.dates.today())), firstRun: !newer, newer: newer || null };
    };
    if (remote && remote.doc) {
      if (T.project.isNewer(remote.doc)) return sample('server');
      return { doc: T.project.normalize(remote.doc), firstRun: false };
    }
    var saved = cache.load();
    if (saved && T.project.isNewer(saved)) return sample('browser');
    if (saved) {
      try { return { doc: T.project.normalize(saved), firstRun: false }; } catch (e) { /* 壊れていたらサンプルへ */ }
    }
    // ファイルと同期するタブなのに、そのファイルの保存がない: つなぎ直せば中身が入るので、空で待つ
    if (scope.id()) return { doc: T.project.create(), firstRun: false, awaiting: true };
    return sample(null);
  }

  /** そのファイルを新しいタブで開くアドレス（fileScope が読む） */
  function tabUrl(id) {
    var url = new root.URL(root.location.href);
    url.searchParams.set(FILE_PARAM, id);
    url.hash = '';
    return url.href;
  }

  function boot() {
    var storage = browserStorage();
    var scope = fileScope();
    var cache = T.browserCache.createScopedCache(storage, scope);
    T.serverRepository.probe(root).then(function (remote) {
      if (remote) scope.set(null); // 共有サーバーを使うときは、手元のファイルと同期しない
      var init = initialDocument(remote, cache, scope);
      if (init.newer) {
        // 新しい形式のデータを残すため、このブラウザの保存と控えには書かない。共有サーバーにもつながない
        storage = memoryStorage();
        cache = T.browserCache.createScopedCache(storage, scope);
        remote = null;
      }
      var service = T.projectService.createProjectService({ doc: init.doc, today: T.dates.today, readOnly: true }); // 開いたときは閲覧モード
      var sync = T.syncService.createSyncService({ service: service, cache: cache });
      var backups = T.backupService.createBackupService({
        service: service, scope: scope, store: T.browserCache.createBrowserCache(storage, 'toc-backward-network:backups:v1')
      });
      if (init.awaiting) backups.ignoreCurrent(); // 空で待っている内容は控えにしない（戻すとファイルを空にする）
      else if (!init.firstRun && !init.newer) backups.start();
      var fileStore = T.fileRepository.createFileStore(root);
      var fileSync = T.fileSyncService.createFileSyncService({
        service: service, sync: sync, store: fileStore, scope: scope
      });
      // 名簿を読み、見張る（選んだ名簿は最近のファイルのその計画の行と一緒に覚える。共有サーバーならサーバーの名簿）
      var rosterWatch = T.rosterWatchService.createRosterWatchService({
        sync: sync, scope: scope, store: T.rosterReader.createRosterReader(root, fileStore)
      });
      // 最近のファイルの一覧から外れたファイルの保存を片付ける（このタブのファイルは残す）
      fileSync.recent().then(function (list) {
        if (list.length) cache.prune(list.map(function (f) { return f.id; }).concat(scope.id() || []));
      });
      // 版を出し、配っている場所に新しい版があれば知らせる（読み直すときはスクリプトも取り直す）
      var version = T.appVersion;
      var app = { version: version.VERSION, reload: function () { return version.refreshAndReload(root); } };
      var controller = T.controller.createController({
        service: service, sync: sync, backups: backups, fileSync: fileSync, rosterWatch: rosterWatch, sample: T.sampleProject, window: root, app: app,
        tabUrl: tabUrl
      });
      if (remote) sync.connect(remote.repo, { push: !remote.doc });
      controller.start({ firstRun: init.firstRun && !remote, newer: init.newer });
      version.watch(root, function (v) { controller.offerUpdate(v); });
    });
  }

  boot();
})(typeof self !== 'undefined' ? self : this);
