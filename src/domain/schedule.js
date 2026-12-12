/*
 * ドメイン層: CCPM の計画計算（クリティカルチェーン、バッファ、日程、進捗）
 *
 * 文書を受け取り、計算結果を返すだけの純粋な関数。文書は変更しない。
 * 時刻はすべて開始日から数えた稼働日（休みを飛ばした日数）。日付と画面上の位置は res.calendar で直す。
 * 担当者は ownerId で区別する。山崩し（project.leveling）が有効なら、同じ担当者の作業は重ならないように並べる。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dates'), require('./project'), require('./calendar'), require('./network'));
  else (root.Toc = root.Toc || {}).schedule = factory(root.Toc.dates, root.Toc.project, root.Toc.calendar, root.Toc.network);
})(typeof self !== 'undefined' ? self : this, function (dates, project, calendar, network) {
  'use strict';

  var EPS = 1e-9;
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round1(v) { return Math.round(v * 10) / 10; }

  /**
   * 依存関係とリソース（担当者）からクリティカルチェーン、バッファ、日程、進捗を計算する。
   *
   * 1. ゴールから遡って ALAP（できるだけ遅く）に並べる。同じ担当者の作業が重なったら
   *    前倒しし、「リソース依存」（リソースリンク）として記録する。
   * 2. 論理リンク＋リソースリンクで最長経路を求め、余裕ゼロの作業をクリティカルチェーンとする。
   * 3. プロジェクトバッファ = チェーン長 × バッファ率。
   *    合流バッファ = 合流するチェーンの長さ × バッファ率。合流側はその分前倒しする。
   * 4. 見込み: 完了した作業は実績の位置に置き、残りの作業を今日から残り日数で前から積み直す
   *    （fStart / fFinish）。開始日があれば、見込みの完了とバッファ消費率を出す（計画より遅れた分だけ）。
   * 5. 担当者ごとに作業が重なっている期間を overloads として返す（山崩しが無効なときに出る）。
   * 6. チェーンにつながったゴールに固定日があれば、プロジェクトバッファの終わりを固定日に合わせて計画全体を後ろへずらす
   *    （納期からの逆算。backwardLead）。今日から積んでも越えるならずらさない。
   *    固定日のあるマイルストーンは小さなゴールとして扱う: そこまでの最も長い流れ × バッファ率をマイルストーンバッファとし、
   *    前提の作業（チェーン上も）を「固定日 − マイルストーンバッファ」までに終わるよう前へ寄せる（fitFixed）。
   *    固定日のあるゴール・マイルストーンは、見込みと固定日を比べ、はみ出す作業を deadlines として返す。
   * 7. マイルストーンごとのバッファ傾向（tasks[id].fever）: そこまでの最も長い流れ × バッファ率をバッファとし、
   *    見込みの到達が計画の到達（前提がそろう時）より遅れた分を消費とする。固定日の有無に依らず、6 の deadlines とは別。
   *    バッファが 0 日なら fever を付けず、理由を noBuffer に付ける。前提の作業がみな終わっていて 0 日になった到達済みの
   *    マイルストーンは、見積と着手日・完了日から振り返った点（fever.retro）を付ける（日付が足りなければ retroMissing）。
   * 8. マイルストーンまでのチェーン（tasks[id].msChain）: そのマイルストーンまでの最も長い流れ（7 のバッファの元）に乗る
   *    作業とつながり。同じ長さの流れはすべて含める。画面はマイルストーンを選んだときにこれを赤く描く。
   *
   * 1 と 3 の担当者の重なり解消が「山崩し」。project.leveling が false なら行わない。
   *
   * 計画中（project.baseline がない）: 計画は毎回「今日から残りの作業」で組み直す。日数は残り日数（完了 0・
   * 作業中は残り・未着手は見積）、起点（origin）は今日（開始日が先ならその日）。進み具合でバッファや完了予定が動く。
   * 実行中（確定した計画がある）: 日数は確定時の日数、起点は確定した日に固定する。確定後に足した作業は見積で入れる。
   * 計画とバッファは動かず、見込みとの差がバッファ消費になる。
   */
  function analyze(doc, opts) {
    opts = opts || {};
    var today = opts.today || dates.today();
    var ratio = doc.project.bufferRatio;
    var leveling = doc.project.leveling !== false;
    // 計算は作業の番号（#N）順に回す。ファイルの中の並び順で結果が変わらないように（取り合いの決まりは prio）
    var tasks = doc.tasks.slice().sort(byNo);
    var ids = tasks.map(function (t) { return t.id; });
    var byId = {}, pred = {}, succ = {};
    tasks.forEach(function (t) { byId[t.id] = t; pred[t.id] = []; succ[t.id] = []; });
    doc.links.filter(function (l) { return byId[l.from] && byId[l.to]; }).sort(function (a, b) {
      return byId[a.from].no - byId[b.from].no || byId[a.to].no - byId[b.to].no;
    }).forEach(function (l) { succ[l.from].push(l.to); pred[l.to].push(l.from); });
    var pre = {}; // 使い始める前に終わっていた作業（日程には出さない）
    doc.tasks.forEach(function (t) { if (project.doneBeforeStart(t, doc.project.startDate)) pre[t.id] = true; });
    var bl = doc.project.baseline;
    // 計画に使う日数: 計画中は残り日数（完了は 0、作業中は残り、未着手は見積）、実行中は確定時の日数
    function dur(id) {
      var t = byId[id];
      if (project.isPoint(t)) return 0;
      if (!bl) return project.remainingOf(t);
      return bl.days[id] !== undefined ? bl.days[id] : t.duration;
    }

    var res = {
      tasks: {}, warnings: [], cycle: null, resourceLinks: [], chain: [], chainLength: 0,
      projectBuffer: 0, feeding: [], offset: 0, origin: 0, chainEnd: 0, span: 0, maxLevel: 0, progress: null, dates: null,
      leveling: leveling, overloads: [], deadlines: [], backward: null, mode: bl ? 'execution' : 'planning', baseline: null,
      calendar: calendar.create(doc.project.startDate, doc.project.nonWorking)
    };
    var cal = res.calendar;
    // 計画の起点: 計画中は今日、実行中は確定した日（開始日より前なら開始日）。開始日がなければ 0
    res.now = doc.project.startDate ? Math.max(0, cal.index(today)) : null;
    var origin = res.origin = !doc.project.startDate ? 0 : bl ? Math.max(0, cal.index(bl.committedOn)) : res.now;
    ids.forEach(function (id) { res.tasks[id] = { level: 0, critical: false, preStart: !!pre[id], days: dur(id) }; });

    var goals = tasks.filter(function (t) { return t.kind === 'goal'; });
    if (!goals.length) res.warnings.push({ level: 'warn', text: 'ゴールがありません。到達したい状態をゴールとして追加してください。' });

    var order = network.topoOrder(ids, pred, succ);
    if (order.length < ids.length) {
      var inOrder = {};
      order.forEach(function (id) { inOrder[id] = true; });
      // 循環の下流にあるだけの作業は除き、輪になっている作業だけを挙げる
      var left = {};
      ids.forEach(function (id) { if (!inOrder[id]) left[id] = true; });
      var pruned = true;
      while (pruned) {
        pruned = false;
        Object.keys(left).forEach(function (id) {
          if (!succ[id].some(function (s) { return left[s]; })) { delete left[id]; pruned = true; }
        });
      }
      res.cycle = ids.filter(function (id) { return left[id]; });
      res.warnings.push({
        level: 'bad',
        text: '依存関係が循環しています: ' + res.cycle.map(function (id) { return '「' + project.taskRef(byId[id]) + '」'; }).join('、') + '。どれかのつながりを外してください。',
        ids: res.cycle
      });
    }

    // 段（ゴールからいくつ遡ったか）
    var lv = network.levels(ids, pred, succ);
    ids.forEach(function (id) { res.tasks[id].level = lv.level[id]; });
    res.maxLevel = lv.maxLevel;

    tasks.forEach(function (t) {
      if (t.kind !== 'goal' && !succ[t.id].length) {
        res.warnings.push({ level: 'warn', text: '「' + project.taskRef(t) + '」がゴールにつながっていません。', ids: [t.id] });
      }
      // 画面からは作れないが、外で書いた JSON にはありうる。つながりは消さずに知らせる
      if (t.kind === 'goal' && succ[t.id].length) {
        res.warnings.push({
          level: 'bad',
          text: 'ゴール「' + project.taskRef(t) + '」がほかの作業の前工程になっています。ゴールから出るつながりを外すか、マイルストーンにしてください。',
          ids: [t.id]
        });
      }
    });

    if (res.cycle) return res;

    // 1. ALAP 配置とリソースの重なり解消（時刻はゴール = 0 から負方向）
    var start = {}, finish = {}, busy = {}, waiting = {}, ready = [];
    var resourceLinks = [];
    ids.forEach(function (id) { waiting[id] = succ[id].length; if (!waiting[id]) ready.push(id); });
    function latestFinish(id) {
      var lf = 0, first = true;
      succ[id].forEach(function (s) { if (first || start[s] < lf) { lf = start[s]; first = false; } });
      return lf;
    }
    // 置く順（先に置くものが後ろの枠を取る）: 遅く終えてよい日が遅いもの → 日数の長いもの → 前に長い流れを持つもの
    // （後ろに置くと、2 つのうち長いほうの流れが短くなる）→ 番号の大きいもの（番号の小さいものが先に始まる。手をつける順と
    // 同じ向き）。チェーンと余裕はこの段の結果で決まるので、手をつける順は使えない
    var up = {}; // 前に持つ最も長い流れ（自分も含む日数）
    order.forEach(function (id) {
      var m = 0;
      pred[id].forEach(function (p) { m = Math.max(m, up[p]); });
      up[id] = m + dur(id);
    });
    while (ready.length) {
      var best = null, bestLF = 0;
      ready.forEach(function (id) {
        var lf = latestFinish(id);
        if (best === null || lf > bestLF + EPS ||
          (Math.abs(lf - bestLF) < EPS && (dur(id) > dur(best) || (dur(id) === dur(best) && (up[id] > up[best] + EPS ||
          (Math.abs(up[id] - up[best]) < EPS && byId[id].no > byId[best].no)))))) {
          best = id; bestLF = lf;
        }
      });
      ready.splice(ready.indexOf(best), 1);
      var d = dur(best), f = bestLF, blocker = null, owner = byId[best].ownerId;
      if (leveling && owner && d > 0) {
        var list = busy[owner] || (busy[owner] = []);
        var moved = true;
        while (moved) {
          moved = false;
          for (var i = 0; i < list.length; i++) {
            if (list[i].s < f - EPS && list[i].e > f - d + EPS) { f = list[i].s; blocker = list[i].id; moved = true; }
          }
        }
        list.push({ s: f - d, e: f, id: best });
      }
      finish[best] = f;
      start[best] = f - d;
      if (blocker && f < bestLF - EPS && succ[best].indexOf(blocker) < 0) {
        resourceLinks.push({ from: best, to: blocker, ownerId: owner });
      }
      pred[best].forEach(function (p) { if (--waiting[p] === 0) ready.push(p); });
    }
    res.resourceLinks = resourceLinks;

    // 2. 論理＋リソースのネットワークで最長経路
    var aPred = {}, aSucc = {};
    ids.forEach(function (id) { aPred[id] = pred[id].slice(); aSucc[id] = succ[id].slice(); });
    resourceLinks.forEach(function (l) { aSucc[l.from].push(l.to); aPred[l.to].push(l.from); });
    var aOrder = network.topoOrder(ids, aPred, aSucc);

    var es = {}, ef = {}, ls = {}, lf = {}, L = 0;
    aOrder.forEach(function (id) {
      var e = 0;
      aPred[id].forEach(function (p) { e = Math.max(e, ef[p]); });
      es[id] = e; ef[id] = e + dur(id);
      L = Math.max(L, ef[id]);
    });
    aOrder.slice().reverse().forEach(function (id) {
      var l = L, any = false;
      aSucc[id].forEach(function (s) { l = any ? Math.min(l, ls[s]) : ls[s]; any = true; });
      lf[id] = l; ls[id] = l - dur(id);
    });
    var critical = {};
    ids.forEach(function (id) {
      var r = res.tasks[id];
      r.es = es[id]; r.ef = ef[id]; r.ls = ls[id]; r.lf = lf[id];
      r.slack = round1(ls[id] - es[id]);
      critical[id] = Math.abs(ls[id] - es[id]) < 1e-6 && (dur(id) > 0 || project.isPoint(byId[id]));
      r.critical = critical[id];
    });
    // 何もつながっていないゴールはチェーン扱いしない
    goals.forEach(function (g) { if (!pred[g.id].length) { critical[g.id] = false; res.tasks[g.id].critical = false; } });

    var prio = priority(byId, res.tasks);
    res.chain = aOrder.filter(function (id) { return critical[id] && byId[id].kind === 'task'; })
      .sort(function (a, b) { return es[a] - es[b] || prio(a, b); });
    res.chainLength = round1(L);
    res.projectBuffer = round1(L * ratio);

    // 3. 計画の位置（合流バッファ・納期からの逆算・固定日の寄せ）。位置は place が 1 か所で決める
    var placed = place({
      doc: doc, cal: cal, projectBuffer: res.projectBuffer, byId: byId, ids: ids, goals: goals, succ: succ, aPred: aPred, aSucc: aSucc, aOrder: aOrder,
      critical: critical, dur: dur, finish: finish, L: L, ratio: ratio, origin: origin, leveling: leveling, prio: prio
    });
    placed.warnings.forEach(function (w) { res.warnings.push(w); });
    res.backward = placed.backward;
    res.offset = placed.offset;
    res.feeding = placed.feeding;
    res.chainEnd = placed.chainEnd;
    res.span = placed.span;
    // chainPulled: チェーン上の作業を前へ寄せた（チェーンに間ができた）。見込みでは、間の後ろ（gap）のチェーンを計画の位置まで待たせる
    res.chainPulled = placed.chainPulled;
    var chainEnd = placed.chainEnd;
    ids.forEach(function (id) {
      var r = res.tasks[id], p = placed.pos[id];
      r.start = p.start; r.finish = p.finish;
      r.feedLength = placed.feedLen[id];
      if (placed.milestoneBuffer[id] !== undefined) r.milestoneBuffer = placed.milestoneBuffer[id];
      if (placed.gap[id]) r.gap = true;
      if (placed.head[id]) r.chainHead = true;
    });
    // 待っている前提（waitingOn）: まだ終わっていない前提。作業は完了、マイルストーンは到達で終わり。
    // 未着手の作業は、これが空なら着手できる。マイルストーンは、前提があってこれが空なら到達。前提から順に見る
    order.forEach(function (id) {
      var r = res.tasks[id];
      r.waitingOn = pred[id].filter(function (p) {
        return byId[p].kind === 'milestone' ? !res.tasks[p].reached : byId[p].status !== 'done';
      });
      if (byId[id].kind === 'milestone') r.reached = pred[id].length > 0 && !r.waitingOn.length;
    });
    // 済んだもの（done）: 完了した作業と、到達したマイルストーン。画面（薄く描く・完了を隠す）はこれを読む
    ids.forEach(function (id) {
      var t = byId[id];
      res.tasks[id].done = t.kind === 'task' ? t.status === 'done' : t.kind === 'milestone' && !!res.tasks[id].reached;
    });
    // マイルストーンまでのチェーン（tasks[id].msChain）: そのマイルストーンまでの最も長い流れに乗る作業とつながり
    doc.tasks.forEach(function (t) {
      if (t.kind !== 'milestone') return;
      var c = chainTo(t.id, aOrder, aPred, aSucc, pred, dur);
      if (c) res.tasks[t.id].msChain = c;
    });

    // 4. 日付と進捗
    var sd = doc.project.startDate;
    if (sd) {
      res.dates = { start: cal.startOf(0), chainEnd: cal.endOf(chainEnd), end: cal.endOf(res.span) };
      ids.forEach(function (id) {
        var r = res.tasks[id];
        r.startDate = cal.startOf(r.start);
        r.finishDate = cal.endOf(r.finish);
      });
    }

    function rem(id) { return project.remainingOf(byId[id]); }
    // filter を満たすものだけでたどった最も長い流れ。length は 1 件の日数（省けば残り日数）
    function longest(filter, length) {
      var acc = {}, m = 0, len = length || rem;
      aOrder.forEach(function (id) {
        if (!filter(id)) return;
        var e = 0;
        aPred[id].forEach(function (p) { if (acc[p] !== undefined) e = Math.max(e, acc[p]); });
        acc[id] = e + len(id);
        m = Math.max(m, acc[id]);
      });
      return m;
    }
    var fEnd = forecast(res, byId, aOrder, aPred, aSucc, rem, sd, today);
    unassigned(doc, res, byId);
    res.overloads = overloads(doc, res); // 見込みの日程で重なりを見る
    res.overloads.forEach(function (o) {
      res.warnings.push({
        level: 'warn',
        text: members(doc, o.ownerId) + 'の作業が重なっています（' + o.ids.map(function (id) { return project.taskRef(byId[id]); }).join('、') + '）。' +
          (leveling ? '' : '日程の「山崩し」をオンにすると順番に並べ直します。'),
        ids: o.ids
      });
    });

    var remAll = longest(function () { return true; });
    var remChain = longest(function (id) { return critical[id]; });
    var counts = project.statusCounts(doc.tasks, sd);
    var prog = {
      remaining: round1(remAll),
      chainDone: L > 0 ? clamp((L - remChain) / L, 0, 1) : 0,
      // 使い始める前に終わっていた作業は数えない（preStartCount に件数だけ）
      doneCount: counts.done, taskCount: counts.total, preStartCount: counts.preStart
    };
    if (sd) {
      // 計画中は計画を毎回組み直すので「計画より早い」は出さず、遅れた分だけを消費とする
      var projected = bl ? fEnd : Math.max(fEnd, chainEnd);
      prog.elapsed = res.now;
      prog.projected = projected;
      prog.projectedEnd = cal.endOf(projected);
      prog.bufferUsed = round1(projected - chainEnd);
      prog.bufferRate = res.projectBuffer > 0 ? prog.bufferUsed / res.projectBuffer : (prog.bufferUsed > 0 ? Infinity : 0);
      prog.zone = feverZone(prog.chainDone, prog.bufferRate);
    }
    res.progress = prog;
    res.deadlines = deadlines(doc, res, byId, pred);
    // 前提の作業がみな終わっていて、計画に使う日数では流れが 0 日の、到達したマイルストーン（実行中なら、確定した時点で
    // 終わっていたもの）の振り返り。計画中も実行中も同じ値（実際の日付の記録なので、早い分も丸めない）。
    // - 使い始める前に終わっていた作業（preStart。日程に出さない）は数えない。数える作業がなければ振り返らない
    // - バッファ = 見積でたどった最も長い流れ × バッファ率
    // - 計画の到達 = 作業ごとに前へ積んだ終わりの最大。前提のない作業は自分の着手日から、前提のある作業は前提の
    //   計画の終わりから、見積の分だけ進める（最も長い流れに乗らない作業が早く着手しても遅れにならず、前提を待たずに
    //   遅れて着手した分は遅れになる）
    // - 実際の到達 = 最も遅い完了日の終わり。休みの日に作業した分は稼働日に数えない
    // 進捗 100% の点を fever に付ける（retro: true）。着手日（前提のない作業だけ）・完了日のない作業があれば、
    // retroMissing にその作業を入れて付けない
    function retro(id, area) {
      if (!res.tasks[id].reached) return;
      var counted = function (x) { return byId[x].kind === 'task' && !res.tasks[x].preStart; };
      var work = Object.keys(area).filter(counted);
      // 到達済みなら論理の前提はみな終わっていて、0 日の作業には山崩しのリソース依存も付かないので、今はここで止まる入力はない。
      // 範囲（aPred）の作業がみな終わっていることを、念のため確かめる
      if (!work.length || work.some(function (x) { return byId[x].status !== 'done'; })) return;
      var plan = {}, missing = [];
      aOrder.forEach(function (x) {
        if (!area[x]) return;
        var base, blocked = false;
        aPred[x].forEach(function (p) {
          if (plan[p] === null) blocked = true;
          else if (plan[p] !== undefined) base = base === undefined ? plan[p] : Math.max(base, plan[p]);
        });
        if (blocked) { plan[x] = null; return; } // 前に着手日のない作業がある（その作業だけを知らせる）
        // 到達点と数えない作業（使い始める前に終わっていた作業）は日数を持たず、前提の計画の終わりを素通しにする
        if (!counted(x)) { if (base !== undefined) plan[x] = base; return; }
        if (base === undefined) {
          if (!byId[x].startedOn) { missing.push(x); plan[x] = null; return; }
          // 着手日が完了日より後なら、完了日に着手したとみなす（見込みの fixed と同じ）
          base = byId[x].finishedOn ? Math.min(cal.index(byId[x].startedOn), cal.index(byId[x].finishedOn)) : cal.index(byId[x].startedOn);
        }
        plan[x] = base + byId[x].duration;
      });
      work.forEach(function (x) { if (!byId[x].finishedOn && missing.indexOf(x) < 0) missing.push(x); });
      if (missing.length) { res.tasks[id].retroMissing = missing.sort(function (a, b) { return byId[a].no - byId[b].no; }); return; }
      if (plan[id] === undefined || plan[id] === null) return;
      var est = longest(function (x) { return !!area[x]; }, function (x) { return counted(x) ? byId[x].duration : 0; });
      var size = round1(est * ratio);
      if (!(size > 0)) return;
      var last = Math.max.apply(null, work.map(function (x) { return dayEnd(cal, byId[x].finishedOn); }));
      var used = round1(last - plan[id]);
      var f = { buffer: size, chainDone: 1, bufferUsed: used, bufferRate: used / size, retro: true };
      f.zone = feverZone(1, f.bufferRate);
      res.tasks[id].fever = f;
      delete res.tasks[id].noBuffer;
    }
    // マイルストーンのバッファ傾向グラフ（res.tasks[id].fever）。ゴールと同じ考え方を、そのマイルストーンまでに当てはめる:
    // バッファ = そこまでの最も長い流れ（計画に使う日数。リソース依存も含む。固定日のマイルストーンバッファと同じ式）× バッファ率、
    // 進捗 = その流れのうち終わった割合、消費 = 見込みの到達が計画の到達（前提がそろう時）より遅れた日数（計画中は遅れた分だけ）。
    // 固定日に間に合うかは deadlines で別に見る。バッファが 0 日なら付けない（代わりに noBuffer に理由）
    // 計画の到達（reachAt）: 計画で前提がそろう時。到達点（マイルストーン・ゴール）は計画の位置（チェーンにないものは
    // 後続の直前まで寄る）ではなく、見込みと同じく前提がそろった時に着くとみなす（前提の到達点もさかのぼって同じ）。
    // 前提のないものと、チェーン上で計画の位置まで待つもの（チェーンの先頭・間の後ろ。見込みの holds と同じ計画の側の条件）は、
    // 計画の位置（待つものはそれと前提の遅いほう）。見込みの印（held）は遅れると外れるので使わない（遅れで起点が動かないように）
    var reachAt = {};
    aOrder.forEach(function (id) {
      var r = res.tasks[id];
      if (!project.isPoint(byId[id])) { reachAt[id] = r.finish; return; }
      var at = !aPred[id].length || (r.critical && (r.chainHead || r.gap)) ? r.finish : 0;
      aPred[id].forEach(function (p) { at = Math.max(at, reachAt[p]); });
      reachAt[id] = at;
    });
    if (sd) doc.tasks.forEach(function (t) {
      if (t.kind !== 'milestone') return;
      var area = {};
      area[t.id] = true;
      ancestorsOf(t.id, aPred).forEach(function (x) { area[x] = true; });
      var inArea = function (id) { return !!area[id]; };
      var total = longest(inArea, dur), size = round1(total * ratio);
      // バッファが 0 日なら fever を付けず、理由（noBuffer）を付ける: 'ratio' バッファ率が 0% / 'done' 前提の作業は日数があるが
      // 計画に使う日数では 0（計画中は完了した作業、実行中は確定した時点で完了していた作業）/ 'small' 流れが短くて 0.1 日に満たない /
      // 'none' 前提に日数のある作業がない
      if (!(size > 0)) {
        var why = res.tasks[t.id].noBuffer = !(ratio > 0) ? 'ratio' : total > 0 ? 'small'
          : Object.keys(area).some(function (x) { return byId[x].kind === 'task' && byId[x].duration > 0; }) ? 'done' : 'none';
        // reopened: 確定した時点で終わっていた（確定時の日数 0）前提の作業が、今は残り日数を持つ（確定し直すと、その日数が
        // 流れに入って追える）。作業中で残り 0 日の作業は、確定し直しても 0 日なので数えない。計画中は残り日数がそのまま
        // 流れに入るので 'done' にならず、ここは実行中だけ
        if (why === 'done' && Object.keys(area).some(function (x) { return byId[x].kind === 'task' && project.remainingOf(byId[x]) > 0; })) {
          res.tasks[t.id].reopened = true;
        }
        if (why === 'done') retro(t.id, area);
        return;
      }
      var r = res.tasks[t.id], used = round1(r.fFinish - reachAt[t.id]);
      if (!bl) used = Math.max(0, used);
      var f = { buffer: size, chainDone: clamp((total - longest(inArea)) / total, 0, 1), bufferUsed: used, bufferRate: used / size };
      f.zone = feverZone(f.chainDone, f.bufferRate);
      r.fever = f;
    });
    if (bl) res.baseline = baselineInfo(doc, res, bl);
    return res;
  }

  /**
   * 納期からの逆算（CCPM の後ろからの計画）。チェーンにつながったゴールに固定日があれば、プロジェクトバッファの
   * 終わりがその固定日の終わりに来るよう、計画全体を後ろへずらす日数を返す（固定日が複数なら早いもの）。
   * 今日から積んでも固定日を越えるなら 0（ずらさない。はみ出しは deadlines で出る）。開始日がなければ 0。
   * - 計画中: チェーン上に作業中の作業があれば、それが今日より後ろへ行かない分までしかずらさない（着手したチェーンは
   *   リレーで進むので、今日から積む）。
   * - 実行中: 確定時の約束の完了日（baseline.end）を越えない分までしかずらさない（逆算せずに確定した計画は動かさず、
   *   逆算して確定した計画は確定時の位置を保つ）。今日から積んだ完了日が約束の日と同じなら、ずらさない。
   * - チェーンにない固定日のゴール（前提のあるもの）は、今日から積んだ計画の位置より固定日を越えさせない分までしかずらさない
   *   （計画全体を一緒にずらすので、ほかのゴールの約束を破らない）。
   * ずらすときは out.backward = { id, fixedOn, lead } を付け、out.warnings に知らせを足す。
   * end: 今日から積んだときのプロジェクトバッファの終わり。startOf(id): 今日から積んだときの、起点からの開始。
   * finishOf(id): 今日から積んだときの終わり（稼働日）
   */
  function backwardLead(doc, cal, out, goals, critical, end, startOf, finishOf) {
    if (!doc.project.startDate) return 0;
    var goal = null, limit = Infinity, bl = doc.project.baseline;
    goals.forEach(function (g) {
      if (!critical[g.id] || !g.fixedOn) return;
      var l = fixedLimit(cal, g.fixedOn);
      if (l < limit) { limit = l; goal = g; }
    });
    if (!goal) return 0;
    if (bl) {
      if (!bl.end || cal.endOf(end) >= bl.end) return 0;
      limit = Math.min(limit, fixedLimit(cal, bl.end));
    } else {
      doc.tasks.forEach(function (t) {
        if (t.kind === 'task' && t.status === 'doing' && critical[t.id]) limit = Math.min(limit, end - startOf(t.id));
      });
    }
    var lead = Math.max(0, limit - end);
    goals.forEach(function (g) {
      if (critical[g.id] || !g.fixedOn || !doc.links.some(function (l) { return l.to === g.id; })) return;
      lead = Math.min(lead, Math.max(0, fixedLimit(cal, g.fixedOn) - finishOf(g.id)));
    });
    lead = round1(lead);
    if (lead <= 0) return 0;
    out.backward = { id: goal.id, fixedOn: goal.fixedOn, lead: lead };
    out.warnings.push({
      level: 'info',
      text: 'ゴール「' + project.taskRef(goal) + '」の固定日 ' + goal.fixedOn + ' から逆算して計画しています（プロジェクトバッファの終わりを固定日に合わせ、' +
        '今日から積むより ' + lead + ' 日遅く置いています' +
        (doc.tasks.some(function (t) { return t.kind === 'milestone' && t.fixedOn; }) ? '。固定日のあるマイルストーンの前工程は、その固定日に合わせて前へ寄せます' : '') + '）。',
      ids: [goal.id]
    });
    return lead;
  }

  /** 番号（#N）の順。番号は読み込みで重ならないよう振り直されている */
  function byNo(a, b) { return a.no - b.no || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }

  /**
   * 取り合いの決まり（同じ担当者の作業が同じ日を取り合う・前提がそろった作業の置ける日が同じとき）: 手をつける順
   * （byPriority）から計画の開始を除いたもの。クリティカルチェーン上 → 余裕の少ない順 → 番号。負なら a が先。
   * 計画の開始は配置の段ではまだ決まっていないので、置く段ごとの日（遅く終えてよい日・始められる日・見込みでは計画の開始）
   * で先に比べ、同じときにこれで決める
   */
  function priority(byId, rt) {
    return function (a, b) { return urgency(rt[a], rt[b]) || (byId[a].no - byId[b].no); };
  }

  /** 手をつける順の前半（取り合いの決まりと共通）: クリティカルチェーン上 → 余裕の少ない順。負なら a が先 */
  function urgency(ra, rb) { return (rb.critical - ra.critical) || (ra.slack - rb.slack); }

  /**
   * チェーンが決まったあとの計画の位置を決める（ここだけで決める。res には書かない）。順に:
   * 1. 合流側の作業を、合流先（チェーン上なら合流バッファの手前）に合わせてできるだけ遅く置く。チェーン上の作業は
   *    ゴールから遡った位置のまま。山崩しが有効なら同じ担当者の作業と重ならない所まで前倒しする。置く順は、遅く終えて
   *    よい日が遅いものから（同じなら取り合いの決まり prio で後のものから。prio で先のものが早く始まる）
   * 2. 合流バッファのための前倒し（offset）と、納期からの逆算（backwardLead）で、起点からの位置にする
   * 3. 固定日のマイルストーンに合わせて前へ寄せる（fitFixed。開始日があるときだけ）
   * 4. 見込みが読む印を付ける: チェーンの先頭に head、チェーンを寄せてできた間の後ろのチェーン上の作業・マイルストーン・
   *    ゴールに gap
   * 返り値: { pos: { id: { start, finish } }, feedLen, feeding, offset, chainEnd, span, warnings（知らせ）, backward（逆算の印
   *   か null）, milestoneBuffer, gap, head, chainPulled }
   */
  function place(c) {
    var byId = c.byId, ids = c.ids, aPred = c.aPred, aSucc = c.aSucc, critical = c.critical, dur = c.dur, L = c.L;
    var out = { warnings: [], backward: null }; // 知らせと逆算の印（analyze が res に写す）
    var feedLen = {};
    c.aOrder.forEach(function (id) {
      var m = 0;
      aPred[id].forEach(function (p) { if (!critical[p]) m = Math.max(m, feedLen[p]); });
      feedLen[id] = critical[id] ? 0 : dur(id) + m;
    });
    var nStart = {}, nFinish = {}, feeding = [], busy = {};
    function occupy(id) {
      var o = byId[id].ownerId;
      if (c.leveling && o && dur(id) > 0) (busy[o] = busy[o] || []).push(id);
    }
    function avoidOverlap(id, f) {
      var o = byId[id].ownerId, d = dur(id), list = c.leveling && o && d > 0 ? busy[o] || [] : [], moved = true;
      while (moved) {
        moved = false;
        for (var i = 0; i < list.length; i++) {
          var y = list[i];
          if (nStart[y] < f - EPS && nFinish[y] > f - d + EPS) { f = nStart[y]; moved = true; }
        }
      }
      return f;
    }
    ids.forEach(function (id) {
      if (!critical[id]) return;
      nFinish[id] = c.finish[id] + L; nStart[id] = nFinish[id] - dur(id);
      occupy(id);
    });
    // 遅く終えてよい日: 元の位置と、後続の開始（チェーン上の後続へは合流バッファの手前）の早いほう。out があれば合流バッファを記録する
    function latest(id, out) {
      var f = c.finish[id] + L;
      aSucc[id].forEach(function (s) {
        var limit = nStart[s];
        if (critical[s] && c.succ[id].indexOf(s) >= 0 && feedLen[id] > 0) {
          var buf = round1(feedLen[id] * c.ratio);
          if (out) out.push({ from: id, to: s, length: round1(feedLen[id]), buffer: buf });
          limit -= buf;
        }
        f = Math.min(f, limit);
      });
      return f;
    }
    var left = {}, ready = [];
    ids.forEach(function (id) {
      if (critical[id]) return;
      left[id] = aSucc[id].filter(function (s) { return !critical[s]; }).length;
      if (!left[id]) ready.push(id);
    });
    while (ready.length) {
      var pick = null, pf = 0;
      ready.forEach(function (id) {
        var f = latest(id);
        if (pick === null || f > pf + EPS || (Math.abs(f - pf) < EPS && c.prio(id, pick) > 0)) { pick = id; pf = f; }
      });
      ready.splice(ready.indexOf(pick), 1);
      var f = avoidOverlap(pick, latest(pick, feeding));
      nFinish[pick] = f; nStart[pick] = f - dur(pick);
      occupy(pick);
      aPred[pick].forEach(function (p) { if (!critical[p] && --left[p] === 0) ready.push(p); });
    }
    // 合流バッファの一覧は、合流先の開始が早い順（同じなら合流する作業の番号順）
    feeding.sort(function (a, b) { return nStart[a.to] - nStart[b.to] || byId[a.from].no - byId[b.from].no; });
    var minStart = 0;
    ids.forEach(function (id) { minStart = Math.min(minStart, nStart[id]); });
    var offset = round1(-minStart);
    if (offset > 0) {
      out.warnings.push({ level: 'info', text: '合流バッファを確保するため、クリティカルチェーンより ' + offset + ' 日早く始める作業があります。' });
    }
    // 計画の置き始め: ふつうは起点（今日）。チェーンのゴールに固定日があれば、そこから逆算して遅らせる
    var origin = c.origin;
    var base = origin + backwardLead(c.doc, c.cal, out, c.goals, critical, origin + offset + L + c.projectBuffer,
      function (id) { return nStart[id] + offset; }, function (id) { return origin + nFinish[id] + offset; });
    var chainEnd = round1(base + offset + L), span = round1(base + offset + L + c.projectBuffer);
    var pos = {};
    ids.forEach(function (id) {
      if (byId[id].kind === 'goal') {
        var g = critical[id] ? span : round1(nFinish[id] + offset + base);
        pos[id] = { start: g, finish: g };
      } else {
        pos[id] = { start: round1(nStart[id] + offset + base), finish: round1(nFinish[id] + offset + base) };
      }
    });
    var fit = c.doc.project.startDate ? fitFixed(c, pos, feeding) : { pulled: false, earlier: {}, milestoneBuffer: {} };
    // リレーを渡す前提: チェーン上か、チェーンにつながる 0 日の作業（完了・見積 0。チェーンにはならないがリレーを渡す）
    var relayMemo = {};
    function relay(p) {
      if (relayMemo[p] === undefined) {
        relayMemo[p] = false; // 循環はここまで来ないが、念のため
        relayMemo[p] = !!critical[p] || (byId[p].kind === 'task' && dur(p) < EPS && aPred[p].some(relay));
      }
      return relayMemo[p];
    }
    // 固定日の寄せで前へ動いた（リレーを渡す 0 日の作業をはさんでもよい）
    var pulledMemo = {};
    function pulledVia(p) {
      if (pulledMemo[p] === undefined) {
        pulledMemo[p] = !!fit.earlier[p] ||
          (!critical[p] && byId[p].kind === 'task' && dur(p) < EPS && aPred[p].some(function (q) { return relay(q) && pulledVia(q); }));
      }
      return pulledMemo[p];
    }
    // リレーを渡し終える日: チェーン上の作業はその終わり。0 日の作業は、リレーを渡す前提の終わり（0 日の作業は動かずに
    // 後ろの作業の直前に置かれたままのことがあるので、その位置では比べない）
    var endMemo = {};
    function relayEnd(p) {
      if (endMemo[p] === undefined) {
        endMemo[p] = critical[p] ? pos[p].finish : -Infinity;
        if (!critical[p]) aPred[p].forEach(function (q) { if (relay(q)) endMemo[p] = Math.max(endMemo[p], relayEnd(q)); });
      }
      return endMemo[p];
    }
    // 間（gap）: 固定日の寄せでリレーを渡す前提が前へ動き、リレーを渡す前提がどれも手前で渡し終えている（relayEnd）、
    // チェーン上の作業・マイルストーン・ゴール（ゴールはチェーンの終わりで見る）。見込みでは、バトンを渡されるまで計画の位置で待つ
    // チェーンの先頭（chainHead）: 前提がない。逆算したかチェーンを寄せた計画では、リレーを渡す前提がないものも先頭とみなす。
    // 前提のないマイルストーンを最初から計画の位置で待たせるのは、逆算したかチェーンを寄せた計画だけ（見込みが res.backward・
    // res.chainPulled で見る）。今日から積む計画でも、見込みの最後の段で計画の位置へ寄せる
    var gap = {}, head = {};
    ids.forEach(function (id) {
      if (!critical[id]) return;
      if (!aPred[id].length || ((out.backward || fit.pulled) && !aPred[id].some(relay))) head[id] = true;
      if (!fit.pulled || !aPred[id].length) return;
      var at = byId[id].kind === 'goal' ? chainEnd : pos[id].start;
      var apart = aPred[id].every(function (p) { return !relay(p) || relayEnd(p) < at - EPS; });
      if (apart && aPred[id].some(function (p) { return relay(p) && pulledVia(p); })) gap[id] = true;
    });
    var fl = {};
    ids.forEach(function (id) { fl[id] = round1(feedLen[id]); });
    return { pos: pos, feedLen: fl, feeding: feeding, offset: offset, chainEnd: chainEnd, span: span, warnings: out.warnings,
      backward: out.backward, milestoneBuffer: fit.milestoneBuffer, gap: gap, head: head, chainPulled: fit.pulled };
  }

  /**
   * 固定日のあるマイルストーン（外への約束）に、マイルストーンバッファを持たせて計画の位置（pos）を寄せる。
   * マイルストーンバッファ = そこまでの最も長い流れ（計画に使う日数。リソース依存も含む）× バッファ率。
   * そのマイルストーンと前提の作業（クリティカルチェーン上も）を、「固定日の終わり − マイルストーンバッファ」
   * までに終わるよう前へ寄せる（後続の開始と合流バッファも守る）。マイルストーンは小さなゴールなので、チェーン上でも
   * そこまでを前へ寄せ、マイルストーンの後ろのチェーンはゴールに合わせたまま（間が空く）。起点（今日）より前には置かず、前提の後ろへ戻す。
   * 山崩しが有効なら、同じ担当者の作業と重ならない所まで下げる。起点より前になって戻すときに重なれば、その作業の
   * 後ろへずらす（寄せる前の位置より後ろにはしない）。寄せる前の位置はほかの作業に使わせないので、戻しても重ならない。
   * 置く順は作業の並び順に依らない: 後ろからの段は寄せたい日が遅いものから、前からの段は始められる日が早いものから。
   * 同じなら取り合いの決まり（prio）で決める（前からの段は手をつける順で先のものから）。
   * 今日から積む計画ではチェーンは起点（合流バッファのための前倒しがあればその分あと）から詰まっているので、チェーン上は
   * 前倒しの分までしか動かない（納期から逆算した計画では大きく動く）。
   * 収まらない分は固定日の比べ（deadlines）で出る。
   * 返り値: { pulled（チェーン上の作業を前へ寄せたか）, earlier: { id: true }（前へ寄せた作業）, milestoneBuffer: { id: 日数 } }
   */
  function fitFixed(c, pos, feeding) {
    var byId = c.byId, ids = c.ids, aPred = c.aPred, aSucc = c.aSucc, dur = c.dur, prio = c.prio;
    var cal = c.cal, cap = {}, len = {}, area = {}, fb = {}, was = {}, settled = {}, mb = {}, earlier = {}, any = false, pulled = false;
    c.aOrder.forEach(function (id) {
      var m = 0;
      aPred[id].forEach(function (p) { m = Math.max(m, len[p]); });
      len[id] = m + dur(id);
    });
    ids.forEach(function (id) {
      var t = byId[id];
      if (t.kind !== 'milestone' || !t.fixedOn) return;
      mb[id] = round1(len[id] * c.ratio);
      cap[id] = fixedLimit(cal, t.fixedOn) - mb[id];
      area[id] = true;
      ancestorsOf(id, aPred).forEach(function (x) { area[x] = true; });
      any = true;
    });
    if (!any) return { pulled: false, earlier: {}, milestoneBuffer: mb };
    feeding.forEach(function (f) { fb[f.from + '>' + f.to] = f.buffer; });
    ids.forEach(function (id) { if (area[id]) was[id] = { s: pos[id].start, f: pos[id].finish }; });
    // 山崩し: 同じ担当者のほかの作業と重なるか。いまの計画の位置に加え、寄せる対象でまだ位置が決まっていない作業は
    // 寄せる前の位置も埋まっているとみなす（どの作業も、寄せる前の位置へ重ならずに戻れるように）。前からの段で位置が
    // 決まった作業（settled）はもう戻らないので、寄せる前の位置は空ける。重なった区間 { start, finish } を返す。
    // 保つ決まり: まだ位置が決まっていない作業の寄せる前の位置には、ほかの作業を置かない（どの作業も戻せる）
    // forward: 前からの段。まだ位置が決まっていない寄せる対象は、後ろからの段で決めた仮の位置（前提より前のこともあり、
    // そこには置かれない）を避けず、寄せる前の位置だけを埋まっているとみなす
    function overlapping(id, s, f, forward) {
      var o = byId[id].ownerId;
      if (!c.leveling || !o || f - s < EPS) return null;
      for (var i = 0; i < ids.length; i++) {
        var x = ids[i];
        if (x === id || byId[x].ownerId !== o || !(dur(x) > 0)) continue;
        var unsettled = was[x] && !settled[x], wasSpan = unsettled ? [{ start: was[x].s, finish: was[x].f }] : [];
        var spans = forward && unsettled ? wasSpan : [pos[x]].concat(wasSpan);
        for (var j = 0; j < spans.length; j++) if (spans[j].start < f - EPS && spans[j].finish > s + EPS) return spans[j];
      }
      return null;
    }
    // 後ろから: 固定日 − バッファと、後続の開始（合流バッファの分は手前）の早いほうまでに終える。
    // 同じ担当者の作業と重なれば、その手前まで下げる（起点より前になった分は、次の段で戻す）
    // 寄せる理由は固定日の上限と、寄せた後続だけ。もとから計画の位置が食い違う後続（完了した 0 日の作業が合流バッファの分だけ
    // 前に置かれたものなど）では寄せない（寄せると、固定日と関係のない「間」ができる）
    var moved = {}, left = {}, ready = [];
    function target(id) {
      var f = pos[id].finish;
      if (cap[id] !== undefined) f = Math.min(f, cap[id]);
      aSucc[id].forEach(function (x) { if (moved[x]) f = Math.min(f, pos[x].start - (fb[id + '>' + x] || 0)); });
      return f;
    }
    ids.forEach(function (id) {
      if (!area[id]) return;
      left[id] = aSucc[id].filter(function (x) { return area[x]; }).length;
      if (!left[id]) ready.push(id);
    });
    while (ready.length) {
      var pick = null, pf = 0;
      ready.forEach(function (id) {
        var f = target(id);
        if (pick === null || f > pf + EPS || (Math.abs(f - pf) < EPS && prio(id, pick) > 0)) { pick = id; pf = f; }
      });
      ready.splice(ready.indexOf(pick), 1);
      var r = pos[pick], d = dur(pick), f = pf, hit;
      if (f < r.finish - EPS) {
        while ((hit = overlapping(pick, f - d, f))) f = hit.start;
        r.finish = round1(f); r.start = round1(f - d);
        moved[pick] = true;
      }
      aPred[pick].forEach(function (p) { if (--left[p] === 0) ready.push(p); });
    }
    // 前から: 起点より前と、前提が終わる前には始めない（寄せきれない分は固定日をはみ出す）。
    // 寄せた結果が同じ担当者の作業と重なるなら、その作業の後ろへずらす。寄せる前より後ろになるなら、寄せる前の位置に戻す
    // （寄せる前は山崩し済みで重ならない）。前提はみな寄せる対象（前提をたどって決めたので）
    function earliest(id) {
      var st = Math.max(pos[id].start, c.origin);
      aPred[id].forEach(function (p) { st = Math.max(st, pos[p].finish); });
      return st;
    }
    ids.forEach(function (id) {
      if (!area[id]) return;
      left[id] = aPred[id].length;
      if (!left[id]) ready.push(id);
    });
    while (ready.length) {
      var first = null, fs = 0;
      ready.forEach(function (id) {
        var s = earliest(id);
        if (first === null || s < fs - EPS || (Math.abs(s - fs) < EPS && prio(id, first) < 0)) { first = id; fs = s; }
      });
      ready.splice(ready.indexOf(first), 1);
      var q = pos[first], dd = dur(first), st = fs, h;
      if (Math.abs(st - was[first].s) > EPS) while ((h = overlapping(first, st, st + dd, true))) st = h.finish;
      if (st > was[first].s + EPS) st = was[first].s;
      q.start = round1(st); q.finish = round1(st + dd);
      settled[first] = true;
      if (q.start < was[first].s - EPS) { earlier[first] = true; if (c.critical[first]) pulled = true; }
      aSucc[first].forEach(function (x) { if (area[x] && --left[x] === 0) ready.push(x); });
    }
    return { pulled: pulled, earlier: earlier, milestoneBuffer: mb };
  }

  /** 固定日の終わり（稼働日）。固定日が休みなら、その前の稼働日の終わりと同じ */
  function fixedLimit(cal, iso) { return dayEnd(cal, iso); }

  /** その日の終わり（稼働日）。休みなら、その前の稼働日の終わりと同じ */
  function dayEnd(cal, iso) { return cal.index(dates.addDays(iso, 1)); }

  /**
   * 固定日（ゴール・マイルストーンの fixedOn）と見込みを比べる（計画の位置は fitFixed で決めたもの）。
   * 返り値: [{ id, fixedOn, limit, reach, reachDate, over, bufferOver, state, overflow }]（固定日の早い順）
   * - limit: 固定日の終わり（稼働日）。固定日が休みなら、その前の稼働日の終わりと同じ
   * - reach / reachDate: 見込みの到達。チェーンにつながったゴールは見込みの完了（バッファ消費を測るのと同じ）
   * - over: 見込みが固定日をはみ出す稼働日数（間に合えば 0）
   * - bufferOver: チェーンにつながったゴールで、プロジェクトバッファの終わり（計画の完了予定）が固定日をはみ出す稼働日数
   * - milestoneBuffer / bufferUsed: マイルストーンのバッファ（固定日の手前に置く）と、見込みがそこに食い込んだ稼働日数。
   *   クリティカルチェーン上のマイルストーンにも付ける（そこまでのチェーンもバッファの手前へ寄せる）
   * - mbFrom / mbTo: マイルストーンバッファの範囲（稼働日。mbTo = limit）。マイルストーンバッファがなければ null
   * - bufferKind: 固定日を守るバッファ 'milestone'（マイルストーンバッファ）/ 'project'（チェーンのゴールのプロジェクトバッファ）/ null
   * - state: 'reached'（到達済み）/ 'late'（見込みがはみ出す）/ 'buffer'（見込みは間に合うが、ゴールはプロジェクトバッファが
   *   入りきらない・マイルストーンは見込みがマイルストーンバッファに食い込んでいる）/ 'ok'
   * - overflow: 前提をたどった、終わっていない作業のうち、見込みの完了が固定日を越えるもの（見込みの開始の早い順）
   * はみ出す作業には res.tasks[id].overflow（はみ出している固定日の到達点の id の一覧）を付ける。
   * 開始日がなければ日付で比べられないので、知らせだけ出して空を返す。
   */
  function deadlines(doc, res, byId, pred) {
    var fixed = doc.tasks.filter(function (t) { return project.isPoint(t) && t.fixedOn; }).sort(byNo);
    if (!fixed.length) return [];
    if (!doc.project.startDate) {
      res.warnings.push({ level: 'info', text: '開始日がないので、固定日と見込みを比べられません。開始日を入れると、固定日をはみ出す作業を出します。', ids: fixed.map(function (t) { return t.id; }) });
      return [];
    }
    var cal = res.calendar, out = [];
    fixed.sort(function (a, b) { return a.fixedOn < b.fixedOn ? -1 : a.fixedOn > b.fixedOn ? 1 : a.no - b.no; }).forEach(function (t) {
      var r = res.tasks[t.id], limit = fixedLimit(cal, t.fixedOn);
      var chainGoal = t.kind === 'goal' && r.critical;
      var reach = chainGoal && res.progress.projected !== undefined ? res.progress.projected : r.fFinish;
      var reached = t.kind === 'milestone' ? !!r.reached : pred[t.id].length > 0 && !r.waitingOn.length;
      var over = round1(Math.max(0, reach - limit)), bufferOver = chainGoal ? round1(Math.max(0, res.span - limit)) : 0;
      var mb = t.kind === 'milestone' ? r.milestoneBuffer || 0 : 0;
      var mbFrom = mb > 0 ? round1(limit - mb) : null;
      var bufferUsed = mb > 0 ? round1(clamp(reach - mbFrom, 0, mb)) : 0;
      var overflow = [];
      if (!reached) {
        ancestorsOf(t.id, pred).forEach(function (id) {
          var x = byId[id], rx = res.tasks[id];
          if (x.kind !== 'task' || x.status === 'done' || rx.preStart || !(rx.fFinish > limit + EPS)) return;
          overflow.push(id);
          (rx.overflow = rx.overflow || []).push(t.id);
        });
        overflow.sort(function (a, b) { return res.tasks[a].fStart - res.tasks[b].fStart || byId[a].no - byId[b].no; });
      }
      var state = reached ? 'reached' : over > 0 ? 'late' : bufferOver > 0 || bufferUsed > 0 ? 'buffer' : 'ok';
      var d = { id: t.id, fixedOn: t.fixedOn, limit: limit, reach: round1(reach), reachDate: cal.endOf(reach),
        over: over, bufferOver: bufferOver, milestoneBuffer: mb, bufferUsed: bufferUsed, state: state, overflow: overflow,
        // 守っているバッファの種類と、マイルストーンバッファの範囲（稼働日。ビューはこれを読んで描く）
        bufferKind: mb > 0 ? 'milestone' : chainGoal ? 'project' : null,
        mbFrom: mbFrom, mbTo: mb > 0 ? limit : null };
      out.push(d);
      var name = (t.kind === 'goal' ? 'ゴール' : 'マイルストーン') + '「' + project.taskRef(t) + '」';
      if (state === 'late') {
        res.warnings.push({
          level: 'bad',
          text: name + 'の固定日 ' + t.fixedOn + ' を、見込み（' + d.reachDate + '）が ' + over + ' 日はみ出します。' +
            (overflow.length ? 'はみ出す作業 ' + overflow.length + ' 件: ' + overflow.map(function (id) { return '#' + byId[id].no; }).join('、') + '。' : '') +
            '前工程の作業を減らす・分ける・担当を足すか、固定日を見直してください。',
          ids: [t.id].concat(overflow)
        });
      } else if (state === 'buffer' && d.bufferKind === 'milestone') {
        res.warnings.push({
          level: 'warn',
          text: name + 'の見込み（' + d.reachDate + '）が、固定日 ' + t.fixedOn + ' の手前のマイルストーンバッファ ' + mb + ' 日のうち ' + bufferUsed + ' 日に食い込んでいます。' +
            (bufferUsed >= mb ? '固定日まで余裕がありません。' : ''),
          ids: [t.id]
        });
      } else if (state === 'buffer') {
        res.warnings.push({
          level: 'warn',
          text: name + 'の固定日 ' + t.fixedOn + ' に見込み（' + d.reachDate + '）は間に合いますが、プロジェクトバッファの終わり（' + cal.endOf(res.span) + '）が ' + bufferOver + ' 日はみ出します。バッファを ' + bufferOver + ' 日より多く使うと間に合いません。',
          ids: [t.id]
        });
      }
    });
    return out;
  }

  /**
   * マイルストーン m までのチェーン: m の前提（リソース依存も含む）の中で、計画に使う日数でたどった最も長い流れ。
   * マイルストーンのバッファ（そこまでの最も長い流れ × バッファ率）の元になる流れと同じ。
   * 同じ長さの流れが複数あれば、すべてを含める。流れが 0 日なら null。
   * 返り値: { length, ids: [m も含む。前から順], links: [{ from, to, resource（リソース依存か） }] }
   */
  function chainTo(m, aOrder, aPred, aSucc, pred, dur) {
    var area = {};
    area[m] = true;
    ancestorsOf(m, aPred).forEach(function (x) { area[x] = true; });
    var order = aOrder.filter(function (x) { return area[x]; });
    var head = {}, tail = {}; // head: 前から積んだ終わり（自分を含む）、tail: 自分から m までの長さ（自分を含む）
    order.forEach(function (x) {
      var e = 0;
      aPred[x].forEach(function (p) { e = Math.max(e, head[p]); });
      head[x] = e + dur(x);
    });
    order.slice().reverse().forEach(function (x) {
      var l = 0;
      aSucc[x].forEach(function (s) { if (area[s]) l = Math.max(l, tail[s]); });
      tail[x] = l + dur(x);
    });
    var total = head[m];
    if (!(total > EPS)) return null;
    var on = function (x) { return Math.abs(head[x] + tail[x] - dur(x) - total) < 1e-6; };
    var ids = order.filter(on), links = [];
    ids.forEach(function (x) {
      aPred[x].forEach(function (p) {
        if (on(p) && Math.abs(head[p] + tail[x] - total) < 1e-6) links.push({ from: p, to: x, resource: pred[x].indexOf(p) < 0 });
      });
    });
    return { length: round1(total), ids: ids, links: links };
  }

  /** id の前提をたどった作業（id 自身は含まない） */
  function ancestorsOf(id, pred) {
    var seen = {}, out = [], stack = pred[id].slice();
    while (stack.length) {
      var x = stack.pop();
      if (seen[x]) continue;
      seen[x] = true;
      out.push(x);
      stack.push.apply(stack, pred[x]);
    }
    return out;
  }

  /**
   * 見込みの日程。残りの作業を置き直す。
   * - 完了: 着手日・完了日があればその位置（着手日がなければ完了日から実績日数・見積を遡る）。
   *   日付がなければ計画の位置（今日より後なら今日で終わったことにする）
   * - 作業中: 着手日（なければ計画の開始と今日の早いほう）から、今日＋残り日数まで（前提は待たない）
   * - 未着手: まず、前提（リソース依存も含む）の見込み完了と今日の遅いほうから、できるだけ早く置く。
   *   山崩しが有効なら、同じ担当者の作業と重ならないところまで後ろへずらす。置く順番は、前提がそろった
   *   作業のうち計画の開始が早いもの（同じなら手をつける順）から。
   *   チェーンの先頭と、計画で前の作業との間が空いているチェーン上の作業（holds）は、計画の開始より前には始めない
   *   （そうしたチェーン上のマイルストーンとゴールも、計画の位置より前には着かない）。
   *   次に、チェーンの外の作業（と holds の作業）を計画の開始まで遅らせる。ただし後ろの作業の見込みの
   *   開始（合流バッファの分は手前）を越えず、同じ担当者の作業とも重ならない範囲で。
   *   こうすると、何も進んでいなければ計画と同じ位置になり、チェーンが早まれば合流側もいっしょに早まる。
   * 位置は fStart / fFinish に入れる。返り値は完了見込み: 遅らせる前（できるだけ早く進めた場合）の
   * 最も遅い完了（バッファ消費はこれで測る。チェーンの間の後ろは、バトンを渡されるまで計画の位置で待つ）。
   */
  function forecast(res, byId, order, aPred, aSucc, rem, sd, today) {
    var prio = priority(byId, res.tasks);
    var now = res.now === null ? 0 : res.now;
    var cal = res.calendar;
    function day(iso) { return cal.index(iso); }
    // 完了日: 過去の稼働日ならその日の終わり、今日（以降）なら今の時点で終えたとする
    function doneDay(iso) { return iso < today && cal.isWorking(iso) ? day(iso) + 1 : day(iso); }
    function fixed(t, r) {
      var len = t.actual !== null ? t.actual : t.duration, s, f;
      if (r.preStart) return { s: 0, f: 0 };
      if (t.status === 'done') {
        if (sd && t.finishedOn) {
          f = Math.max(0, doneDay(t.finishedOn));
          s = t.startedOn ? Math.min(f, Math.max(0, day(t.startedOn))) : Math.max(0, f - len);
        } else {
          f = sd ? Math.min(r.finish, now) : r.finish;
          s = Math.max(0, Math.min(r.start, f - len));
        }
        return { s: s, f: f };
      }
      // 作業中: すでに手をつけているので、前提や順番は待たずに今日から残りを進める
      s = !sd ? r.start : t.startedOn ? Math.max(0, day(t.startedOn)) : Math.min(r.start, now);
      f = Math.max(now, s) + rem(t.id);
      return { s: Math.min(s, f), f: f };
    }
    // チェーン上で、計画の開始まで待つ作業: チェーンの先頭（配置が chainHead を付ける）と、固定日のマイルストーンがチェーンを前へ寄せた
    // ときに、計画で前の作業との間が空いた作業（間の後ろ。配置が gap を付ける）。ほかのチェーン上の作業はリレーで、前が終われば始める
    // 間の後ろでも、前提がすべて済んで（バトンを渡されて）いればリレーで始める（計画の日まで持たない）。
    // まだ渡されていなければ計画の位置で待つ（間はマイルストーンバッファと同じく、遅れを吸う余裕として残す）
    // リソース依存（同じ担当の前の作業）も前提に入れて見る。作業は完了、マイルストーンは到達で済み
    function handed(id) {
      return aPred[id].length > 0 && aPred[id].every(function (p) { return byId[p].kind === 'task' ? byId[p].status === 'done' : !!res.tasks[p].reached; });
    }
    function holds(id) {
      var r = res.tasks[id];
      return r.critical && (!!r.chainHead || (!!r.gap && !handed(id)));
    }
    var held = {}; // 間を待ったチェーンのマイルストーン・ゴール（最後の段で前提の見込みに戻さない）
    function run() {
      var pos = {}, busy = {}, waiting = {}, ready = [], end = 0;
      function occupy(t, s, f) {
        if (res.leveling && t.ownerId && f > s + EPS) (busy[t.ownerId] = busy[t.ownerId] || []).push({ s: s, e: f });
      }
      function firstFree(owner, s, d) {
        var list = res.leveling && owner && d > 0 ? busy[owner] || [] : [], moved = true;
        while (moved) {
          moved = false;
          for (var i = 0; i < list.length; i++) {
            if (list[i].s < s + d - EPS && list[i].e > s + EPS) { s = list[i].e; moved = true; }
          }
        }
        return s;
      }
      // 完了・作業中の作業は位置が決まっているので、先に担当者の予定として押さえる
      order.forEach(function (id) {
        var t = byId[id];
        if (!project.isPoint(t) && t.status !== 'todo') { pos[id] = fixed(t, res.tasks[id]); occupy(t, pos[id].s, pos[id].f); }
      });
      order.forEach(function (id) { waiting[id] = aPred[id].length; if (!waiting[id]) ready.push(id); });
      while (ready.length) {
        var best = null;
        ready.forEach(function (id) {
          var a = res.tasks[id], b = best && res.tasks[best];
          if (!best || a.start < b.start - EPS || (Math.abs(a.start - b.start) < EPS && prio(id, best) < 0)) best = id;
        });
        ready.splice(ready.indexOf(best), 1);
        var t = byId[best], r = res.tasks[best], pf = 0;
        aPred[best].forEach(function (p) { pf = Math.max(pf, pos[p].f); });
        if (project.isPoint(t)) {
          var at = aPred[best].length ? pf : 0;
          // チェーン上のマイルストーンは、チェーンの先頭（前提なし）か、計画の前に間があれば（固定日で前を寄せた後ろなど）、計画の位置まで待つ
          // （前提のない先頭を最初から待たせるのは、逆算したかチェーンを寄せた計画だけ。今日から積む計画は、下の最後の段で計画の位置へ寄せる）
          if (t.kind === 'milestone' && holds(best) && (aPred[best].length || res.backward || res.chainPulled) && r.finish > at + EPS) { at = r.finish; held[best] = true; }
          // チェーンのゴールも、計画で前提がすべてチェーンの終わりより前に終わる（固定日で前を寄せて間が空いた）なら、チェーンの終わりまで待つ
          if (t.kind === 'goal' && r.critical && r.gap && !handed(best)) { at = Math.max(at, res.chainEnd); held[best] = true; }
          pos[best] = { s: at, f: at };
        } else if (t.status === 'todo') {
          // チェーンの先頭（前に何もない作業）は計画の開始より前には始めない。合流バッファのために遅らせた開始を守る
          var d = rem(best), st = Math.max(now, pf, holds(best) ? r.start : 0);
          st = firstFree(t.ownerId, st, d);
          pos[best] = { s: st, f: st + d };
          occupy(t, st, st + d);
        }
        if (t.kind !== 'goal') end = Math.max(end, pos[best].f);
        aSucc[best].forEach(function (x) { if (--waiting[x] === 0) ready.push(x); });
      }
      return { pos: pos, end: end };
    }
    var shown = run(), pos = shown.pos;
    var fbOn = {};
    res.feeding.forEach(function (f) { fbOn[f.from + '>' + f.to] = f.buffer; });
    function overlaps(owner, id, s, f) {
      if (!res.leveling || !owner) return false;
      return order.some(function (x) {
        return x !== id && byId[x].ownerId === owner && !project.isPoint(byId[x]) && pos[x].f > pos[x].s + EPS &&
          pos[x].s < f - EPS && pos[x].f > s + EPS;
      });
    }
    order.slice().reverse().forEach(function (id) {
      var t = byId[id], r = res.tasks[id], p = pos[id], point = project.isPoint(t);
      if (t.kind === 'goal' || (!point && t.status !== 'todo')) return;
      if (r.critical && !holds(id)) return; // チェーン上はリレー: 前の作業が終わりしだい始める
      var d = p.f - p.s, latest = Infinity;
      aSucc[id].forEach(function (x) { latest = Math.min(latest, pos[x].s - (fbOn[id + '>' + x] || 0)); });
      var target = Math.min(point ? r.finish : r.start, latest - d);
      if (target <= p.s + EPS || overlaps(t.ownerId, id, target, target + d)) return;
      pos[id] = { s: target, f: target + d };
    });
    // マイルストーン・ゴールは前提がそろった時に着く。前提が完了・作業中で動かせないと、上で後続の直前まで寄ったままになるので戻す
    // （前提は後ろの見込みの開始までしか遅らせないので、ゴールが前より遅くなることはない）。
    // 間を待ったチェーンのマイルストーン・ゴールは、前提より遅くても計画の位置（ゴールはチェーンの終わり）に置いたままにする
    order.forEach(function (id) {
      if (!project.isPoint(byId[id]) || !aPred[id].length) return;
      if (held[id]) return;
      var at = 0;
      aPred[id].forEach(function (p) { at = Math.max(at, pos[p].f); });
      pos[id] = { s: at, f: at };
    });
    order.forEach(function (id) {
      var r = res.tasks[id], q = pos[id];
      r.fStart = round1(q.s);
      r.fFinish = round1(q.f);
      if (sd) { r.fStartDate = cal.startOf(r.fStart); r.fFinishDate = cal.endOf(r.fFinish); }
    });
    return round1(shown.end);
  }

  /**
   * 実行中の確定した計画と、いまとの違い。
   * changed: 確定後に見積を変えた未着手の作業 / added: 確定後に足した作業 /
   * endMoved: つながり・担当・休みなどの変更で、いまの計画の完了予定が確定時と違う
   */
  function baselineInfo(doc, res, bl) {
    var changed = [], added = [];
    doc.tasks.slice().sort(byNo).forEach(function (t) {
      if (t.kind !== 'task') return;
      if (bl.days[t.id] === undefined) added.push(t.id);
      else if (t.status === 'todo' && t.duration !== bl.days[t.id]) changed.push(t.id);
    });
    // end・chainLength・projectBuffer は確定時の約束。res.dates.end（今の計画の完了予定）とは別に出す
    var info = { committedOn: bl.committedOn, end: bl.end, chainLength: bl.chainLength, projectBuffer: bl.projectBuffer,
      changed: changed, added: added, endMoved: !!(res.dates && bl.end && res.dates.end !== bl.end) };
    if (info.endMoved) {
      res.warnings.push({ level: 'info', text: '確定後につながり・担当・休みなどが変わり、計画の完了予定が確定時（' + bl.end + '）から ' + res.dates.end + ' に動いています。計画を確定し直すと、今の内容で約束し直せます。' });
    }
    if (changed.length) {
      res.warnings.push({ level: 'info', text: '確定後に見積を変えた未着手の作業が ' + changed.length + ' 件あります。実行中の計画とバッファには確定時の日数を使っています。', ids: changed });
    }
    if (added.length) {
      res.warnings.push({ level: 'info', text: '確定後に足した作業が ' + added.length + ' 件あります。計画には見積の日数で入れています。', ids: added });
    }
    return info;
  }

  /**
   * 担当が決まっていない作業（終わっていないもの）。担当者が登録されているときだけ見る
   * （登録していない＝一人で計画している場合は知らせない）。
   * 各作業に unassigned を付け、チェーン上 → 計画の開始が早い順に並べて知らせる。
   */
  function unassigned(doc, res, byId) {
    if (!doc.members.length) return;
    var ids = doc.tasks.filter(function (t) {
      return t.kind === 'task' && !t.ownerId && t.status !== 'done' && !res.tasks[t.id].preStart;
    }).map(function (t) { res.tasks[t.id].unassigned = true; return t.id; });
    if (!ids.length) return;
    ids.sort(function (a, b) {
      var ra = res.tasks[a], rb = res.tasks[b];
      return (rb.critical - ra.critical) || (ra.start - rb.start) || (byId[a].no - byId[b].no);
    });
    res.warnings.push({ level: 'warn', text: '担当が決まっていない作業が ' + ids.length + ' 件あります。担当を決めると、山崩しと担当者ごとの負荷に入ります。', ids: ids, list: true });
  }

  function members(doc, id) {
    for (var i = 0; i < doc.members.length; i++) if (doc.members[i].id === id) return doc.members[i].name;
    return '担当者';
  }

  /**
   * 担当者ごとに、作業が重なっている期間をまとめる。
   * 見込みの日程（fStart / fFinish）で見る。完了した作業は除く。山崩しをしても、作業中の作業どうしは重なることがある。
   * 返り値: [{ ownerId, start, finish, ids }]（start/finish は見込みの日数、ids は重なりに関わる作業）
   */
  function overloads(doc, an) {
    var byOwner = {};
    doc.tasks.forEach(function (t) {
      var r = an.tasks[t.id];
      // 終わった作業との重なりは手の打ちようがないので数えない
      if (t.kind !== 'task' || t.status === 'done' || !t.ownerId || r.fStart === undefined || !(r.fFinish > r.fStart)) return;
      (byOwner[t.ownerId] = byOwner[t.ownerId] || []).push({ id: t.id, no: t.no, s: r.fStart, e: r.fFinish });
    });
    var out = [];
    doc.members.forEach(function (m) {
      var list = (byOwner[m.id] || []).sort(function (a, b) { return a.s - b.s || a.e - b.e || a.no - b.no; });
      var cur = null;
      for (var i = 0; i < list.length; i++) {
        for (var j = i + 1; j < list.length && list[j].s < list[i].e - EPS; j++) {
          var s = list[j].s, e = Math.min(list[i].e, list[j].e);
          if (cur && s <= cur.finish + EPS) {
            cur.finish = Math.max(cur.finish, e);
          } else {
            cur = { ownerId: m.id, start: s, finish: e, ids: [] };
            out.push(cur);
          }
          [list[i].id, list[j].id].forEach(function (id) { if (cur.ids.indexOf(id) < 0) cur.ids.push(id); });
        }
      }
    });
    return out;
  }

  /** バッファ傾向グラフ（フィーバーチャート）の区分。境界線は進捗に応じて上がる。 */
  function feverZone(chainDone, bufferRate) {
    if (bufferRate >= 1) return 'red';
    if (bufferRate > 0.3 + 0.6 * chainDone) return 'red';
    if (bufferRate > 0.1 + 0.6 * chainDone) return 'yellow';
    return 'green';
  }

  /**
   * CCPM で手をつける順（比べる関数）: クリティカルチェーン上 → 余裕の少ない順 → 計画の開始が早い順 → 番号。
   * an は循環のない解析結果。
   */
  function byPriority(an) {
    return function (a, b) {
      var ra = an.tasks[a.id], rb = an.tasks[b.id];
      return urgency(ra, rb) || (ra.start - rb.start) || (a.no - b.no);
    };
  }

  /**
   * 着手可能な作業（未着手で、前提がすべて終わっている）を、手をつける順に並べた id の一覧。
   * カンバンの「着手可能」の列と同じ決め方。循環していれば空。
   */
  function readyOrder(doc, an) {
    if (an.cycle) return [];
    return doc.tasks.filter(function (t) {
      var r = an.tasks[t.id];
      return t.kind === 'task' && t.status === 'todo' && r && !r.preStart && !r.waitingOn.length;
    }).sort(byPriority(an)).map(function (t) { return t.id; });
  }

  /**
   * 完了日の見せ方（画面とコマンドは、これだけを見て出し分ける）。
   * チェーン・バッファ・図・バッファ消費は、実行中でも今の計画（確定時の日数で組み直したもの）で見せる。
   * 実行中は、それとは別に確定時の約束を 1 つの日付で見せ、確定後の変更で計画の完了予定が動いたら moved にする。
   * @returns {{ plan: { end: string|null, span: number, chainLength: number, projectBuffer: number },
   *   promise: { end: string|null, chainLength: number, projectBuffer: number, committedOn: string } | null, moved: boolean }}
   *   promise.end が null なのは、開始日がないまま確定したとき（約束を日付で持っていない）
   */
  function ends(an) {
    var plan = { end: an.dates ? an.dates.end : null, span: an.span, chainLength: an.chainLength, projectBuffer: an.projectBuffer };
    var bl = an.baseline;
    if (!bl) return { plan: plan, promise: null, moved: false };
    return {
      plan: plan,
      promise: { end: bl.end || null, chainLength: bl.chainLength, projectBuffer: bl.projectBuffer, committedOn: bl.committedOn },
      moved: !!bl.endMoved
    };
  }

  return { analyze: analyze, byPriority: byPriority, readyOrder: readyOrder, feverZone: feverZone, overloads: overloads, ends: ends };
});
