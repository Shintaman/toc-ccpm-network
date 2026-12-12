'use strict';
// 共有サーバー: 過去の版の残し方と、古い形式での上書きを断ること
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { createBackups } = require('../server/backups');
const { SCHEMA } = require('../src/domain/project');

const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'toc-'));
// 今の形式のデータ（形式を上げてもテストが今の版を表すように）
const doc = (name) => ({ schema: SCHEMA, project: { name }, tasks: [{ id: 't1', kind: 'task' }, { id: 'g1', kind: 'goal' }], links: [] });

test('保存の前の内容を 1 時間に 1 つ残す', () => {
  let t = Date.parse('2026-10-13T00:00:00Z');
  const b = createBackups({ dir: tmpdir(), now: () => t });
  assert.ok(b.beforeSave(doc('v1'), 1));
  t += 10 * 60 * 1000;
  assert.equal(b.beforeSave(doc('v2'), 2), null);
  t += HOUR;
  assert.ok(b.beforeSave(doc('v3'), 3));
  const list = b.list();
  assert.deepEqual(list.map((e) => [e.version, e.name, e.tasks]), [[3, 'v3', 1], [1, 'v1', 1]]);
  assert.equal(b.read(list[0].id).project.name, 'v3');
  assert.equal(b.read('../project.json'), null);
});

test('起動時の内容を残す（直前の控えと同じ版なら残さない）', () => {
  const b = createBackups({ dir: tmpdir(), now: () => Date.parse('2026-10-13T00:00:00Z') });
  assert.equal(b.atStart(null, 0), null);
  assert.ok(b.atStart(doc('a'), 5));
  assert.equal(b.atStart(doc('a'), 5), null);
});

test('直近 24 時間はすべて、それより前は 1 日 1 つを 30 日分残す', () => {
  let t = Date.parse('2026-09-01T00:00:00Z');
  const dir = tmpdir();
  const b = createBackups({ dir, now: () => t });
  let v = 0;
  // 40 日間、6 時間ごとに保存
  for (let i = 0; i < 40 * 4; i++) { t += 6 * HOUR; b.beforeSave(doc('x'), ++v); }
  const list = b.list();
  const ages = list.map((e) => t - Date.parse(e.at));
  assert.ok(ages.every((a) => a < 31 * DAY), '30 日より前は消す');
  const recent = ages.filter((a) => a < DAY).length;
  assert.equal(recent, 4);
  const days = new Set(list.filter((e) => t - Date.parse(e.at) >= DAY).map((e) => e.at.slice(0, 10)));
  assert.equal(days.size, list.length - recent, '24 時間より前は 1 日 1 つ');
});

function startServer(dataFile, extra) {
  return new Promise((resolve, reject) => {
    const port = 20000 + Math.floor(Math.random() * 20000);
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--port', String(port), '--host', '127.0.0.1', '--data', dataFile].concat(extra || []));
    const out = [];
    p.stdout.on('data', (c) => { out.push(String(c)); resolve({ p, url: 'http://127.0.0.1:' + port, out }); });
    p.on('error', reject);
  });
}

test('サーバー: 古い形式での上書きを断り、過去の版を一覧・取得できる', async (t) => {
  const dir = tmpdir();
  const data = path.join(dir, 'project.json');
  fs.writeFileSync(data, JSON.stringify(Object.assign(doc('最初'), { project: { name: '最初', revision: 1 } })));
  const { p, url } = await startServer(data, ['--backups', path.join(dir, 'bk')]);
  t.after(() => p.kill());
  const put = (body) => fetch(url + '/api/project', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  const old = await put({ baseVersion: null, doc: Object.assign(doc('古いツール'), { schema: SCHEMA - 1 }) });
  assert.equal(old.status, 409);
  assert.equal(JSON.parse(fs.readFileSync(data, 'utf8')).project.name, '最初');

  // 画面が新しい版を見つけるために、package.json も配る
  const pkg = await fetch(url + '/package.json');
  assert.equal(pkg.status, 200);
  assert.match(pkg.headers.get('content-type'), /^application\/json/);
  assert.equal((await pkg.json()).version, require('../package.json').version);
  for (const other of ['/project.json', '/data/project.json', '/package-lock.json', '/test/package.json', '/src/package.json']) {
    assert.equal((await fetch(url + other)).status, 404, other + ' は配らない');
  }

  const ok = await put({ baseVersion: 1, doc: doc('新しい') });
  assert.equal(ok.status, 200);
  const { backups } = await (await fetch(url + '/api/backups')).json();
  assert.equal(backups.length, 1); // 起動時の控え（直後の保存は 1 時間以内なので残さない）
  assert.equal(backups[0].name, '最初');
  const got = await (await fetch(url + '/api/backups?id=' + encodeURIComponent(backups[0].id))).json();
  assert.equal(got.doc.project.name, '最初');
  assert.equal((await fetch(url + '/api/backups?id=..%2Fproject.json')).status, 404);
  assert.ok(fs.existsSync(path.join(dir, 'bk', backups[0].id)));
});

test('サーバー: 過去の版は既定でツールの data/backups に、データの場所ごとに分けて置く（データの隣に作らない）', async (t) => {
  const crypto = require('crypto');
  const dir = tmpdir();
  const data = path.join(dir, 'plan.json');
  fs.writeFileSync(data, JSON.stringify(Object.assign(doc('最初'), { project: { name: '最初', revision: 1 } })));
  const id = crypto.createHash('sha1').update(data).digest('hex').slice(0, 8);
  const expected = path.join(__dirname, '..', 'data', 'backups', 'plan-' + id);
  const { p } = await startServer(data);
  t.after(() => { p.kill(); fs.rmSync(expected, { recursive: true, force: true }); });
  assert.deepEqual(fs.readdirSync(dir), ['plan.json']);
  assert.equal(fs.readdirSync(expected).length, 1, '起動時の控え');
});

test('サーバー: 以前の既定（データの隣の backups/）の控えは、どのデータのものか見分けられないので引き継がずに知らせる', async (t) => {
  const dir = tmpdir();
  const data = path.join(dir, 'team.json');
  fs.writeFileSync(data, JSON.stringify(Object.assign(doc('今'), { project: { name: '今', revision: 3 } })));
  fs.writeFileSync(path.join(dir, 'other.json'), JSON.stringify(doc('別の計画')));
  const legacy = path.join(dir, 'backups');
  createBackups({ dir: legacy, now: () => Date.parse('2026-10-01T00:00:00Z') }).atStart(doc('別の計画'), 3);
  const { p, url, out } = await startServer(data, ['--backups', path.join(dir, 'bk')]);
  t.after(() => p.kill());
  const { backups } = await (await fetch(url + '/api/backups')).json();
  assert.deepEqual(backups.map((b) => b.name), ['今'], '同じ版番号の別の計画の控えに紛れて、起動時の控えを省かない');
  assert.match(out.join(''), /以前の版の控えが .*backups に残っています/);
});

test('サーバー: --plan で、配っている計画の名前を名乗る', async (t) => {
  const dir = tmpdir();
  const data = path.join(dir, 'alpha.json');
  fs.writeFileSync(data, JSON.stringify(doc('α')));
  const { p, url } = await startServer(data, ['--plan', 'alpha', '--backups', path.join(dir, 'bk')]);
  t.after(() => p.kill());
  assert.equal((await (await fetch(url + '/api/project')).json()).plan, 'alpha');
});
