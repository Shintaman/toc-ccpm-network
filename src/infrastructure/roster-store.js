/*
 * インフラ層: 名簿のファイルの置き場（Chrome / Edge の File System Access API）
 *
 * 読み書きと保存の直前の読み直しは file-repository.js の仕組みを使う。計画の画面との違い:
 * - 保存の直前に外で変わっていた中身が JSON として読めない・名簿でない（kind が違う）ときは、上書きせずに断る（{ refused }）。
 *   共有ドライブが同期の途中で書きかけの中身を見せていることがあり、上書きすると相手の変更を消すため。
 * - 覚えるのは最後に開いた名簿だけ。計画の画面とは別の IndexedDB（DB）に覚える（計画の「最近のファイル」に名簿を混ぜない）。
 *   閉じても忘れず、ほかの名簿を開いた・作ったときに置き換える。
 * - 新しく作るときは、計画を集めるフォルダを選んでもらい、決まった場所（DIR/FILE）にページが作る。
 *   保存の窓（showSaveFilePicker）で既にある名簿を選ぶと、選んだ時点でブラウザがファイルを空にするため使わない。
 *   既に名簿があれば書かずに、それを返す（開くかどうかは roster-service が決める）。
 * createRosterStore(win) は、アプリケーション層の roster-service が求める名簿の置き場の約束を満たす。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./file-repository'), require('../domain/roster'));
  else (root.Toc = root.Toc || {}).rosterStore = factory(root.Toc.fileRepository, root.Toc.roster);
})(typeof self !== 'undefined' ? self : this, function (files, roster) {
  'use strict';

  var DB = 'toc-ccpm-network-resources', LAST = 'last';
  // 名簿の置き場所（計画を集めるフォルダの中の DIR/FILE）はドメイン層の roster.js が決める（コマンドと同じ）
  var DIR = roster.DIR, FILE = roster.FILE;
  /** 外で変わっていた中身を、名簿の変更として受け取るか（名簿でなければ上書きせずに断る） */
  var OPTS = { accepts: roster.isRoster };

  function createRosterStore(win) {
    var kv = files.keyStore(win, DB);
    return {
      isSupported: function () { return files.isSupported(win); },
      /** 既存のファイルを選んで読む。{ repo, doc, handle }（種類では絞り込まない。file-repository の pick と同じ理由） */
      pick: function () {
        return win.showOpenFilePicker({ multiple: false }).then(function (hs) { return files.readHandle(hs[0], OPTS); });
      },
      /** フォルダを選んで名簿を作れるか（showDirectoryPicker があるか） */
      canCreate: function () { return files.isSupported(win) && typeof win.showDirectoryPicker === 'function'; },
      /** 名簿の置き場所（計画を集めるフォルダからの道筋） */
      location: DIR + '/' + FILE,
      /**
       * 計画を集めるフォルダを選んでもらい、DIR/FILE を用意する。
       * - 選んだフォルダが DIR そのもの: { tooDeep: true, folder }（何も作らない）
       * - FILE が既にある: { found: true, text, repo, handle, folder }（書かない。text は読んだ中身。空のこともある）
       * - FILE がない: 作って { created: true, repo, handle, folder }（中身は roster-service がすぐ書く）
       * folder は選んだフォルダの名前（置き違えに気づけるよう、画面に出す）
       */
      create: function () {
        return win.showDirectoryPicker({ mode: 'readwrite' }).then(function (dir) {
          if (dir.name === DIR) return { tooDeep: true, folder: DIR };
          return dir.getDirectoryHandle(DIR, { create: true }).then(function (sub) {
            var found = function (h) {
              return h.getFile().then(function (f) { return f.text(); }).then(function (text) {
                return files.openRepository(h, text, OPTS).then(function (repo) { return { found: true, text: text, repo: repo, handle: h, folder: dir.name }; });
              });
            };
            return sub.getFileHandle(FILE).then(found, function (e) {
              if (!e || e.name !== 'NotFoundError') throw e;
              return sub.getFileHandle(FILE, { create: true }).then(function (h) {
                // 探してから作るまでのあいだに、ほかの人が作っていたら、書かずにそれを返す
                return h.getFile().then(function (f) { return f.text(); }).then(function (text) {
                  if (text.trim()) return found(h);
                  // 空と知っている状態から始める（書く直前にも読み直し、そのあいだにほかの人が置いた名簿を上書きしない）
                  return { created: true, repo: files.createFileRepository(h, '', OPTS), handle: h, folder: dir.name };
                });
              });
            });
          });
        });
      },
      /** 書き込みの許可を確かめて読み直す。{ repo, doc, handle } */
      reopen: function (h) { return files.reopen(h, OPTS); },
      /** 最後に開いた名簿。{ name, handle } か null */
      last: function () {
        if (!files.isSupported(win)) return Promise.resolve(null);
        return kv.get(LAST).then(function (h) { return files.usable(h) ? { name: h.name, handle: h } : null; })
          .catch(function () { return null; });
      },
      remember: function (handle) { return kv.put(LAST, handle).catch(function () { return null; }); }
    };
  }

  return { DB: DB, createRosterStore: createRosterStore };
});
