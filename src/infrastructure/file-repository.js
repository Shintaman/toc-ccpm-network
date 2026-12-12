/*
 * インフラ層: 手元の JSON ファイルを共有先にする（Chrome / Edge の File System Access API）。
 * 共有フォルダ（Google ドライブ パソコン版など）に置いたファイルなら、ほかの人や AI エージェントの更新も poll で拾える。
 *
 * 外からの変更の見分け方:
 * - 最後に読み書きした中身を覚えておき、中身が違えば変更とみなす（更新日時の新旧には頼らない。
 *   共有フォルダは相手のパソコンの時刻をそのまま付けることがあり、時計がずれていると見落とすため）。
 * - 毎回中身を読むのは重いので、更新日時か大きさが前と違うときと、FULL_CHECK 回に 1 回だけ読む。
 * 保存の直前にも中身を確かめ、外で書き換わっていれば上書きせず衝突として返す（sync-service が利用者に選ばせる）。
 * poll で見つけた変更は、画面が取り込んだ（accept が呼ばれた）ときに初めて「知っている中身」にする。
 * 取り込みを見送ったまま保存しようとすれば、衝突として気づける。
 * createFileStore(win) は、アプリケーション層の file-sync-service が求めるファイル置き場の約束を満たす
 * （ファイルを選ぶ・作る・つなぎ直す、前回と最近のファイルを IndexedDB に覚える）。
 * 覚えるのは file-sync-service が同期を始められたあと（remember）。開けなかったファイルは覚えない。
 * 最近のファイルの行には、その計画と一緒に読む名簿のファイルの取っ手も覚える（rosterOf / setRoster。roster-reader.js が使う）。
 * 計画の画面は、保存の直前に外の中身が JSON として読めなければ上書きする（書きかけ・壊れた中身は相手の内容として扱えないため）。
 * 名簿のエディタ（roster-store.js）は opts.accepts を渡し、読めない・別の種類の中身なら上書きせずに断る（{ refused }）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).fileRepository = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TYPES = [{ description: 'TOC ネットワーク (JSON)', accept: { 'application/json': ['.json'] } }];
  var FULL_CHECK = 5; // poll 5 回（約 20 秒）に 1 回は中身まで比べる

  function isSupported(win) {
    var inFrame;
    try { inFrame = win.self !== win.top; } catch (e) { inFrame = true; }
    return typeof win.showSaveFilePicker === 'function' && !inFrame;
  }

  function serialize(doc) { return JSON.stringify(doc, null, 2); }

  /**
   * ファイルの取っ手（FileSystemFileHandle と同じ getFile / createWritable を持つもの）を共有先にする。
   * @param handle      ファイルの取っ手
   * @param initialText 開いたときに読んだ中身（新しく作ったファイルなら null）
   * @param opts        { accepts(doc) -> boolean }: 渡すと、保存の直前に外で変わっていた中身が JSON として読めない、
   *                    または accepts が false のとき、上書きせずに { refused: 'unreadable' | 'kind' } を返す（渡さなければ上書きする）
   */
  function createFileRepository(handle, initialText, opts) {
    var accepts = opts && typeof opts.accepts === 'function' ? opts.accepts : null;
    // known: 最後に読み書きした（または取り込んだ）中身と、そのときの更新日時・大きさ
    var known = { text: initialText == null ? null : initialText, mtime: null, size: null };
    var offered = null; // poll で渡して、まだ取り込まれていない中身と、読んだときの更新日時・大きさ
    var polls = 0;

    function stat() {
      return handle.getFile().then(function (f) { return { file: f, mtime: f.lastModified, size: f.size }; });
    }
    /** 中身はすぐ覚える。更新日時・大きさが取れなければ空にして、次の poll で中身を比べ直す */
    function know(text) {
      known.text = text;
      return stat().then(function (s) { known.mtime = s.mtime; known.size = s.size; })
        .catch(function () { known.mtime = null; known.size = null; });
    }
    function unreadable(msg) { var e = new Error(msg); e.unreadable = true; return e; }

    return {
      kind: 'file',
      label: handle.name,
      /** 開いたときに読んだ中身の更新日時・大きさを取る（openRepository が呼ぶ） */
      prime: function () { return know(known.text); },
      /** opts.force: 外で書き換わっていても上書きする */
      save: function (doc, saveOpts) {
        var text = serialize(doc);
        // 消えていれば確かめずに書く（書けばファイルは作り直される）。
        // ほかの理由で読めなければ保存を失敗にする（確かめずに書くと、外の変更を黙って消しかねない）
        var check = saveOpts && saveOpts.force || known.text === null ? Promise.resolve(null) :
          stat().then(function (s) { return s.file.text(); }).catch(function (e) {
            if (e && e.name === 'NotFoundError') return null;
            throw e;
          });
        return check.then(function (current) {
          if (current !== null && current !== known.text && current !== text) {
            var theirs = null;
            try { theirs = JSON.parse(current); } catch (e) { /* 書きかけ・壊れた中身は相手の内容として扱えないので上書きする（accepts を渡したときは断る） */ }
            if (accepts && !theirs) return { refused: 'unreadable' };
            if (accepts && !accepts(theirs)) return { refused: 'kind' };
            if (theirs) {
              return { conflict: true, doc: theirs, adopt: function () { return know(current); } };
            }
          }
          return handle.createWritable().then(function (w) {
            return w.write(text).then(function () { return w.close(); });
          }).then(function () { return know(text); }).then(function () { return { ok: true }; });
        });
      },
      /** poll で渡した文書を画面が取り込んだ */
      accept: function () {
        // 読んだときの更新日時・大きさを使う（今のを取ると、その後の外の変更を見落とす）
        if (offered !== null) known = offered;
        offered = null;
        return Promise.resolve();
      },
      /** 外で書き換わっていれば文書を返す（なければ null）。JSON として読めなければ unreadable の失敗にする */
      poll: function () {
        polls++;
        return stat().then(function (s) {
          var touched = s.mtime !== known.mtime || s.size !== known.size;
          if (!touched && polls % FULL_CHECK !== 0) return null;
          return s.file.text().then(function (text) {
            if (text === known.text) { known.mtime = s.mtime; known.size = s.size; offered = null; return null; }
            var doc;
            // 読めないあいだは毎回失敗にする（null を返すと、直ったように見えてしまう。何度も知らせないのは sync-service の役目）
            try { doc = JSON.parse(text); } catch (e) {
              throw unreadable('「' + handle.name + '」を JSON として読めません。正しい JSON に直すと読み込みます。');
            }
            offered = { text: text, mtime: s.mtime, size: s.size }; // 取り込まれるまで known にはしない
            return doc;
          });
        });
      }
    };
  }

  /** 読んだ中身を「知っている中身」にした共有先を作る。Promise<repo> */
  function openRepository(handle, text, opts) {
    var repo = createFileRepository(handle, text, opts);
    return repo.prime().then(function () { delete repo.prime; return repo; });
  }

  /** ファイルの取っ手から中身を読み、共有先にする。{ repo, doc, handle } を返す。opts は createFileRepository へ渡す */
  function readHandle(h, opts) {
    return h.getFile().then(function (f) { return f.text(); }).then(function (text) {
      var doc;
      try { doc = JSON.parse(text); } catch (e) {
        throw new Error('「' + h.name + '」を JSON として読めません。このツールで書き出した JSON を選んでください。');
      }
      return openRepository(h, text, opts).then(function (repo) { return { repo: repo, doc: doc, handle: h }; });
    });
  }

  /** 書き込みの許可を確かめ（なければ尋ね）、読み直す。尋ねるので、ボタンを押したときに呼ぶこと。opts は createFileRepository へ渡す */
  function reopen(h, opts) {
    var mode = { mode: 'readwrite' };
    var ask = typeof h.queryPermission !== 'function' ? Promise.resolve('granted') :
      h.queryPermission(mode).then(function (s) { return s === 'granted' ? s : h.requestPermission(mode); });
    return ask.then(function (s) {
      if (s !== 'granted') throw new Error('「' + h.name + '」への書き込みが許可されませんでした。');
      return readHandle(h, opts);
    });
  }

  // ---- 前回と最近のファイルを覚える ----
  // Chrome / Edge はファイルの取っ手を IndexedDB に保存できる。再読み込みのあと 1 クリックでつなぎ直せるように。
  var DB = 'toc-backward-network', STORE = 'files', LAST = 'last', RECENT = 'recent', RECENT_MAX = 10;

  /** IndexedDB の db の STORE で fn(objectStore) を行い、fn が返した要求の結果を返す。IndexedDB がなければ null */
  function withStore(win, mode, fn, db) {
    return new Promise(function (resolve, reject) {
      if (!win.indexedDB) { resolve(null); return; }
      var req = win.indexedDB.open(db || DB, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(STORE); };
      req.onerror = function () { reject(req.error); };
      req.onsuccess = function () {
        var db = req.result, tx = db.transaction(STORE, mode), r = fn(tx.objectStore(STORE));
        tx.oncomplete = function () { db.close(); resolve(r ? r.result : null); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
      };
    });
  }

  function sameEntry(a, b) {
    if (a === b) return Promise.resolve(true);
    if (!a || !b || typeof a.isSameEntry !== 'function') return Promise.resolve(false);
    return a.isSameEntry(b).catch(function () { return false; });
  }

  function usable(h) { return !!h && typeof h.getFile === 'function'; }

  /**
   * ファイル置き場（file-sync-service の約束を満たす）。取っ手（handle）は中身を見ずにそのまま受け渡す。
   */
  function createFileStore(win) {
    function get(key) { return withStore(win, 'readonly', function (st) { return st.get(key); }); }
    function put(key, value) { return withStore(win, 'readwrite', function (st) { return st.put(value, key); }); }
    function recentList() { return get(RECENT).then(function (l) { return Array.isArray(l) ? l : []; }); }
    function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
    /** 一覧と、その中で handle と同じファイルの項目（なければ null）。{ list, old, same } */
    function findEntry(handle) {
      return recentList().then(function (list) {
        return Promise.all(list.map(function (e) { return sameEntry(e.handle, handle); })).then(function (same) {
          return { list: list, same: same, old: list.filter(function (e, i) { return same[i]; })[0] || null };
        });
      });
    }

    return {
      isSupported: function () { return isSupported(win); },
      /**
       * 既存のファイルを選んで読む。{ repo, doc, handle }
       * 種類では絞り込まない（macOS では共有フォルダなどの .json が JSON と見なされず選べないことがあるため）。
       */
      pick: function () {
        return win.showOpenFilePicker({ multiple: false }).then(function (hs) { return readHandle(hs[0]); });
      },
      /** 新しいファイルを選ぶ（中身は同期を始めるときに書き込まれる）。{ repo, handle } */
      create: function (suggestedName) {
        return win.showSaveFilePicker({ suggestedName: suggestedName, types: TYPES }).then(function (h) {
          return { repo: createFileRepository(h, null), handle: h };
        });
      },
      reopen: reopen,
      /** 前回同期していたファイル。{ name, handle } か null */
      last: function () {
        if (!isSupported(win)) return Promise.resolve(null);
        return get(LAST).then(function (h) { return usable(h) ? { name: h.name, handle: h } : null; })
          .catch(function () { return null; });
      },
      /** 最近同期したファイル（新しい順）。[{ id, name, project, at, handle }] */
      recent: function () {
        if (!isSupported(win)) return Promise.resolve([]);
        return recentList().then(function (list) {
          return list.filter(function (e) { return e && usable(e.handle); }).map(function (e) {
            return { id: e.id, name: e.name, project: e.project, at: e.at, handle: e.handle };
          });
        }).catch(function () { return []; });
      },
      /** 最近のファイルでの id。一覧になければ新しく振る（覚えるのは remember） */
      idOf: function (handle) {
        return findEntry(handle).then(function (f) { return f.old ? f.old.id : newId(); }).catch(newId);
      },
      /**
       * 前回のファイルにし、最近のファイル（新しい順に RECENT_MAX 件）の先頭に置く。覚えた id を返す（覚えられなければ null）。
       * info.project: 一覧に出すプロジェクト名。info.id: idOf で得た id。一覧にすでにあればその id を使う
       * （2 つのタブが同じファイルを同時に初めて開いたとき、先に覚えたタブの id を後から書き換えないため）
       */
      remember: function (handle, info) {
        return put(LAST, handle).then(function () { return findEntry(handle); }).then(function (f) {
          var entry = {
            id: f.old ? f.old.id : (info && info.id) || newId(),
            handle: handle, name: handle.name,
            project: (info && info.project) || (f.old && f.old.project) || '',
            at: new Date().toISOString()
          };
          if (f.old && f.old.roster) entry.roster = f.old.roster; // その計画と一緒に覚えた名簿（setRoster）は残す
          var list = [entry].concat(f.list.filter(function (e, i) { return !f.same[i]; })).slice(0, RECENT_MAX);
          return put(RECENT, list).then(function () { return entry.id; });
        }).catch(function () { return null; });
      },
      /** 前回のファイルを忘れる（同期をやめたとき）。最近のファイルの一覧には残す */
      forget: function () {
        return withStore(win, 'readwrite', function (st) { return st.delete(LAST); }).catch(function () { return null; });
      },
      /** その計画（最近のファイルの id）と一緒に覚えた名簿のファイルの取っ手。なければ null（roster-reader.js が使う） */
      rosterOf: function (id) {
        if (!isSupported(win) || !id) return Promise.resolve(null);
        return recentList().then(function (list) {
          var e = list.filter(function (x) { return x && x.id === id; })[0];
          return e && usable(e.roster) ? e.roster : null;
        }).catch(function () { return null; });
      },
      /** 名簿のファイルの取っ手を、最近のファイルのその計画の行と一緒に覚える。覚えたら true（一覧にその行がなければ false） */
      setRoster: function (id, roster) {
        return recentList().then(function (list) {
          var found = false;
          var next = list.map(function (e) {
            if (!e || e.id !== id) return e;
            found = true;
            return Object.assign({}, e, { roster: roster });
          });
          return found ? put(RECENT, next).then(function () { return true; }) : false;
        }).catch(function () { return false; });
      },
      /** 最近のファイルの一覧から外す（ファイルそのものは消さない） */
      removeRecent: function (id) {
        return recentList().then(function (list) {
          return put(RECENT, list.filter(function (e) { return e.id !== id; }));
        }).catch(function () { return null; });
      },
      same: sameEntry
    };
  }

  /** ほかの置き場（名簿のエディタ）が、計画の画面とは別の IndexedDB（db）に覚えるための読み書き */
  function keyStore(win, db) {
    return {
      get: function (key) { return withStore(win, 'readonly', function (st) { return st.get(key); }, db); },
      put: function (key, value) { return withStore(win, 'readwrite', function (st) { return st.put(value, key); }, db); }
    };
  }

  return {
    isSupported: isSupported, createFileRepository: createFileRepository, openRepository: openRepository,
    readHandle: readHandle, reopen: reopen, keyStore: keyStore, usable: usable, createFileStore: createFileStore
  };
});
