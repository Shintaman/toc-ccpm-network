/*
 * アプリケーション層: 名簿のエディタのユースケース（名簿を開く・新しく作る・人を足す・名前を変える・退かせる・戻す・直す人を決める・保存する）
 *
 * 保存は「保存」を押したときだけ行う（名簿は組織で 1 つなので、途中の状態を共有ドライブに流さない）。
 * 保存の直前に読み直し、外で変わっていれば上書きせずに知らせる（{ conflict }。読み直すかは利用者が決める）。
 * 外の中身が JSON として読めない・名簿でないときも上書きせずに断る（{ refused }。共有ドライブの同期の途中のことがある）。
 * 直す人（editors）は表示と注意だけで、守らせない（誰が開いているかはページには分からない）。
 *
 * 名簿の置き場（store）が満たす約束（インフラ層の rosterStore.createRosterStore）:
 *   isSupported()        -> boolean
 *   pick()               -> Promise<{ repo, doc, handle }>  利用者が選んだファイルを読む（やめたら AbortError の失敗）
 *   canCreate()          -> boolean  フォルダを選んで名簿を作れるか
 *   location             名簿の置き場所（計画を集めるフォルダからの道筋。画面の案内に使う）
 *   create()             -> Promise<{ tooDeep, folder } | { found, text, repo, handle } | { created, repo, handle }>
 *                           計画を集めるフォルダを選んでもらい、決まった場所に名簿のファイルを用意する（既にあれば書かずに返す）
 *   reopen(handle)       -> Promise<{ repo, doc, handle }>  書き込みの許可を確かめて読み直す
 *   last()               -> Promise<{ name, handle } | null> 最後に開いた名簿（閉じても忘れない）
 *   remember(handle)     -> Promise  最後に開いた名簿として覚える（前のものと置き換える）
 * repo.save(doc)         -> Promise<{ ok } | { conflict } | { refused: 'unreadable' | 'kind' }>、repo.label はファイルの名前
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/roster'));
  else (root.Toc = root.Toc || {}).rosterService = factory(root.Toc.roster);
})(typeof self !== 'undefined' ? self : this, function (roster) {
  'use strict';

  /** @param {object} opts.store 名簿の置き場（上の約束） */
  function createRosterService(opts) {
    var store = opts.store;
    var doc = null, repo = null, handle = null;
    var rev = 0, savedRev = 0; // 直した回数と、保存し終えたときの回数（保存の途中で直した分を、保存済みにしない）
    var saving = null;
    var generation = 0; // 開く・作る・閉じるたびに進める（前の名簿の保存の結果を、今の名簿に当てないため）
    var listeners = [];

    function emit() { listeners.forEach(function (fn) { fn(); }); }

    /** 今の名簿を差し替える（null なら閉じる）。前の名簿の保存待ちは、今の名簿のものではなくなる */
    function replace(next, o, dirty) {
      generation++;
      saving = null;
      doc = next; repo = o ? o.repo : null; handle = o ? o.handle : null;
      savedRev = 0;
      rev = dirty ? 1 : 0;
    }

    /** 読んだ名簿を今の名簿にする。読み込みで直したところがあれば、保存するまで「保存していない変更」にする */
    function adopt(o) {
      var fixes = [];
      var next = roster.normalize(o.doc, fixes); // 名簿でない・新しい版・壊れた名簿は失敗
      replace(next, o, fixes.length > 0);
      return Promise.resolve(store.remember(o.handle)).then(function () {
        emit();
        return { ok: true, label: repo.label, fixes: fixes };
      });
    }

    /** 既にある名簿を見つけて開いた（新しく作るで）。adopt と同じで、結果に opened を付ける */
    function adoptRead(o) {
      return adopt(o).then(function (r) { r.opened = true; return r; });
    }

    /** 直す。fn は roster の操作を呼び、{ ok, reason? } を返す */
    function edit(fn) {
      if (!doc) return { ok: false, reason: '名簿を開いてください。' };
      var r = fn(doc);
      if (r.ok) { rev++; emit(); }
      return r;
    }

    function label() { return repo ? repo.label : ''; }

    return {
      isSupported: function () { return store.isSupported(); },
      canCreate: function () { return store.canCreate(); },
      /** 名簿の置き場所（計画を集めるフォルダからの道筋） */
      location: function () { return store.location; },
      onChange: function (fn) { listeners.push(fn); },
      /** 今の名簿（開いていなければ null）。画面はこれを描くだけで、直すのは下の操作で行う */
      current: function () { return doc; },
      label: label,
      isDirty: function () { return !!doc && rev !== savedRev; },
      isSaving: function () { return !!saving; },
      /** 直す人の名前（名簿の並び順ではなく editors の順） */
      editorNames: function () {
        if (!doc) return [];
        return doc.editors.map(function (id) { var p = roster.find(doc, id); return p ? p.name : id; });
      },
      lastFile: function () { return store.last(); },

      /** ファイルを選んで開く。{ ok, label, fixes } */
      open: function () { return store.pick().then(adopt); },
      /** 覚えている名簿などを開き直す（書き込みの許可を尋ねるので、ボタンを押したときに呼ぶ） */
      reopen: function (h) { return store.reopen(h).then(adopt); },
      /** 開いている名簿を読み直す（保存していない変更は捨てる） */
      reload: function () {
        if (!handle) return Promise.reject(new Error('名簿を開いていません。'));
        return store.reopen(handle).then(adopt);
      },
      /**
       * 計画を集めるフォルダを選んでもらい、決まった場所に新しい名簿を作ってすぐ書く。{ ok, label, created: true }
       * 既に名簿があれば書かずに、それを開く（{ ok, label, fixes, opened: true }。組織の ID を変えないため）。
       * 既にあるファイルが名簿として読めなければ、開かず書きもせずに断る（失敗）。
       */
      create: function () {
        var where = store.location;
        return store.create().then(function (o) {
          if (o.tooDeep) {
            throw new Error('「' + o.folder + '」フォルダそのものが選ばれました。名簿はその中に作るので、1 つ上の、計画を集めるフォルダを選んでください。');
          }
          if (o.found && !o.text.trim()) {
            throw new Error('「' + where + '」がもうあり、中身が空なので、開かず、書きもしていません（組織の ID が変わると、写した計画とつながらなくなるため）。'
              + '共有ドライブの以前の版から戻すか、空のファイルだと確かめてから消して、作り直してください。');
          }
          if (o.found) {
            var raw;
            try { raw = JSON.parse(o.text); } catch (e) {
              throw new Error('「' + where + '」がもうあり、JSON として読めないので、開かず、書きもしていません。同期の途中かもしれません。少し待ってからやり直すか、ファイルを確かめてください。');
            }
            try { return adoptRead({ doc: raw, repo: o.repo, handle: o.handle }); } catch (e) {
              if (e.newer) throw e;
              throw new Error('「' + where + '」がもうあり、名簿として開けないので、書いていません。' + e.message);
            }
          }
          var fresh = roster.create();
          return o.repo.save(fresh).then(function (r) {
            if (!r.ok) {
              throw new Error('「' + where + '」を作るあいだに、ほかの人が中身を書いたので、書いていません。「開く…」で開いて確かめてください。');
            }
            replace(fresh, o, false);
            return Promise.resolve(store.remember(o.handle)).then(function () {
              emit();
              return { ok: true, label: o.repo.label, created: true, folder: o.folder };
            });
          });
        });
      },
      /** 名簿を閉じる（最後に開いた名簿は覚えたまま。次に開いたときに「前回の名簿を開く」を出す） */
      close: function () {
        replace(null, null, false);
        emit();
        return Promise.resolve();
      },

      add: function (name) { return edit(function (r) { return roster.add(r, name); }); },
      rename: function (id, name) { return edit(function (r) { return roster.rename(r, id, name); }); },
      retire: function (id) { return edit(function (r) { return roster.retire(r, id); }); },
      restore: function (id) { return edit(function (r) { return roster.restore(r, id); }); },
      /** 直す人に加える・外す（on: 加えるか） */
      setEditor: function (id, on) {
        return edit(function (r) {
          var ids = r.editors.filter(function (e) { return e !== id; });
          if (on) ids.push(id);
          return roster.setEditors(r, ids);
        });
      },

      /**
       * 保存する（保存の直前に読み直す）。
       * { ok } | { conflict, message }（外で変わっていた。上書きしていない） | { refused, message }（外の中身が名簿として読めない）
       */
      save: function () {
        if (!doc) return Promise.reject(new Error('名簿を開いていません。'));
        if (saving) return saving;
        var at = rev, name = label(), gen = generation;
        var run = repo.save(doc).then(function (r) {
          // 保存の途中でほかの名簿に切り替えていれば、結果は今の名簿のものではない
          if (gen !== generation) return { stale: true };
          if (r.ok) { savedRev = at; return { ok: true }; }
          if (r.conflict) {
            return { conflict: true, message: '「' + name + '」がほかの人に書き換えられていたので、上書きしていません。'
              + '読み直すと、ほかの人の変更が入り、ここでまだ保存していない変更は消えます（読み直してから、もう一度直してください）。' };
          }
          if (r.refused) {
            var what = r.refused === 'kind' ? '名簿でない中身に書き換わっています' : 'JSON として読めない中身になっています';
            return { refused: true, message: '「' + name + '」が' + what + '。同期の途中かもしれません。少し待ってから保存し直してください。' };
          }
          throw new Error('「' + name + '」に保存できませんでした。');
        });
        saving = run;
        var done = function () { if (saving === run) { saving = null; emit(); } };
        run.then(done, done);
        emit(); // 「保存しています…」を出す
        return run;
      }
    };
  }

  return { createRosterService: createRosterService };
});
