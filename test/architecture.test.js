'use strict';
// 層の依存の向き（表示 → アプリケーション → ドメイン）を守っているかを確かめる
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src');
const files = (dir) => fs.readdirSync(path.join(SRC, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(SRC, dir, f));
const requires = (file) => [...fs.readFileSync(file, 'utf8').matchAll(/require\(\s*(['"`])([^'"`]+)\1\s*\)/g)].map((m) => m[2]);
const BROWSER = /\b(document|window|localStorage|fetch|showSaveFilePicker)\b/;

test('ドメイン層はほかの層に依存しない', () => {
  for (const f of files('domain')) {
    for (const r of requires(f)) assert.match(r, /^\.\/[\w-]+$/, path.basename(f) + ' → ' + r);
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), BROWSER, path.basename(f) + ' がブラウザの機能を使っている');
  }
});

test('アプリケーション層はドメイン層だけに依存し、画面や保存先を知らない', () => {
  for (const f of files('application')) {
    for (const r of requires(f)) assert.match(r, /^(\.\/|\.\.\/domain\/)[\w-]+$/, path.basename(f) + ' → ' + r);
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), BROWSER, path.basename(f) + ' がブラウザの機能を使っている');
  }
});

test('インフラ層はアプリケーション層・表示層に依存しない', () => {
  for (const f of files('infrastructure')) {
    for (const r of requires(f)) assert.doesNotMatch(r, /application|presentation/, path.basename(f) + ' → ' + r);
  }
});

test('コマンド（scripts/）は src のうちコマンド層・アプリケーション層・ドメイン層だけを使う', () => {
  const dir = path.join(__dirname, '..', 'scripts');
  const builtin = new Set(require('module').builtinModules);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js')).map((x) => path.join(dir, x))) {
    for (const r of requires(f)) {
      if (builtin.has(r.replace(/^node:/, ''))) continue;
      assert.match(r, /^(\.\/[\w-]+|\.\.\/src\/(cli|application|domain|github)\/[\w-]+)$/, path.basename(f) + ' → ' + r);
    }
  }
});

test('GitHub から組み立てる処理（src/github）は、ドメイン層だけを使い、GitHub にも画面にも触れない', () => {
  for (const f of files('github')) {
    for (const r of requires(f)) assert.match(r, /^(\.\/|\.\.\/domain\/)[\w-]+$/, path.basename(f) + ' → ' + r);
    assert.doesNotMatch(fs.readFileSync(f, 'utf8'), BROWSER, path.basename(f) + ' がブラウザや通信の機能を使っている');
  }
});

test('toc-ccpm-network コマンドは GitHub に触れない（GitHub を読むのは scripts/github-plan.js だけ）', () => {
  // scripts/toc.js から require でたどれるファイルを、すべて調べる
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const r of requires(file)) if (r.startsWith('.')) visit(require.resolve(path.resolve(path.dirname(file), r)));
  };
  visit(path.join(__dirname, '..', 'scripts', 'toc.js'));
  assert.ok(seen.has(path.join(__dirname, '..', 'src', 'cli', 'commands.js')), 'たどり方が src/cli に届いていない');
  for (const f of seen) {
    const text = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(text, /src\/github|github-plan|api\.github\.com|['"`]gh['"`]/, path.relative(path.join(__dirname, '..'), f));
  }
});

test('index.html は内側の層から順に読み込む', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const order = [...html.matchAll(/<script src="src\/(\w+)\//g)].map((m) => m[1]);
  const rank = { domain: 0, application: 1, infrastructure: 2, presentation: 3 };
  for (let i = 1; i < order.length; i++) assert.ok(rank[order[i - 1]] <= rank[order[i]], order.join(','));
});

function scriptsOf(page) {
  const html = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
  return [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
}

// ブラウザでは require ではなく Toc.<名前>（root.Toc / T）で部品を取る。名前はファイル名を camelCase にしたもの
const LAYERS = ['domain', 'application', 'infrastructure', 'presentation'];
const camel = (f) => path.basename(f, '.js').replace(/-(\w)/g, (_, c) => c.toUpperCase());
const layerOf = {};
for (const layer of LAYERS) for (const f of files(layer)) layerOf[camel(f)] = layer;
const browserDeps = (file) => {
  const own = camel(file);
  const names = [...fs.readFileSync(file, 'utf8').matchAll(/\b(?:T|Toc)\.(\w+)/g)].map((m) => m[1]);
  return [...new Set(names)].filter((n) => n !== own);
};
// 層ごとに、ブラウザで取ってよい部品の層
const ALLOWED = {
  domain: ['domain'],
  application: ['domain', 'application'],
  infrastructure: ['domain', 'infrastructure'],
  presentation: ['domain', 'application', 'presentation'] // 保存先（インフラ）は main.js が組み立てて渡す
};

test('ブラウザで取る部品（Toc.<名前>）も、層の依存の向きを守る', () => {
  for (const layer of LAYERS) {
    for (const f of files(layer)) {
      for (const n of browserDeps(f)) {
        assert.ok(layerOf[n], path.basename(f) + ' → Toc.' + n + ' に当たるファイルがない');
        assert.ok(ALLOWED[layer].includes(layerOf[n]), path.basename(f) + '（' + layer + '） → Toc.' + n + '（' + layerOf[n] + '）');
      }
    }
  }
});

test('コマンド（src/cli）は画面と同じく、ドメイン層とアプリケーション層だけを使う', () => {
  for (const f of files('cli')) {
    for (const r of requires(f)) assert.match(r, /^\.\.\/(domain|application)\/[\w-]+$/, path.basename(f) + ' → ' + r);
  }
});

test('表示層は保存先（インフラ層）を require しない', () => {
  for (const f of files('presentation')) {
    for (const r of requires(f)) assert.doesNotMatch(r, /infrastructure/, path.basename(f) + ' → ' + r);
  }
});

test('main.js は表示層にアプリケーション層の部品だけを渡す（保存先はアプリケーション層のサービスに組み込む）', () => {
  const main = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8');
  const call = main.match(/T\.controller\.createController\(\{([\s\S]*?)\}\)/);
  assert.ok(call, 'createController の呼び出しが見つからない');
  const infra = [...call[1].matchAll(/\bT\.(\w+)/g)].map((m) => m[1]).filter((n) => layerOf[n] === 'infrastructure' && n !== 'sampleProject');
  assert.deepEqual(infra, [], 'インフラ層をそのまま渡している: ' + infra.join(', '));
});

test('見るだけのページ（viewer.html）は内側の層から順に読み込み、読んでよい部品だけを読み込む', () => {
  const srcs = scriptsOf('viewer.html');
  const order = srcs.map((s) => (/^src\/(\w+)\//.exec(s) || [])[1]).filter(Boolean);
  const rank = { domain: 0, application: 1, infrastructure: 2, presentation: 3 };
  for (let i = 1; i < order.length; i++) assert.ok(rank[order[i - 1]] <= rank[order[i]], order.join(','));
  // ドメイン層・表示層の描く部品はどれでもよい。アプリケーション層・インフラ層は読むだけのものを並べる
  // （編集・保存の部品が新しく増えても、ここに足さない限り読み込めない）
  const READ_ONLY = new Set([
    'src/application/plan-reader-service.js', 'src/infrastructure/app-version.js', 'src/infrastructure/plan-feed.js',
    'src/presentation/viewer-panel.js', 'src/presentation/viewer-controller.js', 'src/viewer-main.js'
  ]);
  const EDITING = /\/(controller|inspector|history)\.js$/;
  for (const s of srcs) {
    const free = /^src\/domain\//.test(s) || (/^src\/presentation\//.test(s) && !EDITING.test(s));
    assert.ok(free || READ_ONLY.has(s), s + ' を読み込んでいる（読むだけの部品か確かめて、ここに足す）');
    assert.ok(fs.existsSync(path.join(__dirname, '..', s)), s + ' がない');
  }
});

test('見るだけのページの部品は、読むだけの関数しか呼ばない（使ってよいものを並べる）', () => {
  const ALLOWED = new Set([
    'T.dates.today', 'T.header.metrics', 'T.kanbanView.render', 'T.listView.render', 'T.network.hasLink',
    'T.networkView.NODE_H', 'T.networkView.NODE_W', 'T.networkView.render', 'T.planFeed.createPlanFeed',
    'T.planReaderService.createPlanReaderService', 'T.project.findTask', 'T.project.parseNo', 'T.project.findByNo', 'T.resourceView.render', 'T.shell.createShell',
    'T.summaryView.render', 'T.timelineView.render', 'T.viewContext.OWNER_NONE', 'T.viewContext.createViewContext',
    'T.viewerController.createViewerController', 'T.viewport.createViewport', 'T.planView.createPlanView',
    'network.KIND_NAMES', 'network.canPrecede', 'project.isNewer', 'project.normalize', 'project.sameContent', 'schedule.analyze'
  ]);
  for (const f of ['src/presentation/viewer-controller.js', 'src/presentation/plan-view.js', 'src/presentation/viewer-panel.js', 'src/viewer-main.js', 'src/application/plan-reader-service.js']) {
    const text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    // doc.project.name のようなプロパティの読み取りは数えない（前に . が付かないものだけ）
    const used = [...text.matchAll(/(?<![\w.])(?:T\.\w+|network|project|schedule)\.\w+/g)].map((m) => m[0]);
    for (const u of used) assert.ok(ALLOWED.has(u), f + ' が ' + u + ' を使っている（読むだけの関数か確かめて、ここに足す）');
    assert.doesNotMatch(text, /localStorage|indexedDB|showSaveFilePicker|method:\s*'(PUT|POST)'/, f);
  }
});

test('viewer-main.js は表示層にアプリケーション層の部品だけを渡す（読み手はサービスに組み込む）', () => {
  const main = fs.readFileSync(path.join(SRC, 'viewer-main.js'), 'utf8');
  const call = main.match(/T\.viewerController\.createViewerController\(\{([\s\S]*?)\}\)/);
  assert.ok(call, 'createViewerController の呼び出しが見つからない');
  const infra = [...call[1].matchAll(/\bT\.(\w+)/g)].map((m) => m[1]).filter((n) => layerOf[n] === 'infrastructure');
  assert.deepEqual(infra, [], 'インフラ層をそのまま渡している: ' + infra.join(', '));
});

test('名簿のエディタ（resources.html）は内側の層から順に読み込み、名簿の部品だけを読み込む（計画の部品は読み込まない）', () => {
  const srcs = scriptsOf('resources.html');
  const order = srcs.map((s) => (/^src\/(\w+)\//.exec(s) || [])[1]).filter(Boolean);
  const rank = { domain: 0, application: 1, infrastructure: 2, presentation: 3 };
  for (let i = 1; i < order.length; i++) assert.ok(rank[order[i - 1]] <= rank[order[i]], order.join(','));
  // 名簿のエディタが使ってよい部品を並べる（計画の部品が新しく増えても、ここに足さない限り読み込めない）
  const ALLOWED_SRCS = new Set([
    'src/domain/dates.js', 'src/domain/roster.js', 'src/application/roster-service.js', // dates.js は format.js が使う
    'src/infrastructure/app-version.js', 'src/infrastructure/file-repository.js', 'src/infrastructure/roster-store.js',
    'src/presentation/format.js', 'src/presentation/shell.js', 'src/presentation/roster-editor.js', 'src/resources-main.js'
  ]);
  for (const s of srcs) {
    assert.ok(ALLOWED_SRCS.has(s), s + ' を読み込んでいる（名簿のエディタに要る部品か確かめて、ここに足す）');
    assert.ok(fs.existsSync(path.join(__dirname, '..', s)), s + ' がない');
  }
  assert.equal(srcs[srcs.length - 1], 'src/resources-main.js', '組み立ては最後に読み込む');
});

test('resources-main.js は表示層にアプリケーション層の部品だけを渡す（名簿の置き場はサービスに組み込む）', () => {
  const main = fs.readFileSync(path.join(SRC, 'resources-main.js'), 'utf8');
  const call = main.match(/T\.rosterEditor\.createRosterEditor\(\{([\s\S]*?)\}\)/);
  assert.ok(call, 'createRosterEditor の呼び出しが見つからない');
  const infra = [...call[1].matchAll(/\bT\.(\w+)\.(\w+)/g)].filter((m) => layerOf[m[1]] === 'infrastructure' && m[2] !== 'VERSION').map((m) => m[1]);
  assert.deepEqual(infra, [], 'インフラ層をそのまま渡している: ' + infra.join(', '));
});

test('共有サーバー（server.js）は名簿のエディタを配らない', () => {
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const STATIC = new RegExp(server.match(/const STATIC = \/(.+)\/;/)[1]);
  assert.ok(STATIC.test('/index.html'), '拾い方が変わったら、ここも直す');
  assert.ok(!STATIC.test('/resources.html'));
});

test('ページは、部品が使う Toc.<名前> を、その部品より前に読み込む', () => {
  for (const page of ['index.html', 'viewer.html', 'resources.html']) {
    const seen = new Set();
    for (const s of scriptsOf(page)) {
      const own = camel(s);
      for (const n of browserDeps(path.join(__dirname, '..', s))) {
        if (layerOf[n]) assert.ok(seen.has(n), page + ': ' + s + ' が使う Toc.' + n + ' が、まだ読み込まれていない');
      }
      seen.add(own);
    }
  }
});

test('ファイル版と見るだけのページは、共通の部品（plan-view・shell）が使う枠を同じに書く', () => {
  const pages = ['index.html', 'viewer.html'].map((p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8'));
  const same = (what, pick) => {
    const a = pick(pages[0]);
    assert.ok(a, what + ' を index.html から拾えない（書き方が変わったら、ここの拾い方も直す）');
    assert.equal(pick(pages[1]), a, what + ' が index.html と viewer.html で違う');
  };
  // 要素の開始タグ（属性まで）。plan-view が描き分けに使うものと、shell が知らせ・窓に使うもの
  for (const id of ['canvas', 'viewport', 'stage', 'panel', 'listView', 'kanbanView', 'zoomCtl', 'scaleCtl', 'ownerFilterCtl', 'ownerFilter', 'hideDoneCtl', 'hideDone', 'hideDoneCount', 'jumpCtl', 'jumpNo', 'jumpMsg', 'stageHint', 'metrics',
    'banner', 'modal', 'modalTitle', 'modalBody', 'toast']) {
    same('#' + id, (s) => {
      const m = s.match(new RegExp('<[a-z]+[^>]*\\bid="' + id + '"[^>]*>'));
      assert.ok(m, '#' + id + ' がない');
      return m[0];
    });
  }
  same('タブのアイコン', (s) => (s.match(/<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,[^"]+">/) || [''])[0]);
  same('SVG の定義（<defs>）', (s) => (s.match(/<defs>[\s\S]*?<\/defs>/) || [''])[0]);
  same('拡大縮小のボタン', (s) => {
    const zoom = (s.match(/id="zoomCtl"[\s\S]*?<\/div>/) || [''])[0];
    return /data-zoom="in"[^>]*>[^<]*<\/button>\s*<\/div>$/.test(zoom) ? zoom : ''; // 最後のボタンまで切り出せたときだけ比べる
  });
  // タブと凡例の中身は plan-view.js が描く。ページには空の入れ物だけを置く
  for (const cls of ['tabs', 'legend']) {
    same('.' + cls + ' の入れ物', (s) => (s.match(new RegExp('<div class="' + cls + '"[^>]*></div>')) || [''])[0]);
  }
});

test('1 ファイル版にも、タブのアイコンを入れる（埋め込み用の断片には入れない）', () => {
  const { bundle } = require('../scripts/build');
  const icon = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').match(/<link rel="icon"[^>]+>/)[0];
  assert.ok(bundle('network').includes(icon));
  assert.ok(bundle('viewer').includes(icon));
  assert.ok(bundle('resources').includes(icon));
  assert.ok(bundle('resources').includes('id="rosterBody"'), '名簿のエディタの 1 ファイル版は resources.html から作る');
  assert.ok(!bundle('fragment').includes('rel="icon"'));
  // 埋め込んだ SVG は、ヘッダーのロゴと同じ形
  const svg = decodeURIComponent(icon.match(/href="data:image\/svg\+xml,([^"]+)"/)[1]);
  const mark = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8').match(/<svg class="mark"[^>]*>(.*?)<\/svg>/)[1];
  for (const shape of mark.match(/<(circle|path)[^>]*>/g)) {
    const attrs = shape.match(/(cx|cy|r|d)="[^"]+"/g).map((a) => a.replace(/"/g, "'"));
    for (const a of attrs) assert.ok(svg.includes(a), 'アイコンにロゴの ' + a + ' がない');
  }
});
