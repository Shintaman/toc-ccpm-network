/*
 * インフラ層: 組み立てた計画を読む（見るだけのページ）
 *
 * アプリケーション層の plan-reader-service.js が決めた約束（index・load）を満たす。
 * ページと同じ場所の plans/ に、共通のワークフロー（手元では scripts/github-plan.js）が書き出したものを読む。
 *   plans/index.json          計画の一覧 { builtAt, plans: [{ name, title, ... }] }
 *   plans/<計画名>.json        計画の JSON
 *   plans/<計画名>.build.json  組み立ての記録（時刻・警告など）
 * 書き込みはしない。いつもキャッシュを使わずに読む（組み立て直した内容をすぐ見るため）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).planFeed = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** fetch: ブラウザの fetch（テストでは置き換える）。base: plans/ の場所 */
  function createPlanFeed(fetch, base) {
    base = base || 'plans/';

    function json(name) {
      return fetch(base + encodeURIComponent(name), { cache: 'no-store' }).then(function (r) {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(name + ' を読めませんでした（' + r.status + '）');
        return r.text().then(function (t) {
          try { return JSON.parse(t); } catch (e) { throw new Error(name + ' が JSON として読めません'); }
        });
      });
    }

    return {
      index: function () { return json('index.json'); },
      load: function (name) {
        return Promise.all([json(name + '.json'), json(name + '.build.json')]).then(function (r) {
          return r[0] === null ? null : { raw: r[0], build: r[1] };
        });
      }
    };
  }

  return { createPlanFeed: createPlanFeed };
});
