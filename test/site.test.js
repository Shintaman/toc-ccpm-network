'use strict';
// 配るサイトのフォルダ（scripts/site.js）: イシューから組み立てて書いたものを、見るだけのページの読み手がそのまま読めるか（往復）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const site = require('../scripts/site');
const view = require('../scripts/view');
const { createPlanFeed } = require('../src/infrastructure/plan-feed');
const { createPlanReaderService } = require('../src/application/plan-reader-service');

const node = (number, o) => Object.assign({
  number, title: 'T' + number, state: 'OPEN', stateReason: null, createdAt: '2026-10-01T00:00:00Z', closedAt: null, body: '',
  labels: { nodes: [{ name: '計画:p' }] }, assignees: { nodes: [{ login: 'sato' }] }, blockedBy: { nodes: [] },
  subIssuesSummary: { completed: 0 }, linkedBranches: { totalCount: 0 }, closedByPullRequestsReferences: { totalCount: 0 }
}, o);

/** GitHub の GraphQL の代わり。1 ページで返す */
function fakeGitHub(nodes) {
  const asked = [];
  const fetch = (url, opts) => {
    asked.push(JSON.parse(opts.body).variables);
    const data = { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ data }) });
  };
  return { fetch, asked };
}

/** 手元のサーバー（view.js）と同じ配り方で、サイトのフォルダを fetch として読む */
function serveFolder(dir) {
  return (url) => {
    const file = view.resolve('/' + url, dir);
    if (!file || !fs.existsSync(file)) return Promise.resolve({ ok: false, status: 404 });
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(fs.readFileSync(file, 'utf8')) });
  };
}

test('サイト: ページ・版・計画を書き、見るだけのページの読み手でそのまま開ける', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-site-'));
  const config = path.join(dir, 'toc-ccpm.json');
  fs.writeFileSync(config, JSON.stringify({ plans: [{ name: 'p', repo: 'o/r', title: '計画', startDate: '2026-10-05' }] }));
  const out = path.join(dir, 'site');
  const gh = fakeGitHub([
    node(1, { title: 'ゴール', labels: { nodes: [{ name: '計画:p' }, { name: '種類:ゴール' }] }, blockedBy: { nodes: [{ number: 2, repository: { nameWithOwner: 'o/r' } }] } }),
    node(2, { title: '作業', body: '## 計画（TOC-CCPM）\n<!-- toc-ccpm -->\n- 見積: 2\n<!-- /toc-ccpm -->' }),
    node(3, { title: '見積のない作業' })
  ]);
  const log = console.log; console.log = () => {};
  try {
    await site.main(['--config', config, '--out', out, '--today', '2026-10-05'], { GH_TOKEN: 't', GITHUB_REPOSITORY: 'o/dash' }, { fetch: gh.fetch });
  } finally { console.log = log; }
  assert.deepEqual(gh.asked.map((v) => [v.owner, v.name, v.label]), [['o', 'r', '計画:p']]);

  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.match(html, /<body[^>]*mode-view/, '見るだけのページ（1 ファイル版）');
  assert.doesNotMatch(html, /<script src=/, 'ほかのファイルを読まずに開ける');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8')).version, require('../package.json').version);

  const reader = createPlanReaderService({ feed: createPlanFeed(serveFolder(out), 'plans/'), today: () => '2026-10-05' });
  assert.deepEqual((await reader.list()).map((p) => p.name), ['p']);
  assert.equal((await reader.open('p')).ok, true);
  assert.deepEqual(reader.current().tasks.map((t) => t.title).sort(), ['ゴール', '作業', '見積のない作業']);
  assert.equal(reader.current().links.length, 1, 'blocked by がつながりになる');
  assert.equal(reader.build().actions, 'https://github.com/o/dash/actions');
  assert.deepEqual(reader.build().unestimated, [3], '見積のない作業の番号が、組み立ての記録を通って届く（ゴールは数えない）');
  assert.ok(reader.analysis(), '計画中の計算ができる');
});

test('サイト: 設定ファイルを渡さなければ、ページと版だけを書く（計画は組み立てない）', async () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'toc-site-')), 'site');
  const log = console.log; console.log = () => {};
  try { await site.main(['--out', out], {}, { fetch: () => { throw new Error('GitHub を読まない'); } }); } finally { console.log = log; }
  assert.deepEqual(fs.readdirSync(out).sort(), ['index.html', 'package.json']);
  assert.throws(() => site.parseArgs([]), /使い方/);
  assert.throws(() => site.parseArgs(['--out', 'x', '--port', '1']), /知らない引数/);
});

test('サイト: ファイル版の計画をそのまま置く。確定した計画は、見るだけのページでも実行中の計算になる', async () => {
  const project = require('../src/domain/project');
  const schedule = require('../src/domain/schedule');
  const baseline = require('../src/domain/baseline');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-site-'));
  const doc = project.normalize({
    schema: project.SCHEMA, project: { name: 'PM の計画', startDate: '2026-10-05' }, members: [{ id: 'sato', name: '佐藤' }],
    tasks: [{ id: 'g', no: 1, title: 'ゴール', kind: 'goal' }, { id: 'a', no: 2, title: '作業', kind: 'task', duration: 3, ownerId: 'sato' }],
    links: [{ from: 'a', to: 'g' }]
  });
  baseline.commit(doc, baseline.create(doc, schedule.analyze(doc, { today: '2026-10-05' }), '2026-10-05'));
  const file = path.join(dir, 'release.json');
  fs.writeFileSync(file, JSON.stringify(doc));
  const out = path.join(dir, 'site');
  const log = console.log; console.log = () => {};
  try { await site.main(['--plan-file', file, '--out', out], { GITHUB_REPOSITORY: 'o/plans' }, { fetch: () => { throw new Error('GitHub を読まない'); } }); } finally { console.log = log; }

  assert.equal(fs.readFileSync(path.join(out, 'plans', 'release.json'), 'utf8'), JSON.stringify(doc), '中身は書き換えずに写す');
  const reader = createPlanReaderService({ feed: createPlanFeed(serveFolder(out), 'plans/'), today: () => '2026-10-06' });
  assert.deepEqual((await reader.list()).map((p) => [p.name, p.title, p.source]), [['release', 'PM の計画', 'file']]);
  assert.equal((await reader.open('release')).ok, true);
  assert.equal(reader.build().source, 'file');
  assert.deepEqual(reader.build().unestimated, [], 'ファイル版の計画はいつも見積がある');
  assert.equal(reader.build().actions, 'https://github.com/o/plans/actions');
  assert.equal(reader.analysis().mode, 'execution', 'バッファの減り方まで見せる');
});

test('サイト: 置く計画の名前を確かめる（配るファイルとぶつかる名前・重なる名前・開けない計画は断る）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-site-'));
  const good = path.join(dir, 'a.json');
  fs.writeFileSync(good, JSON.stringify({ schema: 4, project: { name: 'A' }, members: [], tasks: [], links: [] }));
  const run = (args) => {
    const log = console.log; console.log = () => {};
    return site.main(args.concat('--out', path.join(dir, 'site')), {}).finally(() => { console.log = log; });
  };
  fs.writeFileSync(path.join(dir, 'index.json'), fs.readFileSync(good));
  await assert.rejects(run(['--plan-file', path.join(dir, 'index.json')]), /ぶつかります/);
  await assert.rejects(run(['--plan-file', good, '--plan-file', good]), /2 つあります/);
  fs.writeFileSync(path.join(dir, 'b.json'), '{"tasks": "x"}');
  await assert.rejects(run(['--plan-file', path.join(dir, 'b.json')]), /開けません/);
  await assert.rejects(run(['--plan-file', path.join(dir, 'none.json')]), /読めません/);
});
