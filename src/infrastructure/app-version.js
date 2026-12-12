/*
 * インフラ層: ツールの版と、配っている場所（GitHub Pages・共有サーバー）にある新しい版の見つけ方。
 *
 * 版は package.json の version と同じにする（NAME は name と同じ。test/version.test.js が確かめる）。配るたびに上げる。
 * ブラウザは配られたファイルをしばらく使い回すので、新しい版を配っても前の版のまま動くことがある。
 * 配っている package.json をキャッシュを使わずに読み、新しい版なら知らせる。手元の index.html（file://）や
 * 1 ファイル版では比べる相手がないので、何もしない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).appVersion = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var NAME = 'toc-backward-network', VERSION = '0.18.1';
  var EVERY = 5 * 60 * 1000;

  /** a が b より新しい版か（'0.10.0' > '0.9.1' のように数で比べる。読めない版は新しいとみなさない） */
  function isNewer(a, b) {
    var x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
    if (x.length !== 3 || x.some(isNaN)) return false;
    for (var i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > (y[i] || 0);
    return false;
  }

  /**
   * 配っている版。読めないとき（file://、置いていない、通信の失敗）と、このツールのものでない package.json
   * （1 ファイル版をほかのプロジェクトの Pages に置いたときなど）は null
   */
  function latest(win) {
    if (!/^https?:$/.test(win.location.protocol)) return Promise.resolve(null);
    return win.fetch('package.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (p) { return p && p.name === NAME && typeof p.version === 'string' ? p.version : null; })
      .catch(function () { return null; });
  }

  /**
   * 開いたとき・数分おき・画面に戻ったときに確かめ、新しい版を見つけたら onNewer(版) を 1 回だけ呼ぶ。
   * 配っている版のほうが古いとき（版を戻した、配信の途中）は知らせない。everyMs: 確かめる間隔（既定 5 分）
   */
  function watch(win, onNewer, everyMs) {
    var told = false;
    function check() {
      if (told) return;
      latest(win).then(function (v) {
        if (told || !v || !isNewer(v, VERSION)) return;
        told = true;
        onNewer(v);
      });
    }
    check();
    var timer = win.setInterval(check, everyMs || EVERY);
    win.document.addEventListener('visibilitychange', function () { if (win.document.visibilityState === 'visible') check(); });
    return { stop: function () { win.clearInterval(timer); } };
  }

  /**
   * 新しい版で読み直す。ページを読み直すだけだと、スクリプトやスタイルは前の版がそのまま使われることがあるので、
   * 同じ場所から配られているものをキャッシュを使わずに取り直してから読み直す
   */
  function refreshAndReload(win) {
    var d = win.document, origin = win.location.origin;
    var urls = [].map.call(d.querySelectorAll('script[src], link[rel="stylesheet"][href]'), function (e) { return e.src || e.href; })
      .filter(function (u) { return u.indexOf(origin + '/') === 0; });
    return Promise.all(urls.map(function (u) { return win.fetch(u, { cache: 'reload' }).catch(function () { return null; }); }))
      .then(function () { win.location.reload(); });
  }

  return { NAME: NAME, VERSION: VERSION, isNewer: isNewer, latest: latest, watch: watch, refreshAndReload: refreshAndReload };
});
