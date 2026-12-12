/*
 * アプリケーション層: ユースケース（画面から呼ぶ操作の窓口）
 *
 * - 現在の文書を 1 つ持ち、操作はすべてここを通す。
 * - 変化があれば元に戻す履歴に積み、購読者（画面・保存）に知らせる。
 * - 入力欄で 1 文字ずつ変わる編集は beginEdit / endEdit で 1 回分の履歴にまとめる。
 * - 規則違反は { ok: false, reason } で返す（例外にしない）。
 * - 閲覧モード（readOnly）では、文書を変える操作をすべて断る（{ ok: false, readOnly: true, reason }）。
 *   ほかの人の変更の取り込み（receive）と版番号の記録は閲覧モードでも行う。
 *
 * 画面（DOM）や保存先のことは知らない。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../domain/project'), require('../domain/network'), require('../domain/members'),
      require('../domain/schedule'), require('../domain/dates'), require('../domain/baseline'), require('../domain/odsc'), require('../domain/roster-import'),
      require('./history'));
  } else {
    var T = root.Toc;
    T.projectService = factory(T.project, T.network, T.members, T.schedule, T.dates, T.baseline, T.odsc, T.rosterImport, T.history);
  }
})(typeof self !== 'undefined' ? self : this, function (project, network, members, schedule, dates, baseline, odsc, rosterImport, history) {
  'use strict';

  /** 作業に ODSC を書こうとしたときの断り */
  function noOdsc(t) {
    return { ok: false, reason: '「' + project.taskRef(t) + '」は作業なので、ODSC（目的・成果物・成功の基準）は書けません。ゴールかマイルストーンにしてください。' };
  }

  /**
   * @param {object} opts
   * @param {object} opts.doc     最初の文書（normalize 済み）
   * @param {function} [opts.today] 今日の日付 'YYYY-MM-DD' を返す（テストで差し替える）
   */
  function createProjectService(opts) {
    var doc = opts.doc;
    var today = opts.today || dates.today;
    var hist = history.createHistory(200);
    var listeners = [];
    var editSnapshot = null;
    var cached = null;
    var readOnly = !!opts.readOnly;
    var READ_ONLY = { ok: false, readOnly: true, reason: '閲覧モードです。変更するには「編集」に切り替えてください。' };

    function emit(change) {
      cached = null;
      listeners.slice().forEach(function (fn) { fn(change); });
    }

    /** 文書を変更する唯一の入口 */
    function mutate(reason, fn) {
      if (readOnly) return READ_ONLY;
      var before = JSON.stringify(doc);
      var result = fn(doc);
      if (JSON.stringify(doc) !== before) {
        if (editSnapshot === null) hist.record(before);
        doc.project.updatedAt = new Date().toISOString();
        emit({ reason: reason, local: true });
      }
      return result === undefined ? { ok: true } : result;
    }

    var api = {
      subscribe: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (l) { return l !== fn; }); };
      },
      current: function () { return doc; },
      /** このツールより新しい形式のデータか（開くと新しい版で入れた情報が消える） */
      isNewer: function (raw) { return project.isNewer(raw); },
      snapshot: function () { return project.clone(doc); },
      /** 解析の結果。文書が変わるか、日付が変われば計算し直す */
      analysis: function () {
        var day = today();
        if (!cached || cached.day !== day) cached = { day: day, an: schedule.analyze(doc, { today: day }) };
        return cached.an;
      },

      // ---- 文書の差し替え ----
      /** 読み込み・新規作成など、利用者の操作による差し替え（元に戻せる） */
      /** fixes: 読み込みで直した内容（project.normalize の fixes） */
      replace: function (raw) {
        if (readOnly) return READ_ONLY;
        var fixes = [], next = project.normalize(raw, fixes);
        hist.record(JSON.stringify(doc));
        doc = next;
        editSnapshot = null; // 入力中のまとまりは差し替えで区切る（あとで前の文書を履歴に入れないため）
        emit({ reason: 'replace', local: true, fixes: fixes });
        return { ok: true, doc: doc, fixes: fixes };
      },
      /**
       * ほかの人（や AI エージェント）の保存を取り込む（保存し直さない）。
       * undoable を付けると、取り込む前の自分の内容を元に戻す履歴に残す。
       * 付けなければ履歴をそこで区切る。元に戻すで取り込む前に戻り、その内容で相手の変更を上書きしないように。
       * reason: 'fileOpen' は同期するファイルを開いたとき、'fileClose' は閉じて空の計画にしたとき
       * （取り込みと同じ扱いで、知らせ方と控えの理由だけ変える）。
       * 閲覧モードでも取り込む（文書を変える利用者の操作ではないため）。
       * 変更の知らせの fixes: 読み込みで直した内容（opts.fixes は、先にそろえた側が見つけた分）
       */
      receive: function (raw, opts) {
        var fixes = (opts && opts.fixes || []).slice(), next = project.normalize(raw, fixes);
        if (opts && opts.undoable) hist.record(JSON.stringify(doc));
        else hist.clear();
        doc = next;
        editSnapshot = null; // 入力中のまとまりも区切る（あとで取り込む前の文書を履歴に入れないため）
        emit({ reason: (opts && opts.reason) || 'remote', local: false, fixes: fixes });
      },
      /** 保存先が付けた版番号を記録する（履歴にも保存にも影響しない） */
      setRevision: function (rev) { doc.project.revision = rev; },

      // ---- 入力中の変更をまとめる ----
      beginEdit: function () { if (!readOnly && editSnapshot === null) editSnapshot = JSON.stringify(doc); },
      endEdit: function () {
        if (editSnapshot === null) return;
        var snap = editSnapshot;
        editSnapshot = null;
        if (snap !== JSON.stringify(doc)) { hist.record(snap); emit({ reason: 'edit-end', local: true, quiet: true }); }
      },
      isEditing: function () { return editSnapshot !== null; },

      undo: function () {
        if (readOnly) return false;
        api.endEdit();
        var prev = hist.undo(JSON.stringify(doc));
        if (prev === null) return false;
        doc = JSON.parse(prev);
        emit({ reason: 'undo', local: true });
        return true;
      },
      redo: function () {
        if (readOnly) return false;
        var next = hist.redo(JSON.stringify(doc));
        if (next === null) return false;
        doc = JSON.parse(next);
        emit({ reason: 'redo', local: true });
        return true;
      },
      canUndo: function () { return !readOnly && hist.canUndo(); },
      canRedo: function () { return !readOnly && hist.canRedo(); },
      /** 閲覧モード（true）と編集モード（false）の切り替え。文書は変えないので履歴にも保存にも影響しない */
      setReadOnly: function (on) {
        on = !!on;
        if (on === readOnly) return;
        if (on) api.endEdit();
        readOnly = on;
        emit({ reason: 'mode', local: false, mode: true });
      },
      isReadOnly: function () { return readOnly; },

      // ---- プロジェクト ----
      renameProject: function (name) { return mutate('project', function (d) { project.setName(d, name); }); },
      setStartDate: function (iso) { return mutate('project', function (d) { project.setStartDate(d, iso); }); },
      setBufferRatio: function (ratio) { return mutate('project', function (d) { project.setBufferRatio(d, ratio); }); },
      /** 山崩し（同じ担当者の作業を重ねない）の切り替え */
      setLeveling: function (on) { return mutate('project', function (d) { project.setLeveling(d, on); }); },
      // ---- 計画中 / 実行中 ----
      /**
       * 今の内容で計画を確定し、実行中にする（実行中なら確定し直す）。元に戻せる。
       * 確定する計画は、計画中として今日から組んだもの。
       */
      commitPlan: function () {
        var plan = project.clone(doc);
        baseline.release(plan);
        var an = schedule.analyze(plan, { today: today() });
        if (an.cycle) return { ok: false, reason: '依存関係が循環しているため確定できません。循環を外してください。' };
        var again = !!doc.project.baseline;
        return mutate('project', function (d) {
          baseline.commit(d, baseline.create(d, an, today()));
          return { ok: true, again: again, end: an.dates ? an.dates.end : null };
        });
      },
      /** 計画中に戻す（確定の記録は残す）。元に戻せる */
      releasePlan: function () { return mutate('project', function (d) { baseline.release(d); }); },

      /** 休み（土日・祝日・ほかの休み）の設定。patch: { weekends?, national?, extra? } */
      setNonWorking: function (patch) { return mutate('project', function (d) { project.setNonWorking(d, patch); }); },

      // ---- タスクとつながり ----
      addGoal: function () {
        return mutate('task', function (d) { return { ok: true, task: network.addTask(d, { kind: 'goal' }) }; });
      },
      addMilestone: function () {
        return mutate('task', function (d) { return { ok: true, task: network.addTask(d, { kind: 'milestone' }) }; });
      },
      /** タスク ⇄ マイルストーン ⇄ ゴール の切り替え */
      setKind: function (id, kind) {
        var c = project.findTask(doc, id);
        if (!c) return { ok: false, reason: 'タスクが見つかりません。' };
        if (kind === 'goal' && network.successors(doc, id).length) return network.setKind(project.clone(doc), id, kind);
        return mutate('task', function (d) { return network.setKind(d, id, kind); });
      },
      /** 新しいタスクを作る。links: { before: [新しいタスクを前提にするタスク], after: [新しいタスクの前提] }。つなげないときは何も変えない */
      addTask: function (props, links) {
        return mutate('task', function (d) { return network.addLinked(d, Object.assign({ duration: 1 }, props), links); });
      },
      /** 逆算の基本操作: target の前提となる新しいタスクを作ってつなぐ */
      addPredecessor: function (targetId, props) {
        return api.addTask(props, { before: [targetId] });
      },
      /** 先へ進む操作: source を前提とする新しいタスク（結果）を作ってつなぐ */
      addSuccessor: function (sourceId, props) {
        return api.addTask(props, { after: [sourceId] });
      },
      /** つながり from → to の間に新しいタスクを挿入する */
      insertTask: function (from, to) {
        if (!network.hasLink(doc, from, to)) return { ok: false, reason: 'そのつながりが見つかりません。' };
        return mutate('task', function (d) { return network.insertBetween(d, from, to, { duration: 1 }); });
      },
      updateTask: function (id, patch) {
        var t = project.findTask(doc, id);
        if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
        if (patch.kind !== undefined && patch.kind !== t.kind) return { ok: false, reason: '種類は setKind で変えてください。' };
        if (!project.isPoint(t) && odsc.inPatch(patch)) return noOdsc(t);
        if (!project.isPoint(t) && patch.fixedOn) return { ok: false, reason: '「' + project.taskRef(t) + '」は作業なので、固定日は付けられません。ゴールかマイルストーンに付けてください。' };
        if (patch.fixedOn && !dates.isValid(patch.fixedOn)) return { ok: false, reason: '固定日「' + patch.fixedOn + '」は日付として読めません（YYYY-MM-DD）。' };
        return mutate('task', function (d) { network.updateTask(d, id, project.recordStatus(project.findTask(d, id), patch, today())); });
      },
      /**
       * ゴール・マイルストーンの成果物・成功の基準の一覧を変える（op は odsc.editList）。
       * 画面の番号は描いたときのものなので、op.was（そのときの文）で並びが変わっていないか確かめる
       */
      editOdsc: function (id, key, op) {
        var t = project.findTask(doc, id);
        if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
        if (!project.isPoint(t)) return noOdsc(t);
        var r = odsc.editList(t[key] || [], key, op);
        if (!r.ok) return r;
        var patch = {};
        patch[key] = r.list;
        return mutate('task', function (d) { network.updateTask(d, id, patch); return { ok: true, inPlace: r.inPlace }; });
      },
      /** タスクを消し、前提と後続をつなぎ直す（opts.bridge === false でつなぎ直さない）。bridged: 足したつながり */
      removeTask: function (id, opts) {
        var t = project.findTask(doc, id);
        if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
        var next = network.successors(doc, id)[0] || null;
        return mutate('task', function (d) {
          var bridged = network.removeTask(d, id, opts);
          return { ok: true, title: project.taskRef(t), next: next, bridged: bridged };
        });
      },
      /** other を keepId にまとめる（other は消える）。merged: まとめた作業の呼び名、redundant: 遠回りでも届くようになったつながり */
      mergeTasks: function (keepId, otherId) {
        var other = project.findTask(doc, otherId), gone = other ? project.taskRef(other) : '';
        // 断るときは何も変えないので、そのまま mutate に渡してよい（履歴にも残らない）
        return mutate('task', function (d) {
          var r = network.mergeTasks(d, keepId, otherId);
          return r.ok ? Object.assign(r, { merged: gone }) : r;
        });
      },
      /**
       * 作業を分ける。mode: 'serial'（直列）/ 'parallel'（並列）。
       * opts: { count, titles, days }。数は titles の数、なければ count（既定 2）。足りないタイトルと見積は等分した既定で埋める。
       * tasks: 分けたあとの作業（1 つめは元の作業）
       */
      splitTask: function (id, mode, opts) {
        opts = opts || {};
        var t = project.findTask(doc, id);
        if (!t) return { ok: false, reason: 'タスクが見つかりません。' };
        var titles = opts.titles || [], days = opts.days || [];
        var count = titles.length || (opts.count != null ? opts.count : 2);
        if (opts.count != null && titles.length && opts.count !== titles.length) return { ok: false, reason: 'タイトルの数（' + titles.length + '）と分ける数（' + opts.count + '）が合いません。' };
        if (days.length && days.length !== count) return { ok: false, reason: '見積は分ける数（' + count + ' つ）だけ並べてください。' };
        var parts = network.splitParts(t, count);
        titles.forEach(function (x, i) { parts[i].title = x; });
        days.forEach(function (x, i) { parts[i].duration = x; });
        return mutate('task', function (d) { return network.splitTask(d, id, mode, parts); });
      },
      link: function (from, to) {
        var c = network.canLink(doc, from, to);
        if (!c.ok) return c;
        return mutate('link', function (d) { return network.link(d, from, to); });
      },
      unlink: function (from, to) { return mutate('link', function (d) { network.unlink(d, from, to); }); },
      /** 遠回りでも届くつながりをまとめて外す（元に戻せる） */
      removeRedundantLinks: function () {
        return mutate('link', function (d) {
          var removed = network.removeRedundantLinks(d).map(function (x) {
            return { from: x.from, to: x.to, via: x.via };
          });
          return { ok: true, removed: removed };
        });
      },

      // ---- 担当者 ----
      addMember: function (name) { return mutate('member', function (d) { return members.add(d, name); }); },
      renameMember: function (id, name) { return mutate('member', function (d) { return members.rename(d, id, name); }); },
      removeMember: function (id) { return mutate('member', function (d) { return members.remove(d, id); }); },
      moveMember: function (id, delta) { return mutate('member', function (d) { return members.move(d, id, delta); }); },
      /**
       * 名簿（roster.normalize 済み）を取り込む。opts: { add: [名前], all, link: [名前], sync }（rosterImport.importRoster）。
       * 断ったときは文書を変えない。1 回の取り込みは「元に戻す」1 回で戻る
       */
      importRoster: function (r, opts) { return mutate('member', function (d) { return rosterImport.importRoster(d, r, opts); }); },
      /** 担当者を新しく登録して、そのままタスクに割り当てる */
      assignNewMember: function (taskId, name) {
        var existing = members.findByName(doc, name);
        if (existing) return api.updateTask(taskId, { ownerId: existing.id });
        return mutate('member', function (d) {
          var r = members.add(d, name);
          if (r.ok) network.updateTask(d, taskId, { ownerId: r.member.id });
          return r;
        });
      }
    };
    return api;
  }

  return { createProjectService: createProjectService };
});
