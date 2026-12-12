'use strict';
// 名簿（src/domain/roster.js）と、名簿から写した担当者（ref・rosterOrg。schema 5）
const test = require('node:test');
const assert = require('node:assert/strict');
const roster = require('../src/domain/roster');
const project = require('../src/domain/project');
const members = require('../src/domain/members');
const { createProjectService } = require('../src/application/project-service');
const { run } = require('../src/cli/commands');

/** 決まった順に数を返す乱数（テストで ID を決めるため）。並びを使い切ったら最初に戻る */
function seq(...xs) { let i = 0; return () => xs[i++ % xs.length]; }

// ---- 名簿 ----

test('名簿: create は kind・形式・でたらめな組織の ID を持つ空の名簿を作る', () => {
  const a = roster.create(), b = roster.create();
  assert.equal(a.kind, 'resources');
  assert.equal(a.schema, roster.SCHEMA);
  assert.match(a.org, /^org-[0-9a-z]{12}$/);
  assert.notEqual(a.org, b.org, '組織の ID は毎回違う');
  assert.deepEqual(a.people, []);
  assert.deepEqual(a.editors, []);
  assert.equal(roster.create({ random: () => 0 }).org, 'org-000000000000');
});

test('名簿: 人を足す・名前を変える・退かせる（消さない）・戻す', () => {
  const r = roster.create();
  const sato = roster.add(r, ' 佐藤 ');
  assert.equal(sato.ok, true);
  assert.deepEqual(Object.keys(sato.person).sort(), ['id', 'name', 'retired']);
  assert.equal(sato.person.name, '佐藤');
  assert.equal(sato.person.retired, false);
  assert.match(sato.person.id, /^p-[0-9a-z]{12}$/);
  const tanaka = roster.add(r, '田中').person;
  assert.notEqual(tanaka.id, sato.person.id);

  assert.equal(roster.add(r, '  ').ok, false, '空の名前は断る');
  assert.equal(roster.add(r, '佐藤').ok, false, '同じ名前は断る');
  assert.equal(roster.rename(r, tanaka.id, '佐藤').ok, false);
  assert.equal(roster.rename(r, tanaka.id, '田中 花子').ok, true);
  assert.equal(roster.find(r, tanaka.id).name, '田中 花子');
  assert.equal(roster.rename(r, 'p-none', 'x').ok, false);

  assert.equal(roster.retire(r, sato.person.id).ok, true);
  assert.equal(r.people.length, 2, '退いた人も名簿に残る');
  assert.deepEqual(roster.active(r).map((p) => p.name), ['田中 花子']);
  const again = roster.add(r, '佐藤');
  assert.equal(again.ok, false, '退いた人と同じ名前も断る（計画には退いた人の写しが残るため）');
  assert.match(again.reason, /退いた人/);
  assert.equal(roster.retire(r, 'p-none').ok, false);
  assert.equal(roster.restore(r, sato.person.id).ok, true);
  assert.equal(roster.find(r, sato.person.id).retired, false, '戻ってきた人は同じ ID のまま');
});

test('名簿: 名簿を直せる人は、名簿の人の ID で指す', () => {
  const r = roster.create();
  const sato = roster.add(r, '佐藤').person, tanaka = roster.add(r, '田中').person;
  assert.deepEqual(roster.setEditors(r, [sato.id, ' ' + sato.id + ' ', tanaka.id]), { ok: true, editors: [sato.id, tanaka.id] });
  const byName = roster.setEditors(r, ['佐藤']);
  assert.equal(byName.ok, false, '名前では指せない');
  assert.match(byName.reason, /ID ではありません/);
  assert.deepEqual(r.editors, [sato.id, tanaka.id], '断ったときは変えない');
  assert.equal(roster.setEditors(r, [sato.id, 'p-none']).ok, false);
  assert.deepEqual(r.editors, [sato.id, tanaka.id], '途中で断ったときも変えない');
  for (const bad of ['', null, 3]) assert.equal(roster.setEditors(r, [bad]).ok, false, String(bad));
  assert.equal(roster.setEditors(r, 'x').ok, false);
  assert.deepEqual(roster.setEditors(r, []).editors, []);
});

test('名簿: 退いた人は名簿を直せる人から外れ、戻しても直せる人には戻らない', () => {
  const r = roster.create();
  const sato = roster.add(r, '佐藤').person, tanaka = roster.add(r, '田中').person;
  roster.setEditors(r, [sato.id, tanaka.id]);
  roster.retire(r, sato.id);
  assert.deepEqual(r.editors, [tanaka.id]);
  roster.restore(r, sato.id);
  assert.deepEqual(r.editors, [tanaka.id], '戻しても直せる人には戻さない');
  assert.deepEqual(roster.setEditors(r, [sato.id]).editors, [sato.id], '戻った人は改めて指せる');
  roster.retire(r, tanaka.id);
  const refused = roster.setEditors(r, [sato.id, tanaka.id]);
  assert.equal(refused.ok, false, '退いた人は直せる人にできない');
  assert.match(refused.reason, /退いた人/);
  assert.deepEqual(r.editors, [sato.id], '断ったときは変えない');
  // 手で書いた名簿で、退いた人が editors にいたら外して知らせる
  const fixes = [];
  const n = roster.normalize({ kind: 'resources', org: 'o', editors: ['p-a', 'p-b'],
    people: [{ id: 'p-a', name: 'A', retired: true }, { id: 'p-b', name: 'B' }] }, fixes);
  assert.deepEqual(n.editors, ['p-b']);
  assert.ok(fixes.some((f) => f.kind === 'editors' && /p-a」は退いた人/.test(f.text)));
});

test('名簿: add は今いる人の ID と重ならない ID を付ける', () => {
  const r = roster.create();
  r.people.push({ id: 'p-000000000000', name: '退いた人', retired: true });
  // 1 回めは 0 ばかり（重なる）、2 回めは '1' ばかり
  const zeros = Array(12).fill(0), ones = Array(12).fill(1.5 / 36);
  const p = roster.add(r, '新人', { random: seq(...zeros, ...ones) }).person;
  assert.equal(p.id, 'p-111111111111');
  assert.throws(() => roster.add(r, '別の人', { random: () => 0 }), /ID を作れません/, '乱数が壊れていても止まらずに回り続けない');
});

test('名簿: normalize は kind が resources でないデータと新しい形式を断る', () => {
  assert.throws(() => roster.normalize(null), /名簿/);
  assert.throws(() => roster.normalize([]), /名簿/);
  assert.throws(() => roster.normalize({ people: [] }), /kind が "resources" ではありません/);
  assert.throws(() => roster.normalize({ schema: 5, tasks: [] }), /計画のデータです/);
  assert.throws(() => roster.normalize({ kind: 'resources', schema: roster.SCHEMA + 1, org: 'o', people: [] }), (e) => e.newer === true && /ツールを最新/.test(e.message));
  assert.equal(roster.isNewer({ schema: roster.SCHEMA + 1 }), true);
  assert.equal(roster.isNewer({ schema: roster.SCHEMA }), false);
});

test('名簿: normalize は正しい名簿をそのまま返し、何も直さない', () => {
  const r = roster.create();
  roster.setEditors(r, [roster.add(r, '佐藤').person.id]);
  roster.retire(r, roster.add(r, '田中').person.id);
  const fixes = [];
  assert.deepEqual(roster.normalize(JSON.parse(JSON.stringify(r)), fixes), r);
  assert.deepEqual(fixes, []);
});

test('名簿: 組織や人の ID が壊れた名簿は、直さずに断る（写した計画とのつながりを切らない）', () => {
  const ok = { kind: 'resources', schema: 1, org: 'org-a', editors: [], people: [{ id: 'p-a', name: '佐藤' }] };
  const broken = (patch) => () => roster.normalize(Object.assign({}, ok, patch));
  assert.throws(broken({ org: undefined }), /組織の ID（org）がありません/);
  assert.throws(broken({ org: '  ' }), /組織の ID/);
  assert.throws(broken({ org: 42 }), /組織の ID（org）が文字列ではありません/);
  assert.throws(broken({ people: undefined }), /人の一覧（people）がありません/);
  assert.throws(broken({ people: 'x' }), /人の一覧（people）がありません/);
  assert.throws(broken({ people: [{ id: 'p-a', name: '佐藤' }, { name: '鈴木' }] }), /2 人め（鈴木）に ID（id）がありません/);
  assert.throws(broken({ people: [{ id: { x: 1 }, name: 'A' }] }), /1 人め（A）の ID（id）が文字列ではありません/);
  assert.throws(broken({ people: [{ id: 7, name: 'A' }] }), /文字列ではありません/);
  assert.throws(broken({ people: [{ id: '  ', name: 'A' }] }), /1 人め（A）に ID（id）がありません/);
  assert.throws(broken({ people: ['x'] }), /1 人めに ID/);
  assert.throws(broken({ people: [{ id: 'p-a', name: '佐藤' }, { id: ' p-a ', name: '田中' }] }), /ID「p-a」の人が 2 人います/);
  assert.throws(broken({ org: undefined }), (e) => /名簿は読めません/.test(e.message) && !e.newer);
});

test('名簿: normalize は差し支えない所だけ直し、人は消さない', () => {
  const fixes = [];
  const r = roster.normalize({
    kind: 'resources', schema: 0, org: ' org-a ',
    editors: ['p-a', 'p-a', '佐藤', 3, 'p-none', ' p-c '],
    people: [
      { id: 'p-a', name: '佐藤', retired: 'yes' },
      { id: 'p-b' },                              // 名前がない
      { id: 'p-c', name: '佐藤', retired: true }   // 名前が重なる
    ]
  }, fixes);
  assert.equal(r.schema, roster.SCHEMA);
  assert.equal(r.org, 'org-a');
  assert.deepEqual(r.people.map((p) => [p.id, p.name, p.retired]),
    [['p-a', '佐藤', false], ['p-b', '（名前なし p-b）', false], ['p-c', '佐藤（p-c）', true]]);
  assert.deepEqual(r.editors, ['p-a'], '名簿にいる、退いていない人の ID だけ残す（p-c は退いた人）');
  assert.equal(fixes.filter((f) => f.kind === 'editors').length, 5, '重なり・名前・数・いない ID・退いた人を知らせる');
  assert.ok(fixes.some((f) => /retired/.test(f.text)), '真偽値でない retired を知らせる');
  assert.ok(fixes.some((f) => /名前がない/.test(f.text)));
  assert.ok(fixes.some((f) => /佐藤（p-c）/.test(f.text)));
  const noEditors = [];
  assert.deepEqual(roster.normalize({ kind: 'resources', org: 'o', people: [] }, noEditors).editors, []);
  assert.deepEqual(noEditors, [], 'editors がないのはいつものことなので知らせない');
  const notList = [];
  assert.deepEqual(roster.normalize({ kind: 'resources', org: 'o', editors: 'p-a', people: [] }, notList).editors, []);
  assert.equal(notList.length, 1);
});

test('名簿: normalize で付け替えた名前もほかと重ならず、2 回めは何も直さない', () => {
  const fixes = [];
  const once = roster.normalize({ kind: 'resources', org: 'o', people: [
    { id: 'b', name: 'X（a）' }, { id: 'z', name: 'X' }, { id: 'a', name: 'X' }
  ] }, fixes);
  const names = once.people.map((p) => p.name);
  assert.equal(new Set(names).size, names.length, names.join(','));
  assert.equal(fixes.length, 1);
  const again = [];
  assert.deepEqual(roster.normalize(JSON.parse(JSON.stringify(once)), again), once);
  assert.deepEqual(again, []);
});

test('名簿: 付け替える名前は、ほかの人がもともと持つ名前を奪わない。ID の空白は除いて知らせる', () => {
  const fixes = [];
  const r = roster.normalize({ kind: 'resources', org: ' o ', people: [
    { id: 'p-a', name: 'A' }, { id: 'p-b', name: 'A' }, { id: 'p-c', name: 'A（p-b）' }, { id: ' p-d ', name: '' }, { id: 'p-e', name: '（名前なし p-d）' }
  ] }, fixes);
  assert.deepEqual(r.people.map((p) => [p.id, p.name]),
    [['p-a', 'A'], ['p-b', 'A（p-b・2）'], ['p-c', 'A（p-b）'], ['p-d', '（名前なし p-d・2）'], ['p-e', '（名前なし p-d）']]);
  assert.equal(r.org, 'o');
  assert.ok(fixes.some((f) => f.kind === 'org' && /空白/.test(f.text)));
  assert.ok(fixes.some((f) => /p-d」の前後の空白/.test(f.text)));
  const again = [];
  assert.deepEqual(roster.normalize(JSON.parse(JSON.stringify(r)), again), r);
  assert.deepEqual(again, []);
});

test('初回のサンプルは今の形式のまま書かれていて、読み込みで何も直さない', () => {
  const sample = require('../src/infrastructure/sample-project');
  const raw = sample('2026-10-12');
  assert.equal(raw.schema, project.SCHEMA);
  assert.ok(raw.members.every((m) => m.ref === null));
  assert.equal(raw.project.rosterOrg, null);
  const fixes = [];
  project.normalize(raw, fixes);
  assert.deepEqual(fixes, []);
});

test('計画と名簿を取り違えたら、どちらのデータかを伝えて断る', () => {
  assert.throws(() => project.normalize(roster.create()), /名簿のデータです/);
});

// ---- 名簿から写した担当者（計画の側） ----

function plan(extra) {
  return Object.assign({
    schema: project.SCHEMA,
    project: { name: 'P', startDate: '2026-10-01', rosterOrg: 'org-abc' },
    members: [{ id: 'm1', name: '佐藤', ref: 'p-sato' }, { id: 'm2', name: '田中', ref: null }],
    tasks: [{ id: 'g', kind: 'goal' }, { id: 'a', ownerId: 'm1' }, { id: 'b', ownerId: 'm2' }],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }]
  }, extra);
}

test('schema 5: 担当者の ref と計画の rosterOrg を読み書きの往復で保つ', () => {
  assert.ok(project.SCHEMA >= 5);
  const fixes = [];
  const d = project.normalize(plan(), fixes);
  assert.deepEqual(fixes, []);
  assert.deepEqual(d.members, [{ id: 'm1', name: '佐藤', ref: 'p-sato' }, { id: 'm2', name: '田中', ref: null }]);
  assert.equal(d.project.rosterOrg, 'org-abc');
  assert.deepEqual(project.normalize(JSON.parse(JSON.stringify(d))), d);
  assert.equal(project.create('新しい').project.rosterOrg, null);
});

test('schema 5: schema 4 までの計画はそのまま開け、担当者はこの計画だけの人（ref: null）になる', () => {
  for (const schema of [2, 3, 4]) {
    const fixes = [];
    const d = project.normalize({ schema, project: { name: 'P' }, members: [{ id: 'm1', name: '佐藤' }], tasks: [{ id: 'a', ownerId: 'm1' }], links: [] }, fixes);
    assert.equal(d.schema, project.SCHEMA);
    assert.deepEqual(d.members, [{ id: 'm1', name: '佐藤', ref: null }]);
    assert.equal(d.project.rosterOrg, null);
    assert.equal(d.tasks[0].ownerId, 'm1');
    assert.deepEqual(fixes, [], '古い形式を読むのはいつものことなので知らせない');
  }
  const old = project.normalize({ schema: 1, tasks: [{ id: 'a', owner: '田中' }] });
  assert.deepEqual(old.members, [{ id: 'm1', name: '田中', ref: null }]);
});

test('schema 5: 文字列でない ref・rosterOrg は捨てて知らせ（数も文字列にしない）、名簿の同じ人を指す 2 人めは独自の担当者にする', () => {
  const fixes = [];
  const d = project.normalize(plan({
    members: [
      { id: 'm1', name: '佐藤', ref: ' p-sato ' },
      { id: 'm2', name: '田中', ref: { id: 'x' } },
      { id: 'm3', name: '佐藤（旧）', ref: 'p-sato' },
      { id: 'm4', name: '鈴木', ref: '   ' },
      { id: 'm5', name: '高橋', ref: 7 }
    ]
  }), fixes);
  assert.deepEqual(d.members.map((m) => m.ref), ['p-sato', null, null, null, null]);
  const num = [];
  assert.equal(project.normalize(plan({ project: { name: 'P', rosterOrg: 42 } }), num).project.rosterOrg, null, '数の rosterOrg は文字列にしない');
  assert.ok(num.some((f) => f.kind === 'roster' && /文字列でない/.test(f.text)));
  const arr = [];
  assert.equal(project.normalize(plan({ project: { name: 'P', rosterOrg: ['x'] } }), arr).project.rosterOrg, null);
  assert.equal(arr.filter((f) => f.kind === 'roster').length, 1);
  for (const falsy of [0, false]) {
    const f = [];
    const z = project.normalize(plan({ project: { name: 'P', rosterOrg: falsy }, members: [{ id: 'm1', name: '佐藤', ref: falsy }] }), f);
    assert.deepEqual([z.project.rosterOrg, z.members[0].ref], [null, null], String(falsy));
    assert.deepEqual(f.map((x) => x.kind).filter((k) => k !== 'owner').sort(), ['member', 'roster'], String(falsy) + ' も文字列でない値として知らせる');
  }
  const padded = [];
  assert.equal(project.normalize(plan({ project: { name: 'P', rosterOrg: ' org-abc ' } }), padded).project.rosterOrg, 'org-abc');
  assert.deepEqual(padded, []);
  const blank = [];
  const locals = [{ id: 'm1', name: '佐藤', ref: null }, { id: 'm2', name: '田中', ref: null }];
  assert.equal(project.normalize(plan({ project: { name: 'P', rosterOrg: '  ' }, members: locals }), blank).project.rosterOrg, null);
  assert.deepEqual(blank, [], '空白だけの rosterOrg は「ない」とみなし、知らせない');
  assert.equal(fixes.filter((f) => f.kind === 'member').length, 3, '文字列でない ref（オブジェクト・数）と、同じ人を指す ref を知らせる（空白だけは知らせない）');
  assert.ok(fixes.some((f) => /高橋/.test(f.text) && /文字列でない/.test(f.text)));
  assert.ok(fixes.some((f) => /佐藤（旧）/.test(f.text) && /同じ人/.test(f.text)));
});

test('schema 5: 新しい形式の計画を断る文は、データの形式とツールの形式を示してツールを最新にするよう伝える', () => {
  assert.throws(() => project.normalize(plan({ schema: project.SCHEMA + 1 })), (e) =>
    e.newer === true && e.message.includes('データ形式 ' + (project.SCHEMA + 1)) && e.message.includes('このツールは ' + project.SCHEMA + ' まで') && /ツールを最新/.test(e.message));
});

test('担当者: 名簿から写した人（ref あり）は名前を変えられず、割り当て・並べ替え・外すことはできる', () => {
  const d = project.normalize(plan());
  const r = members.rename(d, 'm1', '佐藤 一郎');
  assert.equal(r.ok, false);
  assert.match(r.reason, /名簿から写した担当者/);
  assert.equal(members.find(d, 'm1').name, '佐藤');
  assert.equal(members.rename(d, 'm1', '田中').ok, false, '重なる名前でも、名簿の人だと伝える');
  assert.match(members.rename(d, 'm1', '田中').reason, /名簿/);
  assert.equal(members.rename(d, 'm1', ' 佐藤 ').ok, true, '同じ名前のままなら受け付ける（名前の欄を離れたとき）');
  assert.equal(members.rename(d, 'm2', '田中 花子').ok, true, '独自の担当者は名前を変えられる');
  assert.equal(members.fromRoster(members.find(d, 'm1')), true);
  assert.equal(members.fromRoster(members.find(d, 'm2')), false);
  assert.equal(members.add(d, '鈴木').member.ref, null, '計画で足した担当者は独自の担当者');

  assert.equal(members.move(d, 'm1', 1).ok, true);
  assert.deepEqual(d.members.map((m) => m.id), ['m2', 'm1', 'm3']);
  assert.deepEqual(members.remove(d, 'm1'), { ok: true, unassigned: 1 });
  assert.equal(project.findTask(d, 'a').ownerId, null);
});

test('担当者: 名簿から写した人の名前は、画面の窓口とコマンドでも変えられない', () => {
  const s = createProjectService({ doc: project.normalize(plan()), today: () => '2026-10-01' });
  const before = JSON.stringify(s.current());
  assert.equal(s.renameMember('m1', '別の名前').ok, false);
  assert.equal(JSON.stringify(s.current()), before, '断ったときは文書を変えない');
  assert.equal(s.updateTask('b', { ownerId: 'm1' }).ok, true, '割り当てはできる');
  const r = run(plan(), ['member', 'rename', '佐藤', '佐藤 一郎'], { today: '2026-10-01' });
  assert.equal(r.code, 1);
  assert.match(r.lines.join('\n'), /名簿から写した担当者/);
  assert.equal(r.doc, null, '断ったときは書かない');
});

test('schema 5: rosterOrg がないのに ref のある担当者は、どの名簿の人か分からないので、読み込みで独自の担当者にして知らせる', () => {
  for (const rosterOrg of [undefined, null, '  ', 42]) {
    const fixes = [];
    const d = project.normalize(plan({ project: { name: 'P', rosterOrg } }), fixes);
    assert.deepEqual(d.members.map((m) => m.ref), [null, null], String(rosterOrg));
    assert.equal(d.tasks.find((t) => t.id === 'a').ownerId, 'm1', '割り当てはそのまま');
    assert.ok(fixes.some((f) => f.kind === 'member' && /佐藤/.test(f.text) && /rosterOrg/.test(f.text)), String(rosterOrg));
    assert.deepEqual(project.normalize(JSON.parse(JSON.stringify(d)), []).members, d.members, '直したあとは、もう直さない');
  }
});

test('担当者: コマンドで書いたあとも ref と rosterOrg が残る', () => {
  const r = run(plan(), ['add', '新しい作業', '--before', '#1', '--owner', '佐藤'], { today: '2026-10-01' });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.doc.members.find((m) => m.id === 'm1').ref, 'p-sato');
  assert.equal(r.doc.project.rosterOrg, 'org-abc');
  assert.equal(r.doc.tasks.find((t) => t.title === '新しい作業').ownerId, 'm1');
});

test('名簿: isRoster は kind で名簿のデータか見分ける（中身の正しさは normalize で確かめる）', () => {
  assert.equal(roster.isRoster(roster.create()), true);
  assert.equal(roster.isRoster({ kind: 'resources' }), true, '中身が足りなくても、名簿のデータではある');
  for (const x of [null, undefined, 'resources', [], { kind: 'resources ' }, { project: { name: 'P' }, tasks: [] }]) {
    assert.equal(roster.isRoster(x), false, JSON.stringify(x));
  }
});
