'use strict';
// 計画の画面で名簿を読む: 読み先（roster-reader）・見張り（roster-watch-service）・「担当者と名簿…」の窓の中身（members-window）
const test = require('node:test');
const assert = require('node:assert/strict');
const roster = require('../src/domain/roster');
const project = require('../src/domain/project');
const { createRosterReader } = require('../src/infrastructure/roster-reader');
const { createRosterWatchService } = require('../src/application/roster-watch-service');
const membersWindow = require('../src/presentation/members-window');

const ORG = 'org-demo00000001';
const rosterJson = (people, org = ORG) => JSON.stringify({ kind: 'resources', schema: 1, org, editors: [], people: people.map(([name, id, retired]) => ({ id, name, retired: !!retired })) });
const BASE = [['佐藤', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu', true]];

/** 名簿のファイルの取っ手。permission: queryPermission の答え、ask: requestPermission の答え */
function fakeHandle(text, o = {}) {
  const h = { name: o.name || 'resources.json', text, mtime: 1000, reads: 0, perm: o.permission || 'granted', ask: o.ask || 'granted', gone: false };
  h.getFile = async () => {
    if (h.gone) throw Object.assign(new Error('ない'), { name: 'NotFoundError' });
    return { lastModified: h.mtime, size: h.text.length, text: async () => { h.reads++; return h.text; } };
  };
  h.queryPermission = async () => h.perm;
  h.requestPermission = async () => { h.asked = true; h.perm = h.ask; return h.ask; };
  h.write = (t) => { h.text = t; h.mtime += 10; };
  return h;
}

// ---- 読み先（インフラ層） ----

test('名簿の読み先: 更新日時と大きさが変わったときだけ中身を読み、許可がなければ尋ねるまで読まない', async () => {
  const h = fakeHandle(rosterJson(BASE));
  const remembered = [];
  const win = { showOpenFilePicker: async () => [h], showSaveFilePicker() {}, fetch: async () => ({ ok: false, status: 404 }) };
  win.self = win.top = win;
  const store = createRosterReader(win, { rosterOf: async (id) => (id === 'a' ? h : null), setRoster: async (id, x) => { remembered.push([id, x.name]); return true; } });
  assert.equal(store.isSupported(), true);
  const rd = await store.open(h, { ask: false });
  assert.match((await rd.read()).text, /佐藤/);
  assert.equal(await rd.read(), null, '変わっていなければ読まない');
  assert.equal(h.reads, 1);
  h.write(rosterJson(BASE.slice(0, 1)));
  assert.match((await rd.read()).text, /佐藤/);
  assert.equal(h.reads, 2);
  h.gone = true;
  assert.deepEqual(await rd.read(), { error: 'ない', missing: true });

  const locked = fakeHandle('{}', { permission: 'prompt' });
  await assert.rejects(store.open(locked, { ask: false }), (e) => e.permission === true);
  assert.equal(locked.asked, undefined, '尋ねずに断る（尋ねるのはボタンを押したときだけ）');
  await store.open(locked, { ask: true });
  assert.equal(locked.asked, true);
  const denied = fakeHandle('{}', { permission: 'prompt', ask: 'denied' });
  await assert.rejects(store.open(denied, { ask: true }), /許可されませんでした/);

  assert.equal((await store.saved('a')).name, 'resources.json');
  assert.equal(await store.remember('a', h), true);
  assert.deepEqual(remembered, [['a', 'resources.json']]);
  assert.deepEqual(await store.server(), { status: 404 });
});

// ---- 見張り（アプリケーション層） ----

/** 偽の読み先。saved: 計画の id → 取っ手、server: 共有サーバーの答え */
function fakeStore(o = {}) {
  const reader = createRosterReader({ self: 1, top: 1 }, { rosterOf: async () => null, setRoster: async () => true });
  return {
    remembered: [],
    isSupported: () => o.supported !== false,
    pick: async () => { if (!o.pick) throw Object.assign(new Error('やめた'), { name: 'AbortError' }); return o.pick; },
    open: (h, opts) => reader.open(h, opts),
    saved: async (id) => (o.saved || {})[id] || null,
    remember: async function (id, h) { this.remembered.push([id, h.name]); return true; },
    server: async () => o.server
  };
}
function watch(o = {}) {
  let id = o.id === undefined ? 'a' : o.id, remote = o.remote || null;
  const changes = [];
  const store = fakeStore(o);
  const w = createRosterWatchService({ sync: { remoteInfo: () => remote }, scope: { id: () => id }, store, pollMs: 0 });
  w.subscribe((s) => changes.push(s));
  return { w, store, changes, setId: (x) => { id = x; }, setRemote: (x) => { remote = x; } };
}

test('名簿の見張り: その計画と一緒に覚えた名簿を読み、書き換わったときだけ知らせる。計画を替えると読み直す', async () => {
  const h = fakeHandle(rosterJson(BASE));
  const { w, changes, setId } = watch({ saved: { a: h } });
  await w.start();
  let s = w.status();
  assert.deepEqual([s.mode, s.name, s.remembered], ['file', 'resources.json', true]);
  assert.deepEqual(s.source.roster.people.map((p) => p.name), ['佐藤', '田中', '鈴木']);
  assert.equal(s.source.where, '名簿「resources.json」');
  const n = changes.length;
  await w.refresh();
  assert.equal(changes.length, n, '変わっていなければ知らせない');
  h.write(rosterJson([['佐藤一郎', 'p-sato']]));
  await w.refresh();
  assert.equal(changes.length, n + 1);
  assert.equal(w.status().source.roster.people[0].name, '佐藤一郎');
  h.write('{ 書きかけ');
  await w.refresh();
  assert.match(w.status().source.reason, /JSON として読めません/);
  // 名簿を覚えていない計画に替えると、名簿を読んでいない様子に戻す
  setId('b');
  await w.refresh();
  s = w.status();
  assert.deepEqual([s.mode, s.source], ['none', undefined]);
});

test('名簿の見張り: 許可が要れば待ち、読み直す（ボタン）で尋ねて読む', async () => {
  const h = fakeHandle(rosterJson(BASE), { permission: 'prompt' });
  const { w } = watch({ saved: { a: h } });
  await w.start();
  assert.deepEqual([w.status().mode, w.status().name, w.status().source], ['permission', 'resources.json', undefined]);
  const r = await w.reload();
  assert.deepEqual(r, { ok: true, name: 'resources.json' });
  assert.equal(w.status().mode, 'file');
  assert.equal(w.status().source.roster.org, ORG);
});

test('名簿の見張り: 選んだ名簿をその計画と一緒に覚える。名簿でないファイルは使わない', async () => {
  const plan = fakeHandle(JSON.stringify(project.create('計画')), { name: 'plan.json' });
  const notRoster = watch({ pick: plan });
  await notRoster.w.start();
  const bad = await notRoster.w.choose();
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /「plan.json」は名簿ではありません/);
  assert.deepEqual(notRoster.store.remembered, []);
  assert.equal(notRoster.w.status().mode, 'none');

  const h = fakeHandle(rosterJson(BASE));
  const { w, store } = watch({ pick: h });
  await w.start();
  const ok = await w.choose();
  assert.deepEqual(ok, { ok: true, name: 'resources.json', remembered: true });
  assert.deepEqual(store.remembered, [['a', 'resources.json']]);
  assert.equal(w.status().source.roster.people.length, 3);
  h.write(rosterJson(BASE.slice(0, 1)));
  await w.refresh();
  assert.equal(w.status().source.roster.people.length, 1, '選んだあとも読み直す');

  // ファイルと同期していない計画では覚えない。ファイルに保存して同期したら（id が付いたら）、そのまま覚えて読み続ける
  const loose = watch({ pick: fakeHandle(rosterJson(BASE)), id: null });
  await loose.w.start();
  assert.equal((await loose.w.choose()).remembered, false);
  assert.deepEqual(loose.store.remembered, []);
  loose.setId('saved');
  await loose.w.refresh();
  assert.deepEqual([loose.w.status().mode, loose.w.status().remembered], ['file', true]);
  assert.deepEqual(loose.store.remembered, [['saved', 'resources.json']]);
  assert.equal(loose.w.status().source.roster.people.length, 3);
  // 覚えて読み直せないブラウザでは、選んだ中身を 1 回だけ読む
  const once = watch({ supported: false });
  assert.equal(once.w.canPick(), false);
  assert.deepEqual(once.w.useText('r.json', rosterJson(BASE)), { ok: true, name: 'r.json' });
  assert.equal(once.w.status().mode, 'once');
  assert.equal(once.w.useText('p.json', JSON.stringify(project.create('x'))).ok, false);
});

test('名簿の見張り: 共有サーバーにつないでいるときはサーバーの名簿を読み、古いサーバーは知らせにとどめる', async () => {
  const ok = watch({ remote: { kind: 'server' }, server: { status: 200, json: { roster: JSON.parse(rosterJson(BASE)), fixes: [], copies: ['resources (1).json'] } } });
  await ok.w.start();
  const s = ok.w.status();
  assert.equal(s.mode, 'server');
  assert.deepEqual(s.source.copies, ['resources (1).json']);
  assert.equal(s.source.where, '共有サーバーが配っている計画と同じフォルダの名簿');
  assert.equal(s.source.roster.people.length, 3);
  assert.equal((await ok.w.choose().catch((e) => e)).name, 'AbortError', '選ぶ窓は出すが、選ばなければ何もしない');

  const old = watch({ remote: { kind: 'server' }, server: { status: 404 } });
  await old.w.start();
  assert.equal(old.w.status().source.oldServer, true);
  const none = watch({ remote: { kind: 'server' }, server: { status: 200, json: { roster: null } } });
  await none.w.start();
  assert.deepEqual(Object.keys(none.w.status().source).sort(), ['copies', 'where']);
  const broken = watch({ remote: { kind: 'server' }, server: { status: 200, json: { roster: { kind: 'resources', schema: 1, people: [] } } } });
  await broken.w.start();
  assert.match(broken.w.status().source.reason, /組織の ID（org）がありません/, 'サーバーの名簿も画面の側で確かめる');
});

// ---- 窓の中身（表示層） ----

function plan(members, rosterOrg = null, work = {}) {
  const extra = Object.keys(work).map((id) => ({ id: 'w' + id, title: 'W' + id, ownerId: id, status: work[id] }));
  return project.normalize({
    schema: project.SCHEMA, project: { name: 'P', startDate: '2026-11-02', rosterOrg },
    members: members.map(([name, ref], i) => ({ id: 'm' + (i + 1), name, ref: ref || null })),
    tasks: [{ id: 'g', kind: 'goal', title: 'G' }].concat(extra), links: extra.map((t) => ({ from: t.id, to: 'g' }))
  });
}
const source = (people) => ({ where: '名簿「resources.json」', roster: roster.normalize(JSON.parse(rosterJson(people))), copies: [] });
const file = (people) => ({ mode: 'file', name: 'resources.json', remembered: true, source: source(people) });

test('窓: 担当者の管理を出し、名簿から写した人には印を付けて名前の欄を読むだけにする', () => {
  const doc = plan([['佐藤', 'p-sato'], ['外部', null]], ORG, { m1: 'todo' });
  const h = membersWindow.render(doc, file(BASE), {});
  assert.match(h, /<li class="from-roster"><input class="m-name" data-member="m1" value="佐藤"[^>]*readonly/);
  assert.match(h, /class="chip roster-mark"/);
  assert.doesNotMatch(h, /data-member="m2"[^>]*readonly/, '独自の担当者は名前を変えられる');
  assert.match(h, /data-m="memberUp"/);
  assert.match(h, /data-m="memberDel" data-id="m2"/);
  assert.match(h, /id="mw-new"/);
  assert.match(h, /名簿を直すときは、名簿のエディタ（resources\.html）で直します。/);
  assert.doesNotMatch(h, /<a\s/, '名簿のエディタへのリンクは付けない');
});

test('窓: 名簿の人ごとに、入れる・外す（担当があれば件数を見せて確かめる）・同じ人としてつなぐを出し分ける', () => {
  const doc = plan([['佐藤', 'p-sato'], ['田中', null]], ORG, { m1: 'todo' });
  const h = membersWindow.render(doc, file(BASE.concat([['高橋', 'p-taka']])), {});
  assert.match(h, /data-m="rosterRemove" data-id="p-sato"/);
  assert.match(h, /data-m="rosterLink" data-id="p-tana"/);
  assert.match(h, /data-m="rosterAdd" data-id="p-taka"/);
  assert.doesNotMatch(h, /data-id="p-suzu"/, '退いた人は入れられない');
  assert.match(h, /名簿で退いています/);
  const confirm = membersWindow.render(doc, file(BASE), { confirm: 'p-sato' });
  assert.match(confirm, /外すと、担当している 1 件が「未定」に戻ります。/);
  assert.match(confirm, /data-m="rosterRemoveYes" data-id="p-sato"/);
});

test('窓: 名簿との違いと名前を合わせる操作。見るだけのときは違いの一覧だけ（入れる・外す・合わせる・選ぶを出さない）', () => {
  const doc = plan([['佐藤', 'p-sato'], ['鈴木', 'p-suzu']], ORG, { m2: 'doing' });
  const st = file([['佐藤一郎', 'p-sato'], ['田中', 'p-tana'], ['鈴木', 'p-suzu', true]]);
  const h = membersWindow.render(doc, st, {});
  assert.match(h, /<li class="warn">担当者「佐藤」は、名簿では「佐藤一郎」です。<\/li>/);
  assert.match(h, /「鈴木」は、名簿で退いています/);
  assert.match(h, /data-m="rosterSync"/);
  assert.match(h, /data-m="rosterPick"/);
  const ro = membersWindow.render(doc, st, { readOnly: true });
  assert.match(ro, /名簿では「佐藤一郎」です/);
  assert.doesNotMatch(ro, /data-m="(rosterSync|rosterAdd|rosterRemove|rosterLink|rosterPick|memberAdd)"/);
  assert.match(ro, /data-member="m1"[^>]*disabled/, '担当者の欄も止める');
  // 違いがなければそう言う
  assert.match(membersWindow.render(plan([['佐藤', 'p-sato']], ORG), file(BASE), {}), /名簿との違いはありません/);
});

test('窓とパネル: 名簿の様子ごとの案内と、気になる点に出す 1 行', () => {
  const uses = plan([['佐藤', 'p-sato']], ORG, { m1: 'todo' });
  const local = plan([['外部', null]]);
  const none = { mode: 'none', name: '', source: undefined };
  assert.match(membersWindow.render(uses, none, {}), /名簿を選ぶと写しの古さを確かめられます。/);
  assert.match(membersWindow.render(local, none, {}), /名簿を選ぶと、名簿の人をこの計画に入れられます。/);
  const perm = { mode: 'permission', name: 'resources.json', source: undefined };
  assert.match(membersWindow.render(uses, perm, { readOnly: true }), /data-m="rosterReload"/, '読み直すのは見るだけでもできる');
  assert.match(membersWindow.render(uses, { mode: 'server', source: source(BASE) }, {}), /共有サーバーが配っている計画と同じフォルダの名簿/);
  assert.doesNotMatch(membersWindow.render(uses, { mode: 'server', source: source(BASE) }, {}), /data-m="rosterPick"/, '共有サーバーではサーバーの名簿を読む');

  assert.deepEqual(membersWindow.note(uses, none), { level: 'info', text: '名簿を選ぶと写しの古さを確かめられます。', cmd: 'members', label: '窓を開く' });
  assert.equal(membersWindow.note(local, none), null, '名簿を使っていない計画では何も言わない');
  assert.equal(membersWindow.note(uses, perm).cmd, 'rosterReload');
  assert.equal(membersWindow.note(uses, file(BASE)), null, '違いがなければ出さない');
  assert.equal(membersWindow.note(plan([['佐藤', 'p-sato']], ORG), file(BASE.concat([['高橋', 'p-taka']]))), null, '計画にいない名簿の人は違いにしない');
  assert.deepEqual(membersWindow.note(uses, file([['佐藤一郎', 'p-sato', true]])), { level: 'warn', text: '名簿との違いが 2 件あります。', cmd: 'members', label: '窓を開く' });
  assert.equal(membersWindow.note(uses, { mode: 'file', source: source([['x', 'p-x']]) }).level, 'bad', '名簿にいない ref は問題');
});
