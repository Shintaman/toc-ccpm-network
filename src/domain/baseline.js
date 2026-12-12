/*
 * ドメイン層: 確定した計画（ベースライン）
 *
 * 計画中は、計画を毎回「今日から残りの作業」で組み直す。確定すると実行中になり、
 * 確定した日と、そのときの各作業の日数（残り日数）を固定して計画を組む。
 * 位置は持たず、同じ日数と起点から毎回計算し直す（休みの変更などはそのまま反映される）。
 *
 *   project.baseline = {
 *     committedOn: 'YYYY-MM-DD',   // 確定した日（計画の起点）
 *     days: { taskId: 日数 },       // 確定時の各作業の日数（完了 0・作業中は残り・未着手は見積）
 *     end, chainEnd: 'YYYY-MM-DD' | null,  // 確定時の約束の完了日（PB 込み）とチェーン終了
 *     chainLength, projectBuffer: 日数
 *   } | null
 *   project.baselineHistory = [{ committedOn, end, chainLength, projectBuffer }]  // 確定した記録（古い順）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./dates'));
  else (root.Toc = root.Toc || {}).baseline = factory(root.Toc.dates);
})(typeof self !== 'undefined' ? self : this, function (dates) {
  'use strict';

  var HISTORY_MAX = 50;

  function num(v) { var n = Number(v); return v !== null && v !== '' && isFinite(n) && n >= 0 ? n : null; }
  function date(v) { return dates.isValid(v) ? v : null; }

  /** 外から来た値を確かめる。taskIds: 存在するタスクの id 集合。正しくなければ null（計画中） */
  function normalize(raw, taskIds) {
    if (!raw || typeof raw !== 'object' || !dates.isValid(raw.committedOn)) return null;
    var days = {};
    Object.keys(raw.days && typeof raw.days === 'object' ? raw.days : {}).forEach(function (id) {
      var n = num(raw.days[id]);
      if (n !== null && (!taskIds || taskIds[id])) days[id] = n;
    });
    return {
      committedOn: raw.committedOn, days: days,
      end: date(raw.end), chainEnd: date(raw.chainEnd),
      chainLength: num(raw.chainLength) || 0, projectBuffer: num(raw.projectBuffer) || 0
    };
  }

  function normalizeHistory(raw) {
    return (Array.isArray(raw) ? raw : []).filter(function (h) { return h && dates.isValid(h.committedOn); })
      .map(function (h) { return { committedOn: h.committedOn, end: date(h.end), chainLength: num(h.chainLength) || 0, projectBuffer: num(h.projectBuffer) || 0 }; })
      .slice(-HISTORY_MAX);
  }

  /**
   * 計画中の計算結果から、確定した計画を作る。
   * @param doc 文書  @param an 計画中としての schedule.analyze の結果（tasks[id].days に計画の日数）
   * @param today 確定する日
   */
  function create(doc, an, today) {
    var days = {};
    doc.tasks.forEach(function (t) { if (t.kind === 'task') days[t.id] = an.tasks[t.id].days; });
    return {
      committedOn: today, days: days,
      end: an.dates ? an.dates.end : null, chainEnd: an.dates ? an.dates.chainEnd : null,
      chainLength: an.chainLength, projectBuffer: an.projectBuffer
    };
  }

  /** 文書を確定する（確定し直しも同じ）。記録にも残す */
  function commit(doc, bl) {
    doc.project.baseline = bl;
    doc.project.baselineHistory = (doc.project.baselineHistory || []).concat([{
      committedOn: bl.committedOn, end: bl.end, chainLength: bl.chainLength, projectBuffer: bl.projectBuffer
    }]).slice(-HISTORY_MAX);
  }

  /** 計画中に戻す（記録は残す） */
  function release(doc) { doc.project.baseline = null; }

  /** 確定時の日数（確定後に足した作業は undefined） */
  function daysOf(doc, id) {
    var bl = doc.project.baseline;
    return bl && bl.days[id] !== undefined ? bl.days[id] : undefined;
  }

  return { normalize: normalize, normalizeHistory: normalizeHistory, create: create, commit: commit, release: release, daysOf: daysOf };
});
