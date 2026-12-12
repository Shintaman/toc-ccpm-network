/*
 * ドメイン層: プロジェクト文書（エンティティと不変条件）
 *
 * 保存・通信・画面には依存しない。文書はそのまま JSON に書き出せる形にする。
 *
 *   {
 *     schema: 6,
 *     project: { name, bufferRatio, startDate: 'YYYY-MM-DD' | null, leveling, nonWorking, baseline, baselineHistory,
 *                rosterOrg, lastNo, revision, updatedAt },
 *     members: [{ id, name, ref }],                  // 担当者。ref は名簿（roster.js）の人の ID。null はこの計画だけの担当者
 *     tasks:   [{ id, no, title, kind: 'goal'|'milestone'|'task', duration, ownerId, status: 'todo'|'doing'|'done',
 *                 remaining, actual, startedOn, finishedOn, note,
 *                 objective, deliverables: [文], successCriteria: [{ text, met }],     // ODSC。ゴールとマイルストーンだけが持つ
 *                 fixedOn: 'YYYY-MM-DD' | null }],                                  // 固定日。ゴールとマイルストーンだけが持つ
 *     links:   [{ from, to }]                        // from（前提・原因）がなければ to（結果）はできない
 *   }
 *
 * duration は見積（進み具合では変えない）。計画中は未着手の作業の計画に、実行中は確定後に足した作業の計画に使う。
 * remaining は作業中の今日時点の残り日数。
 * 未着手のタスクは残り日数を持たず（常に null）、見積と同じとみなす。作業中で null なら見積と同じ、完了は 0（remainingOf）。
 * startedOn / finishedOn は着手した日・完了した日（'YYYY-MM-DD'）。状態を変えたときに記録する（recordStatus）。
 * 完了日が開始日より前の完了は「使い始める前に終わっていた」とみなし、日程に出さない（doneBeforeStart）。
 * leveling は山崩し（同じ担当者の作業を重ねない）をするかどうか。省略時はする。
 * baseline は確定した計画（baseline.js）。null なら計画中、あれば実行中。
 * nonWorking は休み { weekends, national, extra }（calendar.js）。日数（見積・残り・バッファ）は稼働日で数える。省略時は土日祝を休む。
 * objective / deliverables / successCriteria は到達点の ODSC（目的・成果物・成功の基準。odsc.js）。
 * fixedOn は到達点の固定日（この日までに到達すると決めた日。外の約束など）。マイルストーンはマイルストーンバッファを
 * 持つ小さなゴールとして計画し、見込みと比べてはみ出す作業を出す（schedule.js の fitFixed・deadlines）。作業は持たない（種類を作業に変えると外れる）。
 * 作業は持たない。作業が持っていたら（種類をタスクに変えた、手で書いた JSON）、消さずにメモへ移す。
 * no は人が呼ぶための通し番号（#1, #2 …）。消したタスクの番号は再利用しない（lastNo が最後に振った番号）。
 * schema 1（担当を名前の文字列 owner で持っていた版）は normalize で今の形式に移す。
 * ref のある担当者は名簿から写した人（名前は名簿のもの。計画の中では変えない。members.js）。rosterOrg は写した名簿の組織の ID（roster.js の org）。
 *
 * schema はデータの形式の版。項目を足したら上げる（2: 担当者リスト、3: 実績・休み・確定した計画、4: ゴールとマイルストーンの ODSC、
 * 5: 担当者の名簿の ID（ref）と、写した名簿の組織（rosterOrg）、6: ゴールとマイルストーンの固定日（fixedOn））。
 * 古いツールは知らない項目を読み込み時に捨てるので、このツールより新しい schema のデータは開かない
 * （開いて保存すると、新しい版で入れた情報が消える）。normalize は newer を付けた例外にする。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dates'), require('./calendar'), require('./baseline'), require('./odsc'));
  else (root.Toc = root.Toc || {}).project = factory(root.Toc.dates, root.Toc.calendar, root.Toc.baseline, root.Toc.odsc);
})(typeof self !== 'undefined' ? self : this, function (dates, calendar, baseline, odsc) {
  'use strict';

  var SCHEMA = 6;
  var STATUSES = ['todo', 'doing', 'done'];
  /** goal: 最終ゴール（右端）/ milestone: 途中の到達点（サブゴール）/ task: 作業 */
  var KINDS = ['goal', 'milestone', 'task'];

  function num(v, def) {
    if (v === null || v === undefined || v === '') return def;
    var n = Number(v);
    return isFinite(n) && n >= 0 ? n : def;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  /** 名簿の ID の値（前後の空白を除いた、空でない文字列）。それ以外（数も）は null */
  function idOrNull(v) { return typeof v === 'string' && v.trim() ? v.trim() : null; }
  /** 値はあるが、名簿の ID として読めないか（null・undefined・空白だけの文字列は「ない」とみなし、知らせない） */
  function badId(v) { return v !== null && v !== undefined && typeof v !== 'string'; }
  function coerceTask(t, memberIds) {
    var kind = KINDS.indexOf(t.kind) >= 0 ? t.kind : 'task';
    var point = kind !== 'task'; // ゴールとマイルストーンは「到達点」: 日数も担当も持たない
    var status = STATUSES.indexOf(t.status) >= 0 ? t.status : 'todo';
    var ownerId = t.ownerId === null || t.ownerId === undefined || t.ownerId === '' ? null : String(t.ownerId);
    if (point || (ownerId && memberIds && !memberIds[ownerId])) ownerId = null;
    var no = Math.floor(num(t.no, 0));
    var out = {
      id: String(t.id),
      no: no >= 1 ? no : null,
      title: str(t.title),
      kind: kind,
      duration: point ? 0 : num(t.duration, 1),
      ownerId: ownerId,
      status: status,
      // 未着手の残り日数は見積と同じなので持たない
      remaining: status === 'todo' ? null : num(t.remaining, null),
      actual: num(t.actual, null),
      startedOn: dates.isValid(t.startedOn) ? t.startedOn : null,
      finishedOn: dates.isValid(t.finishedOn) ? t.finishedOn : null,
      note: str(t.note)
    };
    if (point) Object.assign(out, odsc.coerce(t), { fixedOn: dates.isValid(t.fixedOn) ? t.fixedOn : null });
    else if (carriesOdsc(t)) out.note = odsc.noteWith(out.note, odsc.coerce(t));
    return out;
  }

  /** 作業なのに中身のある ODSC を持っているか（メモへ移す対象） */
  function carriesOdsc(t) { return (t.kind === 'task' || KINDS.indexOf(t.kind) < 0) && odsc.inPatch(t) && odsc.has(odsc.coerce(t)); }

  /** schema 1 の owner（名前）を担当者リストと ownerId に置き換える。 */
  function migrateOwners(raw) {
    var members = [], byName = {};
    var tasks = raw.tasks.map(function (t) {
      if (!t || t.ownerId !== undefined) return t;
      var name = str(t.owner).trim();
      var copy = Object.assign({}, t);
      delete copy.owner;
      if (name) {
        if (!byName[name]) {
          byName[name] = 'm' + (members.length + 1);
          members.push({ id: byName[name], name: name });
        }
        copy.ownerId = byName[name];
      }
      return copy;
    });
    return Object.assign({}, raw, { members: (raw.members || []).concat(members), tasks: tasks });
  }

  /** 外から来たデータ（読み込み・同期）を検証して、不変条件を満たす文書にする。 */
  /** 中身が同じか（保存のたびに変わる更新日時と版番号は見ない） */
  function sameContent(a, b) {
    var strip = function (d) {
      var p = Object.assign({}, d.project);
      delete p.updatedAt;
      delete p.revision;
      return JSON.stringify(Object.assign({}, d, { project: p }));
    };
    return strip(a) === strip(b);
  }

  /** このツールより新しい形式のデータか */
  function isNewer(raw) { return !!raw && typeof raw === 'object' && Number(raw.schema) > SCHEMA; }

  function newerError(raw) {
    var e = new Error('このデータは新しい版のツールで保存されています（データ形式 ' + Number(raw.schema) + '。このツールは ' + SCHEMA + ' まで）。'
      + 'ツールを最新にしてから開いてください（この版で開いて保存すると、新しい版で入れた情報が消えるため開きません）。');
    e.newer = true;
    return e;
  }

  /**
   * 読み込んだデータを今の形式にそろえる。壊れた部分は落とすか直す。
   * fixes（配列）を渡すと、直した内容を { kind, text } で足す（外で書き換えたファイルを取り込むとき、何を直したか知らせるため）。
   * kind: 'task'（ID が空・重複したタスク）/ 'owner'（存在しない担当）/ 'number'（重なった番号の振り直し）/ 'link'（壊れた・重複したつながり）/ 'member'
   *       / 'odsc'（作業が持っていた ODSC をメモへ移した）/ 'roster'（読めない rosterOrg を外した）/ 'fixed'（作業が持っていた固定日を外した）
   */
  function normalize(raw, fixes) {
    var fix = function (kind, text) { if (fixes) fixes.push({ kind: kind, text: text }); };
    if (raw && raw.kind === 'resources') throw new Error('これは名簿のデータです。計画の JSON を選んでください。');
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.tasks)) {
      throw new Error('タスク一覧（tasks）が見つかりません。このツールで書き出した JSON を選んでください。');
    }
    if (isNewer(raw)) throw newerError(raw);
    if (!(raw.schema >= 2)) raw = migrateOwners(raw);
    var p = raw.project || {};
    var doc = {
      schema: SCHEMA,
      project: {
        name: str(p.name) || '無題のプロジェクト',
        bufferRatio: clamp(num(p.bufferRatio, 0.5), 0, 2),
        startDate: dates.isValid(p.startDate) ? p.startDate : null,
        leveling: p.leveling !== false,
        nonWorking: calendar.normalize(p.nonWorking),
        baseline: null,
        baselineHistory: baseline.normalizeHistory(p.baselineHistory),
        rosterOrg: idOrNull(p.rosterOrg),
        lastNo: Math.floor(num(p.lastNo, 0)),
        revision: num(p.revision, 0),
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null
      },
      members: [],
      tasks: [],
      links: []
    };

    if (badId(p.rosterOrg)) fix('roster', '写した名簿の組織（rosterOrg）が文字列でないので、外しました。');

    var memberIds = {}, memberNames = {}, memberRefs = {};
    (Array.isArray(raw.members) ? raw.members : []).forEach(function (m) {
      if (!m || m.id === null || m.id === undefined || m.id === '') { fix('member', 'ID のない担当者を外しました。'); return; }
      var id = String(m.id), name = str(m.name).trim();
      if (memberIds[id] || !name || memberNames[name]) {
        fix('member', name ? '担当者「' + name + '」の ID か名前が重なっていたので、1 人にまとめました。' : '名前のない担当者を外しました。');
        return;
      }
      memberIds[id] = true;
      memberNames[name] = true;
      var ref = idOrNull(m.ref);
      if (badId(m.ref)) fix('member', '担当者「' + name + '」の名簿の ID（ref）が文字列でないので、この計画だけの担当者にしました。');
      if (ref && memberRefs[ref]) {
        fix('member', '担当者「' + name + '」は「' + memberRefs[ref] + '」と名簿の同じ人（' + ref + '）を指していたので、この計画だけの担当者にしました。');
        ref = null;
      }
      // ref は rosterOrg の組織の名簿の人を指す。組織が分からなければ、どの名簿の人か分からないので独自の担当者にする
      if (ref && !doc.project.rosterOrg) {
        fix('member', '担当者「' + name + '」は名簿の ID（ref）を持っていますが、計画に写した名簿の組織（rosterOrg）がないので、この計画だけの担当者にしました。');
        ref = null;
      }
      if (ref) memberRefs[ref] = name;
      doc.members.push({ id: id, name: name, ref: ref });
    });

    var seen = {};
    raw.tasks.forEach(function (t) {
      var title = t && str(t.title) ? '「' + str(t.title) + '」' : 'タイトルのないタスク';
      if (!t || t.id === null || t.id === undefined || t.id === '') { fix('task', 'ID のないタスク' + (t && str(t.title) ? title : '') + 'を外しました。'); return; }
      var id = String(t.id);
      if (seen[id]) { fix('task', 'ID「' + id + '」が重なっていたので、2 つめの' + title + 'を外しました。'); return; }
      seen[id] = true;
      var c = coerceTask(t, memberIds);
      if (c.kind === 'task' && carriesOdsc(t)) fix('odsc', title + 'は作業なので、ODSC（目的・成果物・成功の基準）をメモに移しました。');
      if (c.kind === 'task' && dates.isValid(t.fixedOn)) fix('fixed', title + 'は作業なので、固定日（' + t.fixedOn + '）を外しました。固定日はゴールとマイルストーンにだけ付けられます。');
      if (c.kind === 'task' && t.ownerId && !c.ownerId) fix('owner', title + 'の担当（' + t.ownerId + '）が担当者にいないので、未定にしました。');
      doc.tasks.push(c);
    });

    assignNumbers(doc, fix);
    doc.project.baseline = baseline.normalize(p.baseline, seen);

    var linkSeen = {}, byId = {};
    doc.tasks.forEach(function (t) { byId[t.id] = t; });
    var ref = function (id) { return byId[id] ? '「' + taskRef(byId[id]) + '」' : '「' + id + '」'; };
    (Array.isArray(raw.links) ? raw.links : []).forEach(function (l) {
      if (!l) return;
      var f = String(l.from), to = String(l.to);
      if (f === to || !seen[f] || !seen[to]) {
        fix('link', 'つながり ' + ref(f) + ' → ' + ref(to) + ' は' + (f === to ? '同じタスク同士な' : '存在しないタスクを指している') + 'ので外しました。');
        return;
      }
      var k = f + '>' + to;
      if (linkSeen[k]) { fix('link', 'つながり ' + ref(f) + ' → ' + ref(to) + ' が重なっていたので、1 本にしました。'); return; }
      linkSeen[k] = true;
      doc.links.push({ from: f, to: to });
    });
    return doc;
  }

  /** 番号のないタスク・重なった番号のタスクに、新しい番号を振る */
  function assignNumbers(doc, fix) {
    var used = {}, missing = [];
    doc.tasks.forEach(function (t) {
      if (t.no && !used[t.no]) { used[t.no] = true; doc.project.lastNo = Math.max(doc.project.lastNo, t.no); }
      else missing.push(t);
    });
    missing.forEach(function (t) {
      var had = t.no;
      t.no = ++doc.project.lastNo;
      // 番号のないタスク（古い版のデータ、手で足したタスク）に振るのはいつものことなので知らせない
      if (fix && had) fix('number', '「' + (t.title || t.id) + '」の番号 #' + had + ' がほかと重なっていたので、#' + t.no + ' にしました。');
    });
  }

  /** 次に振る番号を取る */
  function takeNumber(doc) {
    doc.project.lastNo = Math.max(doc.project.lastNo || 0, doc.tasks.reduce(function (m, t) { return Math.max(m, t.no || 0); }, 0)) + 1;
    return doc.project.lastNo;
  }

  function create(name, startDate) {
    return normalize({
      schema: SCHEMA,
      project: { name: name || '新しいプロジェクト', bufferRatio: 0.5, startDate: startDate || dates.today() },
      members: [],
      tasks: [{ id: 'g1', title: '', kind: 'goal' }],
      links: []
    });
  }

  function clone(doc) { return JSON.parse(JSON.stringify(doc)); }

  function nextId(items, prefix) {
    var ids = {};
    items.forEach(function (x) { ids[x.id] = true; });
    var n = 1;
    while (ids[prefix + n]) n++;
    return prefix + n;
  }

  function findTask(doc, id) {
    for (var i = 0; i < doc.tasks.length; i++) if (doc.tasks[i].id === id) return doc.tasks[i];
    return null;
  }

  /**
   * 人が入れた番号（「45」「#45」。全角の「＃４５」も）を数にする。番号の形でなければ null。
   * 画面とコマンドで共通（コマンドは番号として読めなければ、ID やタイトルの一部で探す）。
   */
  function parseNo(text) {
    var s = String(text === undefined || text === null ? '' : text).trim()
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); }).replace(/＃/g, '#');
    var m = /^#?\s*(\d+)$/.exec(s);
    return m ? Number(m[1]) : null;
  }

  /** 番号（no。数）で作業を探す。人が入れた文字は先に parseNo で数にする。なければ null */
  function findByNo(doc, no) {
    for (var i = 0; i < doc.tasks.length; i++) if (doc.tasks[i].no === no) return doc.tasks[i];
    return null;
  }

  /** 残り日数。到達点と完了したタスクは 0、未着手は見積、作業中は入力した値（未入力なら見積） */
  function remainingOf(t) {
    if (isPoint(t) || t.status === 'done') return 0;
    if (t.status === 'todo') return t.duration;
    return t.remaining !== null && t.remaining !== undefined ? t.remaining : t.duration;
  }

  /**
   * 使い始める前に終わっていた作業か（すでに進んでいたプロジェクトを途中から計画に入れたとき）。
   * 完了していて、完了日が開始日より前。日程・担当者別・カンバンには出さない（計画では完了した作業はどれも 0 日）。
   * 完了日が空の作業は、いつ終わったか分からないので日程に出したままにする。
   */
  function doneBeforeStart(t, startDate) {
    return t.kind === 'task' && t.status === 'done' && !!t.finishedOn && !!startDate && t.finishedOn < startDate;
  }

  /**
   * 作業の状態ごとの件数。CCPM は残りを管理するので、使い始める前に終わっていた作業は数えず、preStart に件数だけ出す。
   * ゴールとマイルストーンは数えない。読み込みで直していない知らない状態も数えない。{ todo, doing, done, total, preStart }
   */
  function statusCounts(tasks, startDate) {
    var c = { todo: 0, doing: 0, done: 0, total: 0, preStart: 0 };
    tasks.forEach(function (t) {
      if (t.kind !== 'task' || STATUSES.indexOf(t.status) < 0) return;
      if (doneBeforeStart(t, startDate)) { c.preStart++; return; }
      c[t.status]++;
      c.total++;
    });
    return c;
  }

  /**
   * 状態を変えるときに、着手日・完了日を足した変更内容を返す（すでに記録があれば残す）。
   * 未着手に戻したら両方消す（残り日数は coerceTask が消す）。変更内容に日付があれば、それを使う。
   */
  function recordStatus(t, patch, today) {
    if (!patch || patch.status === undefined || patch.status === t.status) return patch;
    var out = Object.assign({}, patch);
    function keep(k, def) { return patch[k] !== undefined ? patch[k] : t[k] || def; }
    if (patch.status === 'todo') { out.startedOn = null; out.finishedOn = null; }
    if (patch.status === 'doing') { out.startedOn = keep('startedOn', today); out.finishedOn = null; }
    // 着手を記録せずに完了にしたときは、着手日は空のまま（完了日から実績日数で遡る）
    if (patch.status === 'done') { out.startedOn = keep('startedOn', null); out.finishedOn = keep('finishedOn', today); }
    return out;
  }

  var UNTITLED = { goal: '（無題のゴール）', milestone: '（無題のマイルストーン）', task: '（無題のタスク）' };
  function taskLabel(t) { return t.title || UNTITLED[t.kind] || UNTITLED.task; }
  /** 日数を持たない到達点（ゴール・マイルストーン）か */
  function isPoint(t) { return t.kind === 'goal' || t.kind === 'milestone'; }
  /** 番号つきの呼び名（例: #3 操作マニュアルを作る） */
  function taskRef(t) { return '#' + t.no + ' ' + taskLabel(t); }

  function setName(doc, name) { doc.project.name = str(name).trim() || '無題のプロジェクト'; }
  function setStartDate(doc, iso) { doc.project.startDate = dates.isValid(iso) ? iso : null; }
  function setLeveling(doc, on) { doc.project.leveling = !!on; }
  /** 休みの設定を変える。patch: { weekends?, national?, extra?（文字列か配列） } */
  function setNonWorking(doc, patch) {
    doc.project.nonWorking = calendar.normalize(Object.assign({}, doc.project.nonWorking, patch));
  }
  function setBufferRatio(doc, ratio) {
    var r = Number(ratio);
    if (isFinite(r) && r >= 0) doc.project.bufferRatio = clamp(r, 0, 2);
  }

  return {
    SCHEMA: SCHEMA, isNewer: isNewer, sameContent: sameContent, STATUSES: STATUSES, KINDS: KINDS, isPoint: isPoint,
    normalize: normalize, create: create, clone: clone, coerceTask: coerceTask,
    remainingOf: remainingOf, recordStatus: recordStatus, doneBeforeStart: doneBeforeStart, statusCounts: statusCounts,
    nextId: nextId, takeNumber: takeNumber, findTask: findTask, parseNo: parseNo, findByNo: findByNo, taskLabel: taskLabel, taskRef: taskRef,
    setName: setName, setStartDate: setStartDate, setBufferRatio: setBufferRatio, setLeveling: setLeveling, setNonWorking: setNonWorking
  };
});
