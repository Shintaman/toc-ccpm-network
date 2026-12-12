'use strict';
// JSON を操作するコマンド（scripts/toc.js と src/cli/commands.js）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run } = require('../src/cli/commands');
const { main, MARKER } = require('../scripts/toc');
const project = require('../src/domain/project');
const schedule = require('../src/domain/schedule');
const { createProjectService } = require('../src/application/project-service');
const sample = require('../src/infrastructure/sample-project');

const TODAY = '2026-10-17';
const plan = () => JSON.parse(JSON.stringify(sample(TODAY)));
const cmd = (raw, ...args) => run(raw, args, { today: TODAY });
/** 書いた結果に続けてコマンドを流す */
function chain(raw, ...steps) {
  let doc = raw, r;
  for (const s of steps) { r = run(doc, s, { today: TODAY }); if (r.doc) doc = r.doc; }
  return { r, doc };
}
const byNo = (doc, no) => doc.tasks.find((t) => t.no === no);

test('summary: 実行中は確定時の約束の完了日を出し、計画の完了予定が動いたら並べて出す', () => {
  const baseline = require('../src/domain/baseline');
  const network = require('../src/domain/network');
  // g ← a(3) ← b(2)、g ← c(1)。チェーンは b → a → g
  const chainDoc = (startDate) => project.normalize({
    schema: 2, project: { name: 't', bufferRatio: 0.5, startDate, nonWorking: { weekends: false, national: false } },
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 3 }, { id: 'b', title: 'B', duration: 2 }, { id: 'c', title: 'C', duration: 1 }],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'a' }, { from: 'c', to: 'g' }]
  });
  const commit = (d) => { baseline.commit(d, baseline.create(d, schedule.analyze(d, { today: TODAY }), TODAY)); return d; };
  const doc = commit(chainDoc('2026-10-01'));
  const promised = doc.project.baseline.end;
  const same = cmd(JSON.parse(JSON.stringify(doc)), 'summary');
  assert.equal(same.data.promisedEnd, promised);
  assert.equal(same.data.endMoved, false);
  assert.ok(same.lines.some((l) => l.includes('約束の完了日 ' + promised)));
  assert.ok(!same.lines.some((l) => l.startsWith('計画の完了予定')), '動いていなければ出さない');

  // チェーン上の未着手の作業を消すと、計画の完了予定だけが早まる
  network.removeTask(doc, 'b');
  const moved = cmd(JSON.parse(JSON.stringify(doc)), 'summary');
  assert.equal(moved.data.promisedEnd, promised, '約束は動かない');
  assert.equal(moved.data.endMoved, true);
  assert.ok(moved.data.end < promised);
  assert.ok(moved.lines.some((l) => l.includes('約束の完了日 ' + promised)));
  assert.ok(moved.lines.some((l) => l.startsWith('計画の完了予定 ' + moved.data.end)));

  // 開始日がないまま確定したときは、約束を日付で持たないので「—」と出し、計画の完了予定を並べる
  const undated = cmd(JSON.parse(JSON.stringify(commit(chainDoc(null)))), 'summary');
  assert.equal(undated.data.promisedEnd, null);
  assert.ok(undated.lines.some((l) => l.includes('約束の完了日 —')));
  assert.ok(undated.lines.some((l) => /^計画の完了予定 [\d.]+ 日後/.test(l)));
});

test('読むコマンドは画面と同じ計算を返し、書き込まない', () => {
  const raw = plan();
  const an = schedule.analyze(project.normalize(plan()), { today: TODAY });
  const s = cmd(raw, 'summary');
  assert.equal(s.doc, null);
  assert.equal(s.data.end, an.dates.end);
  assert.equal(s.data.chainLength, an.chainLength);
  assert.equal(s.data.projectBuffer, an.projectBuffer);

  const doc = project.normalize(plan());
  const ready = cmd(raw, 'ready').data.tasks.map((t) => t.id);
  assert.deepEqual(ready, schedule.readyOrder(doc, an), 'カンバンの「着手可能」と同じ順');
  assert.ok(cmd(raw, 'doing').data.tasks.every((t) => t.status === 'doing'));
  const crit = cmd(raw, 'chain').data.chain.map((t) => t.id).sort();
  assert.deepEqual(crit, doc.tasks.filter((t) => an.tasks[t.id].critical).map((t) => t.id).sort());
  assert.equal(cmd(raw, 'list', '--status', 'doing').data.tasks.length, cmd(raw, 'doing').data.tasks.length);
});

test('タスクは #番号・ID・タイトルの一部で指せる。あいまいなら候補を出して断る', () => {
  const raw = plan();
  const t = project.normalize(plan()).tasks[4];
  assert.equal(cmd(raw, 'task', '#' + t.no).data.task.id, t.id);
  assert.equal(cmd(raw, 'task', String(t.no)).data.task.id, t.id);
  assert.equal(cmd(raw, 'task', t.id).data.task.id, t.id);
  assert.equal(cmd(raw, 'task', '受入テストで').data.task.title, '受入テストで合格');
  const amb = cmd(raw, 'task', 'トレーニング');
  assert.equal(amb.code, 1);
  assert.match(amb.lines[0], /件あります/);
  assert.equal(cmd(raw, 'task', 'ありえない題').code, 1);
});

test('add: 前提として足す・線の間に挟む・担当を付ける（なければ断る）', () => {
  const doc = project.normalize(plan());
  const goal = doc.tasks.find((t) => t.kind === 'goal');
  const r = cmd(doc, 'add', '周知メールを送る', '--before', '#' + goal.no, '--days', '2', '--owner', '佐藤');
  assert.equal(r.code, 0);
  const added = r.doc.tasks.find((t) => t.title === '周知メールを送る');
  assert.equal(added.no, doc.project.lastNo + 1, '番号は画面と同じく続きから');
  assert.equal(added.duration, 2);
  assert.ok(r.doc.links.some((l) => l.from === added.id && l.to === goal.id));

  // 線 A → B があれば、その間に挟む（A → B は外す）
  const l = doc.links[0], a = doc.tasks.find((t) => t.id === l.from), b = doc.tasks.find((t) => t.id === l.to);
  const ins = cmd(doc, 'add', '間の作業', '--after', '#' + a.no, '--before', '#' + b.no).doc;
  const mid = ins.tasks.find((t) => t.title === '間の作業');
  assert.ok(!ins.links.some((x) => x.from === a.id && x.to === b.id));
  assert.ok(ins.links.some((x) => x.from === a.id && x.to === mid.id) && ins.links.some((x) => x.from === mid.id && x.to === b.id));

  const no = cmd(doc, 'add', 'x', '--before', '#1', '--owner', 'いない人');
  assert.equal(no.code, 1);
  assert.equal(no.doc, null, '断ったら書かない');
  const neu = cmd(doc, 'add', 'x', '--before', '#1', '--new-owner', '山田').doc;
  assert.ok(neu.members.some((m) => m.name === '山田'));
});

test('add --after: 結果（後工程）として足す。ゴールの先には足さず、書かない', () => {
  const doc = project.normalize(plan());
  const goal = doc.tasks.find((t) => t.kind === 'goal'), src = doc.tasks.find((t) => t.kind === 'task');
  const r = cmd(doc, 'add', '後工程', '--after', '#' + src.no, '--days', '3');
  assert.equal(r.code, 0);
  const added = r.doc.tasks.find((t) => t.title === '後工程');
  assert.equal(added.duration, 3);
  assert.ok(r.doc.links.some((l) => l.from === src.id && l.to === added.id));
  assert.match(r.lines.join('\n'), /ゴールにつながっていません/);

  const no = cmd(doc, 'add', 'x', '--after', '#' + goal.no);
  assert.equal(no.code, 1);
  assert.equal(no.doc, null, '断ったら書かない');
});

test('link は循環を断り、遠回りで届くつながりを知らせる。unlink は孤立を知らせる', () => {
  const raw = { project: { name: 'P', startDate: '2026-10-01' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }],
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'g' }] };
  const doc = project.normalize(raw);
  const no = (id) => '#' + doc.tasks.find((t) => t.id === id).no;
  const r = cmd(doc, 'link', no('a'), no('c'));
  assert.equal(r.code, 0);
  assert.deepEqual(r.data.redundant, [{ from: no('a'), to: no('c') }]);
  assert.match(r.lines.join('\n'), /を通っても届く/);
  const loop = cmd(doc, 'link', no('c'), no('a'));
  assert.equal(loop.code, 1);
  assert.match(loop.lines[0], /循環/);
  const u = cmd(doc, 'unlink', no('c'), no('g'));
  assert.deepEqual(u.data.stranded, [no('c')]);
});

test('remove は前後をつなぎ直す（--no-bridge でつなぎ直さない）', () => {
  const raw = { project: { name: 'P', startDate: '2026-10-01' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A' }, { id: 'x', title: 'X' }],
    links: [{ from: 'a', to: 'x' }, { from: 'x', to: 'g' }] };
  const doc = project.normalize(raw);
  const x = '#' + doc.tasks.find((t) => t.id === 'x').no;
  assert.deepEqual(cmd(doc, 'remove', x).doc.links, [{ from: 'a', to: 'g' }]);
  assert.deepEqual(cmd(doc, 'remove', x, '--no-bridge').doc.links, []);
});

test('進み具合: start / remaining / done は画面と同じく日付を記録する', () => {
  const doc = project.normalize(plan());
  const t = doc.tasks.find((x) => x.kind === 'task' && x.status === 'todo');
  const { doc: d1 } = chain(doc, ['start', '#' + t.no, '--remaining', '2']);
  assert.equal(byNo(d1, t.no).status, 'doing');
  assert.equal(byNo(d1, t.no).startedOn, TODAY);
  assert.equal(byNo(d1, t.no).remaining, 2);
  const { doc: d2 } = chain(d1, ['remaining', '#' + t.no, '1'], ['done', '#' + t.no, '--actual', '3']);
  assert.equal(byNo(d2, t.no).status, 'done');
  assert.equal(byNo(d2, t.no).finishedOn, TODAY);
  assert.equal(byNo(d2, t.no).actual, 3);
  // 画面のサービスで同じ操作をしたときと同じ結果になる
  const s = createProjectService({ doc: project.normalize(plan()), today: () => TODAY });
  s.updateTask(t.id, { status: 'doing', remaining: 2 });
  s.updateTask(t.id, { remaining: 1 });
  s.updateTask(t.id, { status: 'done', actual: 3 });
  const mine = Object.assign({}, project.findTask(s.current(), t.id)), theirs = Object.assign({}, byNo(d2, t.no));
  assert.deepEqual(theirs, mine);
  assert.equal(cmd(d2, 'remaining', '#' + t.no, '1').code, 1, '完了した作業の残りは直せない');
  const goal = d2.tasks.find((x) => x.kind === 'goal');
  assert.equal(cmd(d2, 'done', '#' + goal.no).code, 1);
});

test('check: 読み込みで直したところ・警告・省けるつながりを出し、問題があれば終了コード 2', () => {
  const raw = {
    project: { name: 'P', startDate: '2026-10-01' }, members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G', no: 1 }, { id: 'a', title: 'A', no: 2, ownerId: 'm9' }, { id: 'a', title: 'A2' }, { id: 'b', title: 'B', no: 2 }, { id: 'c', title: 'C' }],
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'g' }, { from: 'a', to: 'g' }, { from: 'a', to: 'zz' }, { from: 'a', to: 'b' }]
  };
  const r = cmd(raw, 'check');
  assert.equal(r.code, 2);
  const kinds = r.data.fixes.map((f) => f.kind).sort();
  assert.deepEqual(kinds, ['link', 'link', 'number', 'owner', 'task']);
  assert.ok(r.data.warnings.some((w) => /ゴールにつながっていません/.test(w.text) && w.tasks.length === 1), 'C は孤立');
  assert.equal(r.data.redundant.length, 1, 'A → G は B を通って届く');
  assert.equal(r.doc, null, 'check は書かない');

  const clean = { project: { name: 'P' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }], links: [] };
  assert.equal(cmd(clean, 'check').code, 0);
});

test('新しい版の形式のファイルは開かない', () => {
  const r = cmd(Object.assign(plan(), { schema: 99 }), 'summary');
  assert.equal(r.code, 1);
  assert.equal(r.data.newer, true);
});

test('scripts/toc.js: 変わったときだけ書き、--dry-run では書かず、読んでから外で変わっていれば上書きしない', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-cli-'));
  const file = path.join(dir, 'plan.json');
  fs.writeFileSync(file, JSON.stringify(project.normalize(plan()), null, 2));
  const out = [], err = [];
  const w1 = process.stdout.write, w2 = process.stderr.write;
  process.stdout.write = (s) => { out.push(s); return true; };
  process.stderr.write = (s) => { err.push(s); return true; };
  try {
    const before = fs.readFileSync(file, 'utf8');
    assert.equal(await main(['summary', '--file', file, '--today', TODAY], {}), 0);
    assert.equal(fs.readFileSync(file, 'utf8'), before, '読むだけなら書かない');
    assert.equal(await main(['add', '下書き', '--before', '#1', '--dry-run'], { TOC_FILE: file }), 0);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal(await main(['add', '本番', '--before', '#1', '--json'], { TOC_FILE: file }), 0);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(saved.tasks.some((t) => t.title === '本番'));
    assert.equal(JSON.parse(out[out.length - 1]).saved, true);
    assert.deepEqual(fs.readdirSync(dir), ['plan.json'], '一時ファイルを残さない');

    // 読んだあと、書く前に外で書き換わった
    const read = fs.readFileSync;
    let calls = 0;
    fs.readFileSync = function (p, enc) {
      const text = read.call(fs, p, enc);
      if (p === file && ++calls === 2) return text + ' ';
      return text;
    };
    try { assert.equal(await main(['add', '衝突', '--before', '#1'], { TOC_FILE: file }), 1); } finally { fs.readFileSync = read; }
    assert.ok(!JSON.parse(fs.readFileSync(file, 'utf8')).tasks.some((t) => t.title === '衝突'));
    assert.match(err.join(''), /書き換わりました/);
    assert.equal(await main(['summary'], {}, { cwd: dir }), 1, '指定がなく、探しても見つからなければ断る');
  } finally {
    process.stdout.write = w1; process.stderr.write = w2;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 標準出力と標準エラーを集めながら main を呼ぶ */
async function capture(fn) {
  const out = [];
  const w1 = process.stdout.write, w2 = process.stderr.write;
  process.stdout.write = process.stderr.write = (s) => { out.push(s); return true; };
  try { return { code: await fn(), text: out.join('') }; } finally { process.stdout.write = w1; process.stderr.write = w2; }
}

test('scripts/toc.js: 計画は TOC_PLANS に集め、プロジェクトには目印だけを置く', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-plans-'));
  const plans = path.join(root, 'plans');
  const repo = path.join(root, 'repo');
  const sub = path.join(repo, 'src', 'deep');
  fs.mkdirSync(plans);
  fs.mkdirSync(sub, { recursive: true });
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const env = { TOC_PLANS: plans, HOME: home }; // HOME も差し替え、使う人の設定に左右されないようにする
  try {
    assert.equal((await capture(() => main(['init', 'alpha'], { HOME: home }, { cwd: repo }))).code, 1, '計画を集めるフォルダが決まっていなければ断る');
    const made = await capture(() => main(['init', 'alpha', '受発注の本番稼働', '--start', '2026-11-02', '--mark'], env, { cwd: repo }));
    assert.equal(made.code, 0);
    const file = path.join(plans, 'alpha.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(doc.project.name, '受発注の本番稼働');
    assert.equal(doc.project.startDate, '2026-11-02');
    assert.deepEqual(doc.tasks.map((t) => t.kind), ['goal']);
    assert.equal(fs.readFileSync(path.join(repo, MARKER), 'utf8').trim(), 'alpha');
    assert.deepEqual(fs.readdirSync(repo).sort(), [MARKER, 'src'].sort(), 'プロジェクトには目印だけ');

    assert.equal((await capture(() => main(['add', '前提', '--before', '#1'], env, { cwd: sub }))).code, 0, 'サブフォルダからでも目印を見つける');
    assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).tasks.some((t) => t.title === '前提'));

    // 別の worktree から同じ計画につなぐ: 計画は作り直さず、目印だけ置く
    const wt = path.join(root, 'worktree');
    fs.mkdirSync(wt);
    const before = fs.readFileSync(file, 'utf8');
    const joined = await capture(() => main(['init', 'alpha', '--mark'], env, { cwd: wt }));
    assert.equal(joined.code, 0);
    assert.match(joined.text, /もうある/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.equal((await capture(() => main(['init', 'beta', '--mark'], env, { cwd: wt }))).code, 1, '目印がほかの計画を指していれば断る');
    assert.ok(!fs.existsSync(path.join(plans, 'beta.json')));

    assert.equal((await capture(() => main(['init', '../escape'], env, { cwd: root }))).code, 1, 'フォルダをまたぐ名前は断る');

    // --mark がなければ計画だけ作り、目印は置かない。使うときは --plan で指す
    const bare = path.join(root, 'bare');
    fs.mkdirSync(bare);
    const gamma = await capture(() => main(['init', 'gamma'], env, { cwd: bare }));
    assert.equal(gamma.code, 0);
    assert.match(gamma.text, /--plan gamma/);
    assert.ok(fs.existsSync(path.join(plans, 'gamma.json')));
    assert.deepEqual(fs.readdirSync(bare), [], '目印を置かない');
    assert.equal((await capture(() => main(['init', 'gamma'], env, { cwd: bare }))).code, 1, 'ある計画は上書きしない');
    assert.equal((await capture(() => main(['add', 'γの前提', '--before', '#1', '--plan', 'gamma'], env, { cwd: bare }))).code, 0);
    assert.equal((await capture(() => main(['summary'], env, { cwd: bare }))).code, 1, '--plan も目印もなければ断る（どこにも書かない）');
    const missing = await capture(() => main(['summary', '--plan', 'nothing'], env, { cwd: sub }));
    assert.equal(missing.code, 1);
    assert.match(missing.text, /計画「nothing」がありません/);
    assert.equal((await capture(() => main(['summary'], env, { cwd: root }))).code, 1, '目印がなければ断る');

    fs.writeFileSync(path.join(plans, 'other.json'), JSON.stringify(project.normalize(plan()), null, 2));
    const viaPlan = await capture(() => main(['summary', '--plan', 'other', '--json'], env, { cwd: sub }));
    assert.equal(JSON.parse(viaPlan.text).name, plan().project.name, '--plan は目印より優先');
    const viaEnv = await capture(() => main(['summary', '--json'], Object.assign({ TOC_FILE: path.join(plans, 'other.json') }, env), { cwd: sub }));
    assert.equal(JSON.parse(viaEnv.text).name, plan().project.name, 'TOC_FILE は目印より優先');
    const viaServer = await capture(() => main(['summary'], Object.assign({ TOC_SERVER: 'http://127.0.0.1:1' }, env), { cwd: sub }));
    assert.equal(viaServer.code, 1, 'TOC_SERVER があれば手元の計画ではなくサーバーへ行く');
    assert.match(viaServer.text, /共有サーバー/);

    const list = JSON.parse((await capture(() => main(['plans', '--json'], env, { cwd: sub }))).text);
    assert.deepEqual(list.plans.map((p) => [p.name, p.here]), [['alpha', true], ['gamma', false], ['other', false]]);

    // setup で覚えたフォルダは、環境変数がなくても使える
    const noEnv = { HOME: home };
    assert.equal((await capture(() => main(['setup', path.join(root, 'nowhere')], noEnv, { cwd: root }))).code, 1, 'ないフォルダは断る');
    assert.equal((await capture(() => main(['setup', '~/../plans'], noEnv, { cwd: root }))).code, 0, '~ はホームフォルダ');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, '.config', 'toc-ccpm-network', 'config.json'), 'utf8')).plans, [plans]);
    assert.equal((await capture(() => main(['summary'], noEnv, { cwd: sub }))).code, 0);
    assert.match((await capture(() => main(['setup'], noEnv, { cwd: sub }))).text, new RegExp(plans.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scripts/toc.js: 計画を集めるフォルダは見せる範囲ごとに足せ、計画名で探す（重なり・読めないフォルダは断る）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-multi-'));
  const mine = path.join(root, 'mine');
  const team = path.join(root, 'team');
  const repo = path.join(root, 'repo');
  for (const d of [mine, team, repo]) fs.mkdirSync(d);
  const env = { HOME: root };
  const config = path.join(root, '.config', 'toc-ccpm-network', 'config.json');
  const put = (dir, name) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(project.normalize(plan()), null, 2));
  const run_ = (args, e) => capture(() => main(args, e || env, { cwd: repo }));
  try {
    // 前の形（フォルダ 1 つの文字列）の設定も読める
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify({ plans: mine }));
    put(mine, 'solo');
    assert.equal((await run_(['summary', '--plan', 'solo'])).code, 0);

    // setup は足す。同じフォルダを書き方を変えて足しても 1 つ
    put(team, 'shared');
    assert.equal((await run_(['setup', team])).code, 0);
    assert.equal((await run_(['setup', path.join(team, '..', 'team')])).code, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')).plans, [mine, team]);
    assert.equal((await run_(['summary', '--plan', 'solo'])).code, 0, '前のフォルダの計画も使える');
    assert.equal((await run_(['summary', '--plan', 'shared'])).code, 0, '足したフォルダの計画も使える');

    // 一覧はフォルダごと
    const list = JSON.parse((await run_(['plans', '--json'])).text);
    assert.deepEqual(list.plans.map((p) => [p.name, p.dir]), [['solo', mine], ['shared', team]]);
    const folders = JSON.parse((await run_(['folders', '--json'])).text);
    assert.deepEqual(folders.dirs.map((d) => [d.dir, d.count]), [[mine, 1], [team, 1]]);

    // フォルダが 2 つ以上なら、init は作る先の指定を求める
    assert.equal((await run_(['init', 'fresh'])).code, 1);
    assert.ok(!fs.existsSync(path.join(mine, 'fresh.json')) && !fs.existsSync(path.join(team, 'fresh.json')));
    assert.equal((await run_(['init', 'fresh', '--in', path.join(root, 'repo')])).code, 1, '計画を集めるフォルダでなければ断る');
    assert.equal((await run_(['init', 'fresh', '--in'])).code, 1, '値のない --in は断る');
    assert.equal((await run_(['init', 'fresh', '--in', team])).code, 0);
    assert.ok(fs.existsSync(path.join(team, 'fresh.json')));
    assert.equal((await run_(['init', 'fresh', '--in', mine])).code, 1, 'ほかのフォルダにある名前では作らない');
    assert.ok(!fs.existsSync(path.join(mine, 'fresh.json')));
    assert.equal((await run_(['init', 'shared', '--mark'])).code, 0, '--mark はある計画に目印だけ置く（--in は要らない）');
    fs.rmSync(path.join(repo, MARKER));
    const elsewhere = await run_(['init', 'shared', '--in', mine, '--mark']);
    assert.equal(elsewhere.code, 1, '--in と計画のあるフォルダが食い違えば、黙ってほかのフォルダの計画を使わない');
    assert.ok(!fs.existsSync(path.join(repo, MARKER)) && !fs.existsSync(path.join(mine, 'shared.json')));

    // 名前が重なれば、どちらも書き換えずに断る。setup・folders・plans で知らせる
    put(mine, 'shared');
    const before = [fs.readFileSync(path.join(mine, 'shared.json'), 'utf8'), fs.readFileSync(path.join(team, 'shared.json'), 'utf8')];
    const dup = await run_(['add', 'x', '--before', '#1', '--plan', 'shared']);
    assert.equal(dup.code, 1);
    assert.match(dup.text, /2 か所/);
    assert.equal((await run_(['add', 'x', '--before', '#1'])).code, 1, '目印で指しても断る');
    assert.deepEqual([fs.readFileSync(path.join(mine, 'shared.json'), 'utf8'), fs.readFileSync(path.join(team, 'shared.json'), 'utf8')], before);
    assert.match((await run_(['folders'])).text, /名前が重なっている計画: shared/);
    assert.match((await run_(['setup', team])).text, /名前が重なっている計画: shared/);
    assert.ok(JSON.parse((await run_(['plans', '--json'])).text).plans.filter((p) => p.name === 'shared').every((p) => p.duplicate));
    fs.writeFileSync(path.join(repo, MARKER), 'shared\n');
    assert.ok(JSON.parse((await run_(['plans', '--json'])).text).plans.every((p) => !p.here), '重なった計画には、目印で使える印（*）を付けない');
    fs.rmSync(path.join(repo, MARKER));
    fs.rmSync(path.join(mine, 'shared.json'));

    // 読めないフォルダがあれば --plan は断るが、一覧はほかのフォルダの分を出す
    const gone = path.join(root, 'gone');
    fs.mkdirSync(gone);
    assert.equal((await run_(['setup', gone])).code, 0);
    fs.rmSync(gone, { recursive: true });
    const blocked = await run_(['summary', '--plan', 'solo']);
    assert.equal(blocked.code, 1);
    assert.match(blocked.text, /読めません/);
    assert.match(blocked.text, /folders remove/, '外し方は実際にあるコマンドで案内する');
    const partial = await run_(['plans', '--json']);
    assert.equal(partial.code, 0);
    assert.deepEqual(JSON.parse(partial.text).plans.map((p) => p.name).sort(), ['fresh', 'shared', 'solo']);
    assert.match((await run_(['guide'])).text, /gone」を読めません/, '読めないフォルダは一覧に出す');

    // folders remove は設定から外すだけ（中の計画は消さない）。ないフォルダも外せる
    assert.equal((await run_(['folders', 'remove', gone])).code, 0);
    assert.equal((await run_(['summary', '--plan', 'solo'])).code, 0);
    assert.equal((await run_(['folders', 'remove', team])).code, 0);
    assert.ok(fs.existsSync(path.join(team, 'shared.json')));
    assert.deepEqual(JSON.parse(fs.readFileSync(config, 'utf8')).plans, [mine]);
    assert.equal((await run_(['folders', 'remove', team])).code, 1, '設定にないフォルダは断る');
    assert.equal((await run_(['folders', 'drop', mine])).code, 1, '知らない使い方は断る');
    assert.equal((await run_(['init', 'one'])).code, 0, 'フォルダが 1 つなら --in は要らない');
    assert.ok(fs.existsSync(path.join(mine, 'one.json')));

    // ファイル名が分解形（Mac の Finder や Google ドライブで作ると起きやすい）でも、ファイルシステムが同じとみなせば指せる
    const nfd = 'プラン'.normalize('NFD');
    put(mine, nfd);
    if (fs.existsSync(path.join(mine, 'プラン.json'))) {
      assert.equal((await run_(['summary', '--plan', 'プラン'])).code, 0, '合成形で指しても見つかる');
      assert.equal((await run_(['init', 'プラン'])).code, 1, 'あるのに作ろうとしない');
    }
    fs.rmSync(path.join(mine, nfd + '.json'));

    // 名前の重なりは、--plan と同じくファイルシステムで決める（Object の組み込みの名前、Mac の大文字小文字）
    for (const n of ['constructor', '__proto__']) { put(mine, n); put(team, n); }
    put(mine, 'Case');
    put(team, 'case');
    const caseFolded = fs.existsSync(path.join(mine, 'case.json'));
    const both = { HOME: root, TOC_PLANS: [mine, team].join(path.delimiter) };
    const dups = JSON.parse((await run_(['plans', '--json'], both)).text).duplicates;
    assert.deepEqual(dups.filter((n) => n !== 'Case' && n !== 'case').sort(), ['__proto__', 'constructor']);
    assert.equal(dups.includes('Case'), caseFolded, '大文字小文字を区別しないファイルシステムでだけ重なり');
    assert.equal((await run_(['summary', '--plan', 'case'], both)).code === 1, caseFolded, '一覧と --plan の判断がそろう');
    assert.deepEqual(JSON.parse((await run_(['folders', '--json'], both)).text).duplicates.sort(), dups.sort(), 'folders も同じ');
    for (const n of ['constructor', '__proto__', 'Case']) fs.rmSync(path.join(mine, n + '.json'));
    for (const n of ['constructor', '__proto__', 'case']) fs.rmSync(path.join(team, n + '.json'));

    // フォルダは読めても、中のファイルを確かめられない（権限がない）ときは、無いとみなして作ったりしない
    if (process.getuid && process.getuid() !== 0) {
      fs.chmodSync(mine, 0o444);
      try {
        const locked = await run_(['init', 'solo', '--in', team], both);
        assert.equal(locked.code, 1);
        assert.match(locked.text, /確かめられません/);
        assert.ok(!fs.existsSync(path.join(team, 'solo.json')));
      } finally {
        fs.chmodSync(mine, 0o755);
      }
    }

    // 書き込めないフォルダでは、例外の中身を出して落ちずに断る。計画は壊さず、一時ファイルも残さない
    if (process.getuid && process.getuid() !== 0) {
      const roEnv = { HOME: root, TOC_PLANS: mine };
      const solo = path.join(mine, 'solo.json');
      const before = fs.readFileSync(solo, 'utf8');
      fs.chmodSync(mine, 0o555);
      try {
        const made = await run_(['init', 'nope'], roEnv);
        assert.equal(made.code, 1);
        assert.match(made.text, /扱えませんでした/);
        assert.doesNotMatch(made.text, /at /, 'スタックトレースを出さない');
        const wrote = await run_(['add', 'x', '--before', '#1', '--plan', 'solo'], roEnv);
        assert.equal(wrote.code, 1);
        assert.match(wrote.text, /扱えませんでした/);
        const jsonOut = JSON.parse((await run_(['add', 'x', '--before', '#1', '--plan', 'solo', '--json'], roEnv)).text);
        assert.equal(jsonOut.ok, false, '--json でも断りの形で返す');
      } finally {
        fs.chmodSync(mine, 0o755);
      }
      assert.equal(fs.readFileSync(solo, 'utf8'), before);
      assert.deepEqual(fs.readdirSync(mine).filter((f) => f.startsWith('.')), [], '一時ファイルを残さない');
    }

    // 書いている途中で失敗しても（ここではファイルの大きさの上限。path の付かないエラー）、書きかけを残さずに断る
    {
      const env1 = { HOME: root, TOC_PLANS: mine };
      const solo = path.join(mine, 'solo.json');
      const before = fs.readFileSync(solo, 'utf8');
      const files = require('../scripts/files');
      const realWrite = files.io.writeSync;
      files.io.writeSync = (fd, buf, off, len) => {
        realWrite(fd, buf, off, Math.min(len, 16)); // 少し書いてから失敗する
        throw Object.assign(new Error('EFBIG: file too large, write'), { code: 'EFBIG', errno: -27, syscall: 'write' });
      };
      let made, wrote, jsonOut;
      try {
        made = await run_(['init', 'half'], env1);
        wrote = await run_(['add', 'x', '--before', '#1', '--plan', 'solo'], env1);
        jsonOut = JSON.parse((await run_(['add', 'x', '--before', '#1', '--plan', 'solo', '--json'], env1)).text);
      } finally {
        files.io.writeSync = realWrite;
      }
      assert.equal(made.code, 1);
      assert.match(made.text, /half\.json」を扱えませんでした（EFBIG.*途中まで書いたファイルは消しました/s);
      assert.ok(!fs.existsSync(path.join(mine, 'half.json')), '作りかけの計画を残さない');
      assert.equal(wrote.code, 1);
      assert.equal(jsonOut.ok, false, '--json でも断りの形で返す');
      assert.equal(fs.readFileSync(solo, 'utf8'), before, '元の計画はそのまま');
      assert.deepEqual(fs.readdirSync(mine).filter((f) => f.startsWith('.')), [], '一時ファイルを残さない');
      assert.equal((await run_(['init', 'half'], env1)).code, 0, 'やり直せば作れる');
      fs.rmSync(path.join(mine, 'half.json'));
    }

    // 置き換えは、シンボリックリンクを残してリンク先を書き換え、権限も引き継ぐ（設定ファイルを dotfiles で管理している人がいる）
    if (process.platform !== 'win32') {
      const real = path.join(root, 'real-config.json');
      const link = path.join(root, 'linked', '.config', 'toc-ccpm-network', 'config.json');
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.writeFileSync(real, JSON.stringify({ plans: [mine] }));
      fs.chmodSync(real, 0o600);
      fs.symlinkSync(real, link);
      assert.equal((await run_(['setup', team], { HOME: path.join(root, 'linked') })).code, 0);
      assert.ok(fs.lstatSync(link).isSymbolicLink(), 'リンクのまま');
      assert.deepEqual(JSON.parse(fs.readFileSync(real, 'utf8')).plans, [mine, team], 'リンク先が書き換わる');
      assert.equal(fs.statSync(real).mode & 0o777, 0o600, '権限を引き継ぐ');

      // リンク先がまだない・たどれないリンクは、自分ではたどらずに断る。リンクも、ほかのファイルも書き換えない
      //   相対リンクの .. と、途中のフォルダのリンクが重なる構成（home/.config/toc-ccpm-network → dotfiles/config/、
      //   その中の config.json → ../settings.json）でも、文字の上で .. を片づけた先に書いたりしない
      const dot = path.join(root, 'dotfiles');
      fs.mkdirSync(path.join(dot, 'config'), { recursive: true });
      const home4 = path.join(root, 'linked4');
      fs.mkdirSync(path.join(home4, '.config'), { recursive: true });
      fs.symlinkSync(path.join(dot, 'config'), path.join(home4, '.config', 'toc-ccpm-network'));
      const link4 = path.join(dot, 'config', 'config.json');
      fs.symlinkSync('../settings.json', link4);
      const decoy = path.join(home4, '.config', 'settings.json');
      fs.writeFileSync(decoy, 'unrelated');
      const broken = await run_(['setup', team], { HOME: home4 });
      assert.equal(broken.code, 1);
      assert.match(broken.text, /シンボリックリンクの先がない/);
      assert.ok(fs.lstatSync(link4).isSymbolicLink(), 'リンクは残す');
      assert.ok(!fs.existsSync(path.join(dot, 'settings.json')), 'リンク先を勝手に作らない');
      assert.equal(fs.readFileSync(decoy, 'utf8'), 'unrelated', 'ほかのファイルを書き換えない');
      const loop = path.join(root, 'loop.json');
      fs.symlinkSync(loop, loop);
      assert.throws(() => require('../scripts/files').replaceFile(loop, 'x'), (e) => e.brokenLink === true, '循環したリンクも断る');
      assert.ok(fs.lstatSync(loop).isSymbolicLink());
    }

    // 目印が書けなくても、作った計画のことは伝える
    if (process.getuid && process.getuid() !== 0) {
      const ro = path.join(root, 'ro-repo');
      fs.mkdirSync(ro);
      fs.chmodSync(ro, 0o555);
      try {
        const r = await capture(() => main(['init', 'marked', '--mark'], { HOME: root, TOC_PLANS: mine }, { cwd: ro }));
        assert.equal(r.code, 1);
        assert.match(r.text, /計画「marked」は作りました/);
      } finally {
        fs.chmodSync(ro, 0o755);
      }
      assert.ok(fs.existsSync(path.join(mine, 'marked.json')));
      fs.rmSync(path.join(mine, 'marked.json'));
    }

    // TOC_PLANS で指したフォルダは folders remove では外せないので、そう伝える
    const removeEnv = await run_(['folders', 'remove', team], { HOME: root, TOC_PLANS: team });
    assert.equal(removeEnv.code, 1);
    assert.match(removeEnv.text, /TOC_PLANS から外して/);
    assert.equal((await run_(['summary', '--plan', 'solo'], { HOME: root, TOC_PLANS: path.delimiter })).code, 0, '区切りだけの TOC_PLANS は無いのと同じ（設定を使う）');

    // TOC_PLANS は PATH と同じ区切りで複数書け、設定より優先
    const viaEnv = { HOME: root, TOC_PLANS: [team, mine].join(path.delimiter) };
    assert.equal((await run_(['summary', '--plan', 'shared'], viaEnv)).code, 0);
    assert.deepEqual(JSON.parse((await run_(['folders', '--json'], viaEnv)).text).dirs.map((d) => d.dir), [team, mine]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scripts/plans.js: 計画名からフォルダを決める規則（ファイルに触れない）', () => {
  const { pickPlan, NO_DIR } = require('../scripts/plans');
  const rows = [
    // [説明, 読んだ結果, 計画名, 期待]
    ['フォルダがない', [], 'a', NO_DIR],
    ['1 か所にある', [{ dir: 'A', has: false }, { dir: 'B', has: true }], 'b', { dir: 'B' }],
    ['どこにもない', [{ dir: 'A', has: false }], 'x', 'missing'],
    ['2 か所にあれば断る', [{ dir: 'A', has: true }, { dir: 'B', has: true }], 'a', /2 か所/],
    ['読めないフォルダがあれば、ほかで見つかっても断る', [{ dir: 'A', has: true }, { dir: 'B', reason: 'x' }], 'a', /読めません/]
  ];
  for (const [what, scanned, name, want] of rows) {
    const got = pickPlan(scanned, name);
    if (want === 'missing') assert.ok(got.missing && got.reason, what);
    else if (want instanceof RegExp) assert.match(got.reason, want, what);
    else if (typeof want === 'string') assert.equal(got.reason, want, what);
    else assert.deepEqual(got, want, what);
  }

  // 名前の重なり: 同じ計画を開けるフォルダが 2 つ以上あれば重なり。開けるかどうかはファイルシステムしだい（ここでは差し替える）
  const { duplicatesIn } = require('../scripts/plans');
  const lists = [{ dir: 'A', names: ['Foo', 'a', 'constructor'] }, { dir: 'B', names: ['foo', 'constructor'] }];
  const exact = (dir, n) => lists.find((l) => l.dir === dir).names.includes(n);
  const folded = (dir, n) => lists.find((l) => l.dir === dir).names.some((x) => x.toLowerCase() === n.toLowerCase());
  assert.deepEqual(duplicatesIn(lists, exact), ['constructor'], '大文字小文字を区別するなら Foo と foo は別の計画');
  assert.deepEqual(duplicatesIn(lists, folded), ['Foo', 'constructor', 'foo'], '区別しないなら、どちらの名前も重なり');
  assert.deepEqual(duplicatesIn([{ dir: 'A', names: ['a'] }], () => true), [], 'フォルダが 1 つなら重ならない');
});

test('scripts/toc.js: guide は計画の一覧と進め方の案内を出す', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-guide-'));
  try {
    const none = await capture(() => main(['guide'], { HOME: root }, { cwd: root }));
    assert.equal(none.code, 0, '計画を集めるフォルダが決まっていなくても案内は出す');
    assert.match(none.text, /setup/);
    assert.match(none.text, /必要条件/);

    fs.writeFileSync(path.join(root, 'alpha.json'), JSON.stringify(project.normalize(plan()), null, 2));
    const g = await capture(() => main(['guide', '--json'], { HOME: root, TOC_PLANS: root }, { cwd: root }));
    const data = JSON.parse(g.text);
    assert.deepEqual(data.plans.map((p) => p.name), ['alpha']);
    assert.match(data.guide, /toc-ccpm-network/);
    const text = (await capture(() => main(['guide'], { HOME: root, TOC_PLANS: root }, { cwd: root }))).text;
    assert.match(text, /alpha  /);
    assert.match(text, /--plan <計画名>/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scripts/target.js: 読み書きする先の優先順位', () => {
  const { parseArgs, resolveTarget } = require('../scripts/target');
  const mark = { name: 'm' };
  const T = (flags, env, marker) => resolveTarget({ flags, env, marker: () => marker === undefined ? mark : marker });
  const rows = [
    // [説明, flags, env, 目印, 期待]
    ['--file が最優先', { file: 'x.json' }, { TOC_SERVER: 's', TOC_FILE: 'e.json' }, mark, { kind: 'file', file: 'x.json' }],
    ['--server', { server: 'http://h' }, { TOC_FILE: 'e.json' }, mark, { kind: 'server', url: 'http://h' }],
    ['--plan は環境変数 TOC_FILE より優先', { plan: 'a' }, { TOC_FILE: 'e.json' }, mark, { kind: 'plan', name: 'a' }],
    ['--plan に .json を付けても同じ計画', { plan: 'a.json' }, {}, mark, { kind: 'plan', name: 'a' }],
    ['TOC_SERVER があるときの --plan はサーバーで扱う', { plan: 'a' }, { TOC_SERVER: 'http://h' }, mark, { kind: 'plan', name: 'a', server: 'http://h' }],
    ['TOC_SERVER', {}, { TOC_SERVER: 'http://h' }, mark, { kind: 'server', url: 'http://h' }],
    ['TOC_FILE', {}, { TOC_FILE: 'e.json' }, mark, { kind: 'file', file: 'e.json' }],
    ['環境変数が両方あれば断る', {}, { TOC_FILE: 'e.json', TOC_SERVER: 'http://h' }, mark, 'reason'],
    ['目印', {}, {}, mark, { kind: 'plan', name: 'm' }],
    ['目印が壊れていれば断る', {}, {}, { reason: '目印が変' }, 'reason'],
    ['何もなければ断る', {}, {}, null, 'reason'],
    ['--plan の名前が規則に合わなければ断る', { plan: ' a ' }, {}, mark, 'reason']
  ];
  for (const [what, flags, env, marker, want] of rows) {
    const got = T(flags, env, marker);
    if (want === 'reason') assert.ok(got.reason, what);
    else assert.deepEqual(got, want, what);
  }

  // 計画名の規則は、通した名前をもう一度通しても変わらない（目印に書いて読み直しても同じ計画）
  const { planName } = require('../scripts/plans');
  for (const raw of ['a', 'a.json', 'a b', 'a.b', 'a .json', 'a.json.json', ' a', 'a ', '.a', 'a/b', '']) {
    const p = planName(raw);
    if (p.name) assert.equal(planName(p.name).name, p.name, raw);
  }
  assert.deepEqual(['a .json', 'a.json.json', ' a', 'a\nb', '#a', 'a\tb', 'a:b'].map((x) => !!planName(x).reason), [true, true, true, true, true, true, true]);

  // 通った名前は、目印に書いて読み直しても同じ計画を指す
  const { writeMarker, findMarker } = require('../scripts/plans');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-marker-'));
  try {
    for (const raw of ['a', 'a.json', 'a b', 'a.b', '受発注_2026', 'a#b', 'a-b.c', 'a\nb', '#a', 'a\r', 'a .json']) {
      const p = planName(raw);
      if (!p.name) continue;
      writeMarker(dir, p.name);
      assert.equal(findMarker(dir).name, p.name, JSON.stringify(raw));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  assert.match(parseArgs(['set', '#1', '--title', '変更', '--plan']).reason, /--plan の値がありません/, '値のない --plan は断る');
  assert.match(parseArgs(['summary', '--plan', '--json']).reason, /--plan の値がありません/, '次の指定を値と取り違えない');
  assert.match(parseArgs(['summary', '--plan=']).reason, /--plan の値がありません/);
  assert.match(parseArgs(['summary', '--plan', 'a', '--file', 'x.json']).reason, /一緒に使えません/);
  const ok = parseArgs(['add', 'T', '--before', '#1', '--plan=a', '--dry-run', '--json']);
  assert.deepEqual([ok.flags, ok.args, ok.dry, ok.json], [{ plan: 'a' }, ['add', 'T', '--before', '#1'], true, true]);
});

test('scripts/toc.js: レビューで見つかった不具合（値のない --plan、init の振り分け、目印、計画名、開始日）', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-fix-'));
  const plans = path.join(root, 'plans');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(plans);
  fs.mkdirSync(repo);
  const env = { TOC_PLANS: plans, HOME: root };
  const file = (n) => path.join(plans, n + '.json');
  try {
    assert.equal((await capture(() => main(['init', 'alpha', '--mark'], env, { cwd: repo }))).code, 0);
    const before = fs.readFileSync(file('alpha'), 'utf8');

    // 値のない --plan で、目印の計画を書き換えない
    assert.equal((await capture(() => main(['set', '#1', '--title', '変更', '--plan'], env, { cwd: repo }))).code, 1);
    assert.equal(fs.readFileSync(file('alpha'), 'utf8'), before);

    // init は環境変数の TOC_FILE / TOC_SERVER を見ない。--plan でも計画名を指せる
    assert.equal((await capture(() => main(['init', 'beta'], Object.assign({ TOC_FILE: path.join(root, 'x.json') }, env), { cwd: root }))).code, 0);
    assert.ok(fs.existsSync(file('beta')) && !fs.existsSync(path.join(root, 'x.json')));
    assert.equal((await capture(() => main(['init', 'gamma'], Object.assign({ TOC_SERVER: 'http://127.0.0.1:1' }, env), { cwd: root }))).code, 0);
    assert.equal((await capture(() => main(['init', '--plan', 'delta', 'Δ の計画'], env, { cwd: root }))).code, 0);
    assert.equal(JSON.parse(fs.readFileSync(file('delta'), 'utf8')).project.name, 'Δ の計画');

    // 計画名の前後の空白・.json の前の空白・重なった .json・ない日付・値のない --start は断る
    assert.equal((await capture(() => main(['init', ' alpha ', '--mark'], env, { cwd: root }))).code, 1);
    for (const n of ['alpha .json', 'alpha.json.json', 'alpha\nbeta', '#alpha']) assert.equal((await capture(() => main(['init', n, '--mark'], env, { cwd: root }))).code, 1, n);
    for (const s of [['--start'], ['--start='], ['--start', '--mark']]) {
      assert.equal((await capture(() => main(['init', 'zeta'].concat(s), env, { cwd: root }))).code, 1, s.join(' '));
    }
    assert.ok(!fs.existsSync(file('zeta')));
    const bad = await capture(() => main(['init', 'eps', '--start', '2026-02-30'], env, { cwd: root }));
    assert.equal(bad.code, 1);
    assert.ok(!fs.existsSync(file('eps')));

    // 目印に .json を付けても同じ計画。印も付く
    fs.writeFileSync(path.join(repo, '.toc-ccpm-network'), 'alpha.json\n');
    assert.equal((await capture(() => main(['init', 'alpha', '--mark'], env, { cwd: repo }))).code, 0);
    assert.ok(JSON.parse((await capture(() => main(['plans', '--json'], env, { cwd: repo }))).text).plans.find((x) => x.name === 'alpha').here);

    // 親の目印が別の計画を指していれば、入れ子の目印を置かない
    const sub = path.join(repo, 'sub');
    fs.mkdirSync(sub);
    assert.equal((await capture(() => main(['init', 'beta', '--mark'], env, { cwd: sub }))).code, 1);
    assert.ok(!fs.existsSync(path.join(sub, '.toc-ccpm-network')));

    // 同じ名前のフォルダは目印とみなさない（落ちない）
    const other = path.join(root, 'other');
    fs.mkdirSync(path.join(other, '.toc-ccpm-network'), { recursive: true });
    const r = await capture(() => main(['summary'], env, { cwd: other }));
    assert.equal(r.code, 1);
    assert.match(r.text, /読み書きする計画が決まりません/);

    // 計画名の規則に合わないファイルは一覧に出さず、外したことを知らせる（一覧と --plan を食い違わせない）
    fs.writeFileSync(path.join(plans, '#x.json'), '{}');
    const listed = JSON.parse((await capture(() => main(['plans', '--json'], env, { cwd: root }))).text);
    assert.ok(!listed.plans.some((x) => x.name === '#x'));
    assert.deepEqual(listed.skipped, ['#x.json']);
    assert.match((await capture(() => main(['guide'], env, { cwd: root }))).text, /一覧から外したファイル: #x\.json/);

    // TOC_PLANS の相対パスは、実行したフォルダから
    assert.equal((await capture(() => main(['summary', '--plan', 'alpha'], { TOC_PLANS: 'plans', HOME: root }, { cwd: root }))).code, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scripts/toc.js: TOC_SERVER があるときの --plan は、サーバーがその計画を配っているときだけサーバーで扱う', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-srvplan-'));
  const env = { TOC_PLANS: root, HOME: root, TOC_SERVER: 'http://srv' };
  const served = (plan) => async (url, opts) => ({
    ok: true, status: 200,
    json: async () => (opts && opts.method === 'PUT' ? { version: 2 } : Object.assign({ version: 1, doc: project.normalize(sample(TODAY)) }, plan ? { plan } : {}))
  });
  try {
    fs.writeFileSync(path.join(root, 'alpha.json'), JSON.stringify(project.normalize(plan()), null, 2));
    const before = fs.readFileSync(path.join(root, 'alpha.json'), 'utf8');
    assert.equal((await capture(() => main(['add', 'サーバーへ', '--before', '#1', '--plan', 'alpha'], env, { cwd: root, fetch: served('alpha') }))).code, 0);
    const other = await capture(() => main(['add', 'x', '--before', '#1', '--plan', 'alpha'], env, { cwd: root, fetch: served('beta') }));
    assert.equal(other.code, 1);
    assert.match(other.text, /計画「beta」/);
    assert.equal((await capture(() => main(['summary', '--plan', 'alpha'], env, { cwd: root, fetch: served(null) }))).code, 1, '名乗らないサーバーには --plan で書かない');
    assert.equal(fs.readFileSync(path.join(root, 'alpha.json'), 'utf8'), before, '手元の計画は書き換えない');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('tidy は遠回りでも届くつながりを外し、member は担当者を管理する', () => {
  const raw = { project: { name: 'P', startDate: '2026-10-01' }, members: [{ id: 'm1', name: '佐藤' }],
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', ownerId: 'm1' }, { id: 'b', title: 'B', ownerId: 'm1' }],
    links: [{ from: 'a', to: 'b' }, { from: 'b', to: 'g' }, { from: 'a', to: 'g' }] };
  const t = cmd(raw, 'tidy');
  assert.equal(t.data.removed.length, 1);
  assert.equal(t.doc.links.length, 2);
  assert.equal(cmd(t.doc, 'tidy').doc, null, '外すものがなければ書かない');

  assert.deepEqual(cmd(raw, 'member').data.members, [{ name: '佐藤', tasks: 2 }]);
  const { doc } = chain(raw, ['member', 'add', '田中'], ['member', 'rename', '佐藤', '佐藤花子']);
  assert.deepEqual(doc.members.map((m) => m.name), ['佐藤花子', '田中']);
  assert.equal(cmd(doc, 'member', 'add', '田中').code, 1, '同じ名前は断る');
  const rm = cmd(doc, 'member', 'remove', '佐藤花子');
  assert.equal(rm.data.unassigned, 2);
  assert.ok(rm.doc.tasks.every((x) => x.ownerId === null));
  assert.equal(cmd(doc, 'member', 'remove', 'いない人').code, 1);
});

test('scripts/toc.js --server: 共有サーバーの版番号で上書きを防ぐ', async (t) => {
  const { spawn } = require('child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'toc-cli-srv-'));
  const data = path.join(dir, 'project.json');
  fs.writeFileSync(data, JSON.stringify(project.normalize(plan())));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--port', String(port), '--host', '127.0.0.1', '--data', data, '--backups', path.join(dir, 'backups')]);
  await new Promise((resolve) => p.stdout.once('data', resolve));
  t.after(() => { p.kill(); fs.rmSync(dir, { recursive: true, force: true }); });
  const url = 'http://127.0.0.1:' + port;
  const out = [];
  const w1 = process.stdout.write, w2 = process.stderr.write;
  process.stdout.write = (s) => { out.push(s); return true; };
  process.stderr.write = (s) => { out.push(s); return true; };
  try {
    assert.equal(await main(['add', 'サーバーで足した', '--before', '#1', '--server', url, '--json'], {}), 0);
    assert.equal(JSON.parse(out.pop()).saved, true);
    const saved = JSON.parse(fs.readFileSync(data, 'utf8'));
    assert.ok(saved.tasks.some((x) => x.title === 'サーバーで足した'));

    // 読んだあと、保存する前にほかの人が保存した
    let first = true;
    const racing = async (u, o) => {
      if (o && o.method === 'PUT' && first) {
        first = false;
        const cur = await (await fetch(u)).json();
        await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ baseVersion: cur.version, doc: cur.doc }) });
      }
      return fetch(u, o);
    };
    assert.equal(await main(['add', '衝突', '--before', '#1'], { TOC_SERVER: url }, { fetch: racing }), 1);
    assert.match(out.join(''), /ほかの人が共有サーバーに保存しました/);
    assert.ok(!JSON.parse(fs.readFileSync(data, 'utf8')).tasks.some((x) => x.title === '衝突'));
    assert.equal(await main(['summary', '--server', 'http://127.0.0.1:1'], {}), 1, 'つながらなければ断る');
  } finally {
    process.stdout.write = w1; process.stderr.write = w2;
  }
});

test('merge と split は画面と同じ規則で 1 つにまとめ・分ける', () => {
  const raw = { project: { name: 'P', startDate: '2026-10-01' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }, { id: 'a', title: 'A', duration: 4 }, { id: 'b', title: 'B', duration: 2 }],
    links: [{ from: 'a', to: 'g' }, { from: 'b', to: 'g' }] };
  const doc = project.normalize(raw);
  const no = (id) => '#' + doc.tasks.find((t) => t.id === id).no;
  const m = cmd(doc, 'merge', no('a'), no('b'));
  assert.equal(m.code, 0);
  assert.equal(m.data.task.days, 6);
  assert.deepEqual(m.doc.links, [{ from: 'a', to: 'g' }]);
  assert.equal(cmd(doc, 'merge', no('a'), no('g')).code, 1);

  const s = cmd(doc, 'split', no('a'), '設計', '実装', '--days', '1,3');
  assert.equal(s.code, 0);
  assert.equal(s.data.mode, 'serial');
  assert.deepEqual(s.data.tasks.map((t) => [t.title, t.days]), [['設計', 1], ['実装', 3]]);
  assert.deepEqual(s.data.tasks[0].successors, [s.data.tasks[1].no].map((n) => '#' + n));
  const p = cmd(doc, 'split', no('a'), '--count', '3', '--parallel');
  assert.equal(p.data.tasks.length, 3);
  assert.ok(p.data.tasks.every((t) => t.successors.includes(no('g'))));
  assert.equal(cmd(doc, 'split', no('a'), '設計').code, 1);
  assert.equal(cmd(doc, 'split', no('a'), '--days', '1,2,3').code, 1);
});

test('summary: 使い始める前に終わっていた作業は件数から除き、除いた数を書き添える', () => {
  let s = cmd(plan(), 'summary');
  assert.doesNotMatch(s.lines.join('\n'), /使い始める前/);
  assert.equal(s.data.counts.preStart, 0);
  const raw = plan();
  Object.assign(raw.tasks.find((t) => t.id === 't7'), { startedOn: '2026-01-05', finishedOn: '2026-01-06' });
  s = cmd(raw, 'summary');
  assert.match(s.lines.join('\n'), /作業 13 件: 未着手 \d+・作業中 \d+・完了 0（使い始める前に終わっていた 1 件は除く）/);
  assert.deepEqual([s.data.counts.done, s.data.counts.preStart], [0, 1]);
});

const goalOf = (doc) => doc.tasks.find((t) => t.kind === 'goal');
const criteria = (doc) => goalOf(doc).successCriteria;

test('ODSC: ゴールに書き、task で番号と印つきで読む', () => {
  const doc = project.normalize(plan()), no = '#' + goalOf(doc).no;
  const r = cmd(doc, 'set', no, '--objective', '手入力をなくす', '--deliverable', '新システム', '--deliverable', 'マニュアル', '--criterion', '旧システムなし');
  assert.equal(r.code, 0);
  const g = goalOf(r.doc);
  assert.deepEqual([g.objective, g.deliverables, g.successCriteria], ['手入力をなくす', ['新システム', 'マニュアル'], [{ text: '旧システムなし', met: false }]]);
  const shown = cmd(r.doc, 'task', no);
  for (const line of ['目的: 手入力をなくす', '  - マニュアル', '成功の基準:（0/1 満たした）', '  1. [ ] 旧システムなし']) assert.ok(shown.lines.includes(line), line);
  assert.deepEqual(shown.data.task.successCriteria, [{ text: '旧システムなし', met: false }]);

  const cleared = cmd(r.doc, 'set', no, '--deliverable', '');
  assert.deepEqual(goalOf(cleared.doc).deliverables, [], '空の文で空にする');
  assert.deepEqual(criteria(cleared.doc), [{ text: '旧システムなし', met: false }], '付けなかった一覧は変えない');

  const empty = project.normalize(plan());
  Object.assign(goalOf(empty), { objective: '', deliverables: [], successCriteria: [] });
  assert.match(cmd(empty, 'task', no).lines.join('\n'), /ODSC: まだ決めていません/);
});

test('ODSC: 満たした印を番号で付け外しし、文を置き換えても同じ文なら印を残す', () => {
  const doc = project.normalize(plan()), no = '#' + goalOf(doc).no;
  let { doc: d } = chain(doc, ['set', no, '--criterion', 'A', '--criterion', 'B'], ['set', no, '--met', '1']);
  assert.ok(cmd(d, 'task', no).lines.includes('  1. [x] A'));
  d = cmd(d, 'set', no, '--criterion', 'A', '--criterion', 'C', '--met', '2').doc;
  assert.deepEqual(criteria(d), [{ text: 'A', met: true }, { text: 'C', met: true }]);
  d = cmd(d, 'set', no, '--unmet', '1').doc;
  assert.deepEqual(criteria(d).map((x) => x.met), [false, true]);

  const outOfRange = cmd(d, 'set', no, '--met', '3');
  assert.equal(outOfRange.code, 1);
  assert.match(outOfRange.lines[0], /番号 3 がありません/);
  const both = cmd(d, 'set', no, '--met', '1', '--unmet', '1');
  assert.equal(both.code, 1);
  assert.match(both.lines[0], /同じ番号/);
  assert.match(cmd(d, 'set', no, '--met', '1', '--unmet', '01').lines[0], /同じ番号/, '番号は数として比べる');
});

test('ODSC: 作業には書けない（断るときは何も変えない）。マイルストーンとして足すときは書ける', () => {
  const doc = project.normalize(plan()), goal = goalOf(doc);
  const work = doc.tasks.find((t) => t.kind === 'task');
  const refused = cmd(doc, 'set', '#' + work.no, '--criterion', '基準');
  assert.equal(refused.code, 1);
  assert.match(refused.lines[0], /ゴールとマイルストーンにだけ/);
  assert.match(refused.lines[0], /作業です/);
  assert.match(cmd(doc, 'add', '作業', '--before', '#' + goal.no, '--met', '1').lines[0], /--milestone/, '番号ではなく、作業だから断る');
  assert.equal(cmd(doc, 'set', '#' + work.no, '--met', '1').code, 1);
  assert.equal('objective' in cmd(doc, 'task', '#' + work.no).data.task, false);
  const msNo = '#' + doc.tasks.find((t) => t.kind === 'milestone').no;
  const toTask = cmd(doc, 'set', msNo, '--kind', 'task', '--objective', 'x');
  assert.equal(toTask.code, 1);
  assert.match(toTask.lines[0], /--kind task で作業にするとき/);
  assert.equal(toTask.doc, null);

  const toMs = cmd(doc, 'set', '#' + work.no, '--kind', 'milestone', '--objective', '途中の到達点');
  assert.equal(toMs.code, 0, '作業をマイルストーンにしながら ODSC を書ける');
  assert.equal(toMs.data.task.objective, '途中の到達点');
  const tooFar = cmd(doc, 'add', '通しで動く', '--milestone', '--before', '#' + goal.no, '--criterion', 'a', '--met', '3');
  assert.equal(tooFar.code, 1);
  assert.equal(tooFar.doc, null, '途中で断ったら、足したマイルストーンも残さない');

  const ms = cmd(doc, 'add', '通しで動く', '--milestone', '--before', '#' + goal.no, '--deliverable', '受入環境', '--criterion', '受入テストに合格', '--met', '1');
  assert.equal(ms.code, 0);
  assert.deepEqual([ms.data.task.deliverables, ms.data.task.successCriteria], [['受入環境'], [{ text: '受入テストに合格', met: true }]]);
});

test('ODSC: --kind task で作業にすると ODSC はメモに移り、--note を一緒に付けてもその後ろに残る', () => {
  const doc = project.normalize(plan());
  const ms = doc.tasks.find((t) => t.kind === 'milestone' && t.successCriteria.length);
  const r = cmd(doc, 'set', '#' + ms.no, '--kind', 'task', '--note', '作業に変えた');
  assert.equal(r.code, 0);
  const t = r.doc.tasks.find((x) => x.id === ms.id);
  assert.ok(t.note.startsWith('作業に変えた'));
  assert.ok(t.note.includes('成功の基準:\n- ' + ms.successCriteria[0].text));
  assert.equal('successCriteria' in t, false);
});

test('ODSC: 手で書いた JSON で作業に付いた ODSC は、読み込みでメモに移し、check が直したと知らせる', () => {
  const raw = plan();
  raw.tasks.find((t) => t.id === 't1').objective = '作業に書いた目的';
  const r = cmd(raw, 'check');
  assert.equal(r.code, 2);
  assert.ok(r.lines.some((l) => /^直す: .*ODSC.*メモに移しました/.test(l)));
});
