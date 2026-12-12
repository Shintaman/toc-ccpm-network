/*
 * インフラ層: 同じ LAN の server.js を共有先にする（GET/PUT api/project、版番号で上書き事故を防ぐ）。
 * サーバーに残る過去の版も読める（GET api/backups）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).serverRepository = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var API = 'api/project';

  function createServerRepository(fetchFn, initialVersion) {
    var version = initialVersion, offered = null;
    return {
      kind: 'server',
      label: '共有サーバー',
      save: function (doc, opts) {
        return fetchFn(API, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ baseVersion: opts && opts.force ? null : version, doc: doc })
        }).then(function (r) {
          return r.json().then(function (j) {
            if (r.status === 409) {
              return { conflict: true, doc: j.doc, adopt: function () { version = j.version; } };
            }
            if (!r.ok) throw new Error(j.error || ('保存に失敗しました（' + r.status + '）'));
            version = j.version;
            return { ok: true, revision: j.version };
          });
        });
      },
      poll: function () {
        return fetchFn(API, { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
          if (!j || j.version === version || !j.doc) return null;
          offered = j.version; // 画面が取り込むまで、自分の版は進めない（見送ったまま保存すれば衝突になる）
          return j.doc;
        });
      },
      /** サーバーに残っている過去の版の一覧（新しい順） */
      backups: function () {
        return fetchFn('api/backups', { cache: 'no-store' }).then(function (r) {
          if (!r.ok) throw new Error('過去の版の一覧を取れませんでした（' + r.status + '）');
          return r.json();
        }).then(function (j) { return j.backups || []; });
      },
      /** 過去の版の中身 */
      backup: function (id) {
        return fetchFn('api/backups?id=' + encodeURIComponent(id), { cache: 'no-store' }).then(function (r) {
          return r.json().then(function (j) {
            if (!r.ok || !j.doc) throw new Error(j.error || ('過去の版を読めませんでした（' + r.status + '）'));
            return j.doc;
          });
        });
      },
      /** poll で渡した文書を画面が取り込んだ */
      accept: function () {
        if (offered !== null) version = offered;
        offered = null;
      }
    };
  }

  /** server.js から開かれていれば { repo, doc } を返す（doc はまだ無ければ null）。違えば null。 */
  function probe(win) {
    if (!/^https?:$/.test(win.location.protocol)) return Promise.resolve(null);
    return win.fetch(API, { cache: 'no-store' }).then(function (r) {
      if (!r.ok) return null;
      return r.json().catch(function () { return null; });
    }).then(function (j) {
      if (!j || typeof j.version !== 'number') return null;
      return { repo: createServerRepository(win.fetch.bind(win), j.version), doc: j.doc || null };
    }).catch(function () { return null; });
  }

  return { probe: probe, createServerRepository: createServerRepository };
});
