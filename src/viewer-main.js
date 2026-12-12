/*
 * 組み立て（見るだけのページ・GitHub ビュー版）
 *
 * 組み立てた計画の読み手（インフラ層）を計画を読むサービス（アプリケーション層）に組み込み、見るだけのコントローラー（表示層）につなぐ。
 * ブラウザの保存・控え・ファイル同期・共有サーバー・編集の部品は読み込まない（viewer.html）。
 */
(function (root) {
  'use strict';

  var T = root.Toc;

  function boot() {
    var version = T.appVersion;
    var app = { version: version.VERSION, reload: function () { return version.refreshAndReload(root); } };
    // 読み手（インフラ層）は、アプリケーション層のサービスに組み込んで渡す（ファイル版の main.js と同じ形）
    var reader = T.planReaderService.createPlanReaderService({
      feed: T.planFeed.createPlanFeed(root.fetch.bind(root), 'plans/'), today: T.dates.today
    });
    var controller = T.viewerController.createViewerController({ reader: reader, window: root, app: app });
    controller.start();
    version.watch(root, function (v) { controller.offerUpdate(v); });
  }

  boot();
})(typeof self !== 'undefined' ? self : this);
