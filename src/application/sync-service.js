/*
 * アプリケーション層: 保存と同期
 *
 * 文書が変わるたびに、このブラウザ（キャッシュ）へすぐ保存し、
 * 共有先（ファイル・LAN サーバー）がつながっていれば少し待ってまとめて保存する。
 * 共有先は定期的に確かめ、ほかの人の変更があれば取り込む。
 *
 * 共有先（リポジトリ）が満たす約束:
 *   kind: 'file' | 'server'、label: 画面に出す名前
 *   save(doc, { force }) -> Promise<{ ok: true, revision? } | { conflict: true, doc, adopt() }>
 *   poll()               -> Promise<doc | null>   自分の知らない変更があれば文書を返す。
 *                           中身が読めなければ unreadable を付けた失敗にする
 *   accept()             -> poll で受け取った文書を取り込んだと伝える（取り込むまで、共有先は「知らない変更」のまま扱う）
 * 任意（共有サーバー）: 過去の版を持っていれば
 *   backups()            -> Promise<[{ id, at, version, name, tasks }]>（新しい順）
 *   backup(id)           -> Promise<doc>
 * 画面には共有先そのものは渡さず、remoteInfo()（種類と名前）と history / historyDoc だけを見せる。
 * キャッシュが満たす約束: save(doc) -> 保存できなければ false（同期）
 *
 * 共有先への保存は一度に 1 つ。保存中の変更は、終わってからもう一度保存する。
 * 保存を始めてから変更がなかったときだけ「保存しました」にする。
 * 予約は、予約したときの接続にだけ効く。つなぎ直す・切ると取り消す。
 * 共有先に新しい版のツールの形式で保存されたら、取り込まず、上書きもしないように同期を止める（blocked）。
 * flush の結果: { ok: true } / { ok: false, cancelled | conflict | error }（保存できたと誤解させない）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).syncService = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function createSyncService(opts) {
    var service = opts.service, cache = opts.cache;
    var debounceMs = opts.debounceMs == null ? 700 : opts.debounceMs;
    var pollMs = opts.pollMs == null ? 4000 : opts.pollMs;
    var remote = null, timer = null, pending = false, conflict = null, pollTimer = null;
    var session = 0;                 // つなぎ直すたびに進める。前の共有先に向けた保存を、次の共有先で行わないため
    var saving = null, queued = null; // 保存中の Promise と、終わったあとの保存の予約（{ session, force, promise, resolve }）
    var changes = 0;                 // 手元の変更の数（保存を始めてから変わったかを見分ける）
    var statusFns = [], conflictFns = [];

    function status(s) {
      s.target = remote ? remote.kind : 'browser';
      s.label = remote ? remote.label : '';
      s.at = new Date();
      statusFns.forEach(function (f) { f(s); });
    }

    var edits = 0; // 手元で変えた・保存した回数（確かめている間に変わったかを見分ける）
    var cachedOk = true; // 最後にこのブラウザへ保存できたか（共有先がないときは、ここが唯一の保存先）

    service.subscribe(function (change) {
      var cached = cachedOk = cache.save(service.current()) !== false;
      if (change.local) edits++;
      if (!change.local || change.quiet) return;
      changes++;
      if (remote) {
        pending = true;
        clearTimeout(timer);
        timer = setTimeout(flush, debounceMs);
        status({ state: 'saving' });
      } else if (cached) {
        status({ state: 'saved' });
      } else {
        // 共有先がなければ、ブラウザが唯一の保存先。保存できたように見せない
        status({ state: 'error', message: 'このブラウザに保存できませんでした（容量の不足など）。JSON に書き出して手元に残してください。' });
      }
    });

    var CANCELLED = { ok: false, cancelled: true };

    /** 共有先のデータが新しい版のツールの形式になった。この版で上書きすると情報が消えるので同期を止める */
    function block() {
      var label = remote ? remote.label : '';
      status({ state: 'blocked', message: '「' + label + '」は新しい版のツールで保存されました。同期を止めています。ツールを最新にしてから開き直してください。' });
      session++;
      cancelQueued();
      clearTimeout(timer);
      remote = null;
      pending = false;
      conflict = null;
      return { ok: false, blocked: true };
    }

    /** 予約を取り消す（待っている呼び出し側には、保存しなかったと返す） */
    function cancelQueued() {
      if (!queued) return;
      queued.resolve(CANCELLED);
      queued = null;
    }

    /** 共有先に保存する。保存中なら予約して、終わってから今の内容で保存する（返す Promise はそこまで待つ） */
    function flush(force) {
      clearTimeout(timer);
      timer = null;
      if (saving) {
        if (!queued) {
          var q = queued = { session: session, force: false };
          q.promise = new Promise(function (resolve) { q.resolve = resolve; });
        }
        queued.force = queued.force || !!force;
        return queued.promise;
      }
      if (!remote) { pending = false; return Promise.resolve({ ok: true }); }
      saving = saveOnce(!!force).then(function (result) {
        saving = null;
        var q = queued;
        queued = null;
        if (q) {
          if (q.session !== session) q.resolve(CANCELLED);
          else if (conflict) q.resolve({ ok: false, conflict: true }); // 利用者が選ぶまで保存し直さない
          else q.resolve(flush(q.force));
        }
        return result;
      });
      return saving;
    }

    function saveOnce(force) {
      var target = remote, at = session, upTo = changes;
      edits++;
      return target.save(service.snapshot(), { force: force }).then(function (r) {
        if (at !== session) return CANCELLED;
        if (r.conflict && service.isNewer(r.doc)) return block();
        if (r.conflict) {
          conflict = r;
          status({ state: 'conflict' });
          conflictFns.forEach(function (f) { f(r); });
          return { ok: false, conflict: true };
        }
        if (r.revision != null) { service.setRevision(r.revision); cache.save(service.current()); }
        if (changes !== upTo) return { ok: true }; // 保存中にまた変わった。次の保存で「保存しました」にする
        pending = false;
        status({ state: 'saved' });
        return { ok: true };
      }, function (e) {
        if (at !== session) return CANCELLED;
        status({ state: 'error', message: e && e.message });
        return { ok: false, error: e && e.message };
      });
    }

    var readError = false, polling = null;
    function readFailed(e) {
      if (readError) return; // 同じ失敗を何度も知らせない
      readError = true;
      status({ state: 'readError', message: e && e.message });
    }
    function tick() {
      // 前の確かめがまだ終わっていなければ待つ（重なると、古い結果で新しい変更を「取り込んだ」ことにしてしまう）
      if (!remote || polling === remote || pending || saving || conflict || service.isEditing()) return;
      var target = remote, seen = edits;
      polling = target;
      target.poll().then(function (doc) {
        if (target !== remote) return;
        if (readError) { readError = false; status({ state: 'connected' }); }
        // 確かめている間に編集・保存したら、取り込みを見送る（accept しないので、相手の変更は次の確認か保存の衝突で気づける）
        if (!doc || seen !== edits || pending || saving || conflict || service.isEditing()) return;
        try {
          service.receive(doc);
        } catch (e) {
          if (e && e.newer) block(); else readFailed(e);
          return;
        }
        if (target.accept) target.accept();
        status({ state: 'received' });
      }).catch(function (e) {
        // 読めない中身（壊れた JSON など）は知らせる。一時的な失敗は黙って次の確認でやり直す
        if (target === remote && e && e.unreadable) readFailed(e);
      }).then(function () {
        if (polling === target) polling = null;
      });
    }

    return {
      onStatus: function (fn) { statusFns.push(fn); },
      onConflict: function (fn) { conflictFns.push(fn); },
      /** 共有先につなぐ。push を付けると今の内容でいったん上書きする。 */
      connect: function (repo, o) {
        session++;
        cancelQueued();
        clearTimeout(timer); // 前の共有先に向けた保存待ちも止める
        remote = repo;
        conflict = null;
        pending = false;
        if (!pollTimer && pollMs > 0) pollTimer = setInterval(tick, pollMs);
        if (o && o.push) { pending = true; return flush(true); } // 書けるまでは保存待ち（失敗しても保存したことにしない）
        status({ state: 'connected' });
        return Promise.resolve({ ok: true });
      },
      disconnect: function () {
        session++;
        cancelQueued();
        remote = null;
        pending = false;
        conflict = null;
        clearTimeout(timer);
        status({ state: 'saved' });
      },
      /** 今の共有先の種類と名前（なければ null）。hasHistory: 過去の版を持っているか */
      remoteInfo: function () {
        return remote ? { kind: remote.kind, label: remote.label, hasHistory: typeof remote.backups === 'function' } : null;
      },
      /** 共有先の過去の版の一覧（持っていなければ空） */
      history: function () {
        return remote && typeof remote.backups === 'function' ? Promise.resolve(remote.backups()) : Promise.resolve([]);
      },
      historyDoc: function (id) {
        if (!remote || typeof remote.backup !== 'function') return Promise.reject(new Error('過去の版を持っていない共有先です。'));
        return Promise.resolve(remote.backup(id));
      },
      hasPending: function () { return pending; },
      /** 今の内容をこのブラウザに保存し直す（保存先の鍵が変わったとき。file-scope で内容のファイルが変わったなど） */
      saveToBrowser: function () {
        cachedOk = cache.save(service.current()) !== false;
        return cachedOk;
      },
      /** 衝突の解決: 'theirs' 相手の内容を取り込む / 'mine' 自分の内容で上書き */
      resolveConflict: function (choice) {
        var c = conflict;
        if (!c) return Promise.resolve();
        if (choice === 'theirs') {
          // 相手の内容を「知っている中身」にし終えてから取り込む（それまでは conflict のままで確認を止める）
          return Promise.resolve(c.adopt && c.adopt()).then(function () {
            if (conflict !== c) return; // 待っている間に共有先を切り替えた・閉じた
            if (service.isNewer(c.doc)) { block(); return; }
            conflict = null;
            pending = false;
            service.receive(c.doc, { undoable: true });
            status({ state: 'received' });
          });
        }
        conflict = null;
        return flush(true);
      },
      flush: flush,
      /**
       * 保存待ちがなくなるまで保存する（保存している間の変更も含める）。離れる前・読み直す前に使う。
       * 共有先がなければ、このブラウザへの保存が済んでいるかを確かめる。
       * { ok } / { ok: false, conflict | cancelled | error }（失敗の例外も error にする）
       */
      settle: function settle() {
        // 共有先がなければ、このブラウザへの保存が済んでいるか（失敗していたら、もう一度保存してみる）
        if (!remote && !cachedOk) {
          cachedOk = cache.save(service.current()) !== false;
          if (!cachedOk) return Promise.resolve({ ok: false, error: 'このブラウザに保存できませんでした。' });
        }
        if (!pending) return Promise.resolve({ ok: true });
        return flush().then(function (r) {
          return r && r.ok ? settle() : r || { ok: false };
        }, function (e) { return { ok: false, error: e && e.message }; });
      },
      checkNow: tick
    };
  }

  return { createSyncService: createSyncService };
});
