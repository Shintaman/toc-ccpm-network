/*
 * インフラ層: このブラウザへの保存（localStorage）。同期の約束 save(doc) / load() を満たす。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).browserCache = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function createBrowserCache(storage, key) {
    key = key || 'toc-backward-network:v1';
    return {
      load: function () {
        try {
          var s = storage.getItem(key);
          return s ? JSON.parse(s) : null;
        } catch (e) { return null; }
      },
      save: function (doc) {
        try { storage.setItem(key, JSON.stringify(doc)); return true; } catch (e) { return false; }
      }
    };
  }

  /**
   * ファイルごとに分けて保存する。scope.id() が同期しているファイルの id（なければ null）。
   * ファイルと同期していないときは、分ける前と同じ鍵を使う（それまでの保存をそのまま読める）。
   */
  function createScopedCache(storage, scope, key) {
    key = key || 'toc-backward-network:v1';
    function keyOf(id) { return id ? key + ':file:' + id : key; }
    function at() { return createBrowserCache(storage, keyOf(scope.id())); }
    return {
      load: function () { return at().load(); },
      save: function (doc) { return at().save(doc); },
      /**
       * keep にない id のファイルの分を消す（最近のファイルの一覧から外れたファイルの保存が、容量を使い続けないように）。
       * 一覧を読めなかったときに全部消さないよう、keep が空なら何もしない
       */
      prune: function (keep) {
        if (!keep || !keep.length) return;
        var prefix = key + ':file:', drop = [];
        try {
          for (var i = 0; i < storage.length; i++) {
            var k = storage.key(i);
            if (k && k.indexOf(prefix) === 0 && keep.indexOf(k.slice(prefix.length)) < 0) drop.push(k);
          }
          drop.forEach(function (k) { storage.removeItem(k); });
        } catch (e) { /* 消せなくても困らない */ }
      }
    };
  }

  return { createBrowserCache: createBrowserCache, createScopedCache: createScopedCache };
});
