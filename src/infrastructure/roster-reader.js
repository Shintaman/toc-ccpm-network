/*
 * インフラ層: 計画の画面が名簿を読む先（読むだけ。書くのは名簿のエディタの roster-store.js）
 *
 * - 手元のファイル（Chrome / Edge の File System Access API）: 利用者が選んだ名簿のファイルを、更新日時と大きさが変わったときだけ読み直す。
 *   選んだ名簿は、計画の画面の「最近のファイル」のその計画の行と一緒に覚える（file-repository.js の rosterOf / setRoster）。
 *   読み直したページで読むには許可が要ることがある（尋ねるのはボタンを押したときだけ: open の ask）。
 * - 共有サーバー: GET api/roster（server.js が、配っている計画と同じフォルダの名簿を毎回読んで返す）。
 * 中身が名簿かどうか・名簿の形は確かめない（アプリケーション層の roster-watch-service.js がドメイン層の roster.js で確かめる）。
 * createRosterReader(win, fileStore) は、roster-watch-service が求める名簿の読み先の約束を満たす。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./file-repository'));
  else (root.Toc = root.Toc || {}).rosterReader = factory(root.Toc.fileRepository);
})(typeof self !== 'undefined' ? self : this, function (files) {
  'use strict';

  var API = 'api/roster';

  function permissionError(text) { var e = new Error(text); e.permission = true; return e; }

  /** 名簿のファイルを読む。read() -> null（前に読んだときから更新日時も大きさも変わっていない）| { text } | { error, missing } */
  function createReader(handle) {
    var known = null; // 最後に読んだときの { mtime, size }
    return {
      name: handle.name,
      read: function () {
        return handle.getFile().then(function (f) {
          if (known && known.mtime === f.lastModified && known.size === f.size) return null;
          return f.text().then(function (text) {
            known = { mtime: f.lastModified, size: f.size };
            return { text: text };
          });
        }).catch(function (e) {
          known = null; // 読めるようになったら、中身を読み直す
          return { error: e && e.message || String(e), missing: !!e && e.name === 'NotFoundError' };
        });
      }
    };
  }

  function createRosterReader(win, fileStore) {
    return {
      /** 名簿のファイルを選んで覚え、読み直せるか（選べなければ、画面はふつうのファイル選択で 1 回だけ読む） */
      isSupported: function () { return files.isSupported(win) && typeof win.showOpenFilePicker === 'function'; },
      /** 名簿のファイルを選ぶ（種類では絞り込まない。file-repository の pick と同じ理由）。やめたら AbortError の失敗 */
      pick: function () {
        return win.showOpenFilePicker({ multiple: false }).then(function (hs) { return hs[0]; });
      },
      /**
       * 読む許可を確かめて、読み手を返す。opts.ask: 許可がなければ尋ねる（ボタンを押したときだけ）。
       * 尋ねずに許可がない・許可されなかったときは e.permission の失敗
       */
      open: function (handle, opts) {
        var mode = { mode: 'read' };
        var asked = false;
        var q = typeof handle.queryPermission !== 'function' ? Promise.resolve('granted') : handle.queryPermission(mode);
        return q.then(function (s) {
          if (s === 'granted') return s;
          if (!(opts && opts.ask)) throw permissionError('名簿「' + handle.name + '」を読むには、許可が要ります。');
          asked = true;
          return handle.requestPermission(mode);
        }).then(function (s) {
          if (s !== 'granted') throw permissionError('名簿「' + handle.name + '」を読むことが' + (asked ? '許可されませんでした。' : 'できません。'));
          return createReader(handle);
        });
      },
      /** その計画（最近のファイルの id）と一緒に覚えた名簿の取っ手（なければ null） */
      saved: function (planId) { return fileStore.rosterOf(planId); },
      /** 名簿の取っ手を、その計画と一緒に覚える。覚えたら true */
      remember: function (planId, handle) { return fileStore.setRoster(planId, handle); },
      /** 共有サーバーの名簿。{ status, json? } | { error } */
      server: function () {
        return win.fetch(API, { cache: 'no-store' }).then(function (r) {
          if (!r.ok) return { status: r.status };
          return r.json().then(function (j) { return { status: r.status, json: j }; }, function () { return { status: r.status }; });
        }, function (e) { return { error: e && e.message || String(e) }; });
      }
    };
  }

  return { createRosterReader: createRosterReader, createReader: createReader };
});
