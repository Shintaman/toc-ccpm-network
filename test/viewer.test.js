'use strict';
// 見るだけのページ（GitHub ビュー版）の部品: 計画の読み手、計画を読むサービス、右側のパネル、手元のサーバーの配り方
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const project = require('../src/domain/project');
const schedule = require('../src/domain/schedule');
const viewContext = require('../src/presentation/view-context');
const panel = require('../src/presentation/viewer-panel');
const { createPlanFeed } = require('../src/infrastructure/plan-feed');
const { createPlanReaderService } = require('../src/application/plan-reader-service');
const view = require('../scripts/view');

function fakeFetch(files) {
  const asked = [];
  const fetch = (url, opts) => {
    asked.push({ url, opts });
    if (!(url in files)) return Promise.resolve({ ok: false, status: 404 });
    const v = files[url];
    if (typeof v === 'number') return Promise.resolve({ ok: false, status: v });
    return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(v) });
  };
  return { fetch, asked };
}

test('計画の読み手: 一覧と計画を、キャッシュを使わずに読む。ないものは null', async () => {
  const f = fakeFetch({
    'plans/index.json': '{"plans":[{"name":"a"}]}',
    'plans/a.json': '{"schema":4}',
    'plans/a.build.json': '{"builtAt":"x"}'
  });
  const feed = createPlanFeed(f.fetch);
  assert.deepEqual(await feed.index(), { plans: [{ name: 'a' }] });
  assert.deepEqual(await feed.load('a'), { raw: { schema: 4 }, build: { builtAt: 'x' } });
  assert.ok(f.asked.every((x) => x.opts.cache === 'no-store'));
  assert.equal(await feed.load('b'), null);
});

test('計画の読み手: 読めない・壊れているときは理由つきで断る', async () => {
  const feed = createPlanFeed(fakeFetch({ 'plans/a.json': 500, 'plans/b.json': '{壊れ' }).fetch);
  await assert.rejects(feed.load('a'), /a\.json を読めませんでした（500）/);
  await assert.rejects(feed.load('b'), /b\.json が JSON として読めません/);
});

// ---------- 計画を読むサービス ----------
const plan = (name, extra) => Object.assign({ schema: project.SCHEMA, project: { name, updatedAt: '2026-10-24T00:00:00Z' }, members: [], tasks: [], links: [] }, extra);

function memoryFeed(store) {
  const waits = [];
  return {
    store, waits,
    index: () => Promise.resolve({ plans: Object.keys(store).map((name) => ({ name })) }),
    load: (name) => {
      const v = store[name];
      if (v && v.hold) return new Promise((resolve) => waits.push(() => resolve(v.value)));
      return Promise.resolve(v === undefined ? null : v);
    }
  };
}

test('サービス: 計画を開き、計画中の計算を今日の分だけ覚えておく', async () => {
  let day = '2026-10-26';
  const feed = memoryFeed({ a: { raw: plan('A'), build: { builtAt: 't1' } } });
  const s = createPlanReaderService({ feed, today: () => day });
  assert.deepEqual((await s.list()).map((p) => p.name), ['a']);
  const r = await s.open('a');
  assert.deepEqual(r, { ok: true, changed: true, name: 'a' });
  assert.equal(s.current().project.name, 'A');
  assert.equal(s.build().builtAt, 't1');
  const an = s.analysis();
  assert.equal(s.analysis(), an, '同じ日は計算し直さない');
  day = '2026-10-27';
  assert.notEqual(s.analysis(), an, '日付が変われば計算し直す');
});

test('サービス: 計画の中身が同じでも、見積のない作業の印が変われば changed にする（見積に 1 を書いたとき）', async () => {
  const feed = memoryFeed({ a: { raw: plan('A'), build: { builtAt: 't1', unestimated: [2] } } });
  const s = createPlanReaderService({ feed, today: () => '2026-10-26' });
  await s.open('a');
  feed.store.a = { raw: plan('A'), build: { builtAt: 't2', unestimated: [2] } };
  assert.equal((await s.refresh()).changed, false);
  feed.store.a = { raw: plan('A'), build: { builtAt: 't3', unestimated: [] } };
  assert.equal((await s.refresh()).changed, true);
  assert.deepEqual(s.build().unestimated, []);
});

test('サービス: 組み立て直しても中身が同じなら changed にしない（組み立ての記録だけ入れ替える）', async () => {
  const feed = memoryFeed({ a: { raw: plan('A'), build: { builtAt: 't1' } } });
  const s = createPlanReaderService({ feed, today: () => '2026-10-26' });
  await s.open('a');
  feed.store.a = { raw: plan('A', { project: { name: 'A', updatedAt: '2026-10-25T00:00:00Z' } }), build: { builtAt: 't2' } };
  const r = await s.refresh();
  assert.equal(r.changed, false);
  assert.equal(s.build().builtAt, 't2');
  feed.store.a = { raw: plan('A2'), build: null };
  assert.equal((await s.refresh()).changed, true);
  assert.equal(s.current().project.name, 'A2');
});

test('サービス: 切り替えに追い越された読み直しの結果は捨てる', async () => {
  const feed = memoryFeed({ a: { raw: plan('A'), build: null }, b: { raw: plan('B'), build: null } });
  const s = createPlanReaderService({ feed, today: () => '2026-10-26' });
  await s.open('a');
  feed.store.a = { hold: true, value: { raw: plan('A 改'), build: null } };
  const slow = s.refresh();      // a の読み直しが待ちに入る
  await s.open('b');             // その間に b へ切り替える
  feed.waits.forEach((go) => go());
  assert.equal((await slow).stale, true);
  assert.equal(s.name(), 'b');
  assert.equal(s.current().project.name, 'B', '前の計画で上書きしない');
});

test('サービス: 見つからない・新しい形式の計画は開かず、前の計画も残さない。新しい形式は 2 回目から again', async () => {
  const feed = memoryFeed({ a: { raw: plan('A'), build: null }, n: { raw: plan('N', { schema: project.SCHEMA + 1 }), build: null } });
  const s = createPlanReaderService({ feed, today: () => '2026-10-26' });
  await s.open('a');
  const missing = await s.open('x');
  assert.equal(missing.missing, true);
  assert.equal(s.current(), null);
  assert.equal(s.name(), 'x', '名前は覚えておき、組み立てられたら読み直しで開く');
  feed.store.x = { raw: plan('X'), build: null };
  assert.equal((await s.refresh()).ok, true);
  const first = await s.open('n');
  assert.deepEqual([first.newer, first.again], [true, false]);
  assert.equal(s.current(), null);
  assert.equal((await s.refresh()).again, true, '同じものを何度も知らせない');
  assert.deepEqual(await createPlanReaderService({ feed, today: () => '' }).refresh(), { ok: false, none: true });
});

// ---------- パネル ----------
function sampleCtx() {
  const doc = project.normalize({
    schema: 4,
    project: { name: '計画', startDate: '2026-10-26' },
    members: [{ id: 'sato', name: 'sato' }],
    tasks: [
      { id: 'o/r#1', no: 1, title: 'ゴール', kind: 'goal', objective: '目的', deliverables: ['成果物'], successCriteria: [{ text: '基準', met: true }] },
      { id: 'o/r#2', no: 2, title: '作業', kind: 'task', duration: 2, status: 'doing', ownerId: 'sato' }
    ],
    links: [{ from: 'o/r#2', to: 'o/r#1' }]
  });
  const an = schedule.analyze(doc, { today: '2026-10-26' });
  return viewContext.createViewContext(doc, an, null, '2026-10-26', null);
}

test('パネル: 入力欄を持たず、イシューへのリンクと推し量った印を出す', () => {
  const ctx = sampleCtx();
  const build = { repo: 'o/r', server: 'https://ghe.example.com', inferred: [2], warnings: [{ level: 'warn', text: '#2 に見積がありません', issues: [2] }], builtAt: '2026-10-26T00:00:00Z' };
  const task = panel.taskPanel(ctx, ctx.task('o/r#2'), build);
  assert.doesNotMatch(task, /<input|<textarea|<select/);
  assert.match(task, /href="https:\/\/ghe\.example\.com\/o\/r\/issues\/2"/);
  assert.match(task, /推し量った/);
  const goal = panel.taskPanel(ctx, ctx.task('o/r#1'), build);
  assert.match(goal, /目的/);
  assert.match(goal, /1 \/ 1 満たした/);
  const top = panel.projectPanel(ctx, build);
  assert.doesNotMatch(top, /<input|<textarea|<select/);
  assert.match(top, /<a href="https:\/\/ghe\.example\.com\/o\/r\/issues\/2"[^>]*>#2<\/a>/, '警告の番号はイシューへのリンク');
  assert.match(top, /data-cmd="export"/);
});

test('パネル: 見積のない作業は「見積なし」と出し、残りを書いていなければ仮の値と添える。記録の番号は作業の id にする', () => {
  const doc = project.normalize({
    schema: 4, project: { name: '計画', startDate: '2026-10-26' }, members: [],
    tasks: [
      { id: 'o/r#1', no: 1, title: 'ゴール', kind: 'goal' },
      { id: 'o/r#2', no: 2, title: '作業中', kind: 'task', duration: 1, status: 'doing' },
      { id: 'o/r#3', no: 3, title: '見積あり', kind: 'task', duration: 2 }
    ],
    links: [{ from: 'o/r#2', to: 'o/r#1' }, { from: 'o/r#3', to: 'o/r#1' }]
  });
  const build = { repo: 'o/r', unestimated: [1, 2] };
  const ids = panel.unestimatedIds(doc, build);
  assert.deepEqual(ids, ['o/r#1', 'o/r#2']);
  assert.deepEqual(panel.unestimatedIds(doc, { source: 'file', unestimated: [2] }), [], 'ファイル版の計画はいつも見積がある');
  assert.deepEqual(panel.unestimatedIds(doc, { repo: 'o/r' }), [], 'この項目がない古い記録');
  const an = schedule.analyze(doc, { today: '2026-10-26' });
  const ctx = viewContext.createViewContext(doc, an, null, '2026-10-26', null, { unestimated: ids });
  assert.equal(ctx.unestimated('o/r#1'), false, 'ゴールは見積を持たないので、作業だけに絞る');
  assert.equal(ctx.unestimated('o/r#3'), false);
  const h = panel.taskPanel(ctx, ctx.task('o/r#2'), build);
  assert.ok(h.includes('<dt>見積</dt><dd><span class="no-est" title="見積がないので、1 日として計算しています">見積なし</span></dd>'));
  assert.ok(h.includes('<dt>残り</dt><dd><span class="guessed" title="見積がないので、1 日として計算しています">1日</span></dd>'), '仮の残りは薄く、説明は title だけ');
  const written = Object.assign({}, ctx.task('o/r#2'), { remaining: 2 });
  assert.match(panel.taskPanel(ctx, written, build), /<dt>残り<\/dt><dd>2日<\/dd>/, '残りを書いていれば本物の値');
  assert.match(panel.taskPanel(ctx, ctx.task('o/r#3'), build), /<dt>見積<\/dt><dd>2日<\/dd>/);
});

test('パネル: ファイル版の計画を置いたときは、PM の計画を見るだけの画面と説明する', () => {
  const ctx = sampleCtx();
  const top = panel.projectPanel(ctx, { source: 'file', repo: null, warnings: [], builtAt: '2026-10-26T00:00:00Z' });
  assert.match(top, /PM がファイル版で進めている計画/);
  assert.doesNotMatch(top, /GitHub のイシューから組み立てた/);
  assert.doesNotMatch(top, /正本はイシューから/);
  assert.match(top, /data-cmd="export"/);
  const t = Object.assign({}, ctx.task('o/r#2'), { note: 'チケット: https://jira.example.com/browse/P-1\n<b>手順</b>は別紙' });
  const task = panel.taskPanel(ctx, t, { source: 'file', inferred: [] });
  assert.match(task, /href="https:\/\/jira\.example\.com\/browse\/P-1"[^>]*>チケットを開く/);
  assert.match(task, /&lt;b&gt;手順&lt;\/b&gt;は別紙/, 'メモはエスケープして出す');
  assert.doesNotMatch(task, /GitHub のイシューで/);
  assert.doesNotMatch(panel.taskPanel(ctx, Object.assign({}, t, { note: 'チケット: javascript:alert(1)' }), { source: 'file' }), /href="javascript/);
  assert.doesNotMatch(panel.taskPanel(ctx, t, { repo: 'o/r' }), /チケットを開く/, 'イシューから組み立てた計画はメモを出さない');
  assert.match(panel.taskPanel(ctx, t, { source: 'file', server: 'https://ghe.example.com' }), /href="https:\/\/ghe\.example\.com\/o\/r\/issues\/2"[^>]*>GitHub でイシューを開く/,
    'イシューから書き出した作業（ID が o/r#2）は、ファイル版の計画でもイシューを開ける');
});

test('パネル: 組み立ての記録がなくても描ける（リンクは出さない）', () => {
  const ctx = sampleCtx();
  assert.doesNotMatch(panel.taskPanel(ctx, ctx.task('o/r#2'), null), /href=/);
  assert.ok(panel.projectPanel(ctx, null));
});

test('パネル: 警告の文は、エスケープした記号やほかのリポジトリの番号をリンクにしない', () => {
  const build = { repo: 'o/r' };
  const quoted = panel.linkify("#2 「Don't stop」", build, [2]);
  assert.match(quoted, /Don&#39;t stop/, '\' のエスケープ（&#39;）は #39 のリンクにならない');
  assert.equal((quoted.match(/<a /g) || []).length, 1);
  const other = panel.linkify('#5 はほかのリポジトリのイシュー（o/other#2）を待っています', build, [5]);
  assert.match(other, /issues\/5/);
  assert.doesNotMatch(other, /issues\/2/);
  assert.equal(panel.linkify('#3 と #4', build, [3]), '<a href="https://github.com/o/r/issues/3" target="_blank" rel="noopener">#3</a> と #4', '警告が指す番号だけ');
  assert.match(panel.linkify('<b>#1</b>', build), /^&lt;b&gt;<a /);
});

test('パネル: http(s) でないサーバーや、形のおかしいリポジトリはリンクにしない', () => {
  assert.equal(panel.issueUrl({ repo: 'o/r', server: 'javascript:alert(1)//' }, 2), null);
  assert.equal(panel.issueUrl({ repo: 'o/r"><x', server: 'https://github.com' }, 2), null);
  assert.equal(panel.issueUrl({ repo: 'o/r', server: 'https://ghe.example.com/' }, 2), 'https://ghe.example.com/o/r/issues/2');
  const top = panel.projectPanel(sampleCtx(), { repo: 'o/r', actions: 'javascript:alert(1)', warnings: [], builtAt: 'x' });
  assert.doesNotMatch(top, /javascript:/);
});

// ---------- 手元のサーバー ----------
test('手元のサーバー: サイトのフォルダのページ・版・plans/ の計画だけを配る', () => {
  const dir = path.join('C:', 'site');
  assert.equal(view.resolve('/', dir), path.join(dir, 'index.html'));
  assert.equal(view.resolve('/index.html', dir), path.join(dir, 'index.html'));
  assert.equal(view.resolve('/package.json', dir), path.join(dir, 'package.json'));
  assert.equal(view.resolve('/plans/a.json', dir), path.join(dir, 'plans', 'a.json'));
  assert.equal(view.resolve('/plans/a.build.json', dir), path.join(dir, 'plans', 'a.build.json'));
  assert.equal(view.resolve('/plans/index.json', dir), path.join(dir, 'plans', 'index.json'));
  assert.equal(view.resolve('/plans/%E8%A8%88%E7%94%BB.json', dir), path.join(dir, 'plans', '計画.json'), '日本語の計画名');
  assert.equal(view.resolve('/plans/..%2F..%2Fsecret.json', dir), null, 'plans/ の外は指させない');
  assert.equal(view.resolve('/plans/..%5Csecret.json', dir), null);
  assert.equal(view.resolve('/plans/.hidden.json', dir), null);
  assert.equal(view.resolve('/plans/%E0.json', dir), null, '読めない % は断る');
  assert.equal(view.resolve('/viewer.html', dir), null, 'ビルドしていない画面は配らない（Pages と同じものだけ）');
  assert.equal(view.resolve('/src/presentation/viewer-panel.js', dir), null);
  assert.equal(view.resolve('/scripts/view.js', dir), null);
  assert.throws(() => view.parseArgs([]), /使い方/);
});

test('手元のサーバー: 手元の名前で来た要求だけに答える（DNS rebinding よけ）', () => {
  assert.ok(view.localHost('localhost:8090', 8090));
  assert.ok(view.localHost('127.0.0.1:8090', 8090));
  assert.ok(!view.localHost('evil.example.com:8090', 8090));
  assert.ok(!view.localHost('localhost:9999', 8090));
  assert.ok(!view.localHost(undefined, 8090));
  const cs = { CODESPACE_NAME: 'my-space', GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN: 'app.github.dev' };
  assert.ok(view.localHost('my-space-8090.app.github.dev', 8090, cs), 'Codespaces の転送の名前');
  assert.ok(!view.localHost('other-8090.app.github.dev', 8090, cs));
  assert.ok(!view.localHost('my-space-9999.app.github.dev', 8090, cs), 'ポートが違う');
  assert.ok(!view.localHost('my-space-8090.app.github.dev', 8090, {}), 'Codespaces の外では答えない');
});
