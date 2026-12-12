/*
 * ドメイン層: 到達点（ゴール・マイルストーン）の ODSC（目的・成果物・成功の基準）
 *
 *   { objective: 文, deliverables: [文], successCriteria: [{ text, met }] }
 *
 * 一覧は空の項目と、同じ文の項目を持たない（同じ文なら先のものを残す）。met は成功の基準を満たしたか。
 * 作業は ODSC を持たない。作業が持っていたら（種類をタスクに変えた、手で書いた JSON）、消さずにメモへ移す。
 * 一覧の編集（足す・直す・消す・並べ替える・印を付ける・置き換える）は editList に集め、画面とコマンドの両方が使う。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).odsc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KEYS = ['objective', 'deliverables', 'successCriteria'];
  var LIST_NAMES = { deliverables: '成果物', successCriteria: '成功の基準' };

  function str(v) { return v === null || v === undefined ? '' : String(v); }
  /** 改行で区切った文を 1 行ずつに（空の行は捨てる） */
  function splitLines(v) { return str(v).split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean); }

  function textOf(key, x) { return key === 'successCriteria' ? x.text : x; }
  function item(key, text, met) { return key === 'successCriteria' ? { text: text, met: !!met } : text; }

  /** 空と重複を除く（同じ文なら先のものを残す） */
  function unique(list, key) {
    var seen = Object.create(null); // 「constructor」などの文も、足したものだけで判定する
    return list.filter(function (x) {
      var t = textOf(key, x);
      if (!t || seen[t]) return false;
      return (seen[t] = true);
    });
  }

  /** 外から来た値（配列か改行区切りの文字列）を一覧にそろえる。文だけの基準は満たしていないものとする */
  function list(v, key) {
    var raw = Array.isArray(v) ? v : splitLines(v);
    return unique(raw.map(function (x) {
      var obj = x && typeof x === 'object';
      var text = str(obj && key === 'successCriteria' ? x.text : x).trim();
      return item(key, text, obj && x.met === true);
    }), key);
  }

  /** 到達点が持つ ODSC にそろえる */
  function coerce(t) {
    return { objective: str(t.objective), deliverables: list(t.deliverables, 'deliverables'), successCriteria: list(t.successCriteria, 'successCriteria') };
  }

  function has(o) { return !!(str(o.objective).trim() || o.deliverables.length || o.successCriteria.length); }

  /** 変更内容に ODSC の項目が入っているか */
  function inPatch(patch) { return KEYS.some(function (k) { return patch && patch[k] !== undefined; }); }

  /** メモに移すときの文章 */
  function text(o) {
    if (!has(o)) return '';
    var bullets = function (xs) { return xs.map(function (x) { return '- ' + x; }).join('\n'); };
    return [
      o.objective.trim() ? '目的: ' + o.objective.trim() : '',
      o.deliverables.length ? '成果物:\n' + bullets(o.deliverables) : '',
      o.successCriteria.length ? '成功の基準:\n' + bullets(o.successCriteria.map(function (c) { return c.text + (c.met ? '（満たした）' : ''); })) : ''
    ].filter(Boolean).join('\n');
  }

  /** 作業のメモ。持っていた ODSC があれば後ろに移す */
  function noteWith(note, o) { return [str(note), text(o)].filter(Boolean).join('\n'); }

  /** 2 つの到達点をまとめる（a を残す）。目的はつなげ（同じなら 1 つ）、一覧は a の後ろに b の新しい文を足す */
  function merge(a, b) {
    var objectives = unique([a.objective.trim(), b.objective.trim()], 'objective');
    return {
      objective: objectives.join('\n'),
      deliverables: unique(a.deliverables.concat(b.deliverables), 'deliverables'),
      successCriteria: unique(a.successCriteria.concat(b.successCriteria), 'successCriteria')
    };
  }

  /**
   * 一覧の i 番目を指す。was は画面に出したときの文。そのあと並びが変わっていたら（ほかの人の変更、直前の削除）、
   * 同じ文の項目を探し直す。見つからなければ -1
   */
  function locate(xs, key, i, was) {
    if (was === undefined) return i >= 0 && i < xs.length ? i : -1;
    if (xs[i] !== undefined && textOf(key, xs[i]) === was) return i;
    for (var j = 0; j < xs.length; j++) if (textOf(key, xs[j]) === was) return j;
    return -1;
  }

  var OPS = { add: true, set: true, remove: true, move: true, met: true, replace: true };

  /**
   * 一覧を変えた結果を返す（元の一覧は変えない）。-> { ok: true, list, inPlace } | { ok: false, reason }
   * inPlace: その行の文だけが変わった（ほかの行も並びもそのまま）。画面は描き直さずに済む
   * op.type:
   *   add     { text }          末尾に足す（改行で区切ると 1 行ずつ）
   *   set     { i, was, text }  書き換える。空なら消し、改行があればその位置に 1 行ずつ。基準の印は 1 行めに残す。
   *                             ほかの行と同じ文になったら 1 つにまとめ、その行の印を残す（replace と同じく、同じ文はもとの印）
   *   remove  { i, was }
   *   move    { i, was, by }    by だけ動かす（-1 で上へ）。端を越えるなら何もしない
   *   met     { i, was, met }   成功の基準の印
   *   replace { texts }         置き換える。同じ文の基準は印を残す
   */
  function editList(xs, key, op) {
    if (!LIST_NAMES[key]) return { ok: false, reason: '一覧の名前が正しくありません。' };
    if (!op || !OPS[op.type]) return { ok: false, reason: '一覧の操作が正しくありません。' };
    var byIndex = op.type !== 'add' && op.type !== 'replace';
    if (byIndex && !(Number.isInteger(op.i) && op.i >= 0)) return { ok: false, reason: LIST_NAMES[key] + 'の番号が正しくありません。' };
    var out = xs.map(function (x) { return key === 'successCriteria' ? { text: x.text, met: x.met } : x; });
    var at = byIndex ? locate(out, key, op.i, op.was) : 0;
    if (at < 0) return { ok: false, reason: LIST_NAMES[key] + 'の ' + (op.i + 1) + ' 番目が見つかりません（一覧が変わったかもしれません）。' };
    switch (op.type) {
      case 'add':
        splitLines(op.text).forEach(function (t) { out.push(item(key, t, false)); });
        break;
      case 'set':
        var lines = splitLines(op.text), met = key === 'successCriteria' && out[at].met;
        // ほかの行と同じ文なら、その行の印（同じ文はもとの印を残す）
        var metOf = function (t, k) {
          for (var j = 0; j < out.length; j++) if (j !== at && textOf(key, out[j]) === t) return out[j].met;
          return k === 0 && met;
        };
        out.splice.apply(out, [at, 1].concat(lines.map(function (t, k) { return item(key, t, metOf(t, k)); })));
        break;
      case 'remove':
        out.splice(at, 1);
        break;
      case 'move':
        var to = at + op.by;
        if (to >= 0 && to < out.length) out.splice(to, 0, out.splice(at, 1)[0]);
        break;
      case 'met':
        if (key !== 'successCriteria') return { ok: false, reason: '印を付けられるのは成功の基準だけです。' };
        out[at].met = !!op.met;
        break;
      case 'replace':
        out = (op.texts || []).map(function (t) {
          t = str(t).trim();
          var was = key === 'successCriteria' && xs.filter(function (c) { return c.text === t; })[0];
          return item(key, t, was && was.met);
        });
        break;
    }
    var list = unique(out, key);
    var inPlace = op.type === 'set' && list.length === xs.length && list.every(function (x, j) {
      return j === at ? textOf(key, x) === str(op.text).trim() : textOf(key, x) === textOf(key, xs[j]);
    });
    return { ok: true, list: list, inPlace: inPlace };
  }

  return {
    KEYS: KEYS, LIST_NAMES: LIST_NAMES, coerce: coerce, has: has, inPatch: inPatch, text: text, noteWith: noteWith,
    merge: merge, locate: locate, editList: editList, textOf: textOf
  };
});
