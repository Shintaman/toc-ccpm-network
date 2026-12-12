/*
 * ドメイン層: タスクと「原因と結果」のつながり
 *
 * 規則: つながりは循環しない / ゴールは何かの前提にならない / 同じつながりは 1 本だけ。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./project'), require('./odsc'));
  else (root.Toc = root.Toc || {}).network = factory(root.Toc.project, root.Toc.odsc);
})(typeof self !== 'undefined' ? self : this, function (project, odsc) {
  'use strict';

  function memberIdSet(doc) {
    var ids = {};
    doc.members.forEach(function (m) { ids[m.id] = true; });
    return ids;
  }

  function addTask(doc, props) {
    props = props || {};
    var id = project.nextId(doc.tasks, props.kind === 'goal' ? 'g' : props.kind === 'milestone' ? 'ms' : 't');
    var t = project.coerceTask(Object.assign({}, props, { id: id, no: project.takeNumber(doc) }), memberIdSet(doc));
    doc.tasks.push(t);
    return t;
  }

  function assign(doc, t, patch) {
    var merged = project.coerceTask(Object.assign({}, t, patch, { id: t.id, no: t.no }), memberIdSet(doc));
    Object.keys(t).forEach(function (k) { if (!(k in merged)) delete t[k]; }); // 種類を変えて持たなくなった項目
    Object.keys(merged).forEach(function (k) { t[k] = merged[k]; });
    return t;
  }

  /** 項目を変える。種類は変えない（ゴールにできるかの確かめがいるので setKind で変える） */
  function updateTask(doc, id, patch) {
    var t = project.findTask(doc, id);
    if (!t) return null;
    return assign(doc, t, Object.assign({}, patch, { kind: t.kind }));
  }

  var KIND_NAMES = { goal: 'ゴール', milestone: 'マイルストーン', task: 'タスク' };

  /**
   * 種類を変える（タスク ⇄ マイルストーン ⇄ ゴール）。
   * ゴールは何かの前提にはなれないので、結果側のつながりがあるとゴールにはできない。
   * タスクに戻すときは、日数が 0 なら 1 日にする。作業は ODSC を持たないので、書いてあればメモに移る（project.coerceTask）。
   */
  function setKind(doc, id, kind) {
    var t = project.findTask(doc, id);
    if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
    if (project.KINDS.indexOf(kind) < 0) return { ok: false, reason: '種類が正しくありません。' };
    if (t.kind === kind) return { ok: true };
    if (kind === 'goal' && successors(doc, id).length) {
      return { ok: false, reason: '「' + project.taskRef(t) + '」はほかの前工程になっているので、ゴールにはできません。マイルストーンにしてください。' };
    }
    assign(doc, t, { kind: kind, duration: kind === 'task' ? (t.duration || 1) : 0, status: kind === 'task' ? t.status : 'todo' });
    return { ok: true, kindName: KIND_NAMES[kind] };
  }

  /**
   * タスクを消す。前提と後続はつなぎ直す（A → X → B なら A → B）。ほかの道で届くつながりは足さない。
   * opts.bridge === false でつなぎ直さない。足したつながりを返す
   */
  function removeTask(doc, id, opts) {
    var preds = predecessors(doc, id), succs = successors(doc, id);
    doc.tasks = doc.tasks.filter(function (t) { return t.id !== id; });
    doc.links = doc.links.filter(function (l) { return l.from !== id && l.to !== id; });
    var added = [];
    if (opts && opts.bridge === false) return added;
    preds.forEach(function (p) {
      succs.forEach(function (s) {
        if (hasPath(doc, p, s)) return; // X を通っていたので循環にはならない
        doc.links.push({ from: p, to: s });
        added.push({ from: p, to: s });
      });
    });
    return added;
  }

  function predecessors(doc, id) {
    return doc.links.filter(function (l) { return l.to === id; }).map(function (l) { return l.from; });
  }

  function successors(doc, id) {
    return doc.links.filter(function (l) { return l.from === id; }).map(function (l) { return l.to; });
  }

  function hasLink(doc, from, to) {
    return doc.links.some(function (l) { return l.from === from && l.to === to; });
  }

  /** 前提から順に並べる（循環している作業と、その下流は入らない）。pred・succ は { id: [id] } */
  function topoOrder(ids, pred, succ) {
    var indeg = {}, q = [], out = [];
    ids.forEach(function (id) { indeg[id] = pred[id].length; if (!indeg[id]) q.push(id); });
    while (q.length) {
      var x = q.shift();
      out.push(x);
      succ[x].forEach(function (s) { if (--indeg[s] === 0) q.push(s); });
    }
    return out;
  }

  /**
   * 段（ゴールからいくつ遡ったか）。後続の段 + 1 の最大、後続がなければ 0。並べられない（循環の）作業は 0。
   * 計算（schedule）と、完了を隠したネットワーク図（残りのつながりで数え直す）の両方が使う
   * @returns {{ level: { id: number }, maxLevel: number }}
   */
  function levels(ids, pred, succ) {
    var level = {}, maxLevel = 0;
    ids.forEach(function (id) { level[id] = 0; });
    topoOrder(ids, pred, succ).reverse().forEach(function (id) {
      succ[id].forEach(function (s) { level[id] = Math.max(level[id], level[s] + 1); });
      maxLevel = Math.max(maxLevel, level[id]);
    });
    return { level: level, maxLevel: maxLevel };
  }

  /**
   * keep の作業だけにしたつながり。残さない作業だけを通って届いていた残りどうしは、飛ばしてつなぐ。
   * @param keep { id: true } 残す作業
   * @returns {{ links: [{from, to}], bridges: { 'from>to': true } }} links は本当のつながりが先、飛ばしたつながりが後
   */
  function contract(doc, keep) {
    var links = doc.links.filter(function (l) { return keep[l.from] && keep[l.to]; });
    var have = {}, bridges = {}, succ = {};
    links.forEach(function (l) { have[l.from + '>' + l.to] = true; });
    doc.links.forEach(function (l) { (succ[l.from] = succ[l.from] || []).push(l.to); });
    doc.tasks.forEach(function (t) {
      if (!keep[t.id]) return;
      var stack = (succ[t.id] || []).filter(function (id) { return !keep[id]; }), seen = {};
      while (stack.length) {
        var x = stack.pop();
        if (seen[x]) continue;
        seen[x] = true;
        (succ[x] || []).forEach(function (y) {
          if (!keep[y]) { stack.push(y); return; }
          var k = t.id + '>' + y;
          if (!have[k]) { have[k] = bridges[k] = true; links.push({ from: t.id, to: y }); }
        });
      }
    });
    return { links: links, bridges: bridges };
  }

  function hasPath(doc, from, to) {
    var succ = {};
    doc.links.forEach(function (l) { (succ[l.from] = succ[l.from] || []).push(l.to); });
    var stack = [from], seen = {};
    while (stack.length) {
      var x = stack.pop();
      if (x === to) return true;
      if (seen[x]) continue;
      seen[x] = true;
      (succ[x] || []).forEach(function (s) { stack.push(s); });
    }
    return false;
  }

  /** from（前提）→ to（結果）をつなげるか。つなげない場合は理由を返す。 */
  /** 何かの前提にできる種類か（ゴールは前提にならない） */
  function canPrecede(t) {
    return !!t && t.kind !== 'goal';
  }

  function canLink(doc, from, to) {
    var a = project.findTask(doc, from), b = project.findTask(doc, to);
    if (!a || !b) return { ok: false, reason: 'タスクが見つかりません。' };
    if (from === to) return { ok: false, reason: '同じタスク同士はつなげません。' };
    if (hasLink(doc, from, to)) return { ok: false, reason: 'すでにつながっています。' };
    if (!canPrecede(a)) return { ok: false, reason: 'ゴールは何かの前工程にはできません。' };
    if (hasPath(doc, to, from)) {
      return { ok: false, reason: '「' + project.taskRef(b) + '」はすでに「' + project.taskRef(a) + '」の前工程なので、つなぐと循環してしまいます。' };
    }
    return { ok: true };
  }

  /**
   * つなぐ。redundant: このつながりで、遠回りでも届くようになった（なくても同じになった）つながり。
   * 新しいつながり自身が遠回りで届くものなら、それも入る（削除のつなぎ直しと同じ「ほかの道で届く線は要らない」規則）
   */
  function link(doc, from, to) {
    var c = canLink(doc, from, to);
    if (!c.ok) return c;
    var key = function (l) { return l.from + '>' + l.to; }, was = {};
    redundantLinks(doc).forEach(function (l) { was[key(l)] = true; });
    doc.links.push({ from: from, to: to });
    return { ok: true, redundant: redundantLinks(doc).filter(function (l) { return !was[key(l)]; }) };
  }

  function unlink(doc, from, to) {
    doc.links = doc.links.filter(function (l) { return !(l.from === from && l.to === to); });
  }

  /**
   * 新しいタスクを作ってつなぐ。links.before: 新しいタスクを前提にするタスク（新 → それ）、links.after: 新しいタスクの前提（それ → 新）。
   * つなげないときは何も変えない（タスクだけ残ることはない）。redundant は link と同じ
   */
  function addLinked(doc, props, links) {
    var uniq = function (ids) { return (ids || []).filter(function (id, i, a) { return a.indexOf(id) === i; }); };
    var before = uniq(links && links.before), after = uniq(links && links.after);
    var tasks = {}, missing = before.concat(after).some(function (id) { return !(tasks[id] = project.findTask(doc, id)); });
    if (missing) return { ok: false, reason: 'タスクが見つかりません。' };
    if (before.length && !canPrecede(props || {})) return { ok: false, reason: 'ゴールは何かの前工程にはできません。' };
    for (var i = 0; i < after.length; i++) {
      var a = tasks[after[i]];
      if (!canPrecede(a)) return { ok: false, reason: '「' + project.taskRef(a) + '」はゴールなので、何かの前工程にはできません。' };
      for (var j = 0; j < before.length; j++) {
        var b = tasks[before[j]];
        if (a === b) return { ok: false, reason: '「' + project.taskRef(a) + '」の前と後の両方にはつなげません。' };
        if (hasPath(doc, b.id, a.id)) return { ok: false, reason: '「' + project.taskRef(b) + '」はすでに「' + project.taskRef(a) + '」の前工程なので、つなぐと循環してしまいます。' };
      }
    }
    var t = addTask(doc, props), redundant = [];
    after.forEach(function (id) { redundant.push.apply(redundant, link(doc, id, t.id).redundant); });
    before.forEach(function (id) { redundant.push.apply(redundant, link(doc, t.id, id).redundant); });
    return { ok: true, task: t, redundant: redundant };
  }

  /**
   * from → to のつながりの間に新しいタスクを挟む（from → 新 → to）。つながりがなければ何もしない。
   * 元のつながりを置き換えるだけなので、循環は生まれない。
   */
  function insertBetween(doc, from, to, props) {
    if (!hasLink(doc, from, to)) return { ok: false, reason: 'そのつながりが見つかりません。' };
    var t = addTask(doc, props || {});
    unlink(doc, from, to);
    doc.links.push({ from: from, to: t.id }, { from: t.id, to: to });
    return { ok: true, task: t };
  }

  /** from から to へ、直接のつながりを使わずに（ほかの作業を通って）届くか */
  function hasDetour(doc, from, to) {
    return successors(doc, from).some(function (s) { return s !== to && hasPath(doc, s, to); });
  }

  /** 実行中なら、確定時の日数を外す（統合・分割した作業は、確定後に足した作業と同じく見積で計画する） */
  function forgetBaseline(doc, ids) {
    var bl = doc.project.baseline;
    if (bl) ids.forEach(function (id) { delete bl.days[id]; });
  }

  /** other を keep にまとめられるか。同じ種類で、間にほかの作業を挟む道がない（あると、まとめたとき循環する） */
  function canMerge(doc, keepId, otherId) {
    var a = project.findTask(doc, keepId), b = project.findTask(doc, otherId);
    if (!a || !b) return { ok: false, reason: 'タスクが見つかりません。' };
    if (a === b) return { ok: false, reason: '同じタスク同士はまとめられません。' };
    if (a.kind !== b.kind) return { ok: false, reason: '「' + project.taskRef(a) + '」と「' + project.taskRef(b) + '」は種類が違うので、まとめられません。' };
    if (hasDetour(doc, a.id, b.id) || hasDetour(doc, b.id, a.id)) {
      return { ok: false, reason: '「' + project.taskRef(a) + '」と「' + project.taskRef(b) + '」の間にほかの作業があるので、まとめると循環してしまいます。' };
    }
    return { ok: true };
  }

  /**
   * other を keep にまとめる（other は消える）。前提と結果は両方のものを引き継ぎ、2 つの間のつながりは外す。
   * 見積・残り・実績は足し合わせ、担当は keep（未定なら other）。状態は両方完了なら完了、両方未着手なら未着手、ほかは作業中。
   * other のタイトルとメモ、作業中にしたときに消える完了分の実績はメモに残す。到達点の ODSC は両方をつなげる（同じ文の基準は keep の印を使う）。redundant は link と同じ
   */
  function mergeTasks(doc, keepId, otherId) {
    var c = canMerge(doc, keepId, otherId);
    if (!c.ok) return c;
    var a = project.findTask(doc, keepId), b = project.findTask(doc, otherId);
    var key = function (l) { return l.from + '>' + l.to; }, was = {};
    var keep = function (x) { return x === b.id ? a.id : x; };
    // もとから遠回りで届いていたつながりは、つなぎ替えたあとの名前で覚えておく（新しく要らなくなったものだけを返すため）
    redundantLinks(doc).forEach(function (l) { was[keep(l.from) + '>' + keep(l.to)] = true; });
    var seen = {};
    doc.links = doc.links.map(function (l) {
      return { from: keep(l.from), to: keep(l.to) };
    }).filter(function (l) {
      if (l.from === l.to || seen[key(l)]) return false;
      return (seen[key(l)] = true);
    });
    var status = a.status === b.status ? a.status : 'doing';
    var earliest = [a.startedOn, b.startedOn].filter(Boolean).sort()[0] || null;
    // 作業中になると実績日数は持てないので、完了していた分の実績はメモに残す
    var doneText = function (t) { return status !== 'done' && t.status === 'done' ? '（完了済み・実績 ' + (t.actual !== null ? t.actual : t.duration) + ' 日）' : ''; };
    var note = [a.note, doneText(a) ? 'まとめる前のこの作業' + doneText(a) : '', b.title || doneText(b) ? 'まとめた作業: ' + (b.title || '（無題）') + doneText(b) : '', b.note]
      .filter(Boolean).join('\n');
    // 到達点どうしなら固定日は早いほう（厳しいほう）を残す
    var point = project.isPoint(a) ? Object.assign(odsc.merge(a, b), { fixedOn: [a.fixedOn, b.fixedOn].filter(Boolean).sort()[0] || null }) : {};
    assign(doc, a, Object.assign(point, {
      duration: a.duration + b.duration, ownerId: a.ownerId || b.ownerId, status: status, note: note,
      remaining: status === 'doing' ? project.remainingOf(a) + project.remainingOf(b) : null,
      actual: status === 'done' ? (a.actual !== null ? a.actual : a.duration) + (b.actual !== null ? b.actual : b.duration) : null,
      startedOn: status === 'todo' ? null : earliest,
      finishedOn: status === 'done' ? [a.finishedOn, b.finishedOn].filter(Boolean).sort().pop() || null : null
    }));
    doc.tasks = doc.tasks.filter(function (t) { return t !== b; });
    forgetBaseline(doc, [a.id, b.id]);
    return { ok: true, task: a, redundant: redundantLinks(doc).filter(function (l) { return !was[key(l)]; }) };
  }

  /** id から 2 歩以上で届く作業（dir: 'succ' は後ろ向き、'pred' は前向き）。直接の隣を通って、その先にあるもの */
  function beyond(doc, id, dir) {
    var next = {};
    doc.links.forEach(function (l) {
      var f = dir === 'succ' ? l.from : l.to, t = dir === 'succ' ? l.to : l.from;
      (next[f] = next[f] || []).push(t);
    });
    var seen = {}, stack = [];
    (next[id] || []).forEach(function (n) { stack.push.apply(stack, next[n] || []); });
    while (stack.length) {
      var x = stack.pop();
      if (seen[x]) continue;
      seen[x] = true;
      stack.push.apply(stack, next[x] || []);
    }
    return seen;
  }

  /** id にまとめられる作業の候補（canMerge と同じ規則を、グラフを 2 回たどるだけで求める） */
  function mergeCandidates(doc, id) {
    var t = project.findTask(doc, id);
    if (!t) return [];
    var after = beyond(doc, id, 'succ'), before = beyond(doc, id, 'pred');
    return doc.tasks.filter(function (x) { return x.id !== id && x.kind === t.kind && !after[x.id] && !before[x.id]; });
  }

  var SPLIT_MAX = 20;

  /** 分けられる作業か（未完了のタスクだけ） */
  function canSplit(doc, id) {
    var t = project.findTask(doc, id);
    if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
    if (t.kind !== 'task') return { ok: false, reason: '「' + project.taskRef(t) + '」は' + KIND_NAMES[t.kind] + 'なので、分けられません。' };
    if (t.status === 'done') return { ok: false, reason: '「' + project.taskRef(t) + '」は完了しているので、分けられません。' };
    return { ok: true };
  }

  /** 分けるときの既定の中身: タイトルに（1）（2）…を付け、見積を 0.5 日刻みで等分する（端数は前の方に寄せ、合計は元の見積のまま） */
  function splitParts(t, count) {
    var units = Math.floor(t.duration * 2), base = Math.floor(units / count), extra = units % count;
    var parts = [], sum = 0;
    for (var i = 1; i <= count; i++) {
      var d = (base + (i <= extra ? 1 : 0)) / 2;
      if (i === count) d = Math.round((t.duration - sum) * 100) / 100; // 0.5 で割り切れない端数は最後に
      sum += d;
      parts.push({ title: t.title ? t.title + '（' + i + '）' : '', duration: d });
    }
    return parts;
  }

  /**
   * 作業を分ける。parts: [{ title, duration }]（2 つ以上）。1 つめは元の作業のまま（番号・状態・着手日を残す）、
   * 残りは新しい作業（未着手・同じ担当）にする。作業中なら、残り日数を見積の比で 1 つめに配る。
   * mode 'serial'（直列）: 前提 → 1 → 2 → … → 結果。元の結果は最後の作業につなぎ替える。
   * mode 'parallel'（並列）: どれも元と同じ前提と結果を持つ。
   */
  function splitTask(doc, id, mode, parts) {
    var c = canSplit(doc, id);
    if (!c.ok) return c;
    if (mode !== 'serial' && mode !== 'parallel') return { ok: false, reason: '分け方は直列か並列のどちらかです。' };
    if (!parts || parts.length < 2 || parts.length > SPLIT_MAX) return { ok: false, reason: '2〜' + SPLIT_MAX + ' つに分けてください。' };
    var t = project.findTask(doc, id), preds = predecessors(doc, id), succs = successors(doc, id);
    var first = {};
    ['title', 'duration', 'note'].forEach(function (k) { if (parts[0][k] !== undefined) first[k] = parts[0][k]; });
    if (t.status === 'doing' && t.remaining !== null && t.duration > 0) {
      var share = (first.duration !== undefined ? first.duration : t.duration) / t.duration;
      first.remaining = Math.round(t.remaining * share * 2) / 2;
    }
    assign(doc, t, first);
    var made = parts.slice(1).map(function (p) {
      return addTask(doc, { title: p.title, duration: p.duration, note: p.note, ownerId: t.ownerId });
    });
    if (mode === 'serial') {
      var last = made[made.length - 1];
      doc.links = doc.links.filter(function (l) { return l.from !== id; });
      [t].concat(made).forEach(function (x, i, all) { if (i) doc.links.push({ from: all[i - 1].id, to: x.id }); });
      succs.forEach(function (s) { doc.links.push({ from: last.id, to: s }); });
    } else {
      made.forEach(function (x) {
        preds.forEach(function (p) { doc.links.push({ from: p, to: x.id }); });
        succs.forEach(function (s) { doc.links.push({ from: x.id, to: s }); });
      });
    }
    forgetBaseline(doc, [id]);
    return { ok: true, tasks: [t].concat(made) };
  }

  /**
   * 遠回りでも届くので、なくても意味の変わらないつながり（推移的に冗長なもの）。
   * 例: A→C があり、A→B→C でも届くなら A→C は不要。via は代わりに通る道（両端を含む）。
   * 循環しているときは判定しない（空を返す）。
   */
  function redundantLinks(doc) {
    var succ = {};
    doc.links.forEach(function (l) { (succ[l.from] = succ[l.from] || []).push(l.to); });
    var out = [];
    for (var i = 0; i < doc.links.length; i++) {
      var l = doc.links[i];
      if (hasPath(doc, l.to, l.from)) return [];
      // 直接のつながりを使わずに from から to へ行ける道を探す（幅優先で最短の道）
      var prev = {}, queue = [], found = false;
      (succ[l.from] || []).forEach(function (s) { if (s !== l.to && !(s in prev)) { prev[s] = l.from; queue.push(s); } });
      while (queue.length && !found) {
        var x = queue.shift();
        (succ[x] || []).forEach(function (s) {
          if (found || s in prev || s === l.from) return;
          prev[s] = x;
          if (s === l.to) found = true; else queue.push(s);
        });
      }
      if (!found) continue;
      var via = [l.to];
      while (via[0] !== l.from) via.unshift(prev[via[0]]);
      out.push({ from: l.from, to: l.to, via: via });
    }
    return out;
  }

  /** 冗長なつながりをまとめて外す。循環がなければ、外しても「どれがどれの前提か」は変わらない。 */
  function removeRedundantLinks(doc) {
    var r = redundantLinks(doc);
    var drop = {};
    r.forEach(function (x) { drop[x.from + '>' + x.to] = true; });
    doc.links = doc.links.filter(function (l) { return !drop[l.from + '>' + l.to]; });
    return r;
  }

  /** 選んだタスクの前提にできる候補、結果にできる候補 */
  function predecessorCandidates(doc, id) {
    var ps = predecessors(doc, id);
    return doc.tasks.filter(function (x) {
      return x.id !== id && canPrecede(x) && ps.indexOf(x.id) < 0 && !hasPath(doc, id, x.id);
    });
  }
  function successorCandidates(doc, id) {
    var ss = successors(doc, id);
    return doc.tasks.filter(function (x) {
      return x.id !== id && ss.indexOf(x.id) < 0 && !hasPath(doc, x.id, id);
    });
  }

  return {
    addTask: addTask, updateTask: updateTask, removeTask: removeTask, setKind: setKind, KIND_NAMES: KIND_NAMES,
    predecessors: predecessors, successors: successors, hasLink: hasLink, hasPath: hasPath,
    topoOrder: topoOrder, levels: levels, contract: contract,
    canPrecede: canPrecede, canLink: canLink, link: link, unlink: unlink, addLinked: addLinked, insertBetween: insertBetween,
    canMerge: canMerge, mergeTasks: mergeTasks, mergeCandidates: mergeCandidates,
    canSplit: canSplit, splitParts: splitParts, splitTask: splitTask, SPLIT_MAX: SPLIT_MAX,
    redundantLinks: redundantLinks, removeRedundantLinks: removeRedundantLinks,
    predecessorCandidates: predecessorCandidates, successorCandidates: successorCandidates
  };
});
