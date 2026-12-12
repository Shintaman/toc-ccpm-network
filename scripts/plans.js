/*
 * 計画の置き場所（scripts/toc.js から使う。Node.js だけで動く）
 *
 * 計画はツールともプロジェクトとも別のフォルダに <計画名>.json として集める。フォルダは見せる範囲ごと（自分だけ・チームの共有フォルダなど）に
 * いくつでも持て、個人の設定（setup が書く）か環境変数 TOC_PLANS（PATH と同じ区切りで複数）で決める。
 * 計画は計画名だけで指すので、計画名はすべてのフォルダを通して重ならないことを前提にする。重なっていれば、どちらかを選ばずに断る
 * （見せる範囲の違う計画を取り違えて書き換えないため）。読めないフォルダがあれば重なりを確かめられないので、計画を探すのも断る。
 * プロジェクトには、どの計画かを書いた目印 MARKER を置ける（任意）。
 * 計画名の規則・名前からファイルへの変換・目印の読み方は、ここだけで決める（使う側でばらばらに扱わない）。
 * 組織で共有するファイル（名簿など）は、計画を集めるフォルダの中の決まったサブフォルダ ORG_DIR に置く（フォルダごとに 1 つ = 1 つの組織）。
 * 計画の一覧はフォルダの直下の .json しか見ないので、計画と取り違えず、計画名の規則（/ を含まない）とも重ならない。
 * 失敗は例外ではなく { reason } で返す。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { createFile, replaceFile } = require('./files');
const roster = require('../src/domain/roster');

const MARKER = '.toc-ccpm-network';
/** 組織で共有するファイルを置くサブフォルダと、名簿のファイル名（名前は src/domain/roster.js が決める） */
const ORG_DIR = roster.DIR;
const ROSTER_FILE = roster.FILE;
const NO_DIR = '計画を集めるフォルダが決まっていません。toc-ccpm-network setup <フォルダ> で設定してください（計画「名前」は そのフォルダの 名前.json）。';
/** 計画を集めるフォルダが読めない・名前が重なるときの扱い（--plan の断り方と、setup・folders の知らせで同じ文を使う） */
const UNREADABLE = '読めないフォルダがあるあいだは、同じ名前の計画がそこにないかを確かめられないので、--plan で計画を扱いません（取り違えて書き換えないため）。' +
  'フォルダを読めるようにするか（共有フォルダならアプリが動いているか）、要らなければ folders remove <フォルダ> で外してください（環境変数 TOC_PLANS で指しているなら、TOC_PLANS から外します）。';
const DUPLICATE = '同じ名前の計画が 2 か所以上にあると、どちらか分からないので --plan で扱いません。どちらかの計画名（ファイル名）を変えてください。';

const home = (env) => env.HOME || os.homedir();
const expandHome = (p, env) => String(p).replace(/^~(?=$|[/\\])/, home(env));

/** 個人の設定。{ plans: [計画を集めるフォルダ] }（前の形の、フォルダ 1 つの文字列も読む） */
function configFile(env) { return path.join(home(env), '.config', 'toc-ccpm-network', 'config.json'); }
function readConfig(env) {
  try { return JSON.parse(fs.readFileSync(configFile(env), 'utf8')) || {}; } catch (e) { return {}; }
}
function writeConfig(env, patch) {
  const file = configFile(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, JSON.stringify(Object.assign(readConfig(env), patch), null, 2) + '\n');
}

/** 書き方が違っても同じフォルダなら同じ文字列にする（~ と絶対パス、シンボリックリンクなど）。ないフォルダはパスのまま */
function sameDir(d) {
  try { return fs.realpathSync(d); } catch (e) { return d; }
}

/** 文字列か配列で書かれたフォルダを、絶対パスにして重なりを除く。相対パスは cwd から */
function resolveDirs(list, env, cwd) {
  const seen = new Set();
  return [].concat(list || []).filter((d) => typeof d === 'string' && d).map((d) => path.resolve(cwd, expandHome(d, env)))
    .filter((d) => { const k = sameDir(d); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** setup で覚えたフォルダ */
function configDirs(env, cwd) { return resolveDirs(readConfig(env).plans, env, cwd); }

/** 計画を集めるフォルダ: 環境変数 TOC_PLANS（PATH と同じ区切りで複数。区切りだけなら無いのと同じ）、なければ設定。-> [フォルダ] */
function plansDirs(env, cwd) {
  const fromEnv = String(env.TOC_PLANS || '').split(path.delimiter).filter(Boolean);
  if (fromEnv.length) return resolveDirs(fromEnv, env, cwd);
  return configDirs(env, cwd);
}

/**
 * 計画名の規則。名前はそのままファイル名になり、目印には 1 行で書くので、フォルダをまたぐ名前・隠しファイル・前後の空白・
 * 改行などの制御文字・目印でコメントになる先頭の #・ほかの OS でファイル名に使えない文字は断る。
 * 末尾の .json は付けても付けなくても同じ計画。返した名前をもう一度通しても同じ名前になる（目印に書いて読み直しても変わらない）。
 * -> { name } | { reason }
 */
function planName(raw) {
  if (typeof raw !== 'string' || !raw) return { reason: '計画名がありません。' };
  const name = raw.replace(/\.json$/, '');
  if (raw !== raw.trim() || name !== name.trim()) return { reason: '計画名「' + raw + '」の前後に空白があります。' };
  if (/\.json$/.test(name)) return { reason: '計画名「' + raw + '」は .json が重なっています。' };
  if (/[\u0000-\u001f\u007f<>:"|?*]/.test(name) || name.startsWith('#')) {
    return { reason: '計画名「' + raw + '」は使えません（改行などの制御文字や < > : " | ? * を含まず、# で始まらない名前にしてください）。' };
  }
  if (!name || /[/\\]/.test(name) || name.startsWith('.')) {
    return { reason: '計画名「' + raw + '」は使えません（/ や \\ を含まず、. で始まらない名前にしてください）。' };
  }
  return { name };
}

/**
 * 見るだけのページのサイト（scripts/site.js）に置ける計画名。計画名の規則に加え、plans/ に一緒に置く一覧（index.json）と
 * 組み立ての記録（<計画名>.build.json）の名前とぶつけない。-> { name } | { reason }
 */
function servedName(raw) {
  const n = planName(raw);
  if (n.reason) return n;
  if (n.name === 'index' || /\.build$/.test(n.name)) return { reason: '計画名「' + n.name + '」は使えません（index と、.build で終わる名前は、配るファイルの名前とぶつかります）。' };
  return n;
}

/** ファイルがあるか。-> true | false | { reason }（権限などで、あるかどうかを確かめられない） */
function fileState(f) {
  try { return fs.statSync(f).isFile(); } catch (e) {
    return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? false : { reason: '「' + f + '」を確かめられません: ' + e.message };
  }
}
function isFile(f) { return fileState(f) === true; }

/**
 * フォルダの中の計画のファイル名（.json のファイル。隠しファイルは除く）。読めなければ例外。
 * 確かめられないファイル（fileState が reason を返す）は数えない。そのときも --plan は findPlan で断る。
 */
function planFiles(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('.') && isFile(path.join(dir, f))).sort();
}
const usableFile = (f) => planName(f.slice(0, -5)).name === f.slice(0, -5);

/**
 * 今いるフォルダから親へ向かって目印を探す（git が .git を探すのと同じ）。同じ名前のフォルダは目印とみなさない。
 * -> null | { file, name } | { file, reason }
 */
function findMarker(cwd) {
  for (let d = path.resolve(cwd); ; d = path.dirname(d)) {
    const file = path.join(d, MARKER);
    if (isFile(file)) {
      const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((x) => x.trim()).find((x) => x && !x.startsWith('#'));
      const p = planName(line || '');
      return p.reason ? { file, reason: '目印「' + file + '」: ' + p.reason } : { file, name: p.name };
    }
    if (path.dirname(d) === d) return null;
  }
}

/** dir に、計画 name を指す目印を置く */
function writeMarker(dir, name) {
  const file = path.join(dir, MARKER);
  replaceFile(file, name + '\n');
  return file;
}

/** 計画を集めるフォルダ dir の中の計画 */
function createStore(dir) {
  const fileOf = (name) => path.join(dir, name + '.json');
  return {
    dir,
    fileOf,
    exists: (name) => isFile(fileOf(name)),
    /**
     * -> { plans: [{ name, title, tasks }], skipped: [ファイル名] } | { reason }。
     * 読めないファイルも title: null で一覧に出す。計画名の規則に合わないファイル（--plan で指せない）は skipped に分ける
     */
    list() {
      let names;
      try { names = planFiles(dir); } catch (e) {
        return { reason: '計画を集めるフォルダ「' + dir + '」を読めません: ' + e.message };
      }
      return {
        skipped: names.filter((f) => !usableFile(f)),
        plans: names.filter(usableFile).map((f) => {
          let title = null, tasks = null;
          try {
            const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
            title = raw.project && raw.project.name || '';
            tasks = (raw.tasks || []).filter((t) => t && (t.kind || 'task') === 'task').length;
          } catch (e) { /* 読めない */ }
          return { name: f.slice(0, -5), title, tasks };
        })
      };
    },
    /** 新しく作る。あれば上書きしない（同時に作られたときも）。-> { ok } | { exists } */
    create(name, doc) { return createFile(fileOf(name), JSON.stringify(doc, null, 2)); }
  };
}

/** 計画を集めるフォルダ dir の名簿のファイル */
function rosterFile(dir) { return path.join(dir, ORG_DIR, ROSTER_FILE); }

/**
 * 計画を集めるフォルダ dir の名簿を読む。中身は kind で確かめ、roster.normalize でそろえる。
 * -> null（名簿がない。サブフォルダがないときも）| { file, roster, fixes } | { file, reason, newer? }（読めない・サブフォルダがフォルダでない・JSON でない・名簿でない・新しい版の形式）
 */
function readRoster(dir) {
  const file = rosterFile(dir);
  const at = '名簿「' + file + '」を読めません: ';
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return null; // ない（サブフォルダもない）
    if (e.code === 'ENOTDIR') return { file, reason: at + '「' + path.dirname(file) + '」がフォルダではありません。' }; // 名簿がないとみなして作り直さない
    return { file, reason: at + (e.code === 'EISDIR' ? 'ファイルではありません。' : e.message) };
  }
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { file, reason: at + 'JSON として読めません（' + e.message + '）。' }; }
  const fixes = [];
  try { return { file, roster: roster.normalize(raw, fixes), fixes }; } catch (e) {
    return Object.assign({ file, reason: '名簿「' + file + '」: ' + e.message }, e.newer ? { newer: true } : {});
  }
}

/**
 * 計画を集めるフォルダ dir の名簿の、衝突の写し（ORG_DIR の中の resources*.json のうち名簿そのものでないもの）のファイル名。
 * 共有ドライブが同時の書き込みでつくる。読めなければ空（名簿を読むときに知らせる）。
 */
function rosterCopies(dir) {
  try { return fs.readdirSync(path.join(dir, ORG_DIR)).filter(roster.isCopyName).sort(); } catch (e) { return []; }
}

/**
 * 名簿を配る・比べるときの形（共有サーバーの GET /api/roster が返す形）。衝突の写しがあれば copies に並べる。
 * -> { roster: null } | { roster, fixes } | { roster: null, reason, newer? }（どれも copies?: [ファイル名] が付くことがある）
 */
function rosterState(dir) {
  const got = readRoster(dir);
  const copies = rosterCopies(dir);
  const out = !got ? { roster: null }
    : got.reason ? Object.assign({ roster: null, reason: got.reason }, got.newer ? { newer: true } : {})
      : { roster: got.roster, fixes: got.fixes };
  return copies.length ? Object.assign(out, { copies }) : out;
}

/** 書き方が違うだけの同じフォルダを、dirs の中から探す（~ や相対パス、シンボリックリンク）。-> フォルダ | undefined */
function findDir(dirs, input, env, cwd) {
  const want = sameDir(path.resolve(cwd, expandHome(input, env)));
  return dirs.find((d) => sameDir(d) === want);
}

/** フォルダを足した一覧（もうあれば同じ一覧）。-> { dirs, added } */
function addDir(dirs, dir) {
  const known = dirs.some((d) => sameDir(d) === sameDir(dir));
  return { dirs: known ? dirs : dirs.concat([dir]), added: !known };
}

/** フォルダを外した一覧（dir は findDir で見つけた、dirs の中のフォルダ） */
function removeDir(dirs, dir) { return dirs.filter((d) => d !== dir); }

/**
 * 新しい計画を作るフォルダ。フォルダが 2 つ以上あれば、見せる範囲を取り違えないよう --in での指定を求める。
 * -> { dir } | { reason }
 */
function initDir(into, dirs, env, cwd) {
  if (into === undefined) {
    if (dirs.length === 1) return { dir: dirs[0] };
    return { reason: '計画を集めるフォルダが ' + dirs.length + ' つあります。どこに作るかを --in <フォルダ> で指定してください（見せる範囲を取り違えないため）: ' + dirs.join('、') };
  }
  const dir = findDir(dirs, into, env, cwd);
  return dir ? { dir } : { reason: '「' + into + '」は計画を集めるフォルダではありません（' + dirs.join('、') + '）。setup で足してから作ってください。' };
}

/**
 * 各フォルダにある計画名を読む（中身は読まない）。--plan で指せる名前のファイルだけ数える（list と同じ）。
 * -> [{ dir, names } | { dir, reason }]
 */
function scan(dirs) {
  return dirs.map((dir) => {
    try {
      return { dir, names: planFiles(dir).filter(usableFile).map((f) => f.slice(0, -5)) };
    } catch (e) {
      return { dir, reason: '計画を集めるフォルダ「' + dir + '」を読めません: ' + e.message };
    }
  });
}

/**
 * 2 つ以上のフォルダにある計画名（フォルダに並んでいる名前のまま）。--plan と同じく、あるかどうかはファイルシステムに聞く
 * （Mac では大文字小文字や Unicode の書き方の違う名前も同じ計画になるため）。
 * @param lists [{ dir, names }]（読めたフォルダ）
 * @param has (dir, 計画名) -> そのフォルダで、その名前の計画が開けるか（テストでは差し替えて、規則だけを表で確かめる）
 */
function duplicatesIn(lists, has = (dir, n) => isFile(path.join(dir, n + '.json'))) {
  const out = new Set();
  for (const l of lists) {
    for (const n of l.names) {
      if (lists.filter((o) => has(o.dir, n)).length > 1) out.add(n);
    }
  }
  return [...out].sort();
}

/** setup・folders で出す、フォルダごとの計画の数と名前の重なり。-> { dirs: scan の結果, duplicates } */
function summarize(dirs) {
  const scanned = scan(dirs);
  return { dirs: scanned, duplicates: duplicatesIn(scanned.filter((x) => x.names)) };
}

/**
 * 読んだ結果から、計画名の計画があるフォルダを決める（ファイルに触れないので、規則を表の形でテストできる）。
 * 読めたフォルダには、そこに計画のファイルがあるか（has）を付けて渡す。
 * 1 か所にだけあれば使う。読めないフォルダがあれば、そこに同じ名前がないかを確かめられないので断る。
 * -> { dir } | { reason, missing?: true }（missing はどこにもないとき）
 */
function pickPlan(scanned, name) {
  if (!scanned.length) return { reason: NO_DIR };
  const unreadable = scanned.filter((x) => x.reason);
  if (unreadable.length) {
    return { reason: '計画を集めるフォルダ「' + unreadable.map((x) => x.dir).join('」「') + '」を読めません（' + unreadable.map((x) => x.reason).join('、') + '）。' + UNREADABLE };
  }
  const found = scanned.filter((x) => x.has);
  if (found.length > 1) {
    return { reason: '計画「' + name + '」が ' + found.length + ' か所にあります（' + found.map((x) => x.dir).join('、') + '）。' + DUPLICATE };
  }
  if (!found.length) {
    return { missing: true, reason: '計画「' + name + '」がありません（探したフォルダ: ' + scanned.map((x) => x.dir).join('、') + '）。plans で一覧を確かめるか、init ' + name + ' で作ってください。' };
  }
  return { dir: found[0].dir };
}

/**
 * 計画名から計画のファイルを探す。あるかどうかはファイルシステムに聞く
 * （Mac の大文字小文字や Unicode の書き方の違いを、開くときと同じに扱うため）。-> { file, dir } | { reason, missing? }
 */
function findPlan(dirs, name) {
  const scanned = dirs.map((dir) => {
    try { fs.readdirSync(dir); } catch (e) { return { dir, reason: e.message }; }
    const has = fileState(createStore(dir).fileOf(name));
    return has.reason ? { dir, reason: has.reason } : { dir, has };
  });
  const p = pickPlan(scanned, name);
  return p.dir ? { file: createStore(p.dir).fileOf(name), dir: p.dir } : p;
}

/**
 * すべてのフォルダの計画の一覧（題名と件数まで読む）。読めないフォルダは reason を付けて残す。
 * -> { dirs: [{ dir, plans, skipped } | { dir, reason }], duplicates: [計画名] }
 */
function listAll(dirs) {
  const lists = dirs.map((dir) => Object.assign({ dir }, createStore(dir).list()));
  return { dirs: lists, duplicates: duplicatesIn(lists.filter((l) => l.plans).map((l) => ({ dir: l.dir, names: l.plans.map((p) => p.name) }))) };
}

module.exports = {
  MARKER, ORG_DIR, ROSTER_FILE, rosterFile, readRoster, rosterCopies, rosterState, NO_DIR, UNREADABLE, DUPLICATE, expandHome, configFile, readConfig, writeConfig, configDirs, plansDirs,
  findDir, addDir, removeDir, initDir, planName, servedName, findMarker, writeMarker, createStore, summarize, duplicatesIn, pickPlan, findPlan, listAll
};
