/*
 * 読み書きする先を決める（scripts/toc.js から使う）
 *
 * 優先: --file / --server / --plan（どれか 1 つ）→ 環境変数 TOC_FILE / TOC_SERVER（どちらか 1 つ）→ 目印。
 * TOC_SERVER があるときに --plan で計画を指したら、その計画は共有サーバーで扱う（サーバーがその計画を配っているかは
 * 読むときに確かめる）。共有している間に、手元の古い計画を黙って書き換えないため。
 * ここではファイルもネットワークも触らない（目印は呼ぶ側が渡す関数で探す）ので、規則を表の形でテストできる。
 */
'use strict';
const { planName, MARKER } = require('./plans');

const TARGET_FLAGS = ['file', 'server', 'plan'];
const VALUE_FLAGS = TARGET_FLAGS.concat(['today']);

/**
 * 引数から、読み書きする先などの指定を抜き出す。残りはコマンドに渡す。
 * 値のない指定（--plan だけ、--plan= など）は、ほかの先に黙って戻らないよう断る。
 * -> { flags, args, json, dry } | { reason }
 */
function parseArgs(argv) {
  const flags = {}, args = [];
  let json = false, dry = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { json = true; continue; }
    if (a === '--dry-run') { dry = true; continue; }
    const m = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(a);
    if (m && VALUE_FLAGS.includes(m[1])) {
      const v = m[2] !== undefined ? m[2] : argv[++i];
      if (v === undefined || v === '' || v.startsWith('--')) return { reason: '--' + m[1] + ' の値がありません。' };
      flags[m[1]] = v;
      continue;
    }
    args.push(a);
  }
  const given = TARGET_FLAGS.filter((k) => flags[k] !== undefined);
  if (given.length > 1) return { reason: given.map((k) => '--' + k).join(' と ') + ' は一緒に使えません。どれか 1 つにしてください。' };
  return { flags, args, json, dry };
}

const NO_TARGET = '読み書きする計画が決まりません。--plan <計画名> を付けてください（計画の一覧は plans）。' +
  '今いるフォルダから親へ向かって目印（' + MARKER + '）も探しましたが、ありませんでした。';

/**
 * @param o { flags, env, marker: () => null | { name } | { reason } }
 * @returns { kind: 'file', file } | { kind: 'server', url } | { kind: 'plan', name, server? } | { reason }
 */
function resolveTarget(o) {
  const flags = o.flags, env = o.env;
  if (flags.file) return { kind: 'file', file: flags.file };
  if (flags.server) return { kind: 'server', url: flags.server };
  if (flags.plan) {
    const p = planName(flags.plan);
    if (p.reason) return p;
    return env.TOC_SERVER ? { kind: 'plan', name: p.name, server: env.TOC_SERVER } : { kind: 'plan', name: p.name };
  }
  if (env.TOC_FILE && env.TOC_SERVER) return { reason: '環境変数 TOC_FILE と TOC_SERVER の両方が設定されています。どちらか一方にしてください。' };
  if (env.TOC_SERVER) return { kind: 'server', url: env.TOC_SERVER };
  if (env.TOC_FILE) return { kind: 'file', file: env.TOC_FILE };
  const m = o.marker();
  if (!m) return { reason: NO_TARGET };
  if (m.reason) return { reason: m.reason };
  return { kind: 'plan', name: m.name };
}

module.exports = { parseArgs, resolveTarget };
