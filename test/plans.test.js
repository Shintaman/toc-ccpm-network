'use strict';
// 計画を集めるフォルダの中の名簿の置き場所（scripts/plans.js）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const plans = require('../scripts/plans');
const roster = require('../src/domain/roster');
const project = require('../src/domain/project');

function tempDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'toc-roster-')); }
function putRoster(dir, text, name = plans.ROSTER_FILE) {
  fs.mkdirSync(path.join(dir, plans.ORG_DIR), { recursive: true });
  fs.writeFileSync(path.join(dir, plans.ORG_DIR, name), text);
}
const sample = () => ({
  kind: 'resources', schema: 1, org: 'org-7k2m9q4x1c8d', editors: ['p-3f9a0c2kq81z'],
  people: [{ id: 'p-3f9a0c2kq81z', name: '佐藤', retired: false }, { id: 'p-w1n5b7ht0e4r', name: '鈴木', retired: true }]
});

test('名簿は計画を集めるフォルダの _toc-ccpm-network/resources.json', () => {
  assert.equal(plans.ORG_DIR, '_toc-ccpm-network');
  assert.equal(plans.ROSTER_FILE, 'resources.json');
  assert.equal(plans.rosterFile('/team/plans'), path.join('/team/plans', '_toc-ccpm-network', 'resources.json'));
  assert.ok(!plans.ORG_DIR.startsWith('.'), 'ファイルを選ぶ画面で見えるよう、. で始めない');
  assert.ok(plans.planName(plans.ORG_DIR + '/resources').reason, '計画名には / を使えないので、名簿と同じ名前の計画は作れない');
});

test('名簿がなければ null（サブフォルダがないときも、サブフォルダだけあるときも）', () => {
  const dir = tempDir();
  try {
    assert.equal(plans.readRoster(dir), null);
    fs.mkdirSync(path.join(dir, plans.ORG_DIR));
    assert.equal(plans.readRoster(dir), null);
    assert.equal(plans.readRoster(path.join(dir, 'nowhere')), null, 'フォルダがなくても、名簿はないとみなす');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('名簿があれば roster.normalize でそろえて返す（直したところも返す）', () => {
  const dir = tempDir();
  try {
    putRoster(dir, JSON.stringify(sample()));
    const r = plans.readRoster(dir);
    assert.equal(r.file, plans.rosterFile(dir));
    assert.deepEqual(r.roster, roster.normalize(sample()));
    assert.deepEqual(r.fixes, []);

    const raw = sample();
    raw.org = ' org-7k2m9q4x1c8d ';
    putRoster(dir, JSON.stringify(raw));
    const fixed = plans.readRoster(dir);
    assert.equal(fixed.roster.org, 'org-7k2m9q4x1c8d');
    assert.deepEqual(fixed.fixes.map((f) => f.kind), ['org']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('名簿の場所にあっても、名簿でないもの・壊れたもの・新しい版の形式は断る', () => {
  const dir = tempDir();
  try {
    const doc = project.normalize({ project: { name: '計画' }, tasks: [{ id: 'g', kind: 'goal', title: 'ゴール' }] });
    putRoster(dir, JSON.stringify(doc));
    const asPlan = plans.readRoster(dir);
    assert.equal(asPlan.roster, undefined);
    let expected;
    try { roster.normalize(doc); } catch (e) { expected = e.message; }
    assert.ok(expected);
    assert.ok(asPlan.reason.includes(expected), '計画を置くと roster.normalize の断りを伝える: ' + asPlan.reason);
    assert.ok(asPlan.reason.includes(plans.rosterFile(dir)), 'どのファイルかを添える');
    assert.match(asPlan.reason, /これは計画のデータです/);
    assert.equal(asPlan.newer, undefined);

    putRoster(dir, 'null');
    assert.match(plans.readRoster(dir).reason, /名簿のデータが読めません/, 'JSON としては正しくても、名簿の形でなければ断る');

    putRoster(dir, '{ "kind": "resources", ');
    const broken = plans.readRoster(dir);
    assert.match(broken.reason, /名簿「.*」を読めません: JSON として読めません/);
    assert.equal(broken.newer, undefined);

    putRoster(dir, JSON.stringify(Object.assign(sample(), { schema: roster.SCHEMA + 1 })));
    const newer = plans.readRoster(dir);
    assert.equal(newer.newer, true);
    assert.match(newer.reason, /新しい版/);

    fs.rmSync(plans.rosterFile(dir));
    fs.mkdirSync(plans.rosterFile(dir));
    assert.match(plans.readRoster(dir).reason, /ファイルではありません/);

    fs.rmSync(path.join(dir, plans.ORG_DIR), { recursive: true });
    fs.writeFileSync(path.join(dir, plans.ORG_DIR), '');
    assert.match(plans.readRoster(dir).reason, /がフォルダではありません/, 'サブフォルダの名前のファイルがあれば、名簿がないとはみなさない');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('名簿のサブフォルダとその中のファイル（衝突でできた写しも）は、計画の一覧に出ない', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'alpha.json'), JSON.stringify(project.normalize({ project: { name: 'α' }, tasks: [] })));
    putRoster(dir, JSON.stringify(sample()));
    putRoster(dir, JSON.stringify(sample()), 'resources (1).json'); // Google ドライブが衝突でつくる写し
    const list = plans.createStore(dir).list();
    assert.deepEqual(list.plans.map((p) => p.name), ['alpha']);
    assert.deepEqual(list.skipped, []);
    const all = plans.listAll([dir]);
    assert.deepEqual(all.dirs[0].plans.map((p) => p.name), ['alpha']);
    assert.deepEqual(plans.summarize([dir]).dirs[0].names, ['alpha']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
