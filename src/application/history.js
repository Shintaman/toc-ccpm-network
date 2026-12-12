/*
 * アプリケーション層: 元に戻す・やり直す（文書のスナップショットを積む）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).history = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function createHistory(limit) {
    var undo = [], redo = [];
    limit = limit || 200;
    return {
      /** 変更前の状態を記録する。新しい変更をしたらやり直しの履歴は消える。 */
      record: function (snapshot) {
        undo.push(snapshot);
        if (undo.length > limit) undo.shift();
        redo = [];
      },
      /** current を退避して 1 つ前の状態を返す（なければ null）。 */
      undo: function (current) {
        if (!undo.length) return null;
        redo.push(current);
        return undo.pop();
      },
      redo: function (current) {
        if (!redo.length) return null;
        undo.push(current);
        return redo.pop();
      },
      /** 履歴をすべて消す（外から取り込んだ内容を、元に戻すで消さないため） */
      clear: function () { undo = []; redo = []; },
      canUndo: function () { return undo.length > 0; },
      canRedo: function () { return redo.length > 0; }
    };
  }

  return { createHistory: createHistory };
});
