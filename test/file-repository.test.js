'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const { openRepository } = require('../src/infrastructure/file-repository');
const { createProjectService } = require('../src/application/project-service');
const { createSyncService } = require('../src/application/sync-service');

/** FileSystemFileHandle の代わり。外からの書き換え（AI エージェントや共有フォルダ）は external で行う */
function fakeHandle(text, mtime) {
  const f = { name: 'plan.json', text, mtime: mtime || 1000, writes: 0 };
  f.getFile = async () => ({ lastModified: f.mtime, size: f.text.length, text: async () => f.text });
  f.createWritable = async () => {
    let buf = '';
    return { write: async (t) => { buf = t; }, close: async () => { f.text = buf; f.mtime += 10; f.writes++; } };
  };
  f.external = (doc, mtime) => { f.text = typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2); f.mtime = mtime === undefined ? f.mtime + 10 : mtime; };
  return f;
}

function doc(name) {
  return project.normalize({ project: { name, startDate: '2026-10-01' }, tasks: [{ id: 'g', kind: 'goal', title: 'G' }] });
}

async function opened(d) {
  const h = fakeHandle(JSON.stringify(d, null, 2));
  const repo = await openRepository(h, h.text);
  return { h, repo };
}

test('ファイル同期: 外で書き換わったら読み込み、変わっていなければ何もしない', async () => {
  const { h, repo } = await opened(doc('A'));
  assert.equal(await repo.poll(), null);
  h.external(doc('B'));
  assert.equal((await repo.poll()).project.name, 'B');
  await repo.accept();
  assert.equal(await repo.poll(), null);
});

test('ファイル同期: 取り込みを見送った変更は、次の保存で衝突になる（黙って上書きしない）', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external(doc('agent'));
  assert.equal((await repo.poll()).project.name, 'agent'); // 画面は入力中なので取り込まなかった
  const r = await repo.save(doc('mine'));
  assert.equal(r.conflict, true);
  assert.equal(JSON.parse(h.text).project.name, 'agent');
  // 見送ったままなら、次の確認でもう一度渡す
  assert.equal((await repo.poll()).project.name, 'agent');
});

test('ファイル同期: 保存の直前にファイルが消えていたら、書いて作り直す', async () => {
  const { h, repo } = await opened(doc('A'));
  const getFile = h.getFile;
  let fail = true;
  h.getFile = async () => {
    if (fail) { fail = false; throw Object.assign(new Error('gone'), { name: 'NotFoundError' }); }
    return getFile();
  };
  assert.equal((await repo.save(doc('mine'))).ok, true);
  assert.equal(JSON.parse(h.text).project.name, 'mine');
});

test('ファイル同期: 保存の直前に一時的に読めなければ、確かめずに書かず失敗にする', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external(doc('agent'));
  const getFile = h.getFile;
  h.getFile = async () => { throw Object.assign(new Error('busy'), { name: 'NoModificationAllowedError' }); };
  await assert.rejects(repo.save(doc('mine')), /busy/);
  assert.equal(JSON.parse(h.text).project.name, 'agent');
  h.getFile = getFile;
  assert.equal((await repo.save(doc('mine'))).conflict, true); // 読めるようになれば衝突として気づける
});

test('サーバー同期: 取り込みを見送った変更は、次の保存で衝突になる', async () => {
  const { createServerRepository } = require('../src/infrastructure/server-repository');
  let server = { version: 1, doc: doc('A') };
  const fetchFn = async (url, o) => {
    if (o && o.method === 'PUT') {
      const body = JSON.parse(o.body);
      if (body.baseVersion !== null && body.baseVersion !== server.version) return { status: 409, ok: false, json: async () => server };
      server = { version: server.version + 1, doc: body.doc };
      return { status: 200, ok: true, json: async () => ({ version: server.version }) };
    }
    return { status: 200, ok: true, json: async () => server };
  };
  const repo = createServerRepository(fetchFn, 1);
  server = { version: 2, doc: doc('other') };
  assert.equal((await repo.poll()).project.name, 'other'); // 取り込まなかった
  assert.equal((await repo.save(doc('mine'))).conflict, true);
  repo.accept();
  assert.equal(await repo.poll(), null);
  assert.equal((await repo.save(doc('mine'))).ok, true);
});

test('ファイル同期: 更新日時が前より古くなっても（時計のずれ）、中身が違えば読み込む', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external(doc('B'), 5); // 相手のパソコンの時計が遅れている
  assert.equal((await repo.poll()).project.name, 'B');
});

test('ファイル同期: 更新日時も大きさも同じでも、何回かに 1 回は中身を比べる', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external(doc('Z'), h.mtime); // 名前が 1 文字違い → 大きさも同じ
  let found = null;
  for (let i = 0; i < 5 && !found; i++) found = await repo.poll();
  assert.equal(found.project.name, 'Z');
});

test('ファイル同期: 外で書き換わっていたら上書きせず衝突を返し、強制すれば上書きする', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external(doc('agent'));
  const r = await repo.save(doc('mine'));
  assert.equal(r.conflict, true);
  assert.equal(r.doc.project.name, 'agent');
  assert.equal(JSON.parse(h.text).project.name, 'agent'); // 上書きしていない
  assert.equal((await repo.save(doc('mine'), { force: true })).ok, true);
  assert.equal(JSON.parse(h.text).project.name, 'mine');
  // 自分の保存のあとは、続けて保存しても衝突しない
  assert.equal((await repo.save(doc('mine2'))).ok, true);
});

test('ファイル同期: 壊れた JSON は知らせ、直れば読み込む', async () => {
  const { h, repo } = await opened(doc('A'));
  h.external('{ "tasks": [');
  await assert.rejects(repo.poll(), /JSON として読めません/);
  await assert.rejects(repo.poll(), /JSON として読めません/); // 直るまでは読めないまま（直ったように見せない）
  h.external(doc('fixed'));
  assert.equal((await repo.poll()).project.name, 'fixed');
});

test('同期: AI エージェントの変更を取り込み、元に戻すで消さない。保存待ちと重なれば選ばせる', async () => {
  const { h, repo } = await opened(doc('A'));
  const s = createProjectService({ doc: doc('A'), today: () => '2026-10-01' });
  const states = [], conflicts = [];
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 0, pollMs: 0 });
  sync.onStatus((x) => states.push(x.state));
  sync.onConflict((c) => conflicts.push(c));
  await sync.connect(repo);

  s.renameProject('mine');
  await sync.flush();
  assert.equal(JSON.parse(h.text).project.name, 'mine');

  // エージェントが書き換え → 取り込む。元に戻すでは取り込む前に戻らない
  h.external(Object.assign(doc('agent'), {}));
  sync.checkNow();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.current().project.name, 'agent');
  assert.equal(s.canUndo(), false);

  // 自分の変更の保存より先にエージェントが書き換えていた → 衝突として選ばせる
  s.renameProject('mine2');
  h.external(doc('agent2'));
  await sync.flush();
  assert.equal(conflicts.length, 1);
  assert.equal(JSON.parse(h.text).project.name, 'agent2');
  await sync.resolveConflict('theirs');
  assert.equal(s.current().project.name, 'agent2');
  assert.equal(s.canUndo(), true); // 自分の変更は元に戻すで確かめられる

  // 壊れた JSON は保存の表示で知らせ、直れば知らせを消す
  h.external('not json');
  sync.checkNow();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(states[states.length - 1], 'readError');
  h.external(doc('agent3'));
  sync.checkNow();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(states.slice(-2), ['connected', 'received']);
  assert.equal(s.current().project.name, 'agent3');

  // 一時的な読み込みの失敗は知らせない
  const getFile = h.getFile;
  h.getFile = async () => { throw new Error('busy'); };
  const before = states.length;
  sync.checkNow();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(states.length, before);
  h.getFile = getFile;
  sync.disconnect();
});

/** 同期の組み立て。states に表示の移り変わりを残す */
async function connected(d) {
  const { h, repo } = await opened(d);
  const s = createProjectService({ doc: d, today: () => '2026-10-01' });
  const states = [];
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 0, pollMs: 0 });
  sync.onStatus((x) => states.push(x.state));
  await sync.connect(repo);
  return { h, repo, s, sync, states };
}
const settle = () => new Promise((r) => setTimeout(r, 10));

test('同期: 壊れた JSON は直るまで知らせを出したままにし、何度も知らせない', async () => {
  const { h, sync, states } = await connected(doc('A'));
  h.external('not json');
  sync.checkNow(); await settle();
  sync.checkNow(); await settle();
  sync.checkNow(); await settle();
  assert.deepEqual(states.slice(-1), ['readError']);
  assert.equal(states.filter((x) => x === 'readError').length, 1);
  sync.disconnect();
});

test('同期: 確かめが重なっても、古い結果で新しい変更を「取り込んだ」ことにしない', async () => {
  const { h, repo, s, sync } = await connected(doc('A'));
  // 1 回目の読み込みを止めておく（遅い共有フォルダ）
  const getFile = h.getFile;
  let release;
  const gate = new Promise((r) => { release = r; });
  h.external(doc('X'));
  h.getFile = async () => { const f = await getFile(); const t = f.text; return Object.assign({}, f, { text: async () => { const v = await t(); await gate; return v; } }); };
  sync.checkNow();
  await settle();
  h.getFile = getFile;
  h.external(doc('Y'));
  sync.checkNow(); // 1 回目が終わっていないので見送る
  release();
  await settle();
  // X を取り込んだ。Y はまだ知らないので、保存すれば衝突になる
  assert.equal(s.current().project.name, 'X');
  assert.equal((await repo.save(doc('mine'))).conflict, true);
  // 次の確かめで Y を取り込む
  sync.checkNow(); await settle();
  assert.equal(s.current().project.name, 'Y');
  sync.disconnect();
});

test('同期: 確かめている間に保存が終わったら、読んだ古い中身で上書きしない', async () => {
  const { h, s, sync } = await connected(doc('A'));
  const getFile = h.getFile;
  let release;
  const gate = new Promise((r) => { release = r; });
  h.external(doc('X'));
  h.getFile = async () => { const f = await getFile(); const t = f.text; h.getFile = getFile; return Object.assign({}, f, { text: async () => { const v = await t(); await gate; return v; } }); };
  sync.checkNow();
  await settle();
  // 読み込みが止まっている間に、外の書き手が元に戻し、手元の変更の保存が通る
  h.external(doc('A'));
  s.renameProject('mine');
  await sync.flush();
  assert.equal(JSON.parse(h.text).project.name, 'mine');
  release();
  await settle();
  assert.equal(s.current().project.name, 'mine'); // 読んだ古い X で消さない
  sync.disconnect();
});

test('同期: 「相手の内容」を選んで待つ間に共有先を切り替えたら、古い中身を取り込まない', async () => {
  const { h, s, sync } = await connected(doc('A'));
  const conflicts = [];
  sync.onConflict((c) => conflicts.push(c));
  s.renameProject('mine');
  h.external(doc('old-share'));
  await sync.flush();
  assert.equal(conflicts.length, 1);
  const other = await opened(doc('B'));
  // adopt が更新日時を読むところで止めておく
  const getFile = h.getFile;
  let release;
  const gate = new Promise((r) => { release = r; });
  h.getFile = async () => { await gate; return getFile(); };
  const done = sync.resolveConflict('theirs');
  await sync.connect(other.repo);
  release();
  await done;
  assert.equal(s.current().project.name, 'mine');
  sync.disconnect();
});

test('前回のファイルにつなぎ直すときは書き込みの許可を確かめ、なければ尋ねる', async () => {
  const fr = require('../src/infrastructure/file-repository');
  const text = JSON.stringify({ tasks: [], project: { name: '前回' } });
  const handle = (perm, answer) => {
    const asked = [];
    return {
      asked,
      name: 'plan.json',
      getFile: async () => ({ text: async () => text, lastModified: 1, size: text.length }),
      queryPermission: async () => perm,
      requestPermission: async (m) => { asked.push(m.mode); return answer; }
    };
  };
  const granted = handle('granted');
  const store = fr.createFileStore({ self: 1, top: 1 });
  const o = await store.reopen(granted);
  assert.equal(o.doc.project.name, '前回');
  assert.equal(o.repo.label, 'plan.json');
  assert.equal(o.handle, granted);
  assert.equal(o.repo.remember, undefined, '覚えるのは file-sync-service の役目');
  assert.deepEqual(granted.asked, []);

  const prompt = handle('prompt', 'granted');
  await store.reopen(prompt);
  assert.deepEqual(prompt.asked, ['readwrite']);

  await assert.rejects(store.reopen(handle('prompt', 'denied')), /許可されませんでした/);
  // File System Access が使えない環境では前回のファイルを出さない
  assert.equal(await store.last(), null);
  assert.deepEqual(await store.recent(), []);
});

// ---- 最近のファイルの id（偽の IndexedDB で、本物のファイル置き場を動かす） ----
const { createFileStore } = require('../src/infrastructure/file-repository');

/** IndexedDB の偽物: open → transaction → objectStore の get / put / delete。結果は非同期に返す */
function fakeIndexedDB() {
  const data = new Map();
  const later = (fn) => setImmediate(fn);
  return {
    data,
    open() {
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
/** 同じ名前なら同じファイルとみなす取っ手（本物の IndexedDB は写しを返すので、取っ手そのものではなく isSameEntry で比べる） */
const fileHandle = (name) => ({ name, getFile() {}, isSameEntry: async (o) => o.name === name });
function fileStore() {
  const win = { indexedDB: fakeIndexedDB(), showSaveFilePicker() {} };
  win.self = win.top = win;
  return createFileStore(win);
}

test('最近のファイル: 一覧にあるファイルは同じ id、新しいファイルは新しい id。覚えた id が一覧に出る', async () => {
  const store = fileStore();
  const a = fileHandle('a.json');
  const id = await store.idOf(a);
  assert.equal(await store.remember(a, { project: 'A', id }), id);
  assert.equal(await store.idOf(fileHandle('a.json')), id, '一覧にあれば同じ id');
  const other = await store.idOf(fileHandle('b.json'));
  assert.notEqual(other, id);
  assert.deepEqual((await store.recent()).map((f) => [f.id, f.name, f.project]), [[id, 'a.json', 'A']]);
});

test('最近のファイル: すでに一覧にあれば、渡された id ではなく一覧の id で覚えて返す（先に覚えたタブの id を書き換えない）', async () => {
  const store = fileStore();
  const first = await store.remember(fileHandle('a.json'), { project: 'A', id: 'first' });
  const second = await store.remember(fileHandle('a.json'), { project: 'A', id: 'second' });
  assert.deepEqual([first, second], ['first', 'first']);
  assert.deepEqual((await store.recent()).map((f) => f.id), ['first']);
  await store.removeRecent('first');
  assert.equal(await store.remember(fileHandle('a.json'), { id: 'again' }), 'again', '外したあとは渡された id');
});

test('最近のファイル: 名簿の取っ手をその計画の行と一緒に覚え、同期し直しても残す。一覧にない計画には覚えない', async () => {
  const store = fileStore();
  const id = await store.remember(fileHandle('a.json'), { project: 'A', id: 'a' });
  await store.remember(fileHandle('b.json'), { project: 'B', id: 'b' });
  assert.equal(await store.rosterOf(id), null);
  const r = fileHandle('resources.json');
  assert.equal(await store.setRoster(id, r), true);
  assert.equal((await store.rosterOf(id)).name, 'resources.json');
  assert.equal(await store.rosterOf('b'), null, 'ほかの計画には覚えない');
  await store.remember(fileHandle('a.json'), { project: 'A2' }); // 同期し直す（行が先頭に来る）
  assert.equal((await store.rosterOf(id)).name, 'resources.json', '同期し直しても残す');
  assert.deepEqual((await store.recent()).map((f) => [f.id, f.project]), [['a', 'A2'], ['b', 'B']]);
  assert.equal(await store.setRoster('nope', r), false, '一覧にない計画には覚えない');
  assert.equal(await store.rosterOf(null), null);
});
