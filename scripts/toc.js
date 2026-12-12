#!/usr/bin/env node
/*
 * JSON を操作するコマンド（使い方: toc-ccpm-network help。ツールのリポジトリでは node scripts/toc.js help）
 *
 * データを読み、src/cli/commands.js にコマンドを任せ、変わったときだけ書き戻す。読み書きする先は 2 つ:
 * - ファイル（--file / TOC_FILE）: 書き戻す直前にもう一度読み、読んだときから外で書き換わっていれば上書きしない
 *   （ブラウザで同期中のファイルや、ほかのエージェントの変更を黙って消さないため）。
 *   同じフォルダの一時ファイルに書いてから置き換え、書きかけのファイルを残さない。
 * - 共有サーバー（--server / TOC_SERVER）: 読んだときの版番号を付けて保存し、その間にほかの人が保存していれば
 *   サーバーが断る（画面と同じしくみ）。サーバーは保存の前の内容を過去の版として残す。
 * check・summary・roster では、計画と同じフォルダの名簿も探して run に渡す（src/cli は fs も通信も使わない）。
 * ファイルはそのファイルと同じフォルダ（--plan・目印は計画のフォルダ）、共有サーバーは GET /api/roster。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { run } = require('../src/cli/commands');
const project = require('../src/domain/project');
const roster = require('../src/domain/roster');
const rosterImport = require('../src/domain/roster-import');
const dates = require('../src/domain/dates');
const plans = require('./plans');
const { createFile, replaceFile } = require('./files');
const { parseArgs, resolveTarget } = require('./target');

const GUIDE = path.join(__dirname, '..', 'docs', 'agent-guide.md');

/** 名簿を読む必要のあるコマンド */
const ROSTER_COMMANDS = ['check', 'summary', 'roster'];

const rosterSourceOf = rosterImport.sourceOf;

/** 読み書きする先: load() -> { raw, base }、store(doc, base) -> { ok } | { conflict, reason }、roster() -> 名簿の見つかり方 */
function fileSource(file) {
  return {
    name: '「' + file + '」',
    roster() {
      const dir = path.dirname(file);
      return rosterSourceOf(plans.rosterState(dir), '名簿「' + plans.rosterFile(dir) + '」');
    },
    load() {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        throw refusalError(e.code === 'ENOENT' ? '「' + file + '」が見つかりません。' : '「' + file + '」を読めません: ' + e.message);
      }
      try { return { raw: JSON.parse(text), base: text }; } catch (e) { throw refusalError('「' + file + '」を JSON として読めません。'); }
    },
    store(doc, text) {
      if (fs.readFileSync(file, 'utf8') !== text) {
        return { conflict: true, reason: '「' + file + '」は読んでから書くまでの間に、ほかで書き換わりました。上書きしていません。もう一度実行してください。' };
      }
      replaceFile(file, JSON.stringify(doc, null, 2));
      return { ok: true };
    }
  };
}

/** plan を渡すと、サーバーがその計画を配っているときだけ扱う（serve --plan で起動したサーバーは計画名を返す） */
function serverSource(base, fetchFn, plan) {
  const url = base.replace(/\/+$/, '') + '/api/project';
  const rosterUrl = base.replace(/\/+$/, '') + '/api/roster';
  const unreachable = (e) => refusalError('共有サーバー（' + base + '）につながりません: ' + (e.cause && e.cause.code || e.message));
  return {
    name: '共有サーバー',
    /** 名簿はサーバーが、配っている計画と同じフォルダから毎回読んで返す。404 はその API がない古いサーバー */
    async roster() {
      const where = '共有サーバー（' + base + '）が配っている計画と同じフォルダの名簿';
      const r = await fetchFn(rosterUrl, { cache: 'no-store' }).catch((e) => ({ error: e }));
      if (r.error) return { where, reason: '共有サーバー（' + base + '）から名簿を読めません: ' + (r.error.cause && r.error.cause.code || r.error.message) };
      if (r.status === 404) return { where, oldServer: true, reason: '共有サーバー（' + base + '）の版が古く、名簿を配っていません（サーバーのツールを最新にしてください）。' };
      const j = r.ok ? await r.json().catch(() => null) : null;
      if (!j) return { where, reason: '共有サーバー（' + base + '）から名簿を読めませんでした（' + r.status + '）。' };
      if (!j.roster) return rosterSourceOf(j, where);
      // サーバーがそろえた名簿を、このツールでも確かめる（サーバーとコマンドの版が違うこともある）
      try { return rosterSourceOf(Object.assign({}, j, { roster: roster.normalize(j.roster) }), where); } catch (e) {
        return rosterSourceOf({ reason: where + ': ' + e.message, newer: e.newer, copies: j.copies }, where);
      }
    },
    async load() {
      const r = await fetchFn(url, { cache: 'no-store' }).catch((e) => { throw unreachable(e); });
      if (!r.ok) throw refusalError('共有サーバーから読めませんでした（' + r.status + '）。');
      const j = await r.json();
      if (plan && j.plan !== plan) {
        throw refusalError(j.plan
          ? '共有サーバー（' + base + '）が配っているのは計画「' + j.plan + '」です。共有している間は、計画「' + plan + '」を手元で書き換えません（TOC_SERVER を消すと手元の計画を扱います）。'
          : '共有サーバー（' + base + '）がどの計画を配っているか分かりません。--plan を外すとサーバーの計画を扱います（TOC_SERVER を消すと手元の計画を扱います）。');
      }
      if (!j.doc) throw refusalError('共有サーバーにまだデータがありません。ブラウザで一度開いてください。');
      return { raw: j.doc, base: j.version };
    },
    async store(doc, version) {
      const r = await fetchFn(url, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseVersion: version, doc })
      }).catch((e) => { throw unreachable(e); });
      const j = await r.json().catch(() => ({}));
      if (r.status === 409) {
        return { conflict: true, reason: j.error || '読んでから保存するまでの間に、ほかの人が共有サーバーに保存しました。上書きしていません。もう一度実行してください。' };
      }
      if (!r.ok) throw refusalError(j.error || '共有サーバーに保存できませんでした（' + r.status + '）。');
      return { ok: true, version: j.version };
    }
  };
}

function refusalError(reason) { const e = new Error(reason); e.refusal = true; return e; }
/** ファイルやフォルダを扱うときの Node.js のエラー（権限、空き容量、ファイルの大きさの上限など）。path が付かないこともある */
const FS_CALLS = new Set(['open', 'read', 'write', 'close', 'rename', 'unlink', 'mkdir', 'scandir', 'stat', 'lstat', 'chmod', 'fchmod', 'realpath', 'copyfile']);
const isFsError = (e) => !!e && typeof e.code === 'string' && typeof e.errno === 'number' && FS_CALLS.has(e.syscall);
/** ファイルの扱いで止めたことと、途中のファイルを後始末できたかを伝える（scripts/files.js が target / cleaned / leftover を付ける） */
function fsFailure(e) {
  const where = e.target || e.path;
  const detail = e.message.replace(/^[A-Z]+: /, '').replace(/, \w+ '.*'$/, '');
  return (where ? '「' + where + '」を' : 'ファイルを') + '扱えませんでした（' + e.code + ': ' + detail + '）。' +
    (e.brokenLink ? 'シンボリックリンクの先がないか、たどれません。リンクには手を付けていません。リンク先を用意してからやり直してください。'
      : 'フォルダやファイルの権限、空き容量を確かめてください。') +
    (e.leftover ? '途中まで書いたファイル「' + e.leftover + '」が残っています。消してからやり直してください。'
      : e.cleaned ? '途中まで書いたファイルは消しました（元のファイルは変わっていません）。' : '');
}
function refusal(reason, extra) {
  return { code: 1, lines: [reason], data: Object.assign({ ok: false, reason }, extra) };
}

/** @returns {Promise<number>} 終了コード */
async function main(argv, env, deps) {
  const fetchFn = (deps && deps.fetch) || globalThis.fetch;
  const cwd = (deps && deps.cwd) || process.cwd();
  const p = parseArgs(argv);
  const json = p.reason ? argv.includes('--json') : p.json;
  const print = (r) => {
    if (json) process.stdout.write(JSON.stringify(r.data, null, 2) + '\n');
    else (r.code === 1 ? process.stderr : process.stdout).write(r.lines.join('\n') + '\n');
    return r.code;
  };
  if (p.reason) return print(refusal(p.reason));
  try {
    return await command(p, env, cwd, fetchFn, print);
  } catch (e) {
    if (e.refusal) return print(refusal(e.message));
    if (isFsError(e)) return print(refusal(fsFailure(e)));
    throw e;
  }
}

/** コマンドを振り分けて実行する。断るときは refusal を print するか、refusalError を投げる */
async function command(p, env, cwd, fetchFn, print) {
  const { flags, args, dry } = p;
  const cmd = args[0];
  if (!cmd || cmd === 'help' || args.includes('--help')) return print(run(null, ['help']));
  if (cmd === 'guide') return print(guide(env, cwd));
  if (cmd === 'plans') return print(listPlans(env, cwd));
  if (cmd === 'setup') return print(setup(args.slice(1), env, cwd, dry));
  if (cmd === 'folders') return print(folders(args.slice(1), env, cwd, dry));
  if (cmd === 'init') return print(init(flags, args.slice(1), env, cwd, dry));

  const t = resolveTarget({ flags, env, marker: () => plans.findMarker(cwd) });
  if (t.reason) return print(refusal(t.reason));
  let file = t.kind === 'file' ? path.resolve(cwd, t.file) : null;
  if (t.kind === 'plan' && !t.server) {
    const found = plans.findPlan(plans.plansDirs(env, cwd), t.name);
    if (found.reason) return print(refusal(found.reason));
    file = found.file;
  }
  if (cmd === 'serve') {
    if (!file) return print(refusal('serve は手元の計画を配るコマンドです。--plan か --file で、配る計画を指定してください（TOC_SERVER があるときは消してから）。'));
    return serve(file, args.slice(1), t.kind === 'plan' ? t.name : null);
  }
  const source = t.kind === 'server' ? serverSource(t.url, fetchFn)
    : t.server ? serverSource(t.server, fetchFn, t.name) : fileSource(file);

  // 断るときは refusalError を投げる。受け止めて出すのは main
  const { raw, base } = await source.load();
  const rosterSource = ROSTER_COMMANDS.includes(cmd) ? await source.roster() : undefined;
  const r = run(raw, args, { today: flags.today, roster: rosterSource, dryRun: dry });
  if (r.doc && dry) {
    r.lines.push('（--dry-run なので書き込んでいません）');
    r.data.dryRun = true;
  } else if (r.doc) {
    const s = await source.store(r.doc, base);
    if (s.conflict) return print(refusal(s.reason, { conflict: true }));
    r.data.saved = true;
  }
  return print(r);
}

/** init の引数: 位置引数と --start / --mark */
function initArgs(args) {
  const pos = [];
  let start, into, mark = false;
  let bad = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--mark') mark = true;
    else if (args[i] === '--start') start = args[++i] === undefined ? '' : args[i];
    else if (args[i].startsWith('--start=')) start = args[i].slice(8);
    else if (args[i] === '--in') into = args[++i] === undefined ? '' : args[i];
    else if (args[i].startsWith('--in=')) into = args[i].slice(5);
    else pos.push(args[i]);
  }
  // 付けたのに値がないときも、省いたとき（今日）と区別して断る
  if (start !== undefined && !(/^\d{4}-\d{2}-\d{2}$/.test(start) && dates.isValid(start))) bad = '--start には YYYY-MM-DD の、ある日付を入れてください。';
  if (into !== undefined && (!into || into.startsWith('--'))) bad = '--in には、計画を作るフォルダを入れてください。';
  return { pos, start, into, mark, bad };
}

/** 新しいプロジェクトの中身（画面の「新規作成」と同じ） */
function newDoc(name, start, today) { return project.create(name, start || today); }
const NEXT_STEP = 'ゴールの名前を set \'#1\' --title \'達成したい状態\' で入れ、add \'…\' --before \'#1\' で前工程を足していきます。';
const DRY = '（--dry-run なので書き込んでいません）';

/**
 * init: 計画を作る。読み書きする先の環境変数（TOC_FILE / TOC_SERVER）は見ない。
 * - --file を付けたときだけ、そのファイルを作る: init --file x.json [プロジェクト名]
 * - ほかは計画を集めるフォルダに作る: init <計画名> [プロジェクト名] / init --plan <計画名> [プロジェクト名]
 */
function init(flags, args, env, cwd, dry) {
  if (flags.server) return refusal('init は手元に計画を作るコマンドです。共有サーバーのデータはブラウザで作ってください。');
  const a = initArgs(args);
  if (a.bad) return refusal(a.bad);
  if (flags.file) return initFile(path.resolve(cwd, flags.file), a, flags.today, dry);
  return initPlan(flags.plan !== undefined ? flags.plan : a.pos.shift(), a, env, cwd, flags.today, dry);
}

function initFile(file, a, today, dry) {
  if (fs.existsSync(file)) return refusal('「' + file + '」はもうあります。上書きしていません。');
  const doc = newDoc(a.pos[0], a.start, today);
  if (!dry && createFile(file, JSON.stringify(doc, null, 2)).exists) return refusal('「' + file + '」はもうあります。上書きしていません。');
  const lines = ['「' + file + '」を作りました（' + doc.project.name + '、開始日 ' + doc.project.startDate + '）。', NEXT_STEP];
  if (dry) lines.push(DRY);
  return { code: 0, lines, data: { ok: true, file, saved: !dry, dryRun: dry || undefined } };
}

/**
 * 計画を集めるフォルダに計画を作る。あれば上書きしない。
 * --mark で今いるフォルダに目印も置く（計画がもうあれば目印だけ）。親のフォルダの目印が別の計画を指していれば断る（入れ子にしない）。
 */
function initPlan(raw, a, env, cwd, today, dry) {
  const p = plans.planName(raw || '');
  if (p.reason) return refusal(p.reason + ' init <計画名> [プロジェクト名] で指定してください。');
  const name = p.name;
  const dirs = plans.plansDirs(env, cwd);
  if (!dirs.length) return refusal(plans.NO_DIR);
  // どこかのフォルダにもうあれば、それを使う（読めないフォルダや、名前の重なりがあれば断る）
  const found = plans.findPlan(dirs, name);
  if (found.reason && !found.missing) return refusal(found.reason);
  const exists = !!found.file;
  const target = a.into === undefined && exists ? { dir: found.dir } : plans.initDir(a.into, dirs, env, cwd);
  if (target.reason) return refusal(target.reason);
  if (exists && target.dir !== found.dir) {
    return refusal('計画「' + name + '」は、--in のフォルダではなく「' + found.dir + '」にあります。計画名はフォルダを通して重ねられないので、作っていません。');
  }
  const dir = target.dir;
  const store = plans.createStore(dir);
  const file = store.fileOf(name);
  if (exists && !a.mark) return refusal('計画「' + name + '」はもうあります（' + file + '）。上書きしていません。--plan ' + name + ' で使えます。');
  let m = null;
  if (a.mark) {
    m = plans.findMarker(cwd);
    if (m && m.reason) return refusal(m.reason);
    if (m && m.name !== name) return refusal('目印（' + m.file + '）は計画「' + m.name + '」を指しています。目印は入れ子にしません。変えるなら、その目印を直してください。');
  }
  const doc = exists ? null : newDoc(a.pos[0], a.start, today);
  if (!dry && doc && store.create(name, doc).exists) return refusal('計画「' + name + '」はもうあります（' + file + '）。上書きしていません。');
  const lines = [doc
    ? '計画「' + name + '」を作りました（' + file + '、' + doc.project.name + '、開始日 ' + doc.project.startDate + '）。'
    : '計画「' + name + '」はもうあるので、作らずに使います（' + file + '）。'];
  let marker = null;
  if (a.mark && m) {
    marker = m.file;
    lines.push('目印はもう置いてあります（' + marker + '）。');
  } else if (a.mark) {
    try {
      marker = dry ? path.join(cwd, plans.MARKER) : plans.writeMarker(cwd, name);
    } catch (e) {
      if (!isFsError(e) || !doc) throw e;
      // 計画は作れたので、そのことも伝える（もう一度 --mark を付ければ目印だけ置く）
      return refusal(fsFailure(e) + '計画「' + name + '」は作りました（' + file + '）。目印は、もう一度 init ' + name + ' --mark で置けます。');
    }
    lines.push('目印を置きました（' + marker + '）。');
  } else {
    lines.push('使うときは --plan ' + name + ' で指します（例: toc-ccpm-network summary --plan ' + name + '）。');
  }
  if (doc) lines.push(NEXT_STEP);
  if (dry) lines.push(DRY);
  return { code: 0, lines, data: { ok: true, plan: name, file, marker, created: !!doc, saved: !dry, dryRun: dry || undefined } };
}

/** setup <フォルダ>: 計画を集めるフォルダを個人の設定に足す。引数がなければ覚えているフォルダを出す（folders と同じ） */
function setup(args, env, cwd, dry) {
  if (!args[0]) return folders([], env, cwd, dry);
  const config = plans.configFile(env);
  const dir = path.resolve(cwd, plans.expandHome(args[0], env));
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return refusal('フォルダ「' + dir + '」がありません。先に作ってください。');
  const { dirs, added } = plans.addDir(plans.configDirs(env, cwd), dir);
  const lines = [added
    ? '計画を集めるフォルダに「' + dir + '」を足しました（' + config + ' に記録）。'
    : '「' + dir + '」は、もう計画を集めるフォルダです（' + config + '）。'];
  lines.push.apply(lines, folderLines(plans.summarize(dirs)));
  if (env.TOC_PLANS) lines.push(TOC_PLANS_FIRST(env));
  if (dry) lines.push(DRY);
  else if (added) plans.writeConfig(env, { plans: dirs });
  return { code: 0, lines, data: { ok: true, dir, dirs, added, config, saved: !dry && added } };
}

const TOC_PLANS_FIRST = (env) => 'ただし環境変数 TOC_PLANS（' + env.TOC_PLANS + '）が設定されているあいだは、設定ではなくそちらのフォルダを使います。';

/** フォルダごとの計画の数と、読めないフォルダ・名前の重なりを知らせる行（all は plans.summarize の結果） */
function folderLines(all) {
  const lines = all.dirs.map((l) => '  ' + l.dir + '  ' + (l.reason ? '（読めません）' : '計画 ' + l.names.length + ' 件'));
  if (all.dirs.some((l) => l.reason)) lines.push(plans.UNREADABLE);
  if (all.duplicates.length) lines.push('名前が重なっている計画: ' + all.duplicates.join('、') + '。' + plans.DUPLICATE);
  return lines;
}

/**
 * folders: 計画を集めるフォルダの一覧。folders remove <フォルダ> で設定から外す（中の計画は消さない）。
 * 足すのは setup <フォルダ>。
 */
function folders(args, env, cwd, dry) {
  const config = plans.configFile(env);
  if (!args[0]) {
    const dirs = plans.plansDirs(env, cwd);
    if (!dirs.length) return { code: 0, lines: [plans.NO_DIR], data: { ok: true, dirs, config } };
    const from = env.TOC_PLANS ? '環境変数 TOC_PLANS' : '設定 ' + config;
    const all = plans.summarize(dirs);
    return { code: 0, lines: ['計画を集めるフォルダ（' + from + '）:'].concat(folderLines(all)),
      data: { ok: true, dirs: all.dirs.map((l) => ({ dir: l.dir, count: l.names ? l.names.length : null, reason: l.reason })), duplicates: all.duplicates, config } };
  }
  if (args[0] !== 'remove' || !args[1]) return refusal('folders（一覧）か folders remove <フォルダ>（設定から外す）で使います。足すときは setup <フォルダ> です。');
  const before = plans.configDirs(env, cwd);
  const dir = plans.findDir(before, args[1], env, cwd);
  if (!dir) {
    return refusal('「' + args[1] + '」は、設定にある計画を集めるフォルダではありません（' + (before.join('、') || 'なし') + '）。' +
      (env.TOC_PLANS ? '環境変数 TOC_PLANS で指しているフォルダは、TOC_PLANS から外してください。' : ''));
  }
  const after = plans.removeDir(before, dir);
  const lines = ['計画を集めるフォルダから「' + dir + '」を外しました。中の計画は消していません。'];
  lines.push.apply(lines, after.length ? folderLines(plans.summarize(after)) : [plans.NO_DIR]);
  if (env.TOC_PLANS) lines.push(TOC_PLANS_FIRST(env));
  if (dry) lines.push(DRY);
  else plans.writeConfig(env, { plans: after });
  return { code: 0, lines, data: { ok: true, dir, dirs: after, config, saved: !dry } };
}

/** 計画を集めるフォルダにある計画の一覧。今いるフォルダの目印が指す計画と、名前が重なって指せない計画に印を付ける */
function listPlans(env, cwd) {
  const dirs = plans.plansDirs(env, cwd);
  if (!dirs.length) return refusal(plans.NO_DIR);
  const all = plans.listAll(dirs);
  if (all.dirs.every((l) => l.reason)) return refusal(all.dirs.map((l) => l.reason).join(' '));
  const m = plans.findMarker(cwd);
  const lines = [], list = [], skipped = [];
  for (const l of all.dirs) {
    lines.push('計画のフォルダ: ' + l.dir);
    if (l.reason) { lines.push('  （' + l.reason + '）'); continue; }
    if (!l.plans.length && all.dirs.length > 1) lines.push('  （計画はまだありません）');
    for (const x of l.plans) {
      const duplicate = all.duplicates.includes(x.name);
      // 名前が重なった計画は目印で指しても扱えないので、* を付けない
      const p = Object.assign(x, { dir: l.dir, here: !!(m && m.name === x.name) && !duplicate, duplicate });
      list.push(p);
      lines.push((p.here ? '* ' : '  ') + p.name + '  ' + (p.title === null ? '（JSON として読めません）' : p.title + '（作業 ' + p.tasks + ' 件）') +
        (p.duplicate ? '  （名前が重なっています）' : ''));
    }
    if (l.skipped.length) lines.push('  （計画名の規則に合わず --plan で指せないので一覧から外したファイル: ' + l.skipped.join('、') + '）');
    skipped.push.apply(skipped, l.skipped);
  }
  if (!list.length) lines.push('（計画はまだありません。init <計画名> で作れます）');
  if (list.some((x) => x.here)) lines.push('* は今いるフォルダの目印が指す計画');
  return { code: 0, lines, data: { ok: true, dirs: all.dirs.map((l) => ({ dir: l.dir, reason: l.reason })), plans: list, skipped, duplicates: all.duplicates } };
}

/**
 * guide: 計画の一覧（または一覧を出せない理由）を先頭に付けて、docs/agent-guide.md を出す。
 * 一覧の読み方などの案内文は agent-guide.md に置き、ここでは一覧だけを作る。
 */
function guide(env, cwd) {
  const text = fs.readFileSync(GUIDE, 'utf8');
  const list = listPlans(env, cwd);
  const head = ['## 使える計画', ''].concat(list.code ? ['（一覧を出せません）' + list.data.reason] : list.lines);
  return { code: 0, lines: head.concat(['', text.trimEnd()]),
    data: { ok: true, dirs: list.data.dirs || [], plans: list.data.plans || [], plansReason: list.code ? list.data.reason : undefined, guide: text } };
}

/** server.js を、計画のファイルをデータにして起動する。計画名を渡すと、サーバーはそれを名乗る。止めるまで戻らない */
function serve(file, args, plan) {
  const extra = plan ? ['--plan', plan] : [];
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--data', file].concat(extra, args), { stdio: 'inherit' });
  return new Promise((resolve) => child.on('exit', (code) => resolve(code || 0)));
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 1; });
}
module.exports = { main, MARKER: plans.MARKER };
