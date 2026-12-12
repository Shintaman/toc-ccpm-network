'use strict';
// 名簿を計画に取り込む・写しの古さに気づく（src/domain/roster-import.js、roster import・check・summary、共有サーバーの GET /api/roster）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const roster = require('../src/domain/roster');
const rosterImport = require('../src/domain/roster-import');
const project = require('../src/domain/project');
const { createProjectService } = require('../src/application/project-service');
const { run } = require('../src/cli/commands');
const { main } = require('../scripts/toc');
const plans = require('../scripts/plans');

const TODAY = '2026-10-27';
const ORG = 'org-demo00000001';

/** 名簿。people は [名前, ID, 退いたか] の並び */
function makeRoster(people, org = ORG) {
  return roster.normalize({ kind: 'resources', schema: 1, org, editors: [], people: people.map(([name, id, retired]) => ({ id, name, retired: !!retired })) });
}
const BASE = [['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu']];

/**
 * 計画。members は [名前, ref] の並び（ID は m1, m2 …）。作業 a は 1 人めの担当（未着手）。
 * work は { 担当者の ID: 状態 }。その人の担当する作業 w<ID> を足す
 */
function makePlan(members = [], rosterOrg = null, work = {}) {
  const extra = Object.keys(work).map((id) => ({ id: 'w' + id, title: 'W' + id, ownerId: id, status: work[id] }));
  return project.normalize({
    schema: project.SCHEMA,
    project: { name: 'P', startDate: '2026-11-02', rosterOrg },
    members: members.map(([name, ref], i) => ({ id: 'm' + (i + 1), name, ref: ref || null })),
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', ownerId: members.length ? 'm1' : null }].concat(extra),
    links: [{ from: 'a', to: 'g' }].concat(extra.map((t) => ({ from: t.id, to: 'g' })))
  });
}
const found = (r, extra) => Object.assign({ where: '名簿「x/resources.json」', roster: r }, extra);
const names = (doc) => doc.members.map((m) => [m.name, m.ref]);

// ---- 取り込み（ドメイン） ----

test('取り込み: 名簿の人を足すのは指した人だけ。初めて誰かを写したときに名簿の組織を記録する', () => {
  const doc = makePlan([['外部の人', null]]);
  const r0 = makeRoster(BASE.concat([['高橋', 'p-taka', true]]));
  // 何も指さなければ、誰も足さず、組織も記録しない
  const none = rosterImport.importRoster(doc, r0);
  assert.deepEqual([none.ok, none.added, none.org], [true, [], null]);
  assert.equal(doc.project.rosterOrg, null);
  assert.deepEqual(names(doc), [['外部の人', null]]);

  const r = rosterImport.importRoster(doc, r0, { add: ['田中', ' 田中 '] });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.added, ['田中']);
  assert.equal(r.org, ORG);
  assert.equal(doc.project.rosterOrg, ORG);
  assert.deepEqual(names(doc), [['外部の人', null], ['田中', 'p-tana']]);

  // --all は退いていない人をみな足す（写した人は何もしない）
  const all = rosterImport.importRoster(doc, r0, { all: true });
  assert.deepEqual([all.added, all.org], [['佐藤', '鈴木'], null]);
  assert.deepEqual(names(doc), [['外部の人', null], ['田中', 'p-tana'], ['佐藤', 'p-sato'], ['鈴木', 'p-suzu']], '退いた人は新しく写さない');
  assert.deepEqual(doc.members.map((m) => m.id), ['m1', 'm2', 'm3', 'm4']);
  // もう写した人を指しても何も変えない
  const before = JSON.stringify(doc);
  const again = rosterImport.importRoster(doc, makeRoster(BASE), { add: ['佐藤'] });
  assert.deepEqual([again.added, again.renamed, again.linked, again.org], [[], [], [], null]);
  assert.equal(JSON.stringify(doc), before);
});

test('取り込み: 名簿にいない名前・退いた人を指すと断り、何も変えない', () => {
  const doc = makePlan([['外部の人', null]]);
  const before = JSON.stringify(doc);
  const r0 = makeRoster(BASE.concat([['高橋', 'p-taka', true]]));
  const unknown = rosterImport.importRoster(doc, r0, { add: ['佐藤', 'だれか'] });
  assert.equal(unknown.ok, false);
  assert.match(unknown.reason, /名簿に「だれか」はいません/);
  const retired = rosterImport.importRoster(doc, r0, { add: ['高橋'] });
  assert.equal(retired.ok, false);
  assert.match(retired.reason, /「高橋」は名簿で退いているので/);
  assert.equal(JSON.stringify(doc), before);
});

test('取り込み: 名前を合わせない（sync: false）ときは、指した人を足すだけ。合わせていない写した人と名前が重なれば断る', () => {
  const doc = makePlan([['佐藤', 'p-sato']], ORG);
  const r = rosterImport.importRoster(doc, makeRoster([['佐藤一郎', 'p-sato'], ['田中', 'p-tana']]), { add: ['田中'], sync: false });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual([r.added, r.renamed], [['田中'], []]);
  assert.deepEqual(names(doc), [['佐藤', 'p-sato'], ['田中', 'p-tana']], '佐藤の名前はそのまま');

  // 名簿で佐藤 → 佐藤一郎に変わり、新しく「佐藤」が入った。名前を合わせずに足すと重なる
  const held = makePlan([['佐藤', 'p-sato']], ORG);
  const heldBefore = JSON.stringify(held);
  const r2 = makeRoster([['佐藤一郎', 'p-sato'], ['佐藤', 'p-sato2']]);
  const h = rosterImport.importRoster(held, r2, { add: ['佐藤'], sync: false });
  assert.equal(h.ok, false);
  assert.match(h.reason, /先に、写した担当者の名前を名簿に合わせてください/);
  assert.equal(JSON.stringify(held), heldBefore);
  // 名前を合わせながらなら足せる
  const ok = rosterImport.importRoster(held, r2, { add: ['佐藤'] });
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual(names(held), [['佐藤一郎', 'p-sato'], ['佐藤', 'p-sato2']]);
});

test('取り込み: 写した人の名前を名簿に合わせ、退いた人は残して、終わっていない作業を担当していれば知らせる。名前の入れ替えもできる', () => {
  const doc = makePlan([['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu'], ['伊藤', 'p-ito']], ORG, { m3: 'doing', m4: 'done' });
  const r = rosterImport.importRoster(doc, makeRoster([['田中', 'p-sato'], ['佐藤', 'p-tana'], ['鈴木', 'p-suzu', true], ['伊藤', 'p-ito', true]]));
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.renamed, [{ from: '佐藤', to: '田中' }, { from: '田中', to: '佐藤' }]);
  assert.deepEqual(r.retired, ['鈴木'], '終わった作業だけの伊藤は知らせない');
  assert.deepEqual(names(doc), [['田中', 'p-sato'], ['佐藤', 'p-tana'], ['鈴木', 'p-suzu'], ['伊藤', 'p-ito']], '退いた人の写しは残す');
  assert.equal(project.findTask(doc, 'a').ownerId, 'm1', '割り当ては ID のまま');
});

test('取り込み: 名簿と同じ名前の独自の担当者がいれば止めて候補を示し、--link で指した人だけつなぐ', () => {
  const doc = makePlan([['佐藤', null], ['田中', null]]);
  const before = JSON.stringify(doc);
  const stop = rosterImport.importRoster(doc, makeRoster(BASE), { all: true });
  assert.equal(stop.ok, false);
  assert.deepEqual(stop.conflicts.map((x) => x.name), ['佐藤', '田中']);
  assert.match(stop.reason, /--link 佐藤 --link 田中/);
  assert.match(stop.reason, /member rename/);
  assert.equal(JSON.stringify(doc), before, '止めたときは変えない');
  assert.equal(rosterImport.importRoster(doc, makeRoster(BASE), { add: ['鈴木'] }).ok, true, '指していない人の重なりでは止めない');
  const plain = makePlan([['佐藤', null], ['田中', null]]);

  assert.equal(rosterImport.importRoster(plain, makeRoster(BASE), { all: true, link: ['佐藤'] }).ok, false, '1 人でも残れば止める');
  const typo = rosterImport.importRoster(plain, makeRoster(BASE), { all: true, link: ['佐藤', '鈴木'] });
  assert.equal(typo.ok, false);
  assert.match(typo.reason, /「鈴木」は、名簿と同じ名前の独自の担当者ではありません/);
  assert.equal(JSON.stringify(plain), before);

  // --link だけなら、つなぐ人だけを入れる
  const one = makePlan([['佐藤', null], ['田中', null]]);
  const linkOnly = rosterImport.importRoster(one, makeRoster(BASE), { link: ['佐藤'] });
  assert.deepEqual([linkOnly.ok, linkOnly.linked, linkOnly.added, linkOnly.org], [true, ['佐藤'], [], ORG]);
  assert.deepEqual(names(one), [['佐藤', 'p-sato'], ['田中', null]]);

  const ok = rosterImport.importRoster(plain, makeRoster(BASE), { all: true, link: ['佐藤', '田中'] });
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual(ok.linked, ['佐藤', '田中']);
  assert.deepEqual(ok.added, ['鈴木']);
  assert.deepEqual(names(plain), [['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu']]);
  assert.equal(project.findTask(plain, 'a').ownerId, 'm1', 'つないでも担当はそのまま');
});

test('取り込み: 違う組織の名簿は断り、名簿の名前が名簿の人でない担当者と重なるときも断る', () => {
  const other = makePlan([['佐藤', 'p-sato']], 'org-other');
  const before = JSON.stringify(other);
  const r = rosterImport.importRoster(other, makeRoster(BASE));
  assert.equal(r.ok, false);
  assert.match(r.reason, /組織（org-other）と、この名簿の組織（org-demo00000001）が違います/);
  assert.equal(JSON.stringify(other), before);

  // 名簿で佐藤 → 田中に変わったが、計画には独自の田中がいる（同じ人なら 1 人にまとめる操作が要る）
  const clash = makePlan([['佐藤', 'p-sato'], ['田中', null]], ORG);
  const clashBefore = JSON.stringify(clash);
  const c = rosterImport.importRoster(clash, makeRoster([['田中', 'p-sato']]));
  assert.equal(c.ok, false);
  assert.match(c.reason, /名簿の「田中」を、その名前で写せません/);
  assert.match(c.reason, /member rename/);
  assert.equal(JSON.stringify(clash), clashBefore);
});

test('取り込み: 名簿にいない ref の担当者と名前が重なれば、足すときも名前を合わせるときも断り、member rename ではなく check の問題を先に片付けるよう伝える', () => {
  for (const [members, people] of [
    [[['山本', 'p-gone']], [['山本', 'p-yama']]], // 名簿の新しい人が同じ名前
    [[['山本', 'p-gone'], ['佐藤', 'p-sato']], [['山本', 'p-sato']]] // 名簿で名前が変わった人が同じ名前
  ]) {
    const doc = makePlan(members, ORG);
    const before = JSON.stringify(doc);
    const r = rosterImport.importRoster(doc, makeRoster(people), { all: true });
    assert.equal(r.ok, false, JSON.stringify(people));
    assert.match(r.reason, /名簿にいない人の ID を指しています/);
    assert.doesNotMatch(r.reason, /member rename/);
    assert.equal(JSON.stringify(doc), before);
  }
});

test('取り込み: 名簿にいない人を指す担当者は残して知らせる', () => {
  const doc = makePlan([['山本', 'p-gone']], ORG);
  const r = rosterImport.importRoster(doc, makeRoster(BASE));
  assert.equal(r.ok, true);
  assert.deepEqual(r.missing, ['山本']);
  assert.deepEqual(doc.members[0], { id: 'm1', name: '山本', ref: 'p-gone' });
});

test('取り込み: 画面の窓口（importRoster）から呼べ、断ったときは文書も履歴も変えない', () => {
  const s = createProjectService({ doc: makePlan([['佐藤', null]]), today: () => TODAY });
  const before = JSON.stringify(s.current());
  assert.equal(s.importRoster(makeRoster(BASE), { all: true }).ok, false);
  assert.equal(JSON.stringify(s.current()), before);
  assert.equal(s.canUndo(), false);
  assert.equal(s.importRoster(makeRoster(BASE), { all: true, link: ['佐藤'] }).ok, true);
  assert.equal(s.current().members.length, 3);
  assert.equal(s.canUndo(), true, '取り込みは元に戻せる');
  // 1 人入れる・名前を合わせる・外すは、それぞれ元に戻す 1 回で戻る
  const t = createProjectService({ doc: makePlan([['佐藤', 'p-sato']], ORG), today: () => TODAY });
  const r2 = makeRoster([['佐藤一郎', 'p-sato'], ['田中', 'p-tana']]);
  t.importRoster(r2, { add: ['田中'], sync: false });
  t.importRoster(r2);
  t.removeMember('m2');
  assert.deepEqual(names(t.current()), [['佐藤一郎', 'p-sato']]);
  t.undo();
  assert.deepEqual(names(t.current()), [['佐藤一郎', 'p-sato'], ['田中', 'p-tana']]);
  t.undo();
  assert.deepEqual(names(t.current()), [['佐藤', 'p-sato'], ['田中', 'p-tana']]);
  t.undo();
  assert.deepEqual(names(t.current()), [['佐藤', 'p-sato']]);
});

test('名簿の人の一覧: 写した人・ぶつかる人・退いた人を、外すと未定に戻る件数と一緒に返す。組織が違えば入れられない', () => {
  const doc = makePlan([['佐藤', 'p-sato'], ['田中', null], ['伊藤', 'p-ito'], ['山本', 'p-gone']], ORG, { m1: 'done' });
  const r = makeRoster([['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu', true], ['伊藤一郎', 'p-ito'], ['伊藤', 'p-ito2'], ['山本', 'p-yama']]);
  const v = rosterImport.people(doc, r);
  assert.equal(v.blocked, null);
  assert.deepEqual(v.people.map((p) => [p.name, p.memberId, p.assigned, p.open, p.clash, p.localId, p.retired]), [
    ['佐藤', 'm1', 2, true, null, null, false], // 作業 a（未着手）と wm1（完了）
    ['田中', null, 0, false, 'local', 'm2', false],
    ['鈴木', null, 0, false, null, null, true],
    ['伊藤一郎', 'm3', 0, false, null, null, false],
    ['伊藤', null, 0, false, 'renamed', null, false],
    ['山本', null, 0, false, 'stale', null, false]
  ]);
  const other = rosterImport.people(makePlan([['佐藤', 'p-sato']], 'org-other'), r);
  assert.deepEqual(other.people, []);
  assert.match(other.blocked, /組織/);
  // 名簿を使っていない計画でも一覧は出す（入れるかを選べるように）
  assert.equal(rosterImport.people(makePlan(), r).people.length, 6);
});

// ---- 見比べ（ドメイン） ----

test('見比べ: 名前が違う・退いた・名簿にない ref・組織が違うを、重さを付けて返す。計画にいない名簿の人は知らせず、一覧で返す', () => {
  const doc = makePlan([['佐藤', 'p-sato'], ['田中', 'p-tana'], ['山本', 'p-gone'], ['外部', null]], ORG, { m2: 'todo' });
  const r = makeRoster([['佐藤一郎', 'p-sato'], ['田中', 'p-tana', true], ['鈴木', 'p-suzu'], ['高橋', 'p-taka', true]]);
  const v = rosterImport.compare(doc, r);
  assert.deepEqual(v.items.map((x) => [x.level, x.kind]), [['warn', 'renamed'], ['warn', 'retired'], ['bad', 'missing']]);
  assert.deepEqual(v.counts, { renamed: 1, retired: 1 });
  assert.match(v.items[0].text, /「佐藤」は、名簿では「佐藤一郎」です/);
  assert.deepEqual(v.outside, [{ id: 'p-suzu', name: '鈴木' }], '退いた人は入れられないので並べない');
  assert.deepEqual(rosterImport.compare(makePlan(), r).outside.map((p) => p.name), ['佐藤一郎', '鈴木'], '名簿を使っていない計画でも一覧は返す');

  // 退いた人が担当する作業が終わっていれば（担当していなければ）、知らせない
  for (const work of [{ m2: 'done' }, {}]) {
    const quiet = rosterImport.compare(makePlan([['佐藤', 'p-sato'], ['田中', 'p-tana']], ORG, work), r);
    assert.ok(!quiet.items.some((x) => x.kind === 'retired'), JSON.stringify(work));
    assert.equal(quiet.counts.retired, 0);
  }

  const other = rosterImport.compare(makePlan([['佐藤', 'p-sato']], 'org-other'), r, '名簿「x」');
  assert.deepEqual(other.items.map((x) => [x.level, x.kind]), [['bad', 'org']], '組織が違えば、ほかは比べない');
  assert.match(other.items[0].text, /名簿「x」の組織/);
});

test('見比べ: 名簿を使っていない計画では、名簿があってもなくても何も出さない', () => {
  const local = makePlan([['佐藤', null]]);
  for (const source of [undefined, { where: 'w' }, { where: 'w', reason: '読めません。' }, found(makeRoster(BASE))]) {
    assert.deepEqual(rosterImport.review(local, source).items, [], JSON.stringify(source));
  }
});

test('見比べ: 衝突の写しも、名簿を使っていない計画では知らせない', () => {
  const copies = { copies: ['resources (1).json'] };
  assert.deepEqual(rosterImport.review(makePlan(), found(makeRoster(BASE), copies)).items, []);
  assert.deepEqual(rosterImport.review(makePlan(), Object.assign({ where: 'w' }, copies)).items, []);
  assert.deepEqual(rosterImport.review(makePlan([['佐藤', 'p-sato']], ORG), Object.assign({ where: 'w' }, copies)).items.map((x) => x.kind), ['none', 'copies']);
});

test('見比べ: 名簿を使っている計画で、名簿がない・読めない・新しい版・古いサーバーなら知らせる', () => {
  const doc = makePlan([['佐藤', 'p-sato']], ORG);
  assert.deepEqual(rosterImport.review(doc, undefined).items, [], '名簿を探していなければ何も言わない');
  const none = rosterImport.review(doc, { where: '名簿「/p/_toc-ccpm-network/resources.json」' }).items;
  assert.deepEqual(none.map((x) => [x.level, x.kind]), [['warn', 'none']]);
  assert.match(none[0].text, /名簿「\/p\/_toc-ccpm-network\/resources.json」が見つかりません/);
  const broken = rosterImport.review(doc, { where: 'w', reason: '名簿「x」を読めません: EACCES' }).items;
  assert.deepEqual(broken.map((x) => x.level), ['warn']);
  assert.match(broken[0].text, /EACCES。写した担当者が/);
  assert.deepEqual(rosterImport.review(doc, { where: 'w', reason: '新しい版です。', newer: true }).items.map((x) => x.level), ['warn']);
  assert.deepEqual(rosterImport.review(doc, { where: 'w', reason: 'サーバーが古い。', oldServer: true }).items.map((x) => x.level), ['info'], '古いサーバーは知らせだけ');
  const copies = rosterImport.review(doc, found(makeRoster(BASE.slice(0, 1)), { copies: ['resources (1).json'] })).items;
  assert.deepEqual(copies.map((x) => [x.level, x.kind]), [['warn', 'copies']]);
  assert.match(copies[0].text, /resources \(1\)\.json/);
});

// ---- コマンド（src/cli） ----

const cmd = (doc, source, ...args) => run(JSON.parse(JSON.stringify(doc)), args, { today: TODAY, roster: source });

test('check: 名簿の問題・注意は終了コード 2、知らせだけなら「問題はありません」と並べて 0。計画にいない名簿の人は知らせない', () => {
  const doc = makePlan([['佐藤', 'p-sato']], ORG);
  const quiet = cmd(doc, found(makeRoster(BASE.slice(0, 2))), 'check');
  assert.equal(quiet.code, 0, quiet.lines.join('\n'));
  assert.deepEqual(quiet.lines, ['問題はありません。'], '名簿にいて計画にいない田中は知らせない');
  assert.deepEqual(quiet.data.roster, []);
  const info = cmd(doc, { where: 'w', reason: 'サーバーが古い。', oldServer: true }, 'check');
  assert.deepEqual(info.lines, ['問題はありません。', '知らせ: サーバーが古い。写した担当者が名簿と同じかを確かめられません。']);

  const warn = cmd(doc, found(makeRoster([['佐藤一郎', 'p-sato', true]])), 'check'); // 佐藤は未着手の作業 a を担当
  assert.equal(warn.code, 2);
  assert.ok(warn.lines.every((l) => l.startsWith('注意: ')), warn.lines.join('\n'));
  assert.equal(warn.lines.length, 2);

  const bad = cmd(doc, found(makeRoster(BASE, 'org-other')), 'check');
  assert.equal(bad.code, 2);
  assert.match(bad.lines[0], /^問題: 計画が写した名簿の組織/);

  assert.equal(cmd(doc, { where: 'w', reason: 'サーバーが古い。', oldServer: true }, 'check').code, 0, '古いサーバーは知らせるだけ');
  assert.deepEqual(cmd(doc, undefined, 'check').lines, ['問題はありません。'], '名簿を渡さなければ今までどおり');
});

test('summary: 名簿との違いを 1 行にまとめ、問題・注意は確かめたいところに数える', () => {
  const doc = makePlan([['佐藤', 'p-sato'], ['田中', 'p-tana']], ORG, { m2: 'doing' });
  const s = cmd(doc, found(makeRoster([['佐藤一郎', 'p-sato'], ['田中', 'p-tana', true], ['鈴木', 'p-suzu'], ['高橋', 'p-taka']])), 'summary');
  assert.ok(s.lines.includes('名簿との違い: 名前が違う 1 人・退いた 1 人（check で詳しく）'), s.lines.join('\n'));
  assert.ok(s.lines.includes('確かめたいところが 2 件あります（check）。'));
  assert.deepEqual(s.data.roster, { renamed: 1, retired: 1 });
  const outsideOnly = cmd(doc, found(makeRoster([['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu']])), 'summary');
  assert.ok(!outsideOnly.lines.some((l) => l.startsWith('名簿との違い')), '計画にいない名簿の人は違いにしない');
  assert.equal(s.data.issues, 2);
  const doneOnly = cmd(makePlan([['佐藤', 'p-sato'], ['田中', 'p-tana']], ORG, { m2: 'done' }), found(makeRoster([['佐藤', 'p-sato'], ['田中', 'p-tana', true]])), 'summary');
  assert.ok(!doneOnly.lines.some((l) => l.startsWith('名簿との違い')), '終わった作業だけの退いた人は数えない: ' + doneOnly.lines.join('\n'));
  assert.equal(doneOnly.data.issues, 0);
  const same = cmd(doc, found(makeRoster([['佐藤', 'p-sato'], ['田中', 'p-tana']])), 'summary');
  assert.ok(!same.lines.some((l) => l.startsWith('名簿との違い')), '違いがなければ出さない');
  assert.equal(same.data.issues, 0);
});

test('roster import: 取り込んだ結果を返して書き、断るときは書かない（--json で候補も返す）', () => {
  // 何も指さなければ足さず、計画にいない名簿の人を示す
  const nothing = cmd(makePlan([['外部', null]]), found(makeRoster(BASE)), 'roster', 'import');
  assert.equal(nothing.code, 0, nothing.lines.join('\n'));
  assert.equal(nothing.doc, null);
  assert.match(nothing.lines[0], /と同じです/);
  assert.ok(nothing.lines.includes('この計画にいない名簿の人（3 人）: 佐藤、田中、鈴木（足すなら --add 名前、みな足すなら --all）'), nothing.lines.join('\n'));

  const r = cmd(makePlan([['外部', null]]), found(makeRoster(BASE)), 'roster', 'import', '--add', '佐藤', '--add=鈴木');
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.ok(r.doc);
  assert.deepEqual(r.data.added, ['佐藤', '鈴木']);
  assert.deepEqual(r.data.outside, ['田中']);
  assert.deepEqual(Object.keys(r.data).sort(), ['added', 'linked', 'missing', 'ok', 'org', 'outside', 'renamed', 'retired']);
  assert.equal(r.doc.project.rosterOrg, ORG);
  assert.match(r.lines[0], /^名簿「x\/resources.json」を取り込みました。/);

  const all = cmd(r.doc, found(makeRoster(BASE)), 'roster', 'import', '--all');
  assert.deepEqual([all.data.added, all.data.outside], [['田中'], []]);
  const same = cmd(all.doc, found(makeRoster(BASE)), 'roster', 'import');
  assert.equal(same.doc, null, '変わらなければ書かない');
  assert.match(same.lines[0], /と同じです/);
  const unknown = cmd(all.doc, found(makeRoster(BASE)), 'roster', 'import', '--add', 'だれか');
  assert.equal(unknown.code, 1);
  assert.match(unknown.lines[0], /名簿に「だれか」はいません/);

  const conflict = cmd(makePlan([['佐藤', null]]), found(makeRoster(BASE)), 'roster', 'import', '--add', '佐藤');
  assert.equal(conflict.code, 1);
  assert.equal(conflict.doc, null);
  assert.deepEqual(conflict.data.conflicts, ['佐藤']);
  const linked = cmd(makePlan([['佐藤', null]]), found(makeRoster(BASE)), 'roster', 'import', '--link', '佐藤');
  assert.equal(linked.code, 0, linked.lines.join('\n'));
  assert.deepEqual(linked.data.linked, ['佐藤']);

  const doc = makePlan();
  assert.match(cmd(doc, { where: '名簿「/p/r.json」' }, 'roster', 'import').lines[0], /名簿「\/p\/r.json」が見つかりません/);
  assert.match(cmd(doc, { where: 'w', reason: 'サーバーが古い', oldServer: true }, 'roster', 'import').lines[0], /^サーバーが古い。取り込んでいません/);
  assert.equal(cmd(doc, undefined, 'roster', 'import').code, 1);
  assert.equal(cmd(doc, found(makeRoster(BASE)), 'roster').code, 1, 'import のほかはない');
});

test('roster import: 名前を合わせた人・退いた人・名簿にいない人を行に出し、--link は繰り返せる', () => {
  const doc = makePlan([['佐藤', 'p-sato'], ['鈴木', 'p-suzu'], ['山本', 'p-gone']], ORG, { m2: 'todo' });
  const r = cmd(doc, found(makeRoster([['佐藤一郎', 'p-sato'], ['鈴木', 'p-suzu', true]])), 'roster', 'import');
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('名簿の名前に合わせた担当者（1 人）: 佐藤 → 佐藤一郎'), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => /^注意: 「鈴木」は名簿で退いています/.test(l)));
  assert.ok(r.lines.some((l) => /^問題: 担当者「山本」の名簿の ID の人が、名簿にいません/.test(l)));
  const two = cmd(makePlan([['佐藤', null], ['田中', null]]), found(makeRoster(BASE)), 'roster', 'import', '--link', '佐藤', '--link=田中');
  assert.deepEqual(two.data.linked, ['佐藤', '田中']);
  // --dry-run では、書き込んだような文にしない
  const dry = run(JSON.parse(JSON.stringify(makePlan())), ['roster', 'import', '--all'], { today: TODAY, roster: found(makeRoster(BASE)), dryRun: true });
  assert.match(dry.lines[0], /を取り込むと、次のようになります。$/);
  assert.ok(dry.doc, '書くかどうかは scripts/toc.js が決める');
});

// ---- scripts/toc.js（名簿の探し方） ----

async function capture(fn) {
  const out = [];
  const w1 = process.stdout.write, w2 = process.stderr.write;
  process.stdout.write = process.stderr.write = (s) => { out.push(s); return true; };
  try { return { code: await fn(), text: out.join('') }; } finally { process.stdout.write = w1; process.stderr.write = w2; }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'toc-rimport-'));
function putRoster(dir, people, name = 'resources.json') {
  fs.mkdirSync(path.join(dir, roster.DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, roster.DIR, name), JSON.stringify({ kind: 'resources', schema: 1, org: ORG, editors: [], people: people.map(([n, id, retired]) => ({ id, name: n, retired: !!retired })) }));
}

test('scripts/toc.js: 同じフォルダの 2 つの計画に取り込め、名簿を変えると両方の check・summary に違いが出る', async () => {
  const dir = tmp();
  const env = { HOME: dir, TOC_PLANS: dir };
  try {
    for (const p of ['alpha', 'beta']) fs.writeFileSync(path.join(dir, p + '.json'), JSON.stringify(makePlan()));
    putRoster(dir, BASE);
    for (const p of ['alpha', 'beta']) {
      const r = await capture(() => main(['roster', 'import', '--all', '--plan', p, '--today', TODAY], env, { cwd: dir }));
      assert.equal(r.code, 0, r.text);
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, p + '.json'), 'utf8')).members.length, 3);
      // 田中に終わっていない作業を割り当てる（退いたときに知らせる対象）
      assert.equal((await capture(() => main(['add', '田中の作業', '--before', '#1', '--owner', '田中', '--plan', p, '--today', TODAY], env, { cwd: dir }))).code, 0);
    }
    const dry = await capture(() => main(['roster', 'import', '--plan', 'alpha', '--dry-run'], env, { cwd: dir }));
    assert.match(dry.text, /と同じです/);
    putRoster(dir, [['佐藤一郎', 'p-sato'], ['田中', 'p-tana', true], ['鈴木', 'p-suzu'], ['高橋', 'p-taka']]);
    for (const p of ['alpha', 'beta']) {
      const c = await capture(() => main(['check', '--plan', p, '--today', TODAY], env, { cwd: dir }));
      assert.equal(c.code, 2);
      assert.match(c.text, /注意: 担当者「佐藤」は、名簿では「佐藤一郎」です/);
      assert.doesNotMatch(c.text, /高橋/, '名簿に増えた人は知らせない');
      const s = await capture(() => main(['summary', '--plan', p, '--today', TODAY], env, { cwd: dir }));
      assert.match(s.text, /名簿との違い: 名前が違う 1 人・退いた 1 人（check で詳しく）/);
    }
    // --file は、そのファイルと同じフォルダの名簿を見る
    const byFile = await capture(() => main(['check', '--file', path.join(dir, 'alpha.json'), '--json'], {}, { cwd: os.tmpdir() }));
    assert.deepEqual(JSON.parse(byFile.text).roster.map((x) => x.kind), ['renamed', 'retired']);
    // 衝突の写しは注意する（計画の一覧には出ない）
    putRoster(dir, BASE, 'resources (1).json');
    const copies = await capture(() => main(['check', '--plan', 'alpha', '--today', TODAY], env, { cwd: dir }));
    assert.match(copies.text, /名簿の衝突の写し（resources \(1\)\.json）があります/);
    // 書くのは計画だけ（名簿は読むだけ）
    assert.equal(JSON.parse(fs.readFileSync(plans.rosterFile(dir), 'utf8')).people[0].name, '佐藤一郎');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scripts/toc.js: 共有サーバーでは GET /api/roster の名簿を使い、404（古いサーバー）なら check は知らせ、取り込みは断る', async () => {
  const doc = makePlan([['佐藤', 'p-sato']], ORG);
  const r = { kind: 'resources', schema: 1, org: ORG, editors: [], people: [{ id: 'p-sato', name: '佐藤', retired: false }, { id: 'p-tana', name: '田中', retired: false }] };
  let saved = null;
  const server = (rosterReply) => async (url, opts) => {
    if (url.endsWith('/api/roster')) return rosterReply;
    if (opts && opts.method === 'PUT') { saved = JSON.parse(opts.body).doc; return { ok: true, status: 200, json: async () => ({ version: 2 }) }; }
    return { ok: true, status: 200, json: async () => ({ version: 1, doc }) };
  };
  const env = { TOC_SERVER: 'http://srv' };
  const ok = { ok: true, status: 200, json: async () => ({ roster: r, fixes: [] }) };
  const check = await capture(() => main(['check', '--json'], env, { fetch: server(ok) }));
  assert.equal(check.code, 0);
  assert.deepEqual(JSON.parse(check.text).roster, []);
  const imp = await capture(() => main(['roster', 'import', '--add', '田中'], env, { fetch: server(ok) }));
  assert.equal(imp.code, 0, imp.text);
  assert.deepEqual(saved.members.map((m) => m.name), ['佐藤', '田中']);

  saved = null;
  const old = { ok: false, status: 404, json: async () => ({}) };
  const c404 = await capture(() => main(['check'], env, { fetch: server(old) }));
  assert.equal(c404.code, 0);
  assert.match(c404.text, /知らせ: 共有サーバー（http:\/\/srv）の版が古く、名簿を配っていません/);
  const i404 = await capture(() => main(['roster', 'import'], env, { fetch: server(old) }));
  assert.equal(i404.code, 1);
  assert.match(i404.text, /版が古く.*取り込んでいません/);
  assert.equal(saved, null);

  const none = { ok: true, status: 200, json: async () => ({ roster: null }) };
  const cNone = await capture(() => main(['check'], env, { fetch: server(none) }));
  assert.equal(cNone.code, 2);
  assert.match(cNone.text, /共有サーバー（http:\/\/srv）が配っている計画と同じフォルダの名簿が見つかりません/);
  const sNone = await capture(() => main(['summary', '--json'], env, { fetch: server(none) }));
  assert.equal(JSON.parse(sNone.text).issues, 1, '名簿がない注意も確かめたいところに数える');
  // つながらない・500・JSON でないときも、落ちずに「読めない」と注意する
  const failures = [Promise.reject(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })),
    { ok: false, status: 500, json: async () => ({}) }, { ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } }];
  for (const f of failures) {
    const reply = f;
    const fetchFn = async (url, opts) => (url.endsWith('/api/roster') ? reply : server(none)(url, opts));
    const c = await capture(() => main(['check'], env, { fetch: fetchFn }));
    assert.equal(c.code, 2, c.text);
    assert.match(c.text, /注意: 共有サーバー（http:\/\/srv）から名簿を読め/);
  }
  failures[0].catch(() => {});
  const newer = { ok: true, status: 200, json: async () => ({ roster: null, reason: '新しい版の名簿です。', newer: true }) };
  assert.equal((await capture(() => main(['roster', 'import'], env, { fetch: server(newer) }))).code, 1);
  const broken = { ok: true, status: 200, json: async () => ({ roster: { kind: 'resources', schema: 1, people: [] } }) };
  assert.match((await capture(() => main(['check'], env, { fetch: server(broken) }))).text, /組織の ID（org）がありません/, 'サーバーの名簿もコマンドの側で確かめる');
});

test('scripts/toc.js: 名簿を読むのは check・summary・roster だけ（ほかのコマンドでは /api/roster を読まない）', async () => {
  const doc = makePlan([['佐藤', 'p-sato']], ORG);
  const asked = [];
  const fetchFn = async (url, opts) => {
    asked.push(url);
    if (url.endsWith('/api/roster')) throw new Error('名簿を読んだ');
    if (opts && opts.method === 'PUT') return { ok: true, status: 200, json: async () => ({ version: 2 }) };
    return { ok: true, status: 200, json: async () => ({ version: 1, doc }) };
  };
  for (const args of [['task', '#1'], ['list'], ['add', 'x', '--before', '#1'], ['member']]) {
    const r = await capture(() => main(args, { TOC_SERVER: 'http://srv' }, { fetch: fetchFn }));
    assert.equal(r.code, 0, args.join(' ') + ': ' + r.text);
  }
  assert.ok(!asked.some((u) => u.endsWith('/api/roster')));
});

// ---- 共有サーバー（server.js） ----

function startServer(dataFile, extra) {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--port', String(port), '--host', '127.0.0.1', '--data', dataFile].concat(extra || []));
    p.stdout.on('data', () => resolve({ p, url: 'http://127.0.0.1:' + port }));
    p.on('error', reject);
  });
}

test('サーバー: GET /api/roster は、データと同じフォルダの名簿を毎回読み、いつも 200 で返す', async (t) => {
  const dir = tmp();
  const data = path.join(dir, 'alpha.json');
  fs.writeFileSync(data, JSON.stringify(makePlan()));
  const { p, url } = await startServer(data, ['--backups', path.join(dir, 'bk')]);
  t.after(() => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const get = async () => { const r = await fetch(url + '/api/roster'); assert.equal(r.status, 200); return r.json(); };

  assert.deepEqual(await get(), { roster: null });
  putRoster(dir, BASE);
  const got = await get();
  assert.equal(got.roster.org, ORG);
  assert.deepEqual(got.fixes, []);
  putRoster(dir, [['佐藤一郎', 'p-sato']]);
  assert.equal((await get()).roster.people[0].name, '佐藤一郎', '覚えずに毎回読む');
  putRoster(dir, BASE, 'resources (1).json');
  assert.deepEqual((await get()).copies, ['resources (1).json']);
  fs.writeFileSync(plans.rosterFile(dir), JSON.stringify({ kind: 'resources', schema: roster.SCHEMA + 1, org: ORG, people: [] }));
  const newer = await get();
  assert.equal(newer.roster, null);
  assert.equal(newer.newer, true);
  assert.match(newer.reason, /新しい版/);
  fs.writeFileSync(plans.rosterFile(dir), '{');
  assert.match((await get()).reason, /JSON として読めません/);
  assert.equal((await fetch(url + '/api/roster', { method: 'PUT', body: '{}' })).status, 405, '名簿は読むだけ');
});

// ---- 置き場所の名前・衝突の写し ----

test('名簿の置き場所の名前は roster.js が決め、scripts/plans.js はそれを使う。衝突の写しを見分ける', () => {
  assert.equal(plans.ORG_DIR, roster.DIR);
  assert.equal(plans.ROSTER_FILE, roster.FILE);
  for (const f of ['resources (1).json', 'resources (conflicted copy 2026-10-27).json', 'resources-2.json']) assert.ok(roster.isCopyName(f), f);
  for (const f of ['resources.json', 'resources.json.bak', 'people.json', 'resources (1).txt']) assert.ok(!roster.isCopyName(f), f);
  const dir = tmp();
  try {
    assert.deepEqual(plans.rosterCopies(dir), [], 'サブフォルダがなければ空');
    putRoster(dir, BASE);
    putRoster(dir, BASE, 'resources (2).json');
    putRoster(dir, BASE, 'resources (1).json');
    assert.deepEqual(plans.rosterCopies(dir), ['resources (1).json', 'resources (2).json']);
    assert.deepEqual(plans.rosterState(dir).copies, ['resources (1).json', 'resources (2).json']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('名簿を読めないときの断りには refused が付く（コマンドが断りとして出せる）', () => {
  for (const raw of [null, { kind: 'x' }, { kind: 'resources', schema: 1, people: [] }]) {
    assert.throws(() => roster.normalize(raw), (e) => e.refused === true, JSON.stringify(raw));
  }
});
