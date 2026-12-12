'use strict';
// ツールの版と、配っている場所の新しい版の見つけ方（src/infrastructure/app-version.js）、お知らせ帯の順番（src/presentation/shell.js）
const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../src/infrastructure/app-version');
const { createShell } = require('../src/presentation/shell');
const pkg = require('../package.json');

const ORIGIN = 'https://example.pages.github.io';
const NEWER = (() => { const [a, b] = app.VERSION.split('.').map(Number); return a + '.' + (b + 1) + '.0'; })();

/**
 * 配っている場所のふりをするブラウザ。opts.served: 配っている package.json の version（null なら置いていない）、
 * opts.name: その name、opts.fail: 通信の失敗、opts.files: ページが読み込んでいるスクリプト・スタイルの URL。
 * 確かめる途中で opts を書き換えて、配っている版を変えられる
 */
function fakeWindow(init) {
  const opts = Object.assign({ protocol: 'https:', served: app.VERSION, name: pkg.name, files: [], visible: true }, init);
  const w = {
    opts, fetched: [], reloaded: 0, timers: [], listeners: {}, selectors: [],
    location: { protocol: opts.protocol, origin: ORIGIN, reload() { w.reloaded++; } },
    fetch(url, req) {
      w.fetched.push({ url, cache: req && req.cache });
      if (/(^|\/)package\.json$/.test(url)) {
        if (opts.fail) return Promise.reject(new Error('offline'));
        return Promise.resolve({ ok: opts.served !== null, json: () => Promise.resolve({ name: opts.name, version: opts.served }) });
      }
      return Promise.resolve({ ok: true });
    },
    setInterval(fn) { w.timers.push(fn); return w.timers.length; },
    clearInterval() {},
    document: {
      get visibilityState() { return opts.visible ? 'visible' : 'hidden'; },
      addEventListener(type, fn) { w.listeners[type] = fn; },
      querySelectorAll(sel) {
        w.selectors.push(sel);
        return opts.files.map((u) => (/\.css$/.test(u) ? { href: u } : { src: u }));
      }
    }
  };
  return w;
}
const settle = () => new Promise((r) => setTimeout(r, 0));
/** watch を始めて、知らせた版を集める */
function watching(w) { const told = []; app.watch(w, (v) => told.push(v)); return told; }

test('画面の版と名前は package.json と同じ（配るたびに両方を上げる）', () => {
  assert.equal(app.VERSION, pkg.version);
  assert.equal(app.NAME, pkg.name);
  assert.match(app.VERSION, /^\d+\.\d+\.\d+$/);
});

test('版は数で比べる（新しいときだけ）。配る前の確かめ（scripts/check-version.js）も同じ比べ方', () => {
  const pairs = [['0.10.0', '0.9.1'], ['1.0.0', '0.99.99'], ['0.2.1', '0.2.0'], ['0.2.0', '0.2.0'], ['0.1.9', '0.2.0'], ['abc', '0.2.0'], ['1.0', '0.2.0']];
  const script = require('../scripts/check-version');
  for (const [a, b] of pairs) assert.equal(script.isNewer(a, b), app.isNewer(a, b), a + ' と ' + b);
  assert.equal(app.isNewer('0.10.0', '0.9.1'), true);
  assert.equal(app.isNewer('1.0.0', '0.99.99'), true);
  assert.equal(app.isNewer('0.2.1', '0.2.0'), true);
  assert.equal(app.isNewer('0.2.0', '0.2.0'), false);
  assert.equal(app.isNewer('0.1.9', '0.2.0'), false);
  assert.equal(app.isNewer('abc', '0.2.0'), false);
  assert.equal(app.isNewer('1.0', '0.2.0'), false);
});

test('配っている版は、キャッシュを使わずに package.json から読む。読めないとき・ほかのツールのものは null', async () => {
  const w = fakeWindow({ served: '9.9.9' });
  assert.equal(await app.latest(w), '9.9.9');
  assert.deepEqual(w.fetched, [{ url: 'package.json', cache: 'no-store' }]);
  assert.equal(await app.latest(fakeWindow({ protocol: 'file:' })), null);
  assert.equal(await app.latest(fakeWindow({ served: null })), null);
  assert.equal(await app.latest(fakeWindow({ fail: true })), null);
  assert.equal(await app.latest(fakeWindow({ served: '9.9.9', name: 'another-project' })), null, '1 ファイル版をほかのプロジェクトの Pages に置いたとき');
});

test('新しい版を見つけたら 1 回だけ知らせる', async () => {
  const w = fakeWindow({ served: NEWER });
  const told = watching(w);
  await settle();
  w.timers[0]();
  w.listeners.visibilitychange();
  await settle();
  assert.deepEqual(told, [NEWER]);
});

test('知らせないとき: 同じ版・古い版・配っていない・読めない・手元のファイル・ほかのツール', async () => {
  const cases = { same: {}, older: { served: '0.0.1' }, missing: { served: null }, offline: { fail: true }, local: { protocol: 'file:' }, other: { served: NEWER, name: 'another-project' } };
  for (const [name, opts] of Object.entries(cases)) {
    const w = fakeWindow(opts), told = watching(w);
    await settle();
    w.timers[0]();
    await settle();
    assert.deepEqual(told, [], name);
  }
});

test('画面に戻ったとき（見えているときだけ）に確かめ直す', async () => {
  const w = fakeWindow(), told = watching(w);
  await settle();
  w.opts.served = NEWER;
  w.opts.visible = false;
  w.listeners.visibilitychange();
  await settle();
  assert.deepEqual(told, [], '隠れているときは確かめない');
  w.opts.visible = true;
  w.listeners.visibilitychange();
  await settle();
  assert.deepEqual(told, [NEWER]);
});

test('読み直す前に、同じ場所から配られたスクリプトとスタイルだけをキャッシュを使わずに取り直す', async () => {
  const w = fakeWindow({
    files: [
      ORIGIN + '/repo/src/main.js', ORIGIN + '/repo/css/style.css', // フォルダの下に置いた Pages
      ORIGIN + '.evil.com/x.js', // 前の方が同じなだけのほかの場所
      'https://fonts.googleapis.com/x.css'
    ]
  });
  await app.refreshAndReload(w);
  assert.deepEqual(w.selectors, ['script[src], link[rel="stylesheet"][href]']);
  assert.deepEqual(w.fetched, [
    { url: ORIGIN + '/repo/src/main.js', cache: 'reload' },
    { url: ORIGIN + '/repo/css/style.css', cache: 'reload' }
  ]);
  assert.equal(w.reloaded, 1);
});

/** お知らせ帯だけを持つ画面のふり */
function fakeDocument() {
  const el = (id) => ({ id, hidden: true, className: '', innerHTML: '', textContent: '', addEventListener() {} });
  const els = { toast: el('toast'), banner: el('banner'), modal: el('modal'), modalBody: el('modalBody'), modalTitle: el('modalTitle') };
  return { els, getElementById: (id) => els[id] };
}

test('お知らせ帯: 急がない知らせ（新しい版）は、ほかの知らせを消さずに、閉じられてから出る', () => {
  const doc = fakeDocument(), shell = createShell(doc), text = () => (doc.els.banner.hidden ? '' : doc.els.banner.innerHTML);
  shell.banner('warn', '保存が衝突しました', [['resolve', '選ぶ']], () => {});
  shell.banner('', '新しい版を配りました', [['reload', '読み直す']], () => {}, { later: true });
  assert.match(text(), /保存が衝突しました/, '衝突の知らせを消さない');
  shell.hideBanner();
  assert.match(text(), /新しい版を配りました/, '閉じられたら出す');

  shell.banner('', '前回のファイルと同期しますか', [['yes', 'はい']], () => {});
  assert.match(text(), /前回のファイル/, 'ほかの知らせが来たらそちらを出す');
  shell.hideBanner();
  assert.match(text(), /新しい版を配りました/, 'それが閉じられたら戻る');
  shell.hideBanner();
  assert.equal(text(), '');
});

test('配る前の確かめ（scripts/check-version.js）: 配るファイルが変わったのに版が上がっていなければ止める', () => {
  const { problem, isShipped } = require('../scripts/check-version');
  assert.match(problem(['src/main.js', 'docs/usage.md'], '0.2.0', '0.2.0'), /版が上がっていません/);
  assert.match(problem(['index.html'], '0.2.0', '0.1.9'), /版が上がっていません/, '下げても止める');
  assert.equal(problem(['src/main.js'], '0.2.0', '0.2.1'), null);
  assert.equal(problem(['docs/usage.md', 'test/x.test.js', 'README.md', '.markdownlint.json', '.githooks/pre-push'], '0.2.0', '0.2.0'), null, '説明・テスト・開発用の設定だけなら上げなくてよい');
  assert.deepEqual(['css/style.css', 'server.js', 'scripts/toc.js', 'package.json'].map(isShipped), [true, true, true, true]);
});

test('配る前の確かめ: 日本語のファイル名の docs も、説明として見分ける（git diff -z の出力を読む）', () => {
  const { problem, namesOf } = require('../scripts/check-version');
  assert.deepEqual(namesOf('docs/検討中.md\0docs/adr/README.md\0'), ['docs/検討中.md', 'docs/adr/README.md']);
  assert.equal(problem(namesOf('docs/検討中.md\0test/docs.test.js\0'), '0.3.0', '0.3.0'), null);
  // 実際の git の出力でも、日本語のファイル名が引用符なしで出ることを確かめる
  const out = require('child_process').execFileSync('git', ['ls-files', '-z', 'docs'], { cwd: require('path').join(__dirname, '..'), encoding: 'utf8' });
  assert.ok(namesOf(out).includes('docs/検討中.md'), 'git が日本語のファイル名をそのまま出していない');
});
