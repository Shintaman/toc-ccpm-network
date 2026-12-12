'use strict';
// 名簿のエディタ（resources.html）: 名簿の置き場（roster-store）・ユースケース（roster-service）・画面の中身（roster-editor）
const test = require('node:test');
const assert = require('node:assert/strict');
const roster = require('../src/domain/roster');
const files = require('../src/infrastructure/file-repository');
const { createRosterStore, DB } = require('../src/infrastructure/roster-store');
const { createRosterService } = require('../src/application/roster-service');
const { renderBody } = require('../src/presentation/roster-editor');

/** FileSystemFileHandle の代わり。外からの書き換え（ほかの人・共有ドライブの同期）は external で行う */
function fakeHandle(text, name) {
  const f = { name: name || 'resources.json', text, mtime: 1000, writes: 0 };
  f.getFile = async () => ({ lastModified: f.mtime, size: f.text.length, text: async () => f.text });
  f.createWritable = async () => {
    let buf = '';
    return { write: async (t) => { buf = t; }, close: async () => { f.text = buf; f.mtime += 10; f.writes++; } };
  };
  f.external = (doc) => { f.text = typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2); f.mtime += 10; };
  return f;
}

/** IndexedDB の偽物。開いた DB の名前ごとに中身を分け、開いた名前を覚える */
function fakeIndexedDB() {
  const dbs = new Map(), opened = [];
  const later = (fn) => setImmediate(fn);
  return {
    dbs, opened,
    open(name) {
      opened.push(name);
      if (!dbs.has(name)) dbs.set(name, new Map());
      const data = dbs.get(name);
      const req = {};
      later(() => {
        req.result = {
          close() {},
          transaction() {
            const tx = {};
            let n = 0;
            const done = () => { if (--n === 0) later(() => tx.oncomplete && tx.oncomplete()); };
            const op = (fn) => { n++; const r = {}; later(() => { r.result = fn(); done(); }); return r; };
            tx.objectStore = () => ({
              get: (k) => op(() => data.get(k)),
              put: (v, k) => op(() => { data.set(k, v); }),
              delete: (k) => op(() => { data.delete(k); })
            });
            return tx;
          }
        };
        req.onsuccess();
      });
      return req;
    }
  };
}

/** FileSystemDirectoryHandle の代わり。entries は名前 → ファイル（fakeHandle）かフォルダ（fakeDir） */
function fakeDir(name, entries) {
  const d = { name, kind: 'directory', entries: new Map(Object.entries(entries || {})), created: [] };
  const notFound = () => Object.assign(new Error('見つかりません'), { name: 'NotFoundError' });
  const get = (n, o, isDir, make) => {
    const e = d.entries.get(n);
    if (e) {
      if ((e.kind === 'directory') !== isDir) throw Object.assign(new Error('種類が違います'), { name: 'TypeMismatchError' });
      return e;
    }
    if (!o || !o.create) throw notFound();
    const made = make();
    d.entries.set(n, made);
    d.created.push(n);
    return made;
  };
  d.getDirectoryHandle = async (n, o) => get(n, o, true, () => fakeDir(n));
  d.getFileHandle = async (n, o) => get(n, o, false, () => fakeHandle('', n));
  return d;
}

/** 偽の window。pick で返すファイル（toOpen）と、フォルダを選ぶ窓で返すフォルダ（toFolder）を指せる */
function fakeWindow(opts) {
  const win = {
    indexedDB: fakeIndexedDB(),
    showOpenFilePicker: async () => { if (!win.toOpen) throw Object.assign(new Error('やめた'), { name: 'AbortError' }); return [win.toOpen]; },
    showSaveFilePicker: async () => { throw new Error('名簿のエディタは保存の窓を使わない'); },
    showDirectoryPicker: async (o) => { win.folderOpts = o; return win.toFolder; }
  };
  win.self = win.top = win;
  Object.assign(win, opts);
  return win;
}

function sampleRoster() {
  const r = roster.create({ random: () => 0 });
  roster.add(r, '佐藤');
  roster.add(r, '鈴木');
  return r;
}
const json = (d) => JSON.stringify(d, null, 2);

async function openedService(r) {
  const h = fakeHandle(json(r || sampleRoster()));
  const win = fakeWindow({ toOpen: h });
  const service = createRosterService({ store: createRosterStore(win) });
  const res = await service.open();
  return { h, win, service, res };
}

// ---- 保存の直前の読み直し（file-repository の accepts） ----

test('名簿の置き場: 外の中身が JSON として読めないときは、上書きせずに断る', async () => {
  const { h, service } = await openedService();
  const original = h.text;
  service.add('高橋');
  h.external('{ "kind": "resou'); // 共有ドライブが書きかけを見せている
  const r = await service.save();
  assert.equal(r.refused, true);
  assert.match(r.message, /同期の途中かもしれません。少し待ってから保存し直してください。/);
  assert.match(r.message, /JSON として読めない/);
  assert.equal(h.text, '{ "kind": "resou', '上書きしていない');
  assert.equal(service.isDirty(), true, '保存していない変更のまま');
  // 外の中身が戻れば（同期が終われば）保存できる
  h.external(original); // 外の中身は開いたときと同じ名簿に戻ったので、上書きしてよい
  assert.equal((await service.save()).ok, true);
  assert.ok(JSON.parse(h.text).people.some((p) => p.name === '高橋'));
  assert.equal(service.isDirty(), false);
});

test('名簿の置き場: 外の中身が名簿でない（kind が違う）ときも、上書きせずに断る', async () => {
  const { h, service } = await openedService();
  service.add('高橋');
  h.external({ project: { name: '計画' }, tasks: [] });
  const r = await service.save();
  assert.equal(r.refused, true);
  assert.match(r.message, /名簿でない中身/);
  assert.match(r.message, /同期の途中かもしれません/);
  assert.deepEqual(JSON.parse(h.text).tasks, [], '上書きしていない');
});

test('名簿の置き場: 外で名簿が書き換わっていれば、上書きせずに知らせ、読み直すと外の名簿になる', async () => {
  const { h, service } = await openedService();
  service.add('高橋');
  const theirs = sampleRoster();
  roster.add(theirs, '田中');
  h.external(theirs);
  const r = await service.save();
  assert.equal(r.conflict, true);
  assert.match(r.message, /上書きしていません/);
  assert.ok(JSON.parse(h.text).people.some((p) => p.name === '田中'), '外の変更が残る');
  await service.reload();
  assert.deepEqual(service.current().people.map((p) => p.name), ['佐藤', '鈴木', '田中']);
  assert.equal(service.isDirty(), false);
  service.add('高橋');
  assert.equal((await service.save()).ok, true, '読み直したあとは保存できる');
  // 読み直した名簿（store.reopen）でも、壊れた外の中身には上書きしない
  service.add('伊藤');
  h.external('{ 書きかけ');
  assert.equal((await service.save()).refused, true);
  assert.equal(h.text, '{ 書きかけ');
});

test('計画の画面のファイル同期は今までどおり: accepts を渡さなければ、読めない外の中身は上書きする', async () => {
  const h = fakeHandle(json({ project: { name: 'A' }, tasks: [] }), 'plan.json');
  const repo = await files.openRepository(h, h.text);
  h.external('{ 書きかけ');
  assert.equal((await repo.save({ project: { name: 'B' }, tasks: [] })).ok, true);
  assert.equal(JSON.parse(h.text).project.name, 'B');
});

test('名簿の置き場: 外で変わっていなければ、確かめて書く。中身が同じなら衝突にしない', async () => {
  const { h, service } = await openedService();
  assert.equal(service.isDirty(), false);
  service.add('高橋');
  assert.equal(service.isDirty(), true);
  assert.equal((await service.save()).ok, true);
  assert.equal(h.writes, 1);
  assert.equal(service.isDirty(), false);
});

// ---- ブラウザに覚える場所 ----

test('名簿の置き場: 最後に開いた名簿だけを、計画の画面とは別の IndexedDB に覚える', async () => {
  const { win, service } = await openedService();
  assert.notEqual(DB, 'toc-backward-network', '計画の画面の DB と別の名前');
  assert.ok(win.indexedDB.opened.length > 0);
  assert.ok(win.indexedDB.opened.every((n) => n === DB), '名簿の DB だけを開く: ' + win.indexedDB.opened.join(','));
  const data = win.indexedDB.dbs.get(DB);
  assert.deepEqual([...data.keys()], ['last'], '最後に開いた名簿だけ（最近のファイルの一覧は持たない）');
  assert.equal((await service.lastFile()).name, 'resources.json');
  // 別の名簿を開けば、覚えるのはそれだけ
  win.toOpen = fakeHandle(json(sampleRoster()), 'other.json');
  await service.open();
  assert.equal((await service.lastFile()).name, 'other.json');
  assert.equal(data.size, 1);
  // 閉じても忘れない（次に開いたときに「前回の名簿を開く」を出す）
  await service.close();
  assert.equal(service.current(), null);
  assert.equal((await service.lastFile()).name, 'other.json');
});

test('名簿の置き場: 計画の画面のファイル置き場は、今までどおりの DB に覚える', async () => {
  const win = fakeWindow();
  await files.createFileStore(win).remember(fakeHandle('{}', 'plan.json'), { project: 'P', id: 'x' });
  assert.ok(win.indexedDB.opened.every((n) => n === 'toc-backward-network'));
  assert.equal(win.indexedDB.dbs.has(DB), false);
});

// ---- 開く・作る ----

test('名簿を開く: 名簿でないファイルは開かず、覚えもしない', async () => {
  const h = fakeHandle(json({ project: { name: '計画' }, tasks: [] }), 'plan.json');
  const win = fakeWindow({ toOpen: h });
  const service = createRosterService({ store: createRosterStore(win) });
  await assert.rejects(service.open(), /これは計画のデータです/);
  assert.equal(service.current(), null);
  assert.equal(await service.lastFile(), null);
});

test('名簿を開く: 読み込みで直したところは知らせ、保存するまで保存していない変更にする', async () => {
  const raw = sampleRoster();
  raw.editors = ['だれでもない'];
  const { service, res } = await openedService(raw);
  assert.equal(res.fixes.length, 1);
  assert.equal(service.isDirty(), true);
  assert.equal((await service.save()).ok, true);
  assert.equal(service.isDirty(), false);
});

test('名簿を直す: 保存の途中でほかの名簿に切り替えたら、前の保存の結果を今の名簿に当てない', async () => {
  const { win, service } = await openedService();
  service.add('高橋');
  service.add('田中');
  const saving = service.save();
  win.toOpen = fakeHandle(json(sampleRoster()), 'other.json');
  await service.open();
  assert.equal(service.isSaving(), false, '切り替えた名簿は保存の途中ではない');
  assert.equal((await saving).stale, true);
  assert.equal(service.isDirty(), false, '何も直していない名簿は、保存していない変更にならない');
  service.add('伊藤');
  assert.equal((await service.save()).ok, true, '切り替えた名簿はすぐ保存できる');
});

test('名簿を新しく作る: 計画を集めるフォルダを選び、決まった場所に空の名簿を作って書く', async () => {
  const folder = fakeDir('plans');
  const win = fakeWindow({ toFolder: folder });
  const service = createRosterService({ store: createRosterStore(win) });
  assert.equal(service.canCreate(), true);
  assert.equal(service.location(), '_toc-ccpm-network/resources.json');
  const r = await service.create();
  assert.equal(r.created, true);
  assert.equal(r.folder, 'plans', '選んだフォルダの名前を返す（画面に出す）');
  assert.deepEqual(win.folderOpts, { mode: 'readwrite' });
  const h = folder.entries.get('_toc-ccpm-network').entries.get('resources.json');
  const written = JSON.parse(h.text);
  assert.equal(written.kind, 'resources');
  assert.deepEqual(written.editors, []);
  assert.deepEqual(written.people, []);
  assert.equal(service.current().org, written.org);
  assert.equal(service.isDirty(), false);
  assert.equal((await service.lastFile()).name, 'resources.json');
  // 作った名簿も、壊れた外の中身には上書きしない
  service.add('佐藤');
  h.external('{ 書きかけ');
  assert.equal((await service.save()).refused, true);
  assert.equal(h.text, '{ 書きかけ');
});

test('名簿を新しく作る: 既に名簿があれば書かずに、それを開く（組織の ID を変えない）', async () => {
  const existing = json(sampleRoster());
  const h = fakeHandle(existing);
  const sub = fakeDir('_toc-ccpm-network', { 'resources.json': h });
  const win = fakeWindow({ toFolder: fakeDir('plans', { '_toc-ccpm-network': sub }) });
  const service = createRosterService({ store: createRosterStore(win) });
  const r = await service.create();
  assert.equal(r.opened, true);
  assert.equal(r.created, undefined);
  assert.equal(h.writes, 0, '書かない');
  assert.equal(h.text, existing);
  assert.deepEqual(sub.created, [], '作り直さない');
  assert.equal(service.current().org, JSON.parse(existing).org);
  assert.deepEqual(service.current().people.map((p) => p.name), ['佐藤', '鈴木']);
  assert.equal((await service.lastFile()).name, 'resources.json');
  // 開いた名簿も、保存の前に読み直す
  service.add('高橋');
  h.external('{ 書きかけ');
  assert.equal((await service.save()).refused, true);
});

test('名簿を新しく作る: 既にあるファイルが名簿として読めなければ、開かず書きもせずに断る', async () => {
  for (const [text, msg] of [['{ 書きかけ', /JSON として読めないので、開かず、書きもしていません/], [json({ project: { name: '計画' }, tasks: [] }), /名簿として開けないので、書いていません。これは計画のデータです/], ['', /中身が空なので、開かず、書きもしていません/]]) {
    const h = fakeHandle(text);
    const win = fakeWindow({ toFolder: fakeDir('plans', { '_toc-ccpm-network': fakeDir('_toc-ccpm-network', { 'resources.json': h }) }) });
    const service = createRosterService({ store: createRosterStore(win) });
    await assert.rejects(service.create(), msg);
    assert.equal(h.writes, 0);
    assert.equal(h.text, text);
    assert.equal(service.current(), null);
    assert.equal(await service.lastFile(), null);
  }
});

test('名簿を新しく作る: 探してから作るまでのあいだにほかの人が名簿を置いたら、書かずにそれを開く', async () => {
  const theirs = json(sampleRoster());
  const h = fakeHandle(theirs);
  const sub = fakeDir('_toc-ccpm-network');
  sub.getFileHandle = async (n, o) => {
    if (!o || !o.create) throw Object.assign(new Error('見つかりません'), { name: 'NotFoundError' }); // 探したときはなかった
    return h; // 作ろうとしたら、ほかの人が置いていた
  };
  const service = createRosterService({ store: createRosterStore(fakeWindow({ toFolder: fakeDir('plans', { '_toc-ccpm-network': sub }) })) });
  const r = await service.create();
  assert.equal(r.opened, true);
  assert.equal(h.writes, 0);
  assert.equal(service.current().org, JSON.parse(theirs).org);
});

test('名簿を新しく作る: 作ってから書くまでのあいだにほかの人が名簿を書いたら、上書きしない', async () => {
  const theirs = json(sampleRoster());
  const h = fakeHandle('');
  const getFile = h.getFile;
  let reads = 0;
  h.getFile = async () => { if (++reads === 2) h.external(theirs); return getFile(); }; // 空を確かめたあと、書く直前に置かれる
  const sub = fakeDir('_toc-ccpm-network', {});
  sub.getFileHandle = async (n, o) => { if (!o || !o.create) throw Object.assign(new Error('x'), { name: 'NotFoundError' }); return h; };
  const service = createRosterService({ store: createRosterStore(fakeWindow({ toFolder: fakeDir('plans', { '_toc-ccpm-network': sub }) })) });
  await assert.rejects(service.create(), /作るあいだに、ほかの人が中身を書いたので、書いていません/);
  assert.equal(h.text, theirs);
  assert.equal(service.current(), null);
});

test('名簿を新しく作る: _toc-ccpm-network フォルダそのものを選んだら、何も作らずに 1 つ上を選ぶよう案内する', async () => {
  const inside = fakeDir('_toc-ccpm-network');
  const service = createRosterService({ store: createRosterStore(fakeWindow({ toFolder: inside })) });
  await assert.rejects(service.create(), /「_toc-ccpm-network」フォルダそのものが選ばれました。.*1 つ上の、計画を集めるフォルダを選んでください/);
  assert.deepEqual(inside.created, []);
  assert.equal(service.current(), null);
});

test('名簿を新しく作る: フォルダを選べないブラウザでは作れない（画面は「新しく作る」を出さない）', () => {
  const win = fakeWindow();
  delete win.showDirectoryPicker;
  const service = createRosterService({ store: createRosterStore(win) });
  assert.equal(service.canCreate(), false);
  const html = renderBody({ supported: true, roster: null, last: null, editorNames: [], location: service.location(), canCreate: false });
  assert.doesNotMatch(html, /data-act="create"/);
  assert.match(html, /フォルダを選べないので、新しく作れません/);
});

// ---- 直す ----

test('名簿を直す: 人を足す・名前を変える・退かせる・戻す・直す人を決める', async () => {
  const { service } = await openedService();
  let changes = 0;
  service.onChange(() => { changes++; });
  const r = service.current();
  const sato = roster.findByName(r, '佐藤'), suzuki = roster.findByName(r, '鈴木');

  assert.equal(service.add('高橋').ok, true);
  assert.equal(service.add('佐藤').ok, false, '重なる名前は断る');
  assert.equal(service.rename(sato.id, '佐藤 一郎').ok, true);
  assert.equal(service.setEditor(sato.id, true).ok, true);
  assert.equal(service.setEditor(suzuki.id, true).ok, true);
  assert.deepEqual(service.editorNames(), ['佐藤 一郎', '鈴木']);
  assert.equal(service.setEditor(suzuki.id, false).ok, true);
  assert.deepEqual(service.editorNames(), ['佐藤 一郎']);

  assert.equal(service.retire(sato.id).ok, true);
  assert.deepEqual(service.editorNames(), [], '退かせると直す人から外れる');
  assert.equal(service.setEditor(sato.id, true).ok, false, '退いた人は直す人にできない');
  assert.equal(service.restore(sato.id).ok, true);
  assert.equal(roster.find(r, sato.id).retired, false);
  assert.equal(r.people.length, 3, '人は消さない');
  assert.equal(changes, 7, '直せたときだけ知らせる（断った 2 回は知らせない）');
});

test('名簿を直す: 保存の途中で直した分は、保存し終えても保存していない変更のまま', async () => {
  const { service } = await openedService();
  service.add('高橋');
  const saving = service.save();
  assert.equal(service.isSaving(), true);
  service.add('田中');
  assert.equal((await saving).ok, true);
  assert.equal(service.isSaving(), false);
  assert.equal(service.isDirty(), true);
});

test('名簿を直す: 開いていなければ断る', async () => {
  const service = createRosterService({ store: createRosterStore(fakeWindow()) });
  assert.equal(service.add('佐藤').ok, false);
  await assert.rejects(service.save(), /開いていません/);
});

// ---- 画面の中身 ----

test('名簿のエディタの中身: 上に直す人を出し、決めていなければ誰でも直せると出す', () => {
  const r = sampleRoster();
  const none = renderBody({ supported: true, roster: r, last: null, editorNames: [] });
  assert.match(none, /直す人:<\/b> 決めていません（誰でも直せます）/);
  roster.setEditors(r, [r.people[0].id]);
  const some = renderBody({ supported: true, roster: r, last: null, editorNames: ['佐藤'] });
  assert.match(some, /直す人:<\/b> 佐藤/);
  assert.match(some, /相談してください/);
  assert.match(some, new RegExp('data-editor="' + r.people[0].id + '" checked'));
  roster.retire(r, r.people[1].id);
  const html = renderBody({ supported: true, roster: r, last: null, editorNames: [] });
  assert.match(html, /退いた人（1 人）/);
  assert.doesNotMatch(html, new RegExp('data-editor="' + r.people[1].id + '"'), '退いた人には直す人のチェックを出さない');
  assert.match(html, /data-act="restore"/);
});

test('名簿のエディタの中身: 名前は HTML として扱わない。開いていなければ前回の名簿を勧め、Chrome・Edge でなければ知らせる', () => {
  const r = sampleRoster();
  roster.add(r, '<b>x</b>');
  assert.match(renderBody({ supported: true, roster: r, last: null, editorNames: [] }), /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(renderBody({ supported: true, roster: null, last: { name: 'resources.json' }, editorNames: [] }), /前回の名簿「resources.json」を開く/);
  assert.match(renderBody({ supported: false, roster: null, last: null, editorNames: [] }), /Chrome か Edge/);
});

// ---- 画面のつなぎ（偽の document で、本物のサービス・置き場を動かす） ----
const { createRosterEditor } = require('../src/presentation/roster-editor');

function fakeElement(id) {
  const el = { id, hidden: false, textContent: '', innerHTML: '', disabled: false, className: '', value: '', listeners: {} };
  el.addEventListener = (t, fn) => { (el.listeners[t] = el.listeners[t] || []).push(fn); };
  el.fire = (t, e) => (el.listeners[t] || []).forEach((fn) => fn(Object.assign({ preventDefault() {} }, e)));
  el.focus = () => {};
  el.select = () => {};
  return el;
}
function fakePage(win) {
  const els = {};
  const doc = {
    activeElement: null, listeners: {},
    getElementById: (id) => (els[id] = els[id] || fakeElement(id)),
    addEventListener: (t, fn) => { (doc.listeners[t] = doc.listeners[t] || []).push(fn); }
  };
  win.document = doc;
  win.addEventListener = () => {};
  ['modal', 'banner', 'toast'].forEach((id) => { doc.getElementById(id).hidden = true; });
  return els;
}
/** data-act のボタンを押したことにする */
const press = (els, act, id) => els.rosterBody.fire('click', { target: { closest: (sel) => (sel === '[data-act]' ? { dataset: { act, id } } : null) } });
const tick = () => new Promise((r) => setImmediate(r));
async function settle() { for (let i = 0; i < 20; i++) await tick(); }

function startEditor(h) {
  const win = fakeWindow({ toOpen: h });
  const els = fakePage(win);
  const service = createRosterService({ store: createRosterStore(win) });
  createRosterEditor({ service, window: win, app: { version: '0.0.0' } }).start();
  return { win, els, service };
}

test('名簿のエディタの画面: 開いて人を足し、保存する。外の中身が壊れていれば上書きせずに知らせる', async () => {
  const h = fakeHandle(json(sampleRoster()));
  const { els, service } = startEditor(h);
  await settle();
  assert.match(els.rosterBody.innerHTML, /名簿を開く…/);
  assert.equal(els.btnSave.disabled, true);

  els.btnOpen.fire('click', {});
  await settle();
  assert.equal(els.fileName.textContent, 'resources.json');
  assert.match(els.rosterBody.innerHTML, /いる人（2 人）/);
  assert.equal(els.btnSave.disabled, false);

  els.rsNewName.value = '高橋';
  els.rosterBody.fire('submit', { target: { id: 'rsAdd' } });
  assert.match(els.rosterBody.innerHTML, /いる人（3 人）/);
  assert.equal(els.saveState.textContent, '保存していない変更があります');

  h.external('{ 書きかけ');
  els.btnSave.fire('click', {});
  await settle();
  assert.equal(els.banner.hidden, false);
  assert.match(els.banner.innerHTML, /同期の途中かもしれません。少し待ってから保存し直してください。/);
  assert.equal(h.text, '{ 書きかけ');
  assert.equal(els.saveState.textContent, '保存していない変更があります');

  const sato = roster.findByName(service.current(), '佐藤');
  press(els, 'retire', sato.id);
  assert.match(els.rosterBody.innerHTML, /退いた人（1 人）/);
});

test('名簿のエディタの画面: 外で名簿が書き換わっていれば知らせ、「読み直す」で外の名簿にする', async () => {
  const h = fakeHandle(json(sampleRoster()));
  const { win, els, service } = startEditor(h);
  els.btnOpen.fire('click', {});
  await settle();
  service.add('高橋');
  const theirs = sampleRoster();
  roster.add(theirs, '田中');
  h.external(theirs);
  win.showOpenFilePicker = null; // 読み直しは選び直さずに、開いているファイルを読む
  h.queryPermission = async () => 'granted';
  els.btnSave.fire('click', {});
  await settle();
  assert.match(els.banner.innerHTML, /上書きしていません/);
  els.banner.fire('click', { target: { closest: () => ({ dataset: { banner: 'reload' } }) } });
  await settle();
  assert.deepEqual(service.current().people.map((p) => p.name), ['佐藤', '鈴木', '田中']);
  assert.match(els.rosterBody.innerHTML, /田中/);
  assert.equal(els.saveState.textContent, '');
});

test('名簿のエディタの画面: 直す人のチェック・Ctrl+S・保存していない変更の確認・保存のあとも入力中の名前を残す', async () => {
  const h = fakeHandle(json(sampleRoster()));
  const { win, els, service } = startEditor(h);
  els.btnOpen.fire('click', {});
  await settle();
  const sato = roster.findByName(service.current(), '佐藤');
  els.rosterBody.fire('change', { target: { closest: () => ({ dataset: { editor: sato.id }, checked: true }) } });
  assert.deepEqual(service.editorNames(), ['佐藤']);
  assert.match(els.rosterBody.innerHTML, /直す人:<\/b> 佐藤/);

  // 入力の途中で保存が終わっても、名前は消えない
  els.rsNewName.value = '入力中';
  win.document.listeners.keydown.forEach((fn) => fn({ metaKey: true, key: 's', preventDefault() {} }));
  assert.equal(els.saveState.textContent, '保存しています…');
  await settle();
  assert.equal(JSON.parse(h.text).editors[0], sato.id, 'Ctrl / ⌘ + S で保存する');
  assert.equal(els.rsNewName.value, '入力中');

  // 保存していない変更があれば、開く前に確かめる。「やめる」なら開かない
  service.add('高橋');
  let picked = 0;
  win.showOpenFilePicker = async () => { picked++; return [fakeHandle(json(sampleRoster()), 'other.json')]; };
  els.btnOpen.fire('click', {});
  assert.equal(els.modal.hidden, false);
  els.modal.fire('click', { target: { closest: () => ({ dataset: { m: 'cancel' } }) } });
  await settle();
  assert.equal(picked, 0);
  assert.equal(service.label(), 'resources.json');
  els.btnOpen.fire('click', {});
  els.modal.fire('click', { target: { closest: () => ({ dataset: { m: 'ok' } }) } });
  await settle();
  assert.equal(picked, 1);
  assert.equal(service.label(), 'other.json');
});

test('名簿のエディタの画面: 閉じても前回の名簿を勧める。「新しく作る」で名簿のあるフォルダを選ぶと、作らずに開く', async () => {
  const h = fakeHandle(json(sampleRoster()));
  const { win, els, service } = startEditor(h);
  els.btnOpen.fire('click', {});
  await settle();
  els.btnClose.fire('click', {});
  await settle();
  assert.equal(service.current(), null);
  assert.match(els.rosterBody.innerHTML, /前回の名簿「resources.json」を開く/);
  assert.match(els.rosterBody.innerHTML, /data-act="create"/);
  assert.equal(els.btnNew.hidden, false);

  const sub = fakeDir('_toc-ccpm-network', { 'resources.json': h });
  win.toFolder = fakeDir('plans', { '_toc-ccpm-network': sub });
  press(els, 'create');
  await settle();
  assert.equal(h.writes, 0);
  assert.match(els.toast.textContent, /新しくは作らずに開きました/);
  assert.match(els.rosterBody.innerHTML, /いる人（2 人）/);
});
