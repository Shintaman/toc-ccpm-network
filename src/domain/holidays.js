/*
 * ドメイン層: 日本の祝日（国民の祝日に関する法律にもとづいて計算する。ネットにはつながない）
 *
 * 振替休日（祝日が日曜なら、その後の最初の祝日でない日）と、国民の休日（祝日に挟まれた平日）も含む。
 * 春分・秋分の日は近似式（1980〜2099 年で有効）。2019〜2021 年の特例（即位・東京オリンピック）も入れている。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dates'));
  else (root.Toc = root.Toc || {}).holidays = factory(root.Toc.dates);
})(typeof self !== 'undefined' ? self : this, function (dates) {
  'use strict';

  var cache = {};

  function iso(y, m, d) { return dates.toISO(new Date(y, m - 1, d)); }
  /** m 月の第 n 月曜日 */
  function nthMonday(y, m, n) {
    var first = new Date(y, m - 1, 1).getDay();
    return iso(y, m, 1 + ((8 - first) % 7) + (n - 1) * 7);
  }
  function equinox(y, base) { return Math.floor(base + 0.242194 * (y - 1980) - Math.floor((y - 1980) / 4)); }

  /** その年の祝日 { 'YYYY-MM-DD': 名前 } */
  function ofYear(y) {
    if (cache[y]) return cache[y];
    var h = {};
    function add(d, name) { if (d) h[d] = name; }
    add(iso(y, 1, 1), '元日');
    add(y >= 2000 ? nthMonday(y, 1, 2) : iso(y, 1, 15), '成人の日');
    add(iso(y, 2, 11), '建国記念の日');
    if (y >= 2020) add(iso(y, 2, 23), '天皇誕生日');
    add(iso(y, 3, equinox(y, 20.8431)), '春分の日');
    add(iso(y, 4, 29), y >= 2007 ? '昭和の日' : 'みどりの日');
    add(iso(y, 5, 3), '憲法記念日');
    if (y >= 2007) add(iso(y, 5, 4), 'みどりの日');
    add(iso(y, 5, 5), 'こどもの日');
    var umi = y === 2020 ? iso(y, 7, 23) : y === 2021 ? iso(y, 7, 22) : y >= 2003 ? nthMonday(y, 7, 3) : iso(y, 7, 20);
    add(umi, '海の日');
    if (y >= 2016) add(y === 2020 ? iso(y, 8, 10) : y === 2021 ? iso(y, 8, 8) : iso(y, 8, 11), '山の日');
    add(y >= 2003 ? nthMonday(y, 9, 3) : iso(y, 9, 15), '敬老の日');
    add(iso(y, 9, equinox(y, 23.2488)), '秋分の日');
    var sports = y === 2020 ? iso(y, 7, 24) : y === 2021 ? iso(y, 7, 23) : y >= 2000 ? nthMonday(y, 10, 2) : iso(y, 10, 10);
    add(sports, y >= 2020 ? 'スポーツの日' : '体育の日');
    add(iso(y, 11, 3), '文化の日');
    add(iso(y, 11, 23), '勤労感謝の日');
    if (y >= 1989 && y <= 2018) add(iso(y, 12, 23), '天皇誕生日');
    if (y === 2019) {
      add(iso(y, 5, 1), '天皇の即位の日');
      add(iso(y, 10, 22), '即位礼正殿の儀の行われる日');
    }

    // 国民の休日: 前後が祝日の平日（日曜は除く）
    Object.keys(h).forEach(function (d) {
      var mid = dates.addDays(d, 1), next = dates.addDays(d, 2);
      if (h[next] && !h[mid] && dates.parse(mid).getDay() !== 0) h[mid] = '国民の休日';
    });
    // 振替休日: 日曜の祝日のあと、最初の祝日でない日
    Object.keys(h).sort().forEach(function (d) {
      if (dates.parse(d).getDay() !== 0) return;
      var x = dates.addDays(d, 1);
      while (h[x]) x = dates.addDays(x, 1);
      if (x.slice(0, 4) === String(y)) h[x] = '振替休日';
    });
    cache[y] = h;
    return h;
  }

  /** 祝日なら名前、そうでなければ null */
  function nameOf(isoDate) {
    var d = dates.parse(isoDate);
    if (!d) return null;
    return ofYear(d.getFullYear())[isoDate] || null;
  }

  return { ofYear: ofYear, nameOf: nameOf };
});
