/*
 * ドメイン層: 稼働日のカレンダー
 *
 * 日程の計算は「開始日から数えて何稼働日目か」（0 始まり、小数あり）で行い、日付や画面上の位置にはここで直す。
 * 休みは project.nonWorking: { weekends: 土日を休む, national: 日本の祝日を休む, extra: ほかの休み } で決める。
 * extra は 'YYYY-MM-DD' か 'YYYY-MM-DD〜YYYY-MM-DD'（期間）の並び。
 * 開始日がなければ休みは考えず、稼働日 = 日数として扱う。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dates'), require('./holidays'));
  else (root.Toc = root.Toc || {}).calendar = factory(root.Toc.dates, root.Toc.holidays);
})(typeof self !== 'undefined' ? self : this, function (dates, holidays) {
  'use strict';

  var EPS = 1e-9, LIMIT = 3660; // 休みが続きすぎるときの打ち切り（約 10 年）
  var RANGE = /^(\d{4}-\d{2}-\d{2})\s*[~〜～]\s*(\d{4}-\d{2}-\d{2})$/;

  /** 休みの設定の既定値（土日と祝日を休む） */
  function defaults() { return { weekends: true, national: true, extra: [] }; }

  /** ほかの休みの 1 件を整える。正しくなければ null */
  function normalizeEntry(s) {
    s = String(s == null ? '' : s).trim();
    if (dates.isValid(s)) return s;
    var m = s.match(RANGE);
    if (m && dates.isValid(m[1]) && dates.isValid(m[2])) return m[1] <= m[2] ? m[1] + '〜' + m[2] : m[2] + '〜' + m[1];
    return null;
  }

  function splitExtra(v) {
    return (Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\n,、]+/))
      .map(function (x) { return String(x == null ? '' : x).trim(); }).filter(Boolean);
  }

  /** 文字列（改行・読点・カンマ区切り）か配列から、ほかの休みの一覧を作る。正しくない行は捨て、重なりはまとめる */
  function parseExtra(v) {
    var out = [];
    splitExtra(v).forEach(function (x) { var e = normalizeEntry(x); if (e && out.indexOf(e) < 0) out.push(e); });
    return out;
  }

  /** 日付として読めない行 */
  function invalidExtra(v) {
    return splitExtra(v).filter(function (x) { return !normalizeEntry(x); });
  }

  function normalize(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    return { weekends: raw.weekends !== false, national: raw.national !== false, extra: parseExtra(raw.extra || []) };
  }

  /**
   * @param {string|null} startDate 開始日（0 稼働日目の起点）
   * @param {object} nonWorking 休みの設定
   */
  function create(startDate, nonWorking) {
    var cfg = normalize(nonWorking), extra = {};
    cfg.extra.forEach(function (e) {
      var m = e.match(RANGE);
      if (!m) { extra[e] = true; return; }
      for (var d = m[1], n = 0; d <= m[2] && n < LIMIT; d = dates.addDays(d, 1), n++) extra[d] = true;
    });

    /** 休みの種類（'extra' ほかの休み / 'holiday' 祝日 / 'weekend' 土日）。稼働日なら null */
    function kind(iso) {
      if (extra[iso]) return 'extra';
      if (cfg.national && holidays.nameOf(iso)) return 'holiday';
      if (cfg.weekends) {
        var wd = dates.parse(iso).getDay();
        if (wd === 0 || wd === 6) return 'weekend';
      }
      return null;
    }
    /** 休みの名前（祝日名・土曜・日曜・休み）。稼働日なら null */
    function reason(iso) {
      var k = kind(iso);
      if (k === 'extra') return '休み';
      if (k === 'holiday') return holidays.nameOf(iso);
      if (k === 'weekend') return dates.parse(iso).getDay() === 0 ? '日曜' : '土曜';
      return null;
    }
    function isWorking(iso) { return kind(iso) === null; }

    /** a 以上 b 未満（a <= b）の稼働日の数。日を 1 つずつ数えず、週の数と休みの一覧から出す */
    function countWorking(a, b) {
      var days = dates.daysBetween(a, b);
      if (days <= 0) return 0;
      var off = 0;
      if (cfg.weekends) {
        var wd = dates.parse(a).getDay(), rest = days % 7;
        off += Math.floor(days / 7) * 2;
        for (var k = 0; k < rest; k++) { var x = (wd + k) % 7; if (x === 0 || x === 6) off++; }
      }
      // 平日にある祝日・ほかの休み（土日と重なるものは数え済み）
      var seen = {};
      function more(iso) {
        if (iso < a || iso >= b || seen[iso]) return;
        seen[iso] = true;
        var w = dates.parse(iso).getDay();
        if (!cfg.weekends || (w !== 0 && w !== 6)) off++;
      }
      if (cfg.national) {
        for (var y = Number(a.slice(0, 4)); y <= Number(b.slice(0, 4)); y++) Object.keys(holidays.ofYear(y)).forEach(more);
      }
      Object.keys(extra).forEach(more);
      return days - off;
    }

    if (!startDate) {
      return {
        startDate: null, isWorking: isWorking, reason: reason, kind: kind,
        index: function () { return null; }, dateAt: function () { return null; },
        startOf: function () { return null; }, endOf: function () { return null; },
        startOffset: function (w) { return w; }, endOffset: function (w) { return w; }
      };
    }

    // 稼働日の一覧（開始日から先 fwd、開始日より前 back）を必要な分だけ作る
    var fwd = [], back = [];
    function at(i) {
      if (i >= 0) {
        var d = fwd.length ? dates.addDays(fwd[fwd.length - 1], 1) : startDate;
        while (fwd.length <= i) {
          for (var n = 0; !isWorking(d) && n < LIMIT; n++) d = dates.addDays(d, 1);
          fwd.push(d);
          d = dates.addDays(d, 1);
        }
        return fwd[i];
      }
      var j = -i - 1, b = back.length ? dates.addDays(back[back.length - 1], -1) : dates.addDays(startDate, -1);
      while (back.length <= j) {
        for (var k = 0; !isWorking(b) && k < LIMIT; k++) b = dates.addDays(b, -1);
        back.push(b);
        b = dates.addDays(b, -1);
      }
      return back[j];
    }

    /** iso より前にある稼働日の数（開始日から数えて）。休みの日なら次の稼働日と同じ値 */
    function index(iso) {
      if (!dates.isValid(iso)) return null;
      return iso >= startDate ? countWorking(startDate, iso) : -countWorking(iso, startDate);
    }
    function dateAt(w) { return at(Math.floor(w + EPS)); }
    function offset(iso) { return dates.daysBetween(startDate, iso); }

    return {
      startDate: startDate, isWorking: isWorking, reason: reason, kind: kind, index: index, dateAt: dateAt,
      /** w 稼働日目に始まる作業の開始日 */
      startOf: function (w) { return dateAt(w); },
      /** w 稼働日目に終わる作業の最終日（その日のうちに終わる日）。0 なら開始日 */
      endOf: function (w) { return dateAt(Math.max(0, Math.ceil(w - EPS) - 1)); },
      /** 画面上の位置（開始日からの暦の日数）。作業の始まり */
      startOffset: function (w) {
        var i = Math.floor(w + EPS);
        return offset(at(i)) + Math.max(0, w - i);
      },
      /** 画面上の位置。作業の終わり（稼働日の区切りなら、休みの前の日の終わり） */
      endOffset: function (w) {
        var i = Math.floor(w + EPS), frac = w - i;
        if (frac > EPS) return offset(at(i)) + frac;
        return i <= 0 ? offset(at(0)) : offset(at(i - 1)) + 1;
      }
    };
  }

  return { create: create, defaults: defaults, normalize: normalize, parseExtra: parseExtra, invalidExtra: invalidExtra, normalizeEntry: normalizeEntry };
});
