/*
 * アプリケーション層: 組み立てた計画を読む（見るだけのページ・GitHub 版）
 *
 * 計画を開く・読み直す・切り替える。書き込みはしない。
 * このツールより新しい形式の計画は開かない（ファイル版と同じ決まり）。計算はいつも計画中で、今日の分を覚えておく。
 *
 * 読み手（インフラ層）が満たす約束:
 *   index()    -> Promise<{ plans: [{ name, title, ... }] } | null>   計画の一覧（なければ null）
 *   load(name) -> Promise<{ raw: 計画の JSON, build: 組み立ての記録 | null } | null>   計画（なければ null）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/project'), require('../domain/schedule'));
  else (root.Toc = root.Toc || {}).planReaderService = factory(root.Toc.project, root.Toc.schedule);
})(typeof self !== 'undefined' ? self : this, function (project, schedule) {
  'use strict';

  /**
   * @param {object} opts
   * @param {object} opts.feed   組み立てた計画の読み手（上の約束）
   * @param {function} opts.today 今日の日付 'YYYY-MM-DD' を返す
   */
  function createPlanReaderService(opts) {
    var feed = opts.feed, today = opts.today;
    var plans = [], name = null, doc = null, build = null, cached = null, refused = null;
    var ticket = 0; // 読み込みの番号。追い越された読み込みの結果は捨てる

    /** 読んだ計画を取り込む。-> { ok, changed } か、断ったときは { ok: false, newer | missing } */
    function take(loaded, wanted) {
      // 開けなかったときも計画名は覚えておき、読み直しで、組み立てられた・直ったときに開けるようにする
      var none = function (r) { name = wanted; doc = null; build = null; cached = null; return r; };
      if (!loaded) return none({ ok: false, missing: true, name: wanted });
      if (project.isNewer(loaded.raw)) {
        var key = JSON.stringify(loaded.raw);
        var again = refused === key && doc === null && name === wanted;
        refused = key;
        return none({ ok: false, newer: true, again: again, name: wanted });
      }
      refused = null;
      var next = project.normalize(loaded.raw);
      // 組み立てるたびに更新日時は変わるので、中身で比べる。組み立ての記録（時刻・警告）はいつも入れ替える
      // 見積のない作業の印は記録にしかない（見積に 1 を書いても計画は同じ）ので、印が変わったときも描き直させる
      var changed = name !== wanted || !doc || !project.sameContent(doc, next) ||
        JSON.stringify((build || {}).unestimated) !== JSON.stringify((loaded.build || {}).unestimated);
      name = wanted;
      build = loaded.build || null;
      if (changed) { doc = next; cached = null; }
      return { ok: true, changed: changed, name: wanted };
    }

    function read(wanted) {
      var mine = ++ticket;
      return feed.load(wanted).then(function (loaded) {
        if (mine !== ticket) return { ok: false, stale: true, name: wanted };
        return take(loaded, wanted);
      });
    }

    return {
      /** 計画の一覧を読み直す -> [{ name, title, ... }] */
      list: function () {
        return feed.index().then(function (index) {
          plans = (index && index.plans) || [];
          return plans.slice();
        });
      },
      plans: function () { return plans.slice(); },
      /** 計画を開く（切り替える）。先に始めた読み込みはこれに追い越される */
      open: function (wanted) { return read(wanted); },
      /** 開いている計画を読み直す。開いていなければ { ok: false, none: true } */
      refresh: function () {
        if (!name) return Promise.resolve({ ok: false, none: true });
        return read(name);
      },
      name: function () { return name; },
      current: function () { return doc; },
      build: function () { return build; },
      /** 計画中の計算（今日の分を覚えておく） */
      analysis: function () {
        if (!doc) return null;
        var day = today();
        if (!cached || cached.day !== day) cached = { day: day, an: schedule.analyze(doc, { today: day }) };
        return cached.an;
      }
    };
  }

  return { createPlanReaderService: createPlanReaderService };
});
