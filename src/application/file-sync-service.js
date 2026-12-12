/*
 * アプリケーション層: 手元のファイルと同期する（ファイルを開く・作る・つなぎ直す・最近のファイルから選ぶ・閉じる）
 *
 * ファイルを開いて同期するときの流れ（adopt）:
 * 1. 新しい版のツールの形式なら開かない（e.newer の失敗）
 * 2. 前のファイルへの保存待ちを済ませる（leave。切り替えると予約が取り消され、直前の変更が前のファイルに残らないため）
 * 3. 中身が今と違えば、ファイルの内容を取り込む（receive）。保存し直さず、元に戻すの履歴は区切る
 *    （元に戻すで前の内容に戻すと、それを新しいファイルに保存してしまうため）。前の内容は控え（backup-service）に残る
 * 4. 同期を始め、できてから前回・最近のファイルとして覚える（開けなかったファイルを、つなぎ直す候補に出さない）
 *
 * ファイルを閉じる・同期中に内容を差し替える（新規作成・サンプル・読み込み）ときも、先に保存待ちを済ませ、
 * 同期をやめてから差し替える（閉じたファイルの中身を書き換えないため）。閉じたファイルの内容には元に戻すで戻さず、控えに残す。
 * 保存待ちを済ませられなければ（衝突・書き込みの失敗）切り替えず、e.unsaved の失敗にする。
 * 利用者が「保存せずに続ける」を選んだら、失敗に付けた e.discard を opts.discard に渡して呼び直す。
 * e.discard はそのときの接続にだけ効く（ほかのファイルに切り替えたあとの古い選択で、保存を省かないため）。
 * 切り替えは一度に 1 つずつ行う（閉じている途中に開いたファイルを、遅れて空にしたり切ったりしないため）。
 *
 * 内容がどのファイルのものか（opts.scope、file-scope）は、内容を差し替える直前に変える（中身が同じで差し替えなくても変える）。
 * 内容はそのままで属するファイルだけ変わるとき（新しく保存した・同期をやめた）は keep で変え、このブラウザに保存し直す。
 * このブラウザへの保存と控えはそれでファイルごとに分かれる（2 つのタブで別々のファイルと同期しても混ざらない）。
 * 読み直したとき・つなぎ直すときは、このタブが同期していたファイルを選ぶ（タブが覚えていなければ、このブラウザで前回同期したファイル）。
 * タブが覚えているファイルが最近のファイルの一覧にないとき（ほかのタブで外したなど）は、別の計画を勧めない。
 *
 * ファイル置き場（store）が満たす約束（インフラ層の fileRepository.createFileStore）:
 *   isSupported()        -> boolean
 *   pick()               -> Promise<{ repo, doc, handle }>  利用者が選んだファイルを読む（やめたら AbortError の失敗）
 *   create(name)         -> Promise<{ repo, handle }>       新しいファイルを選ぶ
 *   reopen(handle)       -> Promise<{ repo, doc, handle }>  書き込みの許可を確かめて読み直す
 *   last()               -> Promise<{ name, handle } | null>
 *   recent()             -> Promise<[{ id, name, project, at, handle }]>（新しい順）
 *   idOf(handle)         -> Promise<id>  最近のファイルでの id（一覧になければ新しく振る。覚えるのは remember）
 *   remember(handle, { project, id }) -> Promise<id | null>  覚えた id（一覧にあればその id。ほかのタブが先に覚えたなど）
 *   forget() / removeRecent(id) -> Promise
 *   same(a, b)           -> Promise<boolean>  同じファイルか
 * repo は sync-service の共有先の約束を満たす。handle は中身を見ずに受け渡すだけ。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/project'));
  else (root.Toc = root.Toc || {}).fileSyncService = factory(root.Toc.project);
})(typeof self !== 'undefined' ? self : this, function (project) {
  'use strict';

  /**
   * @param {object} opts.service プロジェクトサービス
   * @param {object} opts.sync    同期サービス
   * @param {object} opts.store   ファイル置き場（上の約束）
   */
  function createFileSyncService(opts) {
    var service = opts.service, sync = opts.sync, store = opts.store;
    var scope = opts.scope || { id: function () { return null; }, set: function () {} };
    var current = null; // 同期中のファイルの取っ手

    var queue = Promise.resolve(); // 切り替えを 1 つずつ行うための待ち行列
    var connection = 0;            // つなぐ・やめるたびに進める（保存せずに続ける選択を、そのときの接続に限るため）

    function projectName(doc) { return doc && doc.project && doc.project.name || ''; }

    /** fn を、前の切り替えが終わってから行う */
    function exclusive(fn) {
      var run = queue.then(fn);
      queue = run.catch(function () { return null; });
      return run;
    }

    /** 同期中のファイル（{ label }）。ファイルと同期していなければ null */
    function syncedFile() {
      var info = sync.remoteInfo();
      return info && info.kind === 'file' ? { label: info.label } : null;
    }

    /** 今の共有先を離れる前に保存を済ませる。済ませられなければ e.unsaved の失敗（o.discard が今の接続のものなら構わず進む） */
    function leave(o) {
      if (o && o.discard === connection) return Promise.resolve();
      return sync.settle().then(function (r) {
        var info = sync.remoteInfo();
        if (r.ok || !info) return; // 共有先が外れていれば（新しい版の形式で止めたなど）残す先がない
        var e = new Error(r.conflict ?
          '「' + info.label + '」が外で書き換わっていたので、切り替えていません。どちらの内容を残すか選んでから、もう一度選んでください。' :
          '「' + info.label + '」に保存できなかったので、切り替えていません。');
        e.unsaved = true;
        e.conflict = !!r.conflict;
        e.discard = connection;
        throw e;
      });
    }

    /**
     * 同期をやめ、前回のファイルを忘れる（最近のファイルの一覧には残す）。以後の内容はどのファイルのものでもない。
     * keep: 表示している内容を残す（このブラウザに、ファイルと同期していないときの内容として保存し直す）。
     * 残さないときは、このあとすぐ内容を差し替える
     */
    function stop(keep) {
      connection++;
      current = null;
      sync.disconnect();
      scope.set(null, { keep: keep });
      if (keep) sync.saveToBrowser();
      return store.forget();
    }

    /** 覚えて、覚えた id が振った id と違えば（ほかのタブが先に覚えたなど）、このタブもそれに合わせる */
    function remember(handle, project, id) {
      return store.remember(handle, { project: project, id: id }).then(function (actual) {
        if (actual && actual !== id && scope.id() === id) {
          scope.set(actual, { keep: true });
          sync.saveToBrowser();
        }
      });
    }

    /** 読んだファイルと同期を始める。{ ok, replaced, label, fixes }（fixes: 読み込みで直した内容） */
    function adopt(o, opts) {
      return exclusive(function () {
        var fixes = [], next = project.normalize(o.doc, fixes); // 新しい版の形式なら e.newer の失敗になる
        var id;
        return leave(opts).then(function () { return store.idOf(o.handle); }).then(function (fileId) {
          id = fileId;
          var replaced = !project.sameContent(next, service.current());
          scope.set(id);
          if (replaced) service.receive(next, { reason: 'fileOpen', fixes: fixes });
          connection++;
          return sync.connect(o.repo).then(function () {
            current = o.handle;
            return remember(o.handle, next.project.name, id); // 覚え終えてから返す（最近のファイルの一覧にすぐ出るように）
          }).then(function () {
            return { ok: true, replaced: replaced, label: o.repo.label, fixes: fixes };
          });
        });
      });
    }

    /** ファイルとの同期をやめる。表示している内容はそのまま */
    function disconnect(opts) {
      return exclusive(function () { return leave(opts).then(function () { return stop(true); }); });
    }

    function byId(id) {
      return store.recent().then(function (list) {
        var f = list.filter(function (x) { return x.id === id; })[0];
        if (!f) throw new Error('その履歴が見つかりません。');
        return f;
      });
    }

    /**
     * つなぎ直す先: このタブが同期していたファイル、タブが覚えていなければ前回のファイル。{ name, handle } | null。
     * タブが覚えているファイルが最近のファイルの一覧になければ { missing: true }（前回のファイルは別の計画のことがあるので勧めない）
     */
    function reconnectTarget() {
      var id = scope.id();
      if (!id) return store.last();
      return store.recent().then(function (list) {
        var f = list.filter(function (x) { return x.id === id; })[0];
        return f ? { name: f.name, handle: f.handle } : { missing: true };
      });
    }
    var MISSING = 'このタブで同期していたファイルが、最近のファイルの一覧にありません。「ファイルを開いて同期…」で開き直してください。';

    return {
      isSupported: function () { return store.isSupported(); },
      /** ファイルを選んで開き、同期する。opts.discard: 前のファイルに保存できていなくても切り替える（失敗の e.discard を渡す） */
      open: function (opts) { return store.pick().then(function (o) { return adopt(o, opts); }); },
      /** 前回のファイルとつなぎ直す */
      reconnect: function () {
        return reconnectTarget().then(function (l) {
          if (!l) throw new Error('前回のファイルを覚えていません。');
          if (l.missing) throw new Error(MISSING);
          return store.reopen(l.handle).then(function (o) { return adopt(o); });
        });
      },
      /** 最近のファイルから選んで同期する。opts.discard は open と同じ */
      openRecent: function (id, opts) {
        return byId(id).then(function (f) { return store.reopen(f.handle); }).then(function (o) { return adopt(o, opts); });
      },
      /** 今の内容を新しいファイルに保存し、同期する。{ ok, label } */
      saveAs: function (name) {
        // 前のファイルへの保存待ちは済ませない（今の内容ごと新しいファイルに入る。前のファイルに書けないときの逃げ道にもなる）
        return store.create(name).then(function (o) {
          return exclusive(function () {
            connection++;
            return sync.connect(o.repo, { push: true }).then(function (r) {
              if (!r.ok) return r;
              current = o.handle;
              return store.idOf(o.handle).then(function (id) {
                scope.set(id, { keep: true }); // 今の内容はこのファイルのものになる
                sync.saveToBrowser();
                return remember(o.handle, projectName(service.current()), id);
              }).then(function () { return r; });
            });
          }).then(function (r) {
            return { ok: !!r.ok, label: o.repo.label };
          });
        });
      },
      disconnect: disconnect,
      /**
       * ファイルを閉じ、空の新しいプロジェクトにする（閲覧モードでも）。{ ok, label }
       * opts.discard: 保存できていなくても閉じる
       */
      close: function (opts) {
        return exclusive(function () {
          var file = syncedFile();
          return leave(opts).then(function () {
            var forgot = stop(false);
            service.receive(project.create(), { reason: 'fileClose' }); // 同期をやめたらすぐ差し替える（間の変更を残さない）
            return forgot.then(function () { return { ok: true, label: file ? file.label : '' }; });
          });
        });
      },
      /**
       * 内容を差し替える（新規作成・サンプル・読み込み）。ファイルと同期中なら、先に閉じてから差し替える。
       * { ok, closed, fixes }（closed: 閉じたファイルの名前。閉じていなければ ''。閉じたときは元に戻すで前の内容に戻さない）
       * 閲覧モードなら何も変えずに { ok: false, readOnly, reason }。形式がだめなら、ファイルを閉じる前に失敗にする。
       * opts.discard: 保存できていなくても閉じる
       */
      replace: function (raw, opts) {
        return exclusive(function () {
          var fixes = [], next = project.normalize(raw, fixes);
          var file = syncedFile();
          if (!file) {
            var r = service.replace(next);
            return r.ok ? { ok: true, closed: '', fixes: fixes } : r;
          }
          return leave(opts).then(function () {
            if (service.isReadOnly()) return service.replace(next); // 待つ間に閲覧モードにしたら、閉じずに断る
            var forgot = stop(false);
            service.receive(next, { reason: 'fileClose', fixes: fixes });
            return forgot.then(function () { return { ok: true, closed: file.label, fixes: fixes }; });
          });
        });
      },
      /**
       * このタブか前回に同期していて、今はファイルとつながっていなければ { name }、ほかは null。
       * タブが覚えているファイルが最近のファイルの一覧になければ { missing: true, message }
       */
      pendingReconnect: function () {
        if (sync.remoteInfo()) return Promise.resolve(null);
        return reconnectTarget().then(function (l) {
          if (!l || sync.remoteInfo()) return null;
          return l.missing ? { missing: true, message: MISSING } : { name: l.name };
        });
      },
      /** 最近のファイル（新しい順）。[{ id, name, project, at, current }] current: 今同期しているファイル */
      recent: function () {
        var info = sync.remoteInfo();
        var on = info && info.kind === 'file' ? current : null;
        return store.recent().then(function (list) {
          return Promise.all(list.map(function (f) { return on ? store.same(f.handle, on) : false; })).then(function (same) {
            return list.map(function (f, i) { return { id: f.id, name: f.name, project: f.project, at: f.at, current: !!same[i] }; });
          });
        });
      },
      /**
       * 最近のファイルの一覧から外す。そのファイルのブラウザへの保存は消さない（ほかのタブが同期しているかもしれないため。
       * 一覧にないファイルの保存は、開いたときに片付ける: main.js）
       */
      removeRecent: function (id) { return store.removeRecent(id); }
    };
  }

  return { createFileSyncService: createFileSyncService };
});
