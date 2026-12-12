'use strict';
/*
 * GitHub のイシューから計画の JSON を組み立てる（docs/github-format.md）。
 *
 * 2 段に分ける。1 段め（scripts/github-plan.js）が GitHub を読んで 1 件ごとの項目（item）にし、
 * 2 段め（この assemble）が項目から計画の JSON を組み立てる。ここは GitHub にも画面にも触れず、
 * 計画の JSON の形式（docs/data-format.md）だけに合わせる。
 *
 * item: { number, title, state: 'OPEN'|'CLOSED', stateReason, createdAt, closedAt, labels: [名前], assignees: [login],
 *         body, blockedBy: [{ number, repo }], subIssuesCompleted, linkedBranches, linkedPullRequests }
 */
const project = require('../domain/project');
const network = require('../domain/network');
const dates = require('../domain/dates');
const schedule = require('../domain/schedule');

const OPEN = '<!-- toc-ccpm -->';
const CLOSE = '<!-- /toc-ccpm -->';
const KIND_LABELS = { 'ゴール': 'goal', 'マイルストーン': 'milestone', '作業': 'task' };
const HEADINGS = { '目的': 'objective', '成果物': 'deliverables', '成功の基準': 'successCriteria' };
const NUMBER_KEYS = { '見積': 'duration', '残り': 'remaining' };
const EXCLUDED_REASONS = ['NOT_PLANNED', 'DUPLICATE'];

/** 「計画:名前」「種類：ゴール」のようなラベルを [頭, 値] に分ける（半角・全角のコロン） */
function splitLabel(name) {
  const m = /^\s*([^:：]+?)\s*[:：]\s*(.+?)\s*$/.exec(name || '');
  return m ? [m[1], m[2]] : null;
}

function planLabel(plan) { return '計画:' + plan; }

/** イシューに付いた計画のラベルの名前の一覧 */
function plansOf(labels) {
  return labels.map(splitLabel).filter((p) => p && p[0] === '計画').map((p) => p[1]);
}

/**
 * 本文のブロックを読む。-> { found, objective, deliverables, successCriteria, numbers: { duration, remaining }, problems: [文] }
 * ブロックの外は読まない。読めない行は problems に入れる（組み立ての警告に出す）。
 */
function parseBlock(body) {
  const out = { found: false, objective: '', deliverables: [], successCriteria: [], numbers: {}, problems: [] };
  const text = String(body || '').replace(/\r\n?/g, '\n');
  const start = text.indexOf(OPEN);
  if (start < 0) return out;
  const end = text.indexOf(CLOSE, start + OPEN.length);
  if (end < 0) { out.problems.push('ブロックの終わり（' + CLOSE + '）がありません。'); return out; }
  out.found = true;
  if (text.indexOf(OPEN, end) >= 0) out.problems.push('ブロックが 2 つ以上あります。1 つめだけを読みました。');
  const objective = [];
  let section = null;
  for (const raw of text.slice(start + OPEN.length, end).split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const h = /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (h) {
      section = HEADINGS[h[1]] || null;
      if (!section) out.problems.push('見出し「' + h[1] + '」は読みません（目的・成果物・成功の基準のどれか）。');
      continue;
    }
    if (section === 'objective') { objective.push(line); continue; }
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (section === 'successCriteria' && item) {
      const c = /^\[([ xX])\]\s*(.*)$/.exec(item[1]);
      const textOf = (c ? c[2] : item[1]).trim();
      if (textOf) out.successCriteria.push({ text: textOf, met: !!c && c[1] !== ' ' });
      continue;
    }
    if (section === 'deliverables' && item) { if (item[1].trim()) out.deliverables.push(item[1].trim()); continue; }
    const kv = item && splitLabel(item[1]);
    if (!section && kv && NUMBER_KEYS[kv[0]]) {
      const n = Number(kv[1].replace(/日$/, ''));
      if (isFinite(n) && n >= 0) out.numbers[NUMBER_KEYS[kv[0]]] = n;
      else out.problems.push('「' + kv[0] + '」の「' + kv[1] + '」を日数として読めません。');
      continue;
    }
    out.problems.push('「' + line + '」は読めません。');
  }
  out.objective = objective.join('\n');
  return out;
}

/** UTC の日時を日本時間の日付にする */
function jstDate(iso) {
  const t = Date.parse(iso || '');
  return isFinite(t) ? new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10) : null;
}

/**
 * 項目から計画の JSON を組み立てる。
 * plan: { name, repo, title, bufferRatio, startDate, nonWorking }
 * opts: { today: 'YYYY-MM-DD', builtAt: ISO }
 * -> { doc, warnings: [{ level: 'bad'|'warn'|'info', text, issues: [番号] }], inferred: [状態を推し量ったイシューの番号],
 *      unestimated: [見積がなく 1 日を入れた作業のイシューの番号（状態によらずすべて）] }
 */
function assemble(items, plan, opts) {
  opts = opts || {};
  const warnings = [];
  const warn = (level, text, issues) => warnings.push({ level, text, issues: issues || [] });
  const ref = (n) => '#' + n;
  const idOf = (n) => plan.repo + '#' + n;

  const inPlan = items.filter((it) => plansOf(it.labels).indexOf(plan.name) >= 0);
  const excluded = inPlan.filter((it) => it.state === 'CLOSED' && EXCLUDED_REASONS.indexOf(it.stateReason) >= 0);
  const kept = inPlan.filter((it) => excluded.indexOf(it) < 0).sort((a, b) => a.number - b.number);
  const keptNo = new Set(kept.map((it) => it.number));
  const excludedNo = new Set(excluded.map((it) => it.number));

  const members = [], memberIds = new Set();
  const tasks = [], links = [];
  const noEstimate = [], unestimated = [], inferred = [], manyOwners = [];

  for (const it of kept) {
    const kinds = it.labels.map(splitLabel).filter((p) => p && p[0] === '種類').map((p) => p[1]);
    const known = kinds.filter((k) => KIND_LABELS[k]);
    kinds.filter((k) => !KIND_LABELS[k]).forEach((k) => warn('warn', ref(it.number) + ' の「種類:' + k + '」は読めません（ゴール・マイルストーン・作業のどれか）。作業として扱いました。', [it.number]));
    if (known.length > 1) warn('warn', ref(it.number) + ' に種類のラベルが 2 つ以上あります。「' + known[0] + '」として扱いました。', [it.number]);
    const kind = known.length ? KIND_LABELS[known[0]] : 'task';
    const point = kind !== 'task';

    const block = parseBlock(it.body);
    block.problems.forEach((p) => warn('warn', ref(it.number) + ' の本文のブロック: ' + p, [it.number]));

    let status = 'todo';
    if (it.state === 'CLOSED') status = 'done';
    else if (!point && (it.subIssuesCompleted > 0 || it.linkedBranches > 0 || it.linkedPullRequests > 0)) {
      status = 'doing';
      inferred.push(it.number);
    }

    const task = {
      id: idOf(it.number), no: it.number, title: it.title, kind,
      duration: 0, ownerId: null, status, remaining: null, actual: null,
      startedOn: null, finishedOn: status === 'done' ? jstDate(it.closedAt) : null, note: ''
    };
    if (point) {
      Object.assign(task, { objective: block.objective, deliverables: block.deliverables, successCriteria: block.successCriteria });
    } else {
      if (block.numbers.duration !== undefined) task.duration = block.numbers.duration;
      else {
        task.duration = 1;
        unestimated.push(it.number); // 見るだけのページで、本物の見積に見えないよう出し分ける
        // 作業中で残りを書いていれば、予想は残りで計算するので欠けにならない（見積を入れず、着手したら残りを書く進め方）
        if (status === 'todo' || status === 'doing' && block.numbers.remaining === undefined) noEstimate.push(it.number);
      }
      if (status === 'doing' && block.numbers.remaining !== undefined) task.remaining = block.numbers.remaining;
      const owners = it.assignees || [];
      if (owners.length) {
        if (!memberIds.has(owners[0])) { memberIds.add(owners[0]); members.push({ id: owners[0], name: owners[0] }); }
        task.ownerId = owners[0];
        if (owners.length > 1) manyOwners.push(it.number);
      }
    }
    tasks.push(task);

    for (const b of it.blockedBy || []) {
      if (b.repo && b.repo !== plan.repo) {
        warn('warn', ref(it.number) + ' はほかのリポジトリのイシュー（' + b.repo + '#' + b.number + '）を待っています。計画は 1 つのリポジトリに限るので、つながりに入れていません。', [it.number]);
      } else if (excludedNo.has(b.number)) {
        warn('info', ref(it.number) + ' が待っていた ' + ref(b.number) + ' は計画から外れた（not planned などで閉じた）ので、つながりから外しました。', [it.number, b.number]);
      } else if (!keptNo.has(b.number)) {
        warn('warn', ref(it.number) + ' は、計画に入っていない ' + ref(b.number) + ' を待っています（「' + planLabel(plan.name) + '」のラベルがない）。つながりに入れていません。', [it.number, b.number]);
      } else {
        links.push({ from: idOf(b.number), to: idOf(it.number) });
      }
    }
  }

  if (noEstimate.length) warn('warn', '見積のない作業が ' + noEstimate.length + ' 件あります。1 日として計算しています。', noEstimate);
  if (manyOwners.length) warn('warn', '担当が 2 人以上の作業が ' + manyOwners.length + ' 件あります。1 人めを担当にしています。', manyOwners);
  if (inferred.length) warn('info', '状態を推し量った作業が ' + inferred.length + ' 件あります（サブイシューが閉じ始めた、ブランチや PR がつながった）。作業中としています。', inferred);

  let startDate = dates.isValid(plan.startDate) ? plan.startDate : null;
  if (!startDate && kept.length) {
    startDate = kept.map((it) => jstDate(it.createdAt)).filter(Boolean).sort()[0] || null;
    if (startDate) warn('info', '設定に開始日がないので、いちばん古いイシューを作った日（' + startDate + '）を開始日にしています。');
  }

  const raw = {
    schema: project.SCHEMA,
    project: {
      name: plan.title || plan.name,
      bufferRatio: plan.bufferRatio === undefined ? 0.5 : plan.bufferRatio,
      startDate, leveling: true, nonWorking: plan.nonWorking,
      baseline: null, baselineHistory: [],
      lastNo: kept.reduce((m, it) => Math.max(m, it.number), 0),
      revision: 0, updatedAt: opts.builtAt || null
    },
    members, tasks, links
  };
  const fixes = [];
  const doc = project.normalize(raw, fixes);
  fixes.forEach((f) => warn('warn', f.text));

  // 画面と同じ計算の警告（循環・ゴールにつながっていない・担当なしなど）
  const noOf = {};
  doc.tasks.forEach((t) => { noOf[t.id] = t.no; });
  const an = schedule.analyze(doc, { today: opts.today });
  an.warnings.filter((w) => w.level !== 'info').forEach((w) => warn(w.level, w.text, (w.ids || []).map((id) => noOf[id])));
  // 遠回りでも届くので要らないつながり。組み立てはイシューを書き換えないので、外し方を添える（外すのは人かエージェント）
  network.redundantLinks(doc).forEach((r) => {
    const from = noOf[r.from], to = noOf[r.to];
    warn('warn', ref(from) + ' → ' + ref(to) + ' は ' + r.via.map((id) => ref(noOf[id])).join(' → ') + ' を通っても届くので、なくても同じです。' +
      ref(to) + ' の blocked by から ' + ref(from) + ' を外してください。', [to, from]);
  });
  return { doc, warnings, inferred, unestimated };
}

module.exports = { parseBlock, assemble, plansOf, splitLabel, planLabel, jstDate };
