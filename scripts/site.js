#!/usr/bin/env node
/*
 * 配るサイトのフォルダをつくる。Pages（共通のワークフロー）・Codespaces・手元（scripts/view.js）は、どれもこれでつくった
 * フォルダをそのまま配るので、どこで見ても同じものになる。
 *
 *   node scripts/site.js --out <フォルダ> [--config <設定ファイル>] [--plan-file <計画の JSON>]... [--today YYYY-MM-DD]
 *
 * <フォルダ>/index.html    見るだけのページ（1 ファイル版。scripts/build.js の bundle）
 * <フォルダ>/package.json  ツールの版（開いている画面が、新しい版を配ったことを見つけるため）
 * <フォルダ>/plans/        計画
 *   --config     イシューから組み立てる（scripts/github-plan.js）
 *   --plan-file  ファイル版の計画の JSON をそのまま置く（PM の計画を、チームに見るだけで見せる）。計画名はファイル名
 *
 * 終了コード: 0 成功 / 1 設定・計画・GitHub を読めない
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { bundle } = require('./build');
const githubPlan = require('./github-plan');
const { servedName } = require('./plans');
const { replaceFile } = require('./files');
const project = require('../src/domain/project');

const ROOT = path.join(__dirname, '..');

function fail(text) { const e = new Error(text); e.refusal = true; return e; }

function parseArgs(argv) {
  const o = { files: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' || a === '--config' || a === '--today') o[a.slice(2)] = argv[++i];
    else if (a === '--plan-file') o.files.push(argv[++i]);
    else throw fail('知らない引数です: ' + a);
  }
  if (!o.out) throw fail('使い方: node scripts/site.js --out <フォルダ> [--config <設定ファイル>] [--plan-file <計画の JSON>]...');
  return o;
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; }
}

/**
 * ファイル版の計画の JSON を plans/ に置く。中身は書き換えずに写す（ページが読み込みで直す）。
 * 読み込みで直すところは、組み立ての記録の警告（情報）に出す。-> 一覧に足す 1 件
 */
function placeFile(file, out, builtAt, env) {
  const n = servedName(path.basename(file));
  if (n.reason) throw fail(n.reason);
  let text, doc;
  const fixes = [];
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw fail('計画「' + file + '」を読めません: ' + e.message); }
  try { doc = project.normalize(JSON.parse(text), fixes); } catch (e) { throw fail('計画「' + file + '」を開けません: ' + e.message); }
  const warnings = fixes.map((f) => ({ level: 'info', text: '読み込みで直したところ: ' + f.text, issues: [] }));
  const server = (env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
  const actions = env.GITHUB_REPOSITORY ? server + '/' + env.GITHUB_REPOSITORY + '/actions' : null;
  write(path.join(out, 'plans', n.name + '.json'), text);
  write(path.join(out, 'plans', n.name + '.build.json'), { plan: n.name, source: 'file', repo: null, server, actions, builtAt, warnings, inferred: [], unestimated: [] });
  console.log('計画「' + n.name + '」: ' + file + ' をそのまま置きました（' + doc.tasks.length + ' 件）。');
  return { name: n.name, title: doc.project.name, repo: null, source: 'file', builtAt, tasks: doc.tasks.length, warnings: 0 };
}

/** deps.fetch: GitHub を読む fetch（テストで差し替える） */
async function main(argv, env, deps) {
  const o = parseArgs(argv);
  if (o.config) {
    await githubPlan.main(['--config', o.config, '--out', o.out].concat(o.today ? ['--today', o.today] : []), env, deps);
  }
  if (o.files.length) {
    const indexFile = path.join(o.out, 'plans', 'index.json');
    const index = (o.config && readJson(indexFile)) || { plans: [] };
    const builtAt = new Date().toISOString();
    for (const f of o.files) {
      const name = servedName(path.basename(f)).name;
      if (name && index.plans.some((q) => q.name === name)) throw fail('計画名「' + name + '」が 2 つあります（イシューから組み立てた計画か、ほかの --plan-file と重なっています）。');
      index.plans.push(placeFile(f, o.out, builtAt, env));
    }
    write(indexFile, { builtAt, plans: index.plans });
  }
  fs.mkdirSync(o.out, { recursive: true });
  replaceFile(path.join(o.out, 'index.html'), bundle('viewer'));
  replaceFile(path.join(o.out, 'package.json'), fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  console.log('見るだけのページ: ' + path.join(o.out, 'index.html'));
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).catch((e) => {
    console.error(e.refusal ? e.message : e.stack || e.message);
    process.exitCode = 1;
  });
}

module.exports = { main, parseArgs };
