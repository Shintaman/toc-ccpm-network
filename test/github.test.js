'use strict';
// GitHub のイシューから計画の JSON を組み立てる（docs/github-format.md）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseBlock, assemble, plansOf } = require('../src/github/issue-plan');
const { readConfig, linkIssues } = require('../scripts/github-plan');

const REPO = 'o/r';
const PLAN = { name: 'p', repo: REPO, title: '計画', startDate: '2026-10-05' };
const block = (lines) => '説明\n\n## 計画（TOC-CCPM）\n<!-- toc-ccpm -->\n' + lines.join('\n') + '\n<!-- /toc-ccpm -->\nあとがき';
const issue = (number, o) => Object.assign({
  number, title: 'T' + number, state: 'OPEN', stateReason: null, createdAt: '2026-10-01T00:00:00Z', closedAt: null,
  labels: ['計画:p'], assignees: [], body: '', blockedBy: [], subIssuesCompleted: 0, linkedBranches: 0, linkedPullRequests: 0
}, o);
const build = (items, plan) => assemble(items, plan || PLAN, { today: '2026-10-05', builtAt: '2026-10-05T00:00:00Z' });
const task = (r, n) => r.doc.tasks.find((t) => t.no === n);
const texts = (r) => r.warnings.map((w) => w.text);

test('parseBlock: ODSC と日数を読み、ブロックの外は読まない', () => {
  const b = parseBlock(block([
    '- 見積: 3', '- 残り：1.5日',
    '### 目的', '出荷を早める', '手入力をなくす',
    '### 成果物', '- システム', '- マニュアル',
    '### 成功の基準', '- [ ] 1 週間回った', '- [x] ログインできた'
  ]) + '\n- 見積: 9');
  assert.equal(b.found, true);
  assert.deepEqual(b.numbers, { duration: 3, remaining: 1.5 });
  assert.equal(b.objective, '出荷を早める\n手入力をなくす');
  assert.deepEqual(b.deliverables, ['システム', 'マニュアル']);
  assert.deepEqual(b.successCriteria, [{ text: '1 週間回った', met: false }, { text: 'ログインできた', met: true }]);
  assert.deepEqual(b.problems, []);
});

test('parseBlock: 読めない行・終わりのないブロックを知らせる', () => {
  assert.deepEqual(parseBlock('本文だけ'), { found: false, objective: '', deliverables: [], successCriteria: [], numbers: {}, problems: [] });
  assert.match(parseBlock('<!-- toc-ccpm -->\n- 見積: 3').problems[0], /終わり/);
  const b = parseBlock(block(['- 見積: 三日', 'メモ', '### 背景']));
  assert.equal(b.numbers.duration, undefined);
  assert.equal(b.problems.length, 3);
});

test('plansOf: 計画のラベル（全角のコロンも）だけを拾う', () => {
  assert.deepEqual(plansOf(['計画:a', '計画：b', '種類:ゴール', 'bug']), ['a', 'b']);
});

test('assemble: 番号・種類・担当・つながり・日数をイシューから組み立てる', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], assignees: ['x'], body: block(['### 目的', '目的の文', '### 成功の基準', '- [x] できた']) }),
    issue(3, { labels: ['計画:p', '種類:マイルストーン'], blockedBy: [{ number: 5, repo: REPO }] }),
    issue(5, { assignees: ['sato', 'tanaka'], body: block(['- 見積: 2', '- 残り: 1']), linkedPullRequests: 1 }),
    issue(7, { state: 'CLOSED', stateReason: 'COMPLETED', closedAt: '2026-10-03T16:00:00Z', assignees: ['sato'], body: block(['- 見積: 1']) }),
    issue(8, { labels: ['bug'] })
  ]);
  const doc = r.doc;
  assert.deepEqual(doc.tasks.map((t) => t.no), [1, 3, 5, 7], 'ラベルのないイシューは入れない');
  assert.equal(task(r, 1).kind, 'goal');
  assert.equal(task(r, 1).ownerId, null, 'ゴールは担当を持たない');
  assert.equal(task(r, 1).objective, '目的の文');
  assert.deepEqual(task(r, 1).successCriteria, [{ text: 'できた', met: true }]);
  assert.equal(task(r, 3).kind, 'milestone');
  assert.equal(task(r, 5).id, 'o/r#5');
  assert.equal(task(r, 5).status, 'doing', 'PR がつながった作業は作業中と推し量る');
  assert.deepEqual(r.inferred, [5], '推し量った作業は画面で印を付けられるよう番号を返す');
  assert.equal(task(r, 5).duration, 2);
  assert.equal(task(r, 5).remaining, 1);
  assert.equal(task(r, 5).ownerId, 'sato', '担当が 2 人なら 1 人め');
  assert.equal(task(r, 7).status, 'done');
  assert.equal(task(r, 7).finishedOn, '2026-10-04', '閉じた日時は日本時間の日付');
  assert.deepEqual(doc.members, [{ id: 'sato', name: 'sato', ref: null }]);
  assert.deepEqual(doc.links, [{ from: 'o/r#5', to: 'o/r#3' }]);
  assert.equal(doc.project.name, '計画');
  assert.equal(doc.project.lastNo, 7);
  assert.equal(doc.project.baseline, null);
  assert.ok(texts(r).some((t) => /担当が 2 人以上/.test(t)));
  assert.ok(texts(r).some((t) => /推し量った/.test(t)));
});

test('assemble: not planned で閉じたイシューは外し、つながりも外す', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], blockedBy: [{ number: 2, repo: REPO }, { number: 4, repo: REPO }] }),
    issue(2, { state: 'CLOSED', stateReason: 'NOT_PLANNED', body: block(['- 見積: 1']) }),
    issue(4, { body: block(['- 見積: 1']), assignees: ['a'] })
  ]);
  assert.deepEqual(r.doc.tasks.map((t) => t.no), [1, 4]);
  assert.deepEqual(r.doc.links, [{ from: 'o/r#4', to: 'o/r#1' }]);
  assert.ok(texts(r).some((t) => /#2 は計画から外れた/.test(t)));
});

test('assemble: 計画の外・ほかのリポジトリを待つつながりは入れずに警告する', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], blockedBy: [{ number: 9, repo: REPO }, { number: 2, repo: 'o/other' }] })
  ]);
  assert.deepEqual(r.doc.links, []);
  assert.ok(texts(r).some((t) => /計画に入っていない #9/.test(t)));
  assert.ok(texts(r).some((t) => /o\/other#2/.test(t)));
});

test('assemble: 見積のない作業は 1 日とし、前提の欠けとして警告する（完了した作業と、残りを書いた作業中の作業は除く）', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], blockedBy: [2, 3, 4, 5].map((number) => ({ number, repo: REPO })) }),
    issue(2, { assignees: ['a'] }),
    issue(3, { assignees: ['a'], state: 'CLOSED', stateReason: 'COMPLETED', closedAt: '2026-10-02T00:00:00Z' }),
    issue(4, { assignees: ['a'], linkedPullRequests: 1, body: block(['- 残り: 3']) }),
    issue(5, { assignees: ['a'], linkedPullRequests: 1 })
  ]);
  assert.equal(task(r, 2).duration, 1);
  assert.equal(task(r, 4).remaining, 3, '見積がなくても、作業中の残りは読む');
  const w = r.warnings.find((x) => /見積のない作業/.test(x.text));
  assert.deepEqual(w.issues, [2, 5]);
  assert.deepEqual(r.unestimated, [2, 3, 4, 5], '見るだけのページで出し分けられるよう、1 日を入れた作業は状態によらず番号を返す');
});

test('assemble: 遠回りでも届くつながりは、外し方（どのイシューの blocked by か）を添えて警告する', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], blockedBy: [{ number: 2, repo: REPO }, { number: 3, repo: REPO }] }),
    issue(2, { assignees: ['a'], blockedBy: [{ number: 3, repo: REPO }] }),
    issue(3, { assignees: ['a'] })
  ]);
  const w = r.warnings.find((x) => /なくても同じ/.test(x.text));
  assert.equal(w.text, '#3 → #1 は #3 → #2 → #1 を通っても届くので、なくても同じです。#1 の blocked by から #3 を外してください。');
  assert.deepEqual(w.issues, [1, 3]);
  assert.equal(r.doc.links.length, 3, 'つながりは読んだまま（組み立ては外さない）');
});

test('assemble: 画面と同じ計算の警告（循環・担当なし）を、イシューの番号付きで出す', () => {
  const r = build([
    issue(1, { labels: ['計画:p', '種類:ゴール'], blockedBy: [{ number: 2, repo: REPO }] }),
    issue(2, { body: block(['- 見積: 1']), blockedBy: [{ number: 3, repo: REPO }] }),
    issue(3, { body: block(['- 見積: 1']), blockedBy: [{ number: 2, repo: REPO }] })
  ]);
  const cycle = r.warnings.find((x) => /循環/.test(x.text));
  assert.ok(cycle);
  assert.deepEqual(cycle.issues.sort(), [2, 3]);
});

test('assemble: 開始日がなければ、いちばん古いイシューを作った日（日本時間）にする', () => {
  const r = build([issue(1, { createdAt: '2026-09-30T20:00:00Z', labels: ['計画:p', '種類:ゴール'] })], { name: 'p', repo: REPO });
  assert.equal(r.doc.project.startDate, '2026-10-01');
  assert.equal(r.doc.project.name, 'p', '題名がなければ計画名');
});

test('readConfig: 計画名とリポジトリを確かめる', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-gh-'));
  const f = path.join(dir, 'c.json');
  const read = (v, env) => { fs.writeFileSync(f, JSON.stringify(v)); return readConfig(f, env || {}); };
  assert.deepEqual(read({ plans: [{ name: 'a' }] }, { GITHUB_REPOSITORY: 'o/r' })[0].repo, 'o/r', 'repo がなければ動いているリポジトリ');
  assert.throws(() => read({ plans: [] }), /計画（plans）がありません/);
  assert.throws(() => read({ plans: [{ name: 'a/b', repo: 'o/r' }] }), /使えません/);
  assert.throws(() => read({ plans: [{ name: 'a', repo: 'o/r' }, { name: 'a', repo: 'o/r' }] }), /2 つあります/);
  assert.throws(() => read({ plans: [{ name: 'a' }] }), /読むリポジトリ/);
  assert.throws(() => read({ plans: [{ name: 'index', repo: 'o/r' }] }), /ぶつかります/, '一覧（index.json）を上書きする');
  assert.throws(() => read({ plans: [{ name: 'a.build', repo: 'o/r' }] }), /ぶつかります/, 'a の組み立ての記録を上書きする');
});

test('Actions の要約: 「#番号」をイシューへのリンクにする（ほかのリポジトリの番号はそのまま）', () => {
  const base = 'https://github.com/o/r/issues/';
  assert.equal(linkIssues('#5 はほかのリポジトリのイシュー（o/other#2）を待っています', base),
    '[#5](https://github.com/o/r/issues/5) はほかのリポジトリのイシュー（o/other#2）を待っています');
  assert.equal(linkIssues('「#3 x」と #4', base), '「[#3](' + base + '3) x」と [#4](' + base + '4)');
});
