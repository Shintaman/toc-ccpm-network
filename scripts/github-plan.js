#!/usr/bin/env node
/*
 * GitHub のイシューから計画の JSON を組み立てる（docs/github-format.md）。共通のワークフロー
 * （.github/workflows/publish.yml）が Actions で動かす。toc-ccpm-network コマンドとは別の入口で、
 * GitHub を読むのはこのファイルだけ。書き込みはしない。
 *
 * 使い方: GH_TOKEN=<読むだけのトークン> node scripts/github-plan.js --config <設定ファイル> --out <出力先のフォルダ>
 * 手元で試すなら GH_TOKEN=$(gh auth token)。
 *
 * 出力: <出力先>/plans/<計画名>.json（計画の JSON）、<計画名>.build.json（組み立てた時刻と警告）、index.json（計画の一覧）
 * 終了コード: 0 成功 / 1 設定や GitHub を読めない
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { assemble, planLabel } = require('../src/github/issue-plan');
const { servedName } = require('./plans');
const { replaceFile } = require('./files');

const API = process.env.GITHUB_GRAPHQL_URL || 'https://api.github.com/graphql';

const QUERY = `
query($owner: String!, $name: String!, $label: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, labels: [$label], states: [OPEN, CLOSED], orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title state stateReason createdAt closedAt body
        labels(first: 50) { nodes { name } }
        assignees(first: 10) { nodes { login } }
        blockedBy(first: 100) { nodes { number repository { nameWithOwner } } }
        subIssuesSummary { completed }
        linkedBranches(first: 1) { totalCount }
        closedByPullRequestsReferences(first: 1, includeClosedPrs: true) { totalCount }
      }
    }
  }
}`;

function fail(text) { const e = new Error(text); e.refusal = true; return e; }

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config' || a === '--out' || a === '--today') o[a.slice(2)] = argv[++i];
    else throw fail('知らない引数です: ' + a);
  }
  if (!o.config || !o.out) throw fail('使い方: node scripts/github-plan.js --config <設定ファイル> --out <出力先のフォルダ>');
  return o;
}

/** 設定ファイル（JSON）を読む。-> [{ name, repo, title, bufferRatio, startDate, nonWorking }] */
function readConfig(file, env) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw fail('設定ファイル「' + file + '」を読めません: ' + e.message);
  }
  const plans = Array.isArray(raw && raw.plans) ? raw.plans : [];
  if (!plans.length) throw fail('設定ファイルに計画（plans）がありません。');
  const seen = new Set();
  return plans.map((p) => {
    const n = servedName(p && p.name);
    if (n.reason) throw fail(n.reason);
    if (seen.has(n.name)) throw fail('計画名「' + n.name + '」が設定ファイルに 2 つあります。');
    seen.add(n.name);
    const repo = (p.repo || env.GITHUB_REPOSITORY || '').trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw fail('計画「' + n.name + '」の読むリポジトリ（repo: "持ち主/名前"）がありません。');
    return { name: n.name, repo, title: p.title, bufferRatio: p.bufferRatio, startDate: p.startDate, nonWorking: p.nonWorking };
  });
}

async function graphql(fetch, token, query, variables) {
  const res = await fetch(API, {
    method: 'POST',
    headers: { authorization: 'bearer ' + token, 'content-type': 'application/json', 'user-agent': 'toc-ccpm-network' },
    body: JSON.stringify({ query, variables })
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body || body.errors) {
    const why = body && body.errors ? body.errors.map((e) => e.message).join(' / ') : 'HTTP ' + res.status;
    throw fail('GitHub を読めません: ' + why);
  }
  return body.data;
}

/** 計画のラベルが付いたイシューを読み、1 件ごとの項目にする（docs/github-format.md の 1 段め） */
async function readItems(fetch, token, plan) {
  const [owner, name] = plan.repo.split('/');
  const items = [];
  let after = null;
  do {
    const data = await graphql(fetch, token, QUERY, { owner, name, label: planLabel(plan.name), after });
    if (!data.repository) throw fail('リポジトリ「' + plan.repo + '」を読めません（トークンに読む権限があるか確かめてください）。');
    const page = data.repository.issues;
    for (const n of page.nodes) {
      items.push({
        number: n.number, title: n.title, state: n.state, stateReason: n.stateReason,
        createdAt: n.createdAt, closedAt: n.closedAt, body: n.body,
        labels: n.labels.nodes.map((l) => l.name),
        assignees: n.assignees.nodes.map((a) => a.login),
        blockedBy: n.blockedBy.nodes.map((b) => ({ number: b.number, repo: b.repository.nameWithOwner })),
        subIssuesCompleted: n.subIssuesSummary ? n.subIssuesSummary.completed : 0,
        linkedBranches: n.linkedBranches.totalCount,
        linkedPullRequests: n.closedByPullRequestsReferences.totalCount
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);
  return items;
}

/** 書き出す（同じ名前のファイルは置き換える。書きかけを残さない） */
function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  replaceFile(file, JSON.stringify(value, null, 2) + '\n');
}

const MARK = { bad: '問題', warn: '注意', info: '情報' };

/** deps.fetch: GitHub を読む fetch（テストで差し替える。既定は Node の fetch） */
async function main(argv, env, deps) {
  const fetch = (deps && deps.fetch) || globalThis.fetch;
  const o = parseArgs(argv);
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token) throw fail('GitHub を読むトークンがありません（GH_TOKEN）。');
  const plans = readConfig(o.config, env);
  const builtAt = new Date().toISOString();
  // 画面がイシューと Actions の画面へ飛ぶための場所（GHE ではサーバーが違う）
  const server = (env.GITHUB_SERVER_URL || 'https://github.com').replace(/\/+$/, '');
  const actions = env.GITHUB_REPOSITORY ? server + '/' + env.GITHUB_REPOSITORY + '/actions' : null;
  const today = o.today || new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
  const index = [];
  for (const plan of plans) {
    const items = await readItems(fetch, token, plan);
    const { doc, warnings, inferred, unestimated } = assemble(items, plan, { today, builtAt });
    const dir = path.join(o.out, 'plans');
    write(path.join(dir, plan.name + '.json'), doc);
    write(path.join(dir, plan.name + '.build.json'), { plan: plan.name, source: 'issues', repo: plan.repo, server, actions, builtAt, warnings, inferred, unestimated });
    index.push({ name: plan.name, title: doc.project.name, repo: plan.repo, source: 'issues', builtAt, tasks: doc.tasks.length, warnings: warnings.filter((w) => w.level !== 'info').length });
    console.log('計画「' + plan.name + '」: ' + plan.repo + ' のイシュー ' + doc.tasks.length + ' 件から組み立てました。');
    for (const w of warnings) console.log('  ' + MARK[w.level] + ': ' + w.text);
  }
  write(path.join(o.out, 'plans', 'index.json'), { builtAt, plans: index });
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary(index, o.out));
}

/**
 * 文の中の「#番号」を、そのリポジトリのイシューへの Markdown のリンクにする。
 * 「o/other#2」のように前に名前が付いた番号は、ほかのリポジトリなのでそのままにする
 */
function linkIssues(text, base) {
  return text.replace(/(^|[^\w/.-])#(\d+)/g, (m, pre, n) => pre + '[#' + n + '](' + base + n + ')');
}

/** Actions の実行の画面に出す要約（計画ごとの件数と警告。警告はイシューへのリンク付き） */
function summary(index, out) {
  const lines = ['## 組み立てた計画', ''];
  for (const p of index) {
    const build = JSON.parse(fs.readFileSync(path.join(out, 'plans', p.name + '.build.json'), 'utf8'));
    lines.push('### ' + p.title + '（' + p.name + '）', '', p.repo + ' のイシュー ' + p.tasks + ' 件', '');
    for (const w of build.warnings) {
      lines.push('- ' + MARK[w.level] + ': ' + linkIssues(w.text, (build.server || 'https://github.com') + '/' + p.repo + '/issues/'));
    }
    if (!build.warnings.length) lines.push('- 警告はありません。');
    lines.push('');
  }
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).catch((e) => {
    console.error(e.refusal ? e.message : e.stack || e.message);
    process.exitCode = 1;
  });
}

module.exports = { main, readConfig, parseArgs, linkIssues };
