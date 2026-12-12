'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const network = require('../src/domain/network');
const schedule = require('../src/domain/schedule');
const sample = require('../src/infrastructure/sample-project');
const { createViewContext } = require('../src/presentation/view-context');
const kanban = require('../src/presentation/kanban-view');

const TODAY = '2026-10-12';
function ctxOf(d) { return createViewContext(d, schedule.analyze(d, { today: TODAY }), null, TODAY); }
const ids = (list) => list.map((t) => t.id);

test('カンバン: 未着手は前提がそろえば着手可能、まだなら待ち', () => {
  const d = project.normalize(sample(TODAY));
  const ctx = ctxOf(d);
  const b = kanban.board(ctx);
  assert.deepEqual(ids(b.doing).sort(), ['t6', 't8']);
  assert.deepEqual(ids(b.done), ['t7']);
  // 前提のない作業・前提が終わった作業は着手可能
  b.ready.forEach((t) => assert.deepEqual(ctx.an.tasks[t.id].waitingOn, [], t.id));
  b.waiting.forEach((t) => assert.ok(ctx.an.tasks[t.id].waitingOn.length > 0, t.id));
  assert.ok(ids(b.waiting).includes('t5')); // t6（作業中）を待つ
  // マイルストーンとゴールはカードにしない
  const all = [].concat(b.waiting, b.ready, b.doing, b.done);
  assert.ok(all.every((t) => t.kind === 'task'));
  assert.equal(all.length, d.tasks.filter((t) => t.kind === 'task').length);
});

test('カンバン: 列の中はチェーン上 → 余裕の少ない順', () => {
  const d = project.normalize(sample(TODAY));
  const ctx = ctxOf(d);
  const b = kanban.board(ctx);
  [b.waiting, b.ready, b.doing].forEach((list) => {
    for (let i = 1; i < list.length; i++) {
      const p = ctx.an.tasks[list[i - 1].id], q = ctx.an.tasks[list[i].id];
      assert.ok(p.critical > q.critical || (p.critical === q.critical && p.slack <= q.slack), list[i - 1].id + ' / ' + list[i].id);
    }
  });
});

test('カンバン: 使い始める前に終わっていた作業は出さず、マイルストーンの到達は前提の完了で決まる', () => {
  const d = project.normalize(sample(TODAY));
  network.updateTask(d, 't7', { finishedOn: '2026-09-01' }); // 開始日より前に完了
  let b = kanban.board(ctxOf(d));
  assert.ok(!ids(b.done).includes('t7'));
  // ms1 の前提（t5, t12）が終わると、ms1 を前提にする t4 は待ちでなくなる
  const t4wait = () => schedule.analyze(d, { today: TODAY }).tasks.t4.waitingOn;
  assert.ok(t4wait().includes('ms1'));
  network.updateTask(d, 't5', { status: 'done' });
  network.updateTask(d, 't12', { status: 'done' });
  assert.ok(!t4wait().includes('ms1'));
});

test('カンバン: 描画（担当者ごとの行とマルチタスクの警告）', () => {
  const d = project.normalize(sample(TODAY));
  network.updateTask(d, 't12', { status: 'doing' }); // 佐藤: 作業中 1 件
  network.updateTask(d, 't9', { status: 'doing' }); // 田中: t8 と t9 → 2 件
  const html = kanban.render(ctxOf(d), { kanbanLanes: true });
  assert.match(html, /田中<\/b><span class="kb-wip">作業中 2 件/);
  assert.doesNotMatch(html, /佐藤<\/b><span class="kb-wip">/);
  assert.doesNotMatch(html, /NaN|undefined/);
  assert.equal((html.match(/class="kb-col"/g) || []).length, 3 * 4); // 3 人 × 4 列。担当未定は作業がないので行を出さない
});

test('着手可能な作業の順（ネットワーク図の表示）はカンバンの「着手可能」の列と同じ', () => {
  const schedule = require('../src/domain/schedule');
  const project = require('../src/domain/project');
  const sample = require('../src/infrastructure/sample-project');
  const { createViewContext } = require('../src/presentation/view-context');
  const kanban = require('../src/presentation/kanban-view');
  const doc = project.normalize(sample('2026-10-12'));
  const an = schedule.analyze(doc, { today: '2026-10-12' });
  const ctx = createViewContext(doc, an, null, '2026-10-12');
  const order = schedule.readyOrder(doc, an);
  assert.ok(order.length > 0);
  assert.deepEqual(kanban.board(ctx).ready.map((t) => t.id), order);
  assert.equal(ctx.readyRank(order[0]), 1);
  assert.equal(ctx.readyRank('g1'), 0);
});

test('カンバン: 見積のない作業（見るだけのページ）は「見積なし」と出し、進み具合の棒を出さない。ほかは今までどおり', () => {
  const d = project.normalize(sample(TODAY));
  network.updateTask(d, 't8', { remaining: null }); // 作業中で残りを書いていない
  network.updateTask(d, 't7', { actual: null }); // 完了して実績がない（イシューから組み立てた計画は実績を持たない）
  const an = schedule.analyze(d, { today: TODAY });
  const card = (html, id) => {
    const at = html.indexOf('data-node="' + id + '"');
    assert.notEqual(at, -1, id + ' のカード');
    return html.slice(at, html.indexOf('</div></div>', at));
  };
  const NE = '<span class="no-est" title="見積がないので、1 日として計算しています">見積なし</span>';
  const html = kanban.render(createViewContext(d, an, null, TODAY, null, { unestimated: ['t6', 't7', 't8'] }), { kanbanAllDone: true });
  assert.ok(card(html, 't6').includes(NE + '・残り 3日'), '残りを書いていれば残りは本物');
  const rem8 = d.tasks.find((t) => t.id === 't8').duration;
  assert.ok(card(html, 't8').includes(NE + '・残り <span class="guessed" title="見積がないので、1 日として計算しています">' + rem8 + '日</span>'), '残りもなければ仮の値として薄く');
  assert.ok(card(html, 't7').includes(NE), '完了して実績がない');
  assert.doesNotMatch(html, /日で計算/, '見せる文字は「見積なし」だけ');
  assert.doesNotMatch(card(html, 't6') + card(html, 't8'), /kb-pg/, '見積のない作業中の作業には棒を出さない');
  const plain = kanban.render(ctxOf(d), { kanbanAllDone: true });
  assert.doesNotMatch(plain, /見積なし/, 'ファイル版（印を渡さない）はそのまま');
  assert.match(plain, /kb-pg/);
});

test('ネットワーク図の箱: 見積のない作業は「見積なし」と出し、仮の残りは薄く、進み具合の棒を出さない', () => {
  const cards = require('../src/presentation/node-card');
  const d = project.normalize(sample(TODAY));
  network.updateTask(d, 't8', { remaining: null });
  const an = schedule.analyze(d, { today: TODAY });
  const TIP = 'title="見積がないので、1 日として計算しています"';
  const ctx = createViewContext(d, an, null, TODAY, null, { unestimated: ['t8'] });
  const box = cards.nodeHTML(ctx, ctx.task('t8'));
  assert.ok(box.includes('<span class="n-dur"><span class="no-est" ' + TIP + '>見積なし</span></span>'));
  assert.ok(box.includes('残<span class="guessed" ' + TIP + '>'), '残りも書いていなければ仮の値として薄く');
  assert.doesNotMatch(box, /--pg/);
  const plain = cards.nodeHTML(ctxOf(d), d.tasks.find((t) => t.id === 't8'));
  assert.match(plain, /--pg/, '印を渡さなければ（ファイル版）今までどおり');
  assert.doesNotMatch(plain, /見積なし|guessed/);
});

test('「見積なし」と説明の文は format.js の 1 か所にだけ書く', () => {
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '../src/presentation');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && x !== 'format.js')) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(text, /'見積なし|見積がないので/, f);
  }
});
