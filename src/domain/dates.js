/*
 * ドメイン層: 日付（'YYYY-MM-DD' の文字列で扱う。暦日で数える。稼働日は calendar.js）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).dates = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return toISO(new Date()); }

  function parse(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    var p = s.split('-').map(Number);
    var d = new Date(p[0], p[1] - 1, p[2]);
    // 2026-13-01 や 2026-02-30 のように繰り上がる日付は受け付けない
    return isNaN(d.getTime()) || d.getMonth() !== p[1] - 1 || d.getDate() !== p[2] ? null : d;
  }

  function isValid(s) { return parse(s) !== null; }

  function addDays(s, n) {
    var d = parse(s);
    if (!d) return null;
    d.setDate(d.getDate() + Math.round(n));
    return toISO(d);
  }

  function daysBetween(a, b) {
    var da = parse(a), db = parse(b);
    if (!da || !db) return null;
    return Math.round((db - da) / 86400000);
  }

  return { toISO: toISO, today: today, parse: parse, isValid: isValid, addDays: addDays, daysBetween: daysBetween };
});
