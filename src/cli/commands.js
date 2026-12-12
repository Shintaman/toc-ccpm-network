/*
 * コマンドで JSON を読み書きする（node scripts/toc.js）。画面と同じアプリケーション層を呼ぶだけにして、
 * 番号・ID・循環の拒否・削除のつなぎ直しなどの規則を画面とそろえる（計算結果もブラウザと同じになる）。
 *
 * run(raw, args, opts) は文書とコマンドを受け取り、ファイルの読み書きはしない（scripts/toc.js が行う）。
 *   raw:  読んだ JSON（オブジェクト）
 *   args: コマンドと引数（['add', '要件を固める', '--before', '#5']）
 *   opts: { today: 'YYYY-MM-DD', roster, dryRun }   dryRun: 書き込まない（結果の文を「〜します」にするため。書かないのは scripts/toc.js）
 *         roster: 計画と同じフォルダの名簿の見つかり方（src/domain/roster-import.js の source。scripts/toc.js が探して渡す）。
 *         渡さなければ名簿を探していないとみなし、check・summary は名簿のことを出さず、roster import は断る
 * 返す値: { code, lines, data, doc }
 *   code  0 成功 / 1 拒否（見つからない・循環など）/ 2 check で問題があった
 *   lines 人が読む出力（1 行 1 件）、data `--json` で返す内容
 *   doc   書き込む文書（読むだけのコマンドと、変わらなかったときは null）
 */
'use strict';
const project = require('../domain/project');
const network = require('../domain/network');
const odsc = require('../domain/odsc');
const members = require('../domain/members');
const roster = require('../domain/roster');
const rosterImport = require('../domain/roster-import');
const schedule = require('../domain/schedule');
const dates = require('../domain/dates');
const { createProjectService } = require('../application/project-service');

const STATUS = { todo: '未着手', doing: '作業中', done: '完了' };
const ZONE = { green: '順調', yellow: '注意', red: '要対策' };

const HELP = [
  '使い方: toc-ccpm-network <コマンド> [引数]   （ツールのリポジトリでは node scripts/toc.js でも同じ）',
  '読み書きする計画: --plan <計画名>（計画を集めるフォルダの <計画名>.json）。',
  '  --plan がなければ、今いるフォルダから親へ向かって探した目印（.toc-ccpm-network）に書かれた計画。',
  '  計画を集めるフォルダは setup で足す（いくつでも。計画名はフォルダを通して重ならないこと。環境変数 TOC_PLANS で上書き）。',
  '  --file / --server（TOC_FILE / TOC_SERVER）で直接指すこともできる',
  '',
  'はじめに:',
  '  setup <フォルダ>                計画を集めるフォルダを足す（自分だけ・チームの共有フォルダなど、見せる範囲ごとに）',
  '  folders                         計画を集めるフォルダの一覧。folders remove <フォルダ> で外す（中の計画は消さない）',
  '  guide                           進め方の案内（エージェントはまずこれを読む）',
  '  init <計画名> [プロジェクト名] [--start YYYY-MM-DD] [--in <フォルダ>] [--mark]',
  '                                  計画を集めるフォルダに計画を作る（フォルダが 2 つ以上なら --in で作る先を指定）。',
  '                                  --mark で今いるフォルダに目印も置く（計画があれば目印だけ）',
  '  plans                           計画を集めるフォルダにある計画の一覧（フォルダごと）',
  '  serve [--port N]                計画を同じ LAN で共有するサーバーを起動する（server.js --data と同じ）',
  '',
  '読む:',
  '  summary                         プロジェクトの要約（完了予定・バッファ・件数）',
  '  list [--status todo|doing|done] [--owner 名前] [--kind task|milestone|goal]',
  '  ready                           着手可能な作業（カンバンの「着手可能」と同じ順）',
  '  doing                           作業中の作業',
  '  chain                           クリティカルチェーンとバッファ',
  '  task <タスク>                   1 件の詳細と前工程・後工程',
  '  check                           データの検証（問題があれば終了コード 2）',
  '',
  '書く:',
  '  add <タイトル> [--before <タスク>]... [--after <タスク>]... [--days N] [--owner 名前] [--new-owner 名前] [--milestone] [--note 文] [ODSC] [--fixed YYYY-MM-DD]',
  '                                  --before の前工程として足す。--after の後工程として足す',
  '                                  両方付けると間につなぐ。--after と --before の間に線があれば、その間に挟む',
  '  link <前工程> <後工程>          つなぐ（循環は拒否）',
  '  unlink <前工程> <後工程>        つながりを外す',
  '  set <タスク> [--title 文] [--days N] [--owner 名前|--new-owner 名前|--no-owner] [--note 文] [--kind task|milestone|goal] [--status todo|doing|done] [ODSC] [--fixed YYYY-MM-DD|--no-fixed]',
  '                                  ODSC はゴールとマイルストーンだけ: --objective 目的 / --deliverable 成果物（繰り返す） / --criterion 成功の基準（繰り返す）',
  '                                  --deliverable・--criterion は付けた分で一覧を置き換える（空の文 \'\' で空にする。同じ文の基準は満たした印を残す）',
  '                                  --met N / --unmet N で N 番目の成功の基準を満たした・まだにする（繰り返せる。番号は task で見る）',
  '                                  --fixed はゴールとマイルストーンの固定日（この日までに到達すると決めた日）。--no-fixed で外す。',
  '                                  マイルストーンは固定日の手前にマイルストーンバッファを持つ。見込みがはみ出すと check・summary・task が知らせる',
  '  start <タスク> [--remaining N]  作業中にする（着手日は今日）',
  '  done <タスク> [--actual N]      完了にする（完了日は今日）',
  '  remaining <タスク> <N>          作業中の残り日数',
  '  remove <タスク> [--no-bridge]   消す（前工程と後工程はつなぎ直す）',
  '  merge <残すタスク> <まとめるタスク>',
  '                                  2 つを 1 つにまとめる（見積は足し合わせ、前工程と後工程は両方を引き継ぐ）',
  '  split <タスク> [タイトル]... [--count N] [--parallel] [--days N,N,...]',
  '                                  分ける。既定は直列（前工程 → 1 → 2 → 後工程）、--parallel で並列（どれも同じ前工程と後工程）',
  '                                  タイトルを並べるとその数に分ける（1 つめは元の作業のタイトルになる）。なければ --count 個（既定 2）',
  '                                  見積は --days で 1 つずつ指す。なければ元の見積を等分する',
  '  tidy                            遠回りでも届く、不要なつながりをまとめて外す',
  '  member [list]                   担当者の一覧と担当件数',
  '  member add <名前> / member rename <今の名前> <新しい名前> / member remove <名前>（担当していた作業は未定に戻す）',
  '  roster import [--add 名前]... [--all] [--link 名前]...',
  '                                  計画と同じフォルダの名簿（' + roster.DIR + '/' + roster.FILE + '）を取り込む',
  '                                  写した人の名前を名簿に合わせる（退いた人の写しは残す）。名簿の人を足すのは --add で指した人だけ',
  '                                  （繰り返せる。--all で退いていない人をみな足す）',
  '                                  名簿と同じ名前の、この計画だけの担当者がいれば止める。同じ人なら --link 名前 でつなぐ',
  '',
  '<タスク> は #3（番号）、ID、タイトルの一部（1 件に絞れるとき）で指す。',
  '共通: --json 機械向けの出力 / --dry-run 書き込まずに結果だけ見る / --today YYYY-MM-DD 今日の日付',
  '共有サーバー（node server.js）のデータを操作するときは、--file の代わりに --server http://<IP>:8080（または環境変数 TOC_SERVER）'
];

/** 引数を位置引数とオプションに分ける。繰り返せるオプション（--before / --after / --deliverable / --criterion / --met / --unmet / --link / --add）は配列にする */
const FLAGS = new Set(['milestone', 'no-owner', 'no-fixed', 'no-bridge', 'parallel', 'json', 'dry-run', 'help', 'all']);
const MULTI = new Set(['before', 'after', 'deliverable', 'criterion', 'met', 'unmet', 'link', 'add']);
function parse(args) {
  const pos = [], o = { before: [], after: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (FLAGS.has(k)) { o[k] = true; continue; }
    const v = eq > 0 ? a.slice(eq + 1) : args[++i];
    if (v === undefined) throw fail('--' + k + ' の値がありません。');
    if (MULTI.has(k)) (o[k] = o[k] || []).push(v); else o[k] = v;
  }
  return { pos, o };
}

function fail(reason) { const e = new Error(reason); e.refused = true; return e; }
function check(r) { if (r && r.ok === false) throw fail(r.reason); return r; }

function number(v, name) {
  const n = Number(v);
  if (v === undefined || v === '' || !Number.isFinite(n) || n < 0) throw fail(name + ' には 0 以上の数を入れてください。');
  return n;
}

function run(raw, args, opts) {
  opts = opts || {};
  const today = opts.today || dates.today();
  const cmd = args[0];
  let parsed;
  try { parsed = parse(args.slice(1)); } catch (e) { return refused(e); }
  if (!cmd || cmd === 'help' || parsed.o.help) return { code: 0, lines: HELP, data: { help: HELP.join('\n') }, doc: null };

  const fixes = [];
  let doc;
  try { doc = project.normalize(raw, fixes); } catch (e) { e.refused = true; return refused(e); }
  const service = createProjectService({ doc, today: () => today });
  const before = JSON.stringify(service.current());
  const c = ctx(service, fixes, opts.roster, !!opts.dryRun);

  const fn = COMMANDS[cmd];
  if (!fn) return refused(fail('「' + cmd + '」というコマンドはありません。help で一覧を出せます。'));
  let out;
  try { out = fn(c, parsed.pos, parsed.o); } catch (e) { return refused(e); }
  const changed = JSON.stringify(service.current()) !== before;
  const lines = out.lines.slice();
  if (changed && fixes.length) lines.push('（読み込むときに壊れていたところを ' + fixes.length + ' 件直したので、その内容も保存します。check で確かめられます）');
  return { code: out.code || 0, lines, data: Object.assign({ ok: true }, out.data), doc: changed ? service.snapshot() : null };
}

function refused(e) {
  if (!e.refused && !e.newer) throw e; // 思わぬ失敗は隠さない
  return { code: 1, lines: [e.message], data: Object.assign({ ok: false, reason: e.message, newer: !!e.newer }, e.extra), doc: null };
}

/** コマンドから使う道具。文書は service.current() を毎回読む（操作のたびに新しくなるため） */
function ctx(service, fixes, source, dryRun) {
  const doc = () => service.current();
  const an = () => service.analysis();
  const byNo = (id) => { const t = project.findTask(doc(), id); return t ? '#' + t.no : id; };

  /** #3・ID・タイトルの一部からタスクを 1 件に決める */
  function find(ref) {
    if (ref === undefined || ref === '') throw fail('タスクを指定してください（#3、ID、タイトルの一部）。');
    const d = doc(), s = String(ref);
    const no = project.parseNo(s);
    if (no !== null) {
      const t = project.findByNo(d, no);
      if (t) return t;
    }
    const exact = project.findTask(d, s);
    if (exact) return exact;
    const q = s.toLowerCase();
    const hits = d.tasks.filter((t) => (t.title || '').toLowerCase().includes(q));
    if (hits.length === 1) return hits[0];
    if (!hits.length) throw fail('「' + s + '」に当たるタスクが見つかりません。');
    throw fail('「' + s + '」に当たるタスクが ' + hits.length + ' 件あります: ' + hits.slice(0, 8).map(project.taskRef).join('、') + '。番号で指してください。');
  }

  function owner(name) {
    const m = members.findByName(doc(), name);
    if (!m) throw fail('担当者「' + name + '」がいません。いる人: ' + (doc().members.map((x) => x.name).join('、') || 'なし') + '。新しく登録するなら --new-owner を使ってください。');
    return m;
  }

  /** 1 件を機械向けに */
  function info(t) {
    const d = doc(), r = an().tasks[t.id] || {};
    return {
      id: t.id, no: t.no, title: t.title, kind: t.kind, status: t.status,
      days: project.isPoint(t) ? 0 : t.duration, remaining: t.status === 'doing' ? project.remainingOf(t) : null,
      owner: t.ownerId ? members.nameOf(d, t.ownerId) : null,
      predecessors: network.predecessors(d, t.id).map(byNo), successors: network.successors(d, t.id).map(byNo),
      critical: !!r.critical, start: r.startDate || null, finish: r.finishDate || null, note: t.note || '',
      ...(project.isPoint(t) ? { objective: t.objective, deliverables: t.deliverables, successCriteria: t.successCriteria, fixedOn: t.fixedOn, deadline: deadlineInfo(t.id) } : {}),
      ...(t.kind === 'milestone' ? { fever: feverInfo(t.id), noBuffer: noBufferInfo(t.id), msChain: msChainInfo(t.id) } : {}),
      ...(r.overflow ? { overflows: r.overflow.map(byNo) } : {})
    };
  }

  /**
   * マイルストーンまでのチェーン（画面でマイルストーンを選んだときに赤く描く流れ。機械向け）。そこまでの最も長い流れで、
   * 同じ長さの流れはすべて含む。tasks はマイルストーン自身を除き前から順。流れが 0 日・マイルストーンでなければ null
   */
  function msChainInfo(id) {
    const a = an(), c = a.tasks[id] && a.tasks[id].msChain;
    if (a.cycle || !c) return null;
    return { length: c.length, tasks: c.ids.filter((x) => x !== id).map(byNo), links: c.links.map((l) => ({ from: byNo(l.from), to: byNo(l.to), resource: l.resource })) };
  }

  /** 到達点の固定日と見込みの比べ（機械向け）。固定日がない・開始日がなければ null */
  function deadlineInfo(id) {
    const d = (an().deadlines || []).find((x) => x.id === id);
    return d ? { fixedOn: d.fixedOn, state: d.state, reach: d.reachDate, over: d.over, bufferOver: d.bufferOver, bufferKind: d.bufferKind, milestoneBuffer: d.milestoneBuffer, bufferUsed: d.bufferUsed, overflow: d.overflow.map(byNo) } : null;
  }

  /**
   * マイルストーンのバッファの減り方（画面のバッファ傾向グラフと同じ。機械向け）。ゴールと同じく実行中だけ
   * （確定前に終わった作業の振り返り retro は記録なので、計画中も出す）。
   * 出さないとき（計画中・バッファがない・マイルストーンでない）は null
   */
  function feverInfo(id) {
    const a = an(), r = a.tasks[id], f = r && r.fever;
    if (a.cycle || !f || (!a.baseline && !f.retro)) return null;
    return { reached: !!r.reached, retro: !!f.retro, buffer: f.buffer, bufferUsed: f.bufferUsed, bufferRate: f.bufferRate, zone: f.zone, progress: f.chainDone };
  }

  /**
   * マイルストーンのバッファが 0 日で出せない理由（機械向け）。reason は schedule の noBuffer（'ratio' / 'done' / 'small' / 'none'）、
   * missingDates は振り返りに要る日付のない作業。バッファがある・マイルストーンでなければ null
   */
  function noBufferInfo(id) {
    const a = an(), r = a.tasks[id];
    if (a.cycle || !r || !r.noBuffer || r.fever) return null;
    // reopened: 確定した時点で終わっていた前提が、今は終わっていない（schedule が付ける。確定し直すと追える）
    return { reason: r.noBuffer, reached: !!r.reached, reopened: !!r.reopened, missingDates: (r.retroMissing || []).map(byNo) };
  }

  /** バッファが出せない理由を 1 行に。出せるとき・マイルストーンでなければ null */
  function noBufferLine(id) {
    const x = noBufferInfo(id);
    if (!x) return null;
    const why = { ratio: 'バッファ率が 0%', small: 'そこまでの流れが短く 0.1 日に満たない', none: '前工程に日数のある作業がない',
      done: an().baseline ? '前工程の作業は確定した時点で終わっていた' : '前工程の作業はもう終わっている' }[x.reason];
    return 'バッファ なし（' + why + '）' + (x.reached ? '・到達済み' : '') +
      (x.missingDates.length ? '。着手日・完了日のない作業 ' + x.missingDates.join('、') + ' があるので、見積に対する振り返りも出せません' : '') +
      (x.reopened ? '。前工程に今は終わっていない作業があります。確定し直すと、その作業も追えます' : '');
  }

  /** マイルストーンのバッファの減り方を 1 行に。出さないときは null */
  function feverLine(id) {
    const f = feverInfo(id);
    if (!f) return null;
    if (f.retro) return 'バッファ 到達済み（確定前に終わった作業の振り返り: 見積に対して ' + (f.bufferUsed < 0 ? -f.bufferUsed + ' 日早い' : '消費 ' + Math.round(f.bufferRate * 100) + '%（' + ZONE[f.zone] + '・' + f.bufferUsed + ' / ' + f.buffer + ' 日）') + '）';
    return 'バッファ ' + (f.reached ? '到達済み' : '消費 ' + Math.round(f.bufferRate * 100) + '%（' + ZONE[f.zone] + '・' + f.bufferUsed + ' / ' + f.buffer + ' 日）、進捗 ' + Math.round(f.progress * 100) + '%');
  }

  /** 固定日の比べを 1 行に: 固定日 2026-12-01（見込み 2026-12-03・2 日はみ出す。はみ出す作業: #4、#5） */
  function deadlineLine(t) {
    if (!t.fixedOn) return null;
    const d = deadlineInfo(t.id);
    if (!d) return '固定日 ' + t.fixedOn + '（開始日がないので見込みと比べられません）';
    const mb = d.bufferKind === 'milestone' ? 'マイルストーンバッファ ' + d.milestoneBuffer + ' 日' : '';
    const why = { reached: '到達済み', ok: '見込み ' + d.reach + '・間に合う' + (mb ? '・' + mb : ''),
      buffer: mb ? '見込み ' + d.reach + '・' + mb + 'のうち ' + d.bufferUsed + ' 日に食い込む' : '見込み ' + d.reach + '・間に合うが、プロジェクトバッファが ' + d.bufferOver + ' 日はみ出す',
      late: '見込み ' + d.reach + '・' + d.over + ' 日はみ出す' + (d.overflow.length ? '。はみ出す作業: ' + d.overflow.join('、') : '') }[d.state];
    return '固定日 ' + t.fixedOn + '（' + why + '）';
  }

  /** 1 件を 1 行に: #3 [作業中] 要件を固める 3日（残り 2） 担当:佐藤 前工程:#1,#2 後工程:#5 */
  function line(t) {
    const x = info(t);
    const kind = t.kind === 'task' ? '[' + STATUS[t.status] + ']' : '[' + network.KIND_NAMES[t.kind] + ']';
    const parts = ['#' + t.no, kind, project.taskLabel(t)];
    if (t.kind === 'task') {
      parts.push(x.days + '日' + (x.remaining !== null ? '（残り ' + x.remaining + '）' : ''));
      parts.push('担当:' + (x.owner || '未定'));
    }
    if (x.critical) parts.push('★チェーン');
    if (t.fixedOn) parts.push('固定:' + t.fixedOn + (x.deadline && x.deadline.state === 'late' ? '（' + x.deadline.over + '日はみ出し）' : ''));
    if (x.overflows) parts.push('⚠固定日をはみ出す:' + x.overflows.join(','));
    if (x.predecessors.length) parts.push('前工程:' + x.predecessors.join(','));
    if (x.successors.length) parts.push('後工程:' + x.successors.join(','));
    return parts.join(' ');
  }

  function linkText(l) { return byNo(l.from) + ' → ' + byNo(l.to); }
  function redundantText(r) {
    return (r || []).map((l) => 'つながり ' + linkText(l) + ' は ' + l.via.slice(1, -1).map(byNo).join(' → ') + ' を通っても届くので、なくても同じです（unlink で外せます）。');
  }

  /** 名簿と比べた結果（名簿を探していなければ空） */
  const rosterReview = () => {
    const rv = rosterImport.review(doc(), source);
    // コマンドでの直し方（hint）は文に続けて出す（画面は画面の操作を出すので、ドメインは分けて返す）
    return Object.assign({}, rv, { items: rv.items.map((x) => (x.hint ? Object.assign({}, x, { text: x.text.replace(/。$/, '') + '（' + x.hint.replace(/。$/, '') + '）。' }) : x)) });
  };

  return { service, doc, an, find, owner, info, line, deadlineLine, feverInfo, feverLine, noBufferLine, linkText, redundantText, fixes, byNo, source, rosterReview, dryRun };
}

function listOf(c, tasks, empty) {
  return { lines: tasks.length ? tasks.map(c.line) : [empty], data: { tasks: tasks.map(c.info) } };
}

/** 外したあと、ゴールに届かなくなった作業（画面の警告と同じ規則: 後続のない作業） */
function stranded(c, ids) {
  return ids.map((id) => project.findTask(c.doc(), id))
    .filter((t) => t && t.kind !== 'goal' && !network.successors(c.doc(), t.id).length);
}

function taskPatch(c, o) {
  const patch = {};
  if (o.title !== undefined) patch.title = o.title;
  if (o.days !== undefined) patch.duration = number(o.days, '--days');
  if (o.note !== undefined) patch.note = o.note;
  if (o['no-owner']) patch.ownerId = null;
  else if (o.owner !== undefined) patch.ownerId = c.owner(o.owner).id;
  if (o.status !== undefined) {
    if (!STATUS[o.status]) throw fail('--status は todo / doing / done のどれかです。');
    patch.status = o.status;
  }
  if (o['no-fixed']) patch.fixedOn = null;
  else if (o.fixed !== undefined) {
    if (!dates.isValid(o.fixed)) throw fail('--fixed には日付（YYYY-MM-DD）を入れてください。');
    patch.fixedOn = o.fixed;
  }
  return patch;
}

const ODSC_OPTIONS = ['objective', 'deliverable', 'criterion', 'met', 'unmet'];

/** ODSC・固定日のオプションを付けたのに、書く先が作業になるなら断る（kind は書いたあとの種類） */
function refuseOdsc(o, kind, why) {
  if (kind === 'task' && ODSC_OPTIONS.some((k) => o[k] !== undefined)) {
    throw fail('ODSC（--objective / --deliverable / --criterion / --met / --unmet）はゴールとマイルストーンにだけ書けます。' + why);
  }
  if (kind === 'task' && (o.fixed !== undefined || o['no-fixed'])) {
    throw fail('固定日（--fixed / --no-fixed）はゴールとマイルストーンにだけ付けられます。' + why);
  }
}

/**
 * ODSC のオプションを書く。--deliverable・--criterion は付けた分で一覧を置き換える（同じ文の基準は印を残す）。
 * --met / --unmet は置き換えたあとの番号（1 から）で指す。規則はドメイン（odsc.editList）とサービスに任せる
 */
function applyOdsc(c, id, o) {
  const s = c.service;
  const nums = (ns) => (ns || []).map(Number);
  const both = nums(o.met).filter((n) => nums(o.unmet).includes(n));
  if (both.length) throw fail('--met と --unmet に同じ番号（' + both.join('、') + '）があります。どちらかにしてください。');
  if (o.objective !== undefined) check(s.updateTask(id, { objective: o.objective }));
  if (o.deliverable) check(s.editOdsc(id, 'deliverables', { type: 'replace', texts: o.deliverable }));
  if (o.criterion) check(s.editOdsc(id, 'successCriteria', { type: 'replace', texts: o.criterion }));
  const mark = (ns, met) => (ns || []).forEach((n) => {
    const i = Number(n), count = project.findTask(c.doc(), id).successCriteria.length;
    if (!Number.isInteger(i) || i < 1 || i > count) throw fail('成功の基準の番号 ' + n + ' がありません（' + (count ? '1〜' + count : '基準がまだありません') + '。task で番号を見られます）。');
    check(s.editOdsc(id, 'successCriteria', { type: 'met', i: i - 1, met }));
  });
  mark(o.met, true);
  mark(o.unmet, false);
}

/** ODSC を人が読む行に。何も書いていなければ書き方を添える */
function odscLines(t) {
  if (!odsc.has(t)) return ['ODSC: まだ決めていません（set で --objective / --deliverable / --criterion を書けます）'];
  const lines = [];
  if (t.objective.trim()) lines.push('目的: ' + t.objective.trim());
  lines.push('成果物:' + (t.deliverables.length ? '' : ' （なし）'));
  t.deliverables.forEach((x) => lines.push('  - ' + x));
  const met = t.successCriteria.filter((c) => c.met).length;
  lines.push('成功の基準:' + (t.successCriteria.length ? '（' + met + '/' + t.successCriteria.length + ' 満たした）' : ' （なし）'));
  t.successCriteria.forEach((c, i) => lines.push('  ' + (i + 1) + '. [' + (c.met ? 'x' : ' ') + '] ' + c.text));
  return lines;
}

/** 新しい担当者を登録して割り当てる（すでにいればその人） */
function assignNew(c, t, name) {
  check(c.service.assignNewMember(t.id, name));
}

const COMMANDS = {
  summary(c) {
    const d = c.doc(), an = c.an(), p = an.progress, n = project.statusCounts(d.tasks, d.project.startDate);
    const rv = c.rosterReview(), rc = rv.counts;
    const issues = an.warnings.filter((w) => w.level !== 'info').length + c.fixes.length + rv.items.filter((x) => x.level !== 'info').length;
    const bl = an.baseline, e = schedule.ends(an), start = '開始日 ' + (d.project.startDate || '未定') + ' / ';
    const planEnd = e.plan.end || e.plan.span + ' 日後';
    const parts = (x) => '（クリティカルチェーン ' + x.chainLength + ' 日 + プロジェクトバッファ ' + x.projectBuffer + ' 日）';
    const lines = ['「' + d.project.name + '」' + (bl ? '実行中（' + bl.committedOn + ' に確定）' : '計画中')];
    if (an.cycle) lines.push('依存関係が循環しています。check で確かめてください。');
    else if (!e.promise) lines.push(start + '完了予定 ' + planEnd + parts(e.plan));
    else if (!e.promise.end) {
      // 開始日がないまま確定したので、約束を日付で持っていない。今の計画だけを出す
      lines.push(start + '約束の完了日 —（開始日がないまま確定した）');
      lines.push('計画の完了予定 ' + planEnd + parts(e.plan));
    } else {
      lines.push(start + '約束の完了日 ' + e.promise.end + parts(e.promise));
      if (e.moved) {
        lines.push('計画の完了予定 ' + planEnd + parts(e.plan) +
          ': 確定後の変更で約束から動いています。今の内容で約束し直すなら、画面で確定し直してください。');
      }
    }
    if (!an.cycle && p && p.projectedEnd) lines.push('今の見込み ' + p.projectedEnd + (bl ? ' / バッファ消費 ' + Math.round(p.bufferRate * 100) + '%（' + ZONE[p.zone] + '）、チェーン進捗 ' + Math.round(p.chainDone * 100) + '%' : ''));
    const fixedPoints = d.tasks.filter((t) => project.isPoint(t) && t.fixedOn).sort((a, b) => (a.fixedOn < b.fixedOn ? -1 : a.fixedOn > b.fixedOn ? 1 : a.no - b.no));
    if (!an.cycle) fixedPoints.forEach((t) => lines.push(project.taskRef(t) + ': ' + c.deadlineLine(t)));
    d.tasks.filter((t) => c.feverLine(t.id)).sort((a, b) => a.no - b.no).forEach((t) => lines.push(project.taskRef(t) + ': ' + c.feverLine(t.id)));
    lines.push('作業 ' + n.total + ' 件: 未着手 ' + n.todo + '・作業中 ' + n.doing + '・完了 ' + n.done +
      (n.preStart ? '（使い始める前に終わっていた ' + n.preStart + ' 件は除く）' : '') + ' / 着手可能 ' + schedule.readyOrder(d, an).length + ' 件');
    if (rc.renamed || rc.retired) {
      lines.push('名簿との違い: 名前が違う ' + rc.renamed + ' 人・退いた ' + rc.retired + ' 人（check で詳しく）');
    }
    if (issues) lines.push('確かめたいところが ' + issues + ' 件あります（check）。');
    return {
      lines,
      data: {
        name: d.project.name, mode: an.mode, startDate: d.project.startDate, cycle: !!an.cycle,
        end: an.dates ? an.dates.end : null, chainLength: an.chainLength, projectBuffer: an.projectBuffer,
        promisedEnd: e.promise ? e.promise.end : null, endMoved: e.moved,
        projectedEnd: p && p.projectedEnd || null, bufferRate: bl && p ? p.bufferRate : null, zone: bl && p ? p.zone : null,
        counts: { todo: n.todo, doing: n.doing, done: n.done, preStart: n.preStart, ready: schedule.readyOrder(d, an).length }, issues,
        deadlines: (an.deadlines || []).map((x) => ({ task: c.byNo(x.id), fixedOn: x.fixedOn, state: x.state, reach: x.reachDate, over: x.over, bufferOver: x.bufferOver, milestoneBuffer: x.milestoneBuffer, bufferUsed: x.bufferUsed, overflow: x.overflow.map(c.byNo) })),
        milestones: d.tasks.filter((t) => c.feverInfo(t.id)).sort((a, b) => a.no - b.no).map((t) => ({ task: c.byNo(t.id), ...c.feverInfo(t.id) })),
        roster: rc
      }
    };
  },

  list(c, pos, o) {
    let tasks = c.doc().tasks.slice();
    if (o.status) tasks = tasks.filter((t) => t.kind === 'task' && t.status === o.status);
    if (o.kind) tasks = tasks.filter((t) => t.kind === o.kind);
    if (o.owner) { const m = c.owner(o.owner); tasks = tasks.filter((t) => t.ownerId === m.id); }
    tasks.sort((a, b) => a.no - b.no);
    return listOf(c, tasks, '当てはまるタスクはありません。');
  },

  ready(c) {
    return listOf(c, schedule.readyOrder(c.doc(), c.an()).map((id) => project.findTask(c.doc(), id)), '着手可能な作業はありません。');
  },

  doing(c) {
    const tasks = c.doc().tasks.filter((t) => t.kind === 'task' && t.status === 'doing');
    const out = listOf(c, tasks, '作業中の作業はありません。');
    out.lines = tasks.length ? tasks.map((t) => c.line(t) + (t.startedOn ? ' 着手 ' + t.startedOn : '')) : out.lines;
    return out;
  },

  chain(c) {
    const d = c.doc(), an = c.an();
    if (an.cycle) throw fail('依存関係が循環しているので、クリティカルチェーンを出せません。check で確かめてください。');
    const chain = d.tasks.filter((t) => an.tasks[t.id].critical).sort((a, b) => an.tasks[a.id].start - an.tasks[b.id].start);
    const feeding = an.feeding.map((f) => ({ from: c.byNo(f.from), to: c.byNo(f.to), length: f.length, buffer: f.buffer }));
    const when = (t) => { const r = an.tasks[t.id]; return !r.startDate ? '' : ' ' + (project.isPoint(t) ? r.finishDate : r.startDate + '〜' + r.finishDate); };
    const lines = chain.map((t) => c.line(t) + when(t));
    lines.push('プロジェクトバッファ ' + an.projectBuffer + ' 日（チェーン ' + an.chainLength + ' 日）');
    feeding.forEach((f) => lines.push('合流バッファ ' + f.buffer + ' 日: ' + f.from + ' から ' + f.to + ' への合流（長さ ' + f.length + ' 日）'));
    return { lines, data: { chain: chain.map(c.info), chainLength: an.chainLength, projectBuffer: an.projectBuffer, feeding } };
  },

  task(c, pos) {
    const t = c.find(pos[0]), x = c.info(t), d = c.doc(), r = c.an().tasks[t.id] || {};
    const name = (id) => project.taskRef(project.findTask(d, id));
    const lines = [c.line(t)];
    if (x.start) lines.push('予定 ' + (project.isPoint(t) ? x.finish : x.start + '〜' + x.finish));
    if (t.startedOn) lines.push('着手 ' + t.startedOn + (t.finishedOn ? ' / 完了 ' + t.finishedOn : ''));
    if (r.waitingOn && r.waitingOn.length && t.status === 'todo') lines.push('待っている前工程: ' + r.waitingOn.map(name).join('、'));
    network.predecessors(d, t.id).forEach((id) => lines.push('  前工程 ' + name(id)));
    network.successors(d, t.id).forEach((id) => lines.push('  後工程 ' + name(id)));
    if (project.isPoint(t) && t.fixedOn) lines.push(c.deadlineLine(t));
    if (x.msChain) lines.push('マイルストーンまでのチェーン ' + x.msChain.length + ' 日: ' + x.msChain.tasks.join('、'));
    if (c.feverLine(t.id)) lines.push(c.feverLine(t.id));
    if (c.noBufferLine(t.id)) lines.push(c.noBufferLine(t.id));
    (r.overflow || []).forEach((p) => lines.push('注意: ' + name(p) + ' の固定日 ' + project.findTask(d, p).fixedOn + ' を、見込みの完了 ' + r.fFinishDate + ' がはみ出しています'));
    if (project.isPoint(t)) lines.push(...odscLines(t));
    if (t.note) lines.push('メモ: ' + t.note);
    return { lines, data: { task: x } };
  },

  check(c) {
    const an = c.an();
    const warnings = an.warnings.filter((w) => w.level !== 'info');
    const redundant = an.cycle ? [] : network.redundantLinks(c.doc());
    // 名簿との違い。知らせ（古い共有サーバーなど）は出すが、終了コードには数えない（名簿にいて計画にいない人は違いにしない）
    const rv = c.rosterReview().items;
    const rosterIssues = rv.filter((x) => x.level !== 'info');
    const LEVEL = { bad: '問題: ', warn: '注意: ', info: '知らせ: ' };
    const lines = []
      .concat(c.fixes.map((f) => '直す: ' + f.text))
      .concat(warnings.map((w) => (w.level === 'bad' ? '問題: ' : '注意: ') + w.text))
      .concat(c.redundantText(redundant).map((s) => '整理: ' + s))
      .concat(rv.map((x) => LEVEL[x.level] + x.text));
    const n = c.fixes.length + warnings.length + redundant.length + rosterIssues.length;
    if (!n) lines.unshift('問題はありません。'); // 残っているのは知らせだけ
    return {
      code: n ? 2 : 0, lines,
      data: {
        roster: rv.map((x) => ({ level: x.level, kind: x.kind, text: x.text })),
        fixes: c.fixes, warnings: warnings.map((w) => ({ level: w.level, text: w.text, tasks: (w.ids || []).map(c.byNo) })),
        redundant: redundant.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to), via: l.via.map(c.byNo) }))
      }
    };
  },

  add(c, pos, o) {
    const title = pos[0];
    if (!title) throw fail('タイトルを指定してください。');
    const befores = o.before.map(c.find), afters = o.after.map(c.find);
    const props = { title, kind: o.milestone ? 'milestone' : 'task' };
    refuseOdsc(o, props.kind, '作業として足すときは書けません（--milestone を付けるとマイルストーンとして足せます）。');
    if (!o.milestone) props.duration = o.days !== undefined ? number(o.days, '--days') : 1;
    if (o.note !== undefined) props.note = o.note;
    if (o.fixed !== undefined) props.fixedOn = taskPatch(c, { fixed: o.fixed }).fixedOn;
    if (o.owner !== undefined && !o.milestone) props.ownerId = c.owner(o.owner).id;
    const s = c.service, lines = [], redundant = [];
    let t;
    // 前提と結果のあいだに線があれば、その間に挟む（線は外す。余分なつながりを残さない）
    if (befores.length === 1 && afters.length === 1 && network.hasLink(c.doc(), afters[0].id, befores[0].id)) {
      t = check(s.insertTask(afters[0].id, befores[0].id)).task;
      if (props.kind !== 'task') check(s.setKind(t.id, props.kind));
      check(s.updateTask(t.id, Object.assign({}, props, { kind: undefined })));
      lines.push(c.linkText({ from: afters[0].id, to: befores[0].id }) + ' の間に挟みました。');
    } else {
      const r = check(s.addTask(props, { before: befores.map((b) => b.id), after: afters.map((a) => a.id) }));
      t = r.task;
      redundant.push(...r.redundant);
    }
    t = project.findTask(c.doc(), t.id);
    applyOdsc(c, t.id, o);
    if (o['new-owner'] && !o.milestone) assignNew(c, t, o['new-owner']);
    t = project.findTask(c.doc(), t.id);
    lines.unshift('追加しました: ' + c.line(t));
    if (!befores.length && !network.successors(c.doc(), t.id).length) lines.push('注意: 後工程がないので、ゴールにつながっていません（--before で後工程を指せます。あとから link でもつなげます）。');
    lines.push(...c.redundantText(redundant));
    return { lines, data: { task: c.info(t), redundant: redundant.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to) })) } };
  },

  link(c, pos) {
    const a = c.find(pos[0]), b = c.find(pos[1]);
    const r = check(c.service.link(a.id, b.id));
    return {
      lines: ['つなぎました: ' + c.linkText({ from: a.id, to: b.id })].concat(c.redundantText(r.redundant)),
      data: { from: c.byNo(a.id), to: c.byNo(b.id), redundant: r.redundant.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to) })) }
    };
  },

  unlink(c, pos) {
    const a = c.find(pos[0]), b = c.find(pos[1]);
    if (!network.hasLink(c.doc(), a.id, b.id)) throw fail(c.linkText({ from: a.id, to: b.id }) + ' はつながっていません。');
    c.service.unlink(a.id, b.id);
    const lost = stranded(c, [a.id]);
    return {
      lines: ['外しました: ' + c.linkText({ from: a.id, to: b.id })].concat(lost.map((t) => '注意: 「' + project.taskRef(t) + '」がゴールにつながっていません。')),
      data: { from: c.byNo(a.id), to: c.byNo(b.id), stranded: lost.map((t) => '#' + t.no) }
    };
  },

  set(c, pos, o) {
    let t = c.find(pos[0]);
    const kind = o.kind !== undefined ? o.kind : t.kind;
    refuseOdsc(o, kind, t.kind === 'task' ? '「' + project.taskRef(t) + '」は作業です（--kind milestone で変えられます）。' : '--kind task で作業にするときは書けません。');
    const patch = taskPatch(c, o);
    // 作業にすると ODSC はメモの後ろへ移る（ドメインの規則）。--note は先に書いて、移した ODSC を上書きしない
    if (kind === 'task' && t.kind !== 'task' && patch.note !== undefined) {
      check(c.service.updateTask(t.id, { note: patch.note }));
      delete patch.note;
    }
    if (kind !== t.kind) check(c.service.setKind(t.id, kind));
    if (Object.keys(patch).length) check(c.service.updateTask(t.id, patch));
    applyOdsc(c, t.id, o);
    if (o['new-owner']) assignNew(c, project.findTask(c.doc(), t.id), o['new-owner']);
    t = project.findTask(c.doc(), t.id);
    return { lines: ['直しました: ' + c.line(t)], data: { task: c.info(t) } };
  },

  start(c, pos, o) {
    const t = c.find(pos[0]);
    if (t.kind !== 'task') throw fail('「' + project.taskRef(t) + '」は' + network.KIND_NAMES[t.kind] + 'なので、着手できません。');
    const patch = { status: 'doing' };
    if (o.remaining !== undefined) patch.remaining = number(o.remaining, '--remaining');
    check(c.service.updateTask(t.id, patch));
    const u = project.findTask(c.doc(), t.id);
    return { lines: ['作業中にしました: ' + c.line(u) + (u.startedOn ? ' 着手 ' + u.startedOn : '')], data: { task: c.info(u) } };
  },

  done(c, pos, o) {
    const t = c.find(pos[0]);
    if (t.kind !== 'task') throw fail('「' + project.taskRef(t) + '」は' + network.KIND_NAMES[t.kind] + 'なので、完了にはできません（前工程が終われば到達します）。');
    const patch = { status: 'done' };
    if (o.actual !== undefined) patch.actual = number(o.actual, '--actual');
    check(c.service.updateTask(t.id, patch));
    const u = project.findTask(c.doc(), t.id);
    const next = schedule.readyOrder(c.doc(), c.an()).filter((id) => network.successors(c.doc(), t.id).includes(id))
      .map((id) => project.taskRef(project.findTask(c.doc(), id)));
    return {
      lines: ['完了にしました: ' + c.line(u) + (u.finishedOn ? ' 完了 ' + u.finishedOn : '')].concat(next.length ? ['着手できるようになった作業: ' + next.join('、')] : []),
      data: { task: c.info(u), nowReady: next }
    };
  },

  remaining(c, pos) {
    const t = c.find(pos[0]);
    if (t.status !== 'doing') throw fail('「' + project.taskRef(t) + '」は作業中ではありません（start で作業中にできます）。');
    check(c.service.updateTask(t.id, { remaining: number(pos[1], '残り日数') }));
    const u = project.findTask(c.doc(), t.id);
    return { lines: ['残り日数を直しました: ' + c.line(u)], data: { task: c.info(u) } };
  },

  remove(c, pos, o) {
    const t = c.find(pos[0]);
    const ref = project.taskRef(t);
    const r = check(c.service.removeTask(t.id, { bridge: !o['no-bridge'] }));
    return {
      lines: ['消しました: ' + ref].concat(r.bridged.length ? ['つなぎ直しました: ' + r.bridged.map(c.linkText).join('、')] : []),
      data: { removed: '#' + t.no, bridged: r.bridged.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to) })) }
    };
  },

  merge(c, pos) {
    const a = c.find(pos[0]), b = c.find(pos[1]);
    const r = check(c.service.mergeTasks(a.id, b.id));
    const t = project.findTask(c.doc(), a.id);
    return {
      lines: ['まとめました: 「' + r.merged + '」を取り込み、' + c.line(t)].concat(c.redundantText(r.redundant)),
      data: { task: c.info(t), merged: '#' + b.no, redundant: r.redundant.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to) })) }
    };
  },

  split(c, pos, o) {
    const t = c.find(pos[0]), titles = pos.slice(1);
    if (titles.length === 1) throw fail('タイトルで指すなら 2 つ以上並べてください（数だけなら --count）。');
    const count = o.count !== undefined ? number(o.count, '--count') : undefined;
    if (count !== undefined && !Number.isInteger(count)) throw fail('--count には整数を入れてください。');
    const days = o.days !== undefined ? String(o.days).split(',').map((x) => number(x, '--days')) : [];
    const mode = o.parallel ? 'parallel' : 'serial';
    const r = check(c.service.splitTask(t.id, mode, { titles, count, days }));
    const tasks = r.tasks.map((x) => project.findTask(c.doc(), x.id));
    return {
      lines: [(mode === 'serial' ? '直列' : '並列') + 'に ' + tasks.length + ' つに分けました:'].concat(tasks.map((x) => '  ' + c.line(x))),
      data: { mode, tasks: tasks.map(c.info) }
    };
  },

  tidy(c) {
    if (c.an().cycle) throw fail('依存関係が循環しているので、整理できません。check で確かめてください。');
    const r = c.service.removeRedundantLinks();
    const text = (l) => c.byNo(l.from) + ' → ' + c.byNo(l.to) + '（' + l.via.map(c.byNo).join(' → ') + ' で届く）';
    return {
      lines: r.removed.length ? ['不要なつながりを ' + r.removed.length + ' 本外しました:'].concat(r.removed.map((l) => '  ' + text(l))) : ['外せるつながりはありません。'],
      data: { removed: r.removed.map((l) => ({ from: c.byNo(l.from), to: c.byNo(l.to), via: l.via.map(c.byNo) })) }
    };
  },

  /** member [list] / member add 名前 / member rename 今の名前 新しい名前 / member remove 名前 */
  member(c, pos) {
    const sub = pos[0] || 'list', d = c.doc(), s = c.service;
    if (sub === 'list') {
      const list = d.members.map((m) => ({ name: m.name, tasks: members.assignedCount(d, m.id) }));
      return { lines: list.length ? list.map((m) => m.name + '（担当 ' + m.tasks + ' 件）') : ['担当者はまだいません。'], data: { members: list } };
    }
    if (sub === 'add') {
      const r = check(s.addMember(pos[1] || ''));
      return { lines: ['担当者を足しました: ' + r.member.name], data: { member: r.member.name } };
    }
    if (sub === 'rename') {
      const m = c.owner(pos[1]);
      const r = check(s.renameMember(m.id, pos[2] || ''));
      return { lines: ['名前を変えました: ' + pos[1] + ' → ' + r.member.name + '（担当している作業にもそのまま反映）'], data: { member: r.member.name } };
    }
    if (sub === 'remove') {
      const m = c.owner(pos[1]);
      const r = check(s.removeMember(m.id));
      return { lines: ['担当者を外しました: ' + m.name + (r.unassigned ? '（担当していた ' + r.unassigned + ' 件は未定に戻しました）' : '')], data: { removed: m.name, unassigned: r.unassigned } };
    }
    throw fail('member のあとには list / add / rename / remove のどれかを書いてください。');
  },

  /** roster import [--add 名前]... [--all] [--link 名前]...: 計画と同じフォルダの名簿を取り込む（名簿は scripts/toc.js が探して opts.roster で渡す） */
  roster(c, pos, o) {
    if (pos[0] !== 'import') throw fail('roster import [--add 名前]... [--all] [--link 名前]... で使います（計画と同じフォルダの名簿を取り込む）。');
    const src = c.source, why = rosterImport.unavailable(src);
    if (why) throw fail(why);
    const r = c.service.importRoster(src.roster, { add: o.add || [], all: !!o.all, link: o.link || [] });
    if (!r.ok) throw Object.assign(fail(r.reason), { extra: r.conflicts ? { conflicts: r.conflicts.map((x) => x.name) } : undefined });
    const lines = [];
    const names = (xs) => xs.join('、');
    if (r.org) lines.push('名簿の組織（' + r.org + '）を、この計画が写す名簿として記録しました。');
    if (r.added.length) lines.push('足した担当者（' + r.added.length + ' 人）: ' + names(r.added));
    if (r.renamed.length) lines.push('名簿の名前に合わせた担当者（' + r.renamed.length + ' 人）: ' + names(r.renamed.map((x) => x.from + ' → ' + x.to)));
    if (r.linked.length) lines.push('名簿の人としてつないだ担当者（' + r.linked.length + ' 人）: ' + names(r.linked));
    r.retired.forEach((n) => lines.push('注意: 「' + n + '」は名簿で退いています。担当者として残しています（担当している作業を、ほかの人に割り当て直すか確かめてください）。'));
    r.missing.forEach((n) => lines.push('問題: 担当者「' + n + '」の名簿の ID の人が、名簿にいません。そのまま残しています（check で確かめられます）。'));
    if (!r.org && !r.added.length && !r.renamed.length && !r.linked.length) lines.unshift(src.where + 'と同じです。変えたところはありません。');
    else lines.unshift(src.where + (c.dryRun ? 'を取り込むと、次のようになります。' : 'を取り込みました。'));
    // 名簿にいて計画にいない人は check で知らせないので、ここで示す（足すかは利用者が決める）
    const outside = rosterImport.compare(c.doc(), src.roster).outside.map((p) => p.name);
    if (outside.length) lines.push('この計画にいない名簿の人（' + outside.length + ' 人）: ' + names(outside) + '（足すなら --add 名前、みな足すなら --all）');
    return { lines, data: { added: r.added, renamed: r.renamed, retired: r.retired, linked: r.linked, missing: r.missing, org: r.org, outside } };
  }
};

module.exports = { run, HELP };
