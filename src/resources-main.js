/*
 * 組み立て（名簿のエディタ・resources.html）
 *
 * 名簿の置き場（インフラ層）を名簿のサービス（アプリケーション層）に組み込み、エディタの画面（表示層）につなぐ。
 * 計画の部品（計画のサービス・同期・控え・ブラウザの保存・共有サーバー）は読み込まない。
 */
(function (root) {
  'use strict';

  var T = root.Toc;

  function boot() {
    // 置き場（インフラ層）は、アプリケーション層のサービスに組み込んで渡す（main.js・viewer-main.js と同じ形）
    var service = T.rosterService.createRosterService({ store: T.rosterStore.createRosterStore(root) });
    var editor = T.rosterEditor.createRosterEditor({ service: service, window: root, app: { version: T.appVersion.VERSION } });
    editor.start();
  }

  boot();
})(typeof self !== 'undefined' ? self : this);
