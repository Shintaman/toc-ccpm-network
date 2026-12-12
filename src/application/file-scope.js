/*
 * アプリケーション層: このタブの内容がどのファイルのものか
 *
 * 2 つのタブで別々のファイルと同期しても混ざらないように、このブラウザへの保存と控えをファイルごとに分ける。
 * その鍵として、同期しているファイル（最近のファイルの id）を覚える。ファイルと同期していなければ null。
 * 読み直したときに同じファイルへ戻れるよう、タブごとの置き場（sessionStorage）に残す。
 *
 * 置き場が満たす約束: load() -> id | null、save(id)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).fileScope = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** @param {object} [opts.store] タブごとの置き場。opts.id: 置き場より優先する初めの id（新しいタブで開くとき） */
  function createFileScope(opts) {
    opts = opts || {};
    var store = opts.store || null;
    var id = opts.id || (store && store.load()) || null;
    if (typeof id !== 'string') id = null;
    if (store && opts.id) store.save(id);
    var fns = [];

    return {
      id: function () { return id; },
      /**
       * 内容がどのファイルのものかを変える。
       * 内容を差し替えるときは、差し替える直前に呼ぶ。o.keep: 内容はそのままで、そのファイルのものになる（新しく保存した・同期をやめた）
       */
      set: function (next, o) {
        next = next || null;
        if (next === id) return;
        id = next;
        if (store) store.save(id);
        var keep = !!(o && o.keep);
        fns.forEach(function (f) { f(id, { keep: keep }); });
      },
      /** 変わったら fn(id, { keep }) */
      subscribe: function (fn) { fns.push(fn); }
    };
  }

  return { createFileScope: createFileScope };
});
