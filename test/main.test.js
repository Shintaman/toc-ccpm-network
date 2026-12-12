'use strict';
// 組み立て（main.js）を偽の window で動かし、タブのファイル・このブラウザへの保存・控えのつなぎ方を確かめる。
// 部品は本物を使い、ブラウザの外とつながるもの（共有サーバー・ファイル置き場・画面・版）だけを偽物にする
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const project = require('../src/domain/project');
const syncService = require('../src/application/sync-service');

const TODAY = '2026-10-26';
const KEY = 'toc-backward-network:v1', TAB = 'toc-backward-network:tab-file:v1', BACKUPS = 'toc-backward-network:backups:v1';

/** localStorage / sessionStorage の偽物（length と key(i) も持つ） */
function storage(init) {
  const m = Object.assign({}, init);
  return {
    m,
    getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; },
    get length() { return Object.keys(m).length; }, key: (i) => Object.keys(m)[i]
  };
}
const plan = (name) => JSON.stringify(project.create(name));

/**
 * main.js を読み込んで起動する。o.href: 開いたアドレス、o.local / o.session: 保存の中身、o.recent: 最近のファイル、o.remote: 共有サーバー
 * 起動が済んだら { deps, start, root } を返す（deps: 画面に渡された部品）
 */
function boot(o) {
  const local = storage(o.local), session = storage(o.session), replaced = [];
  let resolveStart;
  const started = new Promise((r) => { resolveStart = r; });
  const store = {
    isSupported: () => true, recent: async () => (o.recent || []).map((id) => ({ id, name: id + '.json', project: '', handle: { name: id + '.json' } })),
    last: async () => null, idOf: async (h) => h.name, remember: async (h, info) => info.id, forget: async () => {}, removeRecent: async () => {}
  };
  const T = {
    project, dates: Object.assign({}, require('../src/domain/dates'), { today: () => TODAY }),
    sampleProject: require('../src/infrastructure/sample-project'),
    projectService: require('../src/application/project-service'),
    // 共有サーバーの見回り（setInterval）でテストが終わらなくならないよう、見回らない
    syncService: { createSyncService: (opts) => syncService.createSyncService(Object.assign({ pollMs: 0 }, opts)) },
    backupService: require('../src/application/backup-service'), fileScope: require('../src/application/file-scope'),
    fileSyncService: require('../src/application/file-sync-service'), browserCache: require('../src/infrastructure/browser-cache'),
    // 名簿の見回り（setInterval）でテストが終わらなくならないよう、見回らない。読み先は名簿のない偽物
    rosterWatchService: { createRosterWatchService: (opts) => require('../src/application/roster-watch-service').createRosterWatchService(Object.assign({ pollMs: 0 }, opts)) },
    rosterReader: { createRosterReader: (win, fileStore) => ({ fileStore, isSupported: () => false, saved: async () => null, server: async () => ({ status: 404 }) }) },
    serverRepository: { probe: () => Promise.resolve(o.remote || null) },
    fileRepository: { createFileStore: () => store },
    appVersion: { VERSION: '1', watch() {}, refreshAndReload() {} },
    controller: { createController: (deps) => ({ start: (opts) => resolveStart({ deps, start: opts }), offerUpdate() {} }) }
  };
  const root = {
    Toc: T, localStorage: local, sessionStorage: session, URL,
    location: { href: o.href || 'file:///tool/index.html' }, history: { replaceState: (a, b, url) => replaced.push(url) }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8'), { self: root }, { filename: 'main.js' });
  return started.then((r) => Object.assign(r, { local, session, replaced }));
}
const settle = () => new Promise((r) => setImmediate(r));

test('組み立て: ?file= のタブは、そのファイルの保存を開き、アドレスから外してタブに覚え、そのファイルの控えを取る', async () => {
  const r = await boot({
    href: 'file:///tool/index.html?file=b#x',
    local: { [KEY]: plan('ファイルなし'), [KEY + ':file:a']: plan('計画A'), [KEY + ':file:b']: plan('計画B') },
    recent: ['a', 'b']
  });
  assert.equal(r.deps.service.current().project.name, '計画B');
  assert.deepEqual(r.replaced, ['file:///tool/index.html#x']);
  assert.equal(JSON.parse(r.session.m[TAB]), 'b');
  assert.equal(r.start.firstRun, false);
  assert.deepEqual(JSON.parse(r.local.m[BACKUPS]).map((e) => [e.name, e.reason, e.file]), [['計画B', 'open', 'b']]);
  // 画面には、ファイルを新しいタブで開くアドレスの作り方を渡す（読む側と同じ名前）
  assert.equal(r.deps.tabUrl('a'), 'file:///tool/index.html?file=a');
});

test('組み立て: 読み直したタブは、タブが覚えたファイルを開く', async () => {
  const r = await boot({ session: { [TAB]: '"a"' }, local: { [KEY]: plan('ファイルなし'), [KEY + ':file:a']: plan('計画A') }, recent: ['a'] });
  assert.equal(r.deps.service.current().project.name, '計画A');
  assert.deepEqual(r.replaced, []);
});

test('組み立て: そのファイルの保存がなければ空で待ち、空の内容は控えにしない（ファイルの中身が入っても）', async () => {
  const r = await boot({ href: 'file:///tool/index.html?file=c', local: { [KEY]: plan('ファイルなし') }, recent: ['c'] });
  assert.equal(r.deps.service.current().tasks.filter((t) => t.kind === 'task').length, 0);
  assert.equal(r.start.firstRun, false, 'サンプルの案内は出さない');
  r.deps.service.receive(project.create('計画C'), { reason: 'fileOpen' });
  assert.deepEqual(r.deps.backups.list(), []);
  assert.equal(JSON.parse(r.local.m[KEY]).project.name, 'ファイルなし', 'ファイルと同期していないときの保存は書き換えない');
});

test('組み立て: 一覧から外れたファイルの保存を片付ける（このタブのファイルは一覧になくても残す）。一覧が空なら片付けない', async () => {
  const local = { [KEY]: plan('ファイルなし'), [KEY + ':file:a']: plan('A'), [KEY + ':file:gone']: plan('外した'), [KEY + ':file:mine']: plan('このタブ') };
  const r = await boot({ session: { [TAB]: '"mine"' }, local, recent: ['a'] });
  await settle();
  assert.deepEqual(Object.keys(r.local.m).filter((k) => k.startsWith(KEY)).sort(), [KEY, KEY + ':file:a', KEY + ':file:mine']);
  const empty = await boot({ local, recent: [] });
  await settle();
  assert.ok(KEY + ':file:gone' in empty.local.m);
});

test('組み立て: 共有サーバーを使うときは、タブが覚えたファイルを使わない', async () => {
  const remote = { doc: JSON.parse(plan('サーバーの計画')), repo: { kind: 'server', label: 'サーバー', save: async () => ({ ok: true }), poll: async () => null } };
  const r = await boot({ session: { [TAB]: '"a"' }, local: { [KEY + ':file:a']: plan('計画A') }, remote });
  assert.equal(r.deps.service.current().project.name, 'サーバーの計画');
  assert.equal(JSON.parse(r.session.m[TAB]), null);
  r.deps.sync.disconnect();
});
