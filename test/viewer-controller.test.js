'use strict';
// 画面のコントローラーと、共通の描き分け（plan-view）を、偽の画面で動かして確かめる。
// 画面は、コントローラーが触る要素だけを持つ小さな偽物。描く中身（SVG・HTML）はビューの部品のものをそのまま使う。
// ブラウザと同じく window.Toc に部品を並べ、ブラウザ専用のファイル（コントローラー・plan-view）は vm で読み込む
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const project = require('../src/domain/project');
const schedule = require('../src/domain/schedule');
const sample = require('../src/infrastructure/sample-project');
const { createPlanReaderService } = require('../src/application/plan-reader-service');
const { createProjectService } = require('../src/application/project-service');
const { createSyncService } = require('../src/application/sync-service');

const ROOT = path.join(__dirname, '..');
const TODAY = '2026-10-26';

// ---------- 偽の画面 ----------
/** コントローラーが触る要素だけを持つ偽の要素 */
class El {
  constructor(id, doc) {
    this.id = id; this.doc = doc; this.tagName = 'DIV'; this.hidden = false; this.innerHTML = ''; this.textContent = ''; this.value = '';
    this.dataset = {}; this.attrs = {}; this.listeners = {}; this.scrollTop = 0; this.checked = false; this.disabled = false; this.readOnly = false;
    const cls = new Set();
    this.classList = {
      toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); },
      add: (...c) => c.forEach((x) => cls.add(x)), remove: (...c) => c.forEach((x) => cls.delete(x)), contains: (c) => cls.has(c)
    };
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  toggleAttribute(k, on) { if (on) this.attrs[k] = ''; else delete this.attrs[k]; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  fire(type, ev) { (this.listeners[type] || []).forEach((fn) => fn(Object.assign({ preventDefault() {}, stopPropagation() {} }, ev))); }
  closest() { return null; }
  contains(el) { return !!(el && el.inside === this); }
  /** 担当者と名簿の窓が開いているか（.members-win）だけは、描いた HTML から見る */
  querySelector(s) { return s === '.members-win' && this.innerHTML.includes('class="members-win"') ? new El('', this.doc) : null; }
  /** カンバンのカードだけは、描いた HTML から拾う（フォーカスを戻す処理を試すため） */
  querySelectorAll(s) {
    if (s !== '.kb-card') return [];
    return [...this.innerHTML.matchAll(/<div class="kb-card[^"]*" data-node="([^"]+)"/g)].map((m) => card(m[1], this, this.doc));
  }
  focus() { this.doc.activeElement = this; }
  select() {}
  insertAdjacentHTML() {}
}
/** カンバンのカード（box の中にある） */
function card(id, box, doc) {
  const el = new El('', doc);
  el.dataset.node = id; el.inside = box;
  el.closest = (s) => (s === '.kb-card' ? el : null);
  return el;
}

/** 押した所の代わり。closest(selector) で、選択子に名前が入っている data-* を持つ要素を返す */
function pressed(attrs) {
  const el = new El('');
  el.closest = (s) => {
    for (const [k, v] of Object.entries(attrs)) {
      if (!s.includes('data-' + k)) continue;
      const hit = new El('');
      hit.attrs['data-' + k] = v; hit.dataset[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
      return hit;
    }
    return null;
  };
  return el;
}

const VIEWS = ['network', 'timeline', 'resource', 'kanban', 'summary', 'list'];

function fakePage(search) {
  const els = {};
  const document = {
    title: '', hidden: false, activeElement: null, listeners: {},
    querySelector: (s) => (s === '.tabs' || s === '.legend' ? byId(s) : s[0] === '#' ? byId(s.slice(1)) : null),
    querySelectorAll: (s) => (s === '.tabs [data-view]' ? tabs : []),
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  };
  const byId = (id) => (els[id] = els[id] || new El(id, document));
  document.body = new El('body', document);
  const tabs = VIEWS.map((v) => { const b = new El('', document); b.dataset.view = v; return b; });
  const replaced = [];
  const window = {
    document, location: { search: search || '', pathname: '/' },
    history: { replaceState: (a, b, url) => replaced.push(url) },
    matchMedia: () => ({ matches: false }), setInterval: () => 0, addEventListener() {}
  };
  return { window, document, byId, replaced, tabs };
}

/** 画面のまわりの部品の偽物（知らせと、図の拡大縮小）。呼ばれたことを log に残す */
function fakeShell(log) {
  return {
    createShell: (doc) => {
      // 本物と同じく、窓の中身は #modalBody に入れる（描き直しは #modalBody に書く）
      const body = (html) => { const b = doc && doc.querySelector('#modalBody'); if (b) b.innerHTML = html; };
      return {
        toast: (t) => log.toasts.push(t), banner: (kind, t) => log.banners.push(t), hideBanner: () => log.banners.push(null),
        openModal: (t, html, fn) => { log.modals.push(t); log.modal = { html, fn }; log.modalOpen = true; body(html); },
        closeModal: () => { log.modalOpen = false; body(''); }, isModalOpen: () => !!log.modalOpen
      };
    }
  };
}
function fakeViewport(log) {
  return {
    createViewport: (svg, layer, stage, tap) => {
      log.tap = tap; // 図を押した所は、ここに渡された tap で受け取る
      return {
        show: (view, bounds, fit) => log.viewport.push(['show', view, !!fit]), fit: () => log.viewport.push(['fit']),
        zoom: () => log.viewport.push(['zoom']), reveal: () => log.viewport.push(['reveal']), reapply() {}
      };
    }
  };
}

/** window.Toc に部品を並べ、ブラウザ専用のファイルを読み込む */
function loadToc(log, files) {
  const T = {
    format: require('../src/presentation/format'), dates: Object.assign({}, require('../src/domain/dates'), { today: () => TODAY }),
    project, network: require('../src/domain/network'), members: require('../src/domain/members'),
    calendar: require('../src/domain/calendar'), odsc: require('../src/domain/odsc'),
    viewContext: require('../src/presentation/view-context'), header: require('../src/presentation/header'),
    listView: require('../src/presentation/list-view'), kanbanView: require('../src/presentation/kanban-view'),
    networkView: require('../src/presentation/network-view'), summaryView: require('../src/presentation/summary-view'),
    resourceView: require('../src/presentation/resource-view'), timelineView: require('../src/presentation/timeline-view'),
    viewerPanel: require('../src/presentation/viewer-panel'), inspector: require('../src/presentation/inspector'),
    roster: require('../src/domain/roster'), rosterImport: require('../src/domain/roster-import'),
    membersWindow: require('../src/presentation/members-window'),
    shell: fakeShell(log), viewport: fakeViewport(log)
  };
  const self = { Toc: T };
  for (const f of ['src/presentation/plan-view.js'].concat(files || [])) {
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), { self, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, URL, Blob, navigator: {}, Date }, { filename: f });
  }
  return T;
}
const newLog = () => ({ toasts: [], banners: [], modals: [], viewport: [], tap: null });
/** 条件が満たされるまで待つ（計画を読む Promise の段数に頼らない） */
async function waitFor(cond, what) {
  for (let i = 0; i < 100; i++) { if (cond()) return; await new Promise((r) => setImmediate(r)); }
  assert.fail('待っても ' + what + ' にならない');
}

// ---------- 見るだけのページ ----------
const plan = (name) => Object.assign(JSON.parse(JSON.stringify(sample(TODAY))), { project: Object.assign(sample(TODAY).project, { name }) });
function memoryFeed(store) {
  return {
    store,
    index: () => Promise.resolve({ plans: Object.keys(store).map((name) => ({ name, title: store[name] && store[name].raw ? store[name].raw.project.name : name })) }),
    load: (name) => (store[name] instanceof Error ? Promise.reject(store[name]) : Promise.resolve(store[name] === undefined ? null : store[name]))
  };
}

function openViewer(store, search) {
  const log = newLog(), T = loadToc(log, ['src/presentation/viewer-controller.js']), page = fakePage(search);
  const feed = memoryFeed(store);
  const reader = createPlanReaderService({ feed, today: () => TODAY });
  T.viewerController.createViewerController({ reader, window: page.window, app: { version: '9.9.9', reload: null } }).start();
  return { page, log, feed };
}
const titleOf = (page) => page.byId('projTitle').textContent;

test('見るだけのページ: 一覧の先頭の計画を開いて全体が見えるように描き、計画が 2 つ以上なら URL に計画名を出す', async () => {
  const { page, log } = openViewer({ a: { raw: plan('計画 A'), build: { builtAt: '2026-10-26T01:00:00Z' } }, b: { raw: plan('計画 B'), build: null } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  assert.match(page.document.title, /計画 A/);
  assert.match(page.byId('metrics').innerHTML, /完了予定/);
  assert.match(page.byId('viewport').innerHTML, /data-node=/, 'ネットワーク図を描く');
  assert.match(page.byId('panel').innerHTML, /\S/, 'パネルを描く');
  assert.deepEqual(log.viewport.find((c) => c[0] === 'show'), ['show', 'network', true], '開いたら全体を見せる');
  assert.equal(page.byId('planPickerCtl').hidden, false, '計画が 2 つあれば切り替えを出す');
  assert.deepEqual(page.replaced, ['/?plan=a']);
  assert.equal(page.byId('appVersion').textContent, '版 9.9.9');
  assert.deepEqual(log.banners, [null], '知らせは出さない（出ていれば消す）');
});

test('見るだけのページ: URL の計画名を開き、切り替えると別の計画を開く', async () => {
  const { page } = openViewer({ a: { raw: plan('計画 A'), build: null }, b: { raw: plan('計画 B'), build: null } }, '?plan=b');
  await waitFor(() => titleOf(page) === '計画 B', '計画 B');
  page.byId('planPicker').fire('change', { target: { value: 'a' } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  assert.deepEqual(page.replaced, ['/?plan=b', '/?plan=a']);
});

test('見るだけのページ: 見つからない計画・読めない計画は、前の表示を残さず知らせる', async () => {
  const missing = openViewer({ a: { raw: plan('計画 A'), build: null } }, '?plan=x');
  await waitFor(() => titleOf(missing.page) === '計画がありません', '計画がありません');
  assert.equal(missing.page.byId('viewport').innerHTML, '');
  assert.match(missing.log.banners.join(), /計画「x」が見つかりません/);

  const broken = openViewer({ a: new Error('a.json を読めませんでした（500）') });
  await waitFor(() => titleOf(broken.page) === '計画を読めません', '計画を読めません');
  assert.match(broken.log.banners.join(), /a\.json を読めませんでした（500）/);
});

test('見るだけのページ: 読み直すと、組み立て直した内容を取り込み、同じなら描き直さずに知らせる', async () => {
  const { page, log, feed } = openViewer({ a: { raw: plan('計画 A'), build: null } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  page.byId('btnReload').fire('click', {});
  await waitFor(() => log.toasts.some((t) => /変わっていません/.test(t)), '「変わっていません」');
  feed.store.a = { raw: plan('計画 A 改'), build: null };
  page.byId('btnReload').fire('click', {});
  await waitFor(() => titleOf(page) === '計画 A 改', '計画 A 改');
  assert.match(log.toasts.join(), /組み立て直した内容を取り込みました/);
});

test('見るだけのページ: タブで描くビューを替え、一覧とカンバンは HTML で描く', async () => {
  const { page } = openViewer({ a: { raw: plan('計画 A'), build: null } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  const tabs = page.byId('.tabs'), click = (v) => tabs.fire('click', { target: pressed({ view: v }) });
  click('list');
  assert.equal(page.byId('listView').hidden, false);
  assert.match(page.byId('listView').innerHTML, /data-node=/);
  assert.equal(page.byId('canvas').getAttribute('hidden'), '', '図は隠す');
  assert.deepEqual(page.tabs.map((b) => b.getAttribute('aria-selected')), VIEWS.map((v) => String(v === 'list')), '選んだタブに印を付ける');
  click('kanban');
  assert.equal(page.byId('kanbanView').hidden, false);
  assert.equal(page.byId('listView').hidden, true);
  click('timeline');
  assert.equal(page.byId('canvas').getAttribute('hidden'), null);
  assert.match(page.byId('stageHint').innerHTML, /^山崩しをしていない日程です/, 'サンプルは山崩しを外している');
});

test('見るだけのページ: 組み立ての記録の見積のない作業は、パネル・カンバン・一覧で「見積なし」と出し、進み具合の棒を出さない', async () => {
  const raw = plan('計画 A');
  raw.tasks.forEach((t) => { if (t.id === 't1' || t.id === 't6') t.duration = 1; }); // 組み立ては見積のない作業に 1 日を入れる
  const doc = project.normalize(JSON.parse(JSON.stringify(raw)));
  const noOf = (id) => doc.tasks.find((t) => t.id === id).no;
  // t6: 作業中で残りを書いた（見積なし）、t1: 未着手（見積なし）。t8 は見積のある作業中
  const build = { source: 'issues', repo: 'o/r', builtAt: '2026-10-26T01:00:00Z', warnings: [], inferred: [], unestimated: [noOf('t6'), noOf('t1')] };
  const { page } = openViewer({ a: { raw, build } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  const tabs = page.byId('.tabs'), click = (v) => tabs.fire('click', { target: pressed({ view: v }) });
  click('kanban');
  const card = (id) => { const h = page.byId('kanbanView').innerHTML, at = h.indexOf('data-node="' + id + '"'); assert.notEqual(at, -1, id); return h.slice(at, h.indexOf('data-node=', at + 1)); };
  const NE = '<span class="no-est" title="見積がないので、1 日として計算しています">見積なし</span>';
  assert.ok(card('t6').includes(NE + '・残り 3日'));
  assert.doesNotMatch(card('t6'), /kb-pg/, '見積がなければ、進み具合の棒を見積で割らない');
  assert.ok(card('t1').includes(NE), '未着手');
  assert.match(card('t8'), /見積 5日・残り 2日/, '見積のある作業はそのまま');
  assert.match(card('t8'), /kb-pg/);
  click('list');
  const row = (id) => { const h = page.byId('listView').innerHTML, at = h.indexOf('<tr data-node="' + id + '"'); assert.notEqual(at, -1, id); return h.slice(at, h.indexOf('</tr>', at)); };
  assert.ok(row('t1').includes('<td class="r num">' + NE + '</td>'));
  assert.ok(row('t1').includes('<td class="r num"><span class="guessed" title="見積がないので、1 日として計算しています">1</span></td>'), '未着手の残りは仮の値として薄く');
  assert.match(row('t6'), /<td class="r num">3<\/td>/, '残りを書いた作業の残りは本物');
  assert.doesNotMatch(row('t8'), /no-est|guessed/);
  click('network');
  assert.ok(page.byId('viewport').innerHTML.includes('<span class="n-dur">' + NE + '</span>'), 'ネットワーク図の箱も');
  click('list');
  page.byId('listView').fire('click', { target: { closest: () => ({ getAttribute: () => 't1' }) } });
  assert.ok(page.byId('panel').innerHTML.includes('<dt>見積</dt><dd>' + NE + '</dd>'));
  click('timeline');
  assert.match(page.byId('viewport').innerHTML, /<title>#\d+ [^<]*\n見積なし・残り 1日\n見積がないので、1 日として計算しています<\/title>/, '日程の棒の説明');
  for (const v of ['network', 'kanban', 'list']) {
    click(v);
    assert.doesNotMatch(page.byId(v === 'network' ? 'viewport' : v + 'View').innerHTML, /日で計算/, '見せる文字は「見積なし」だけ（' + v + '）');
  }
});

test('見るだけのページ: ファイル版の計画を置いたときは、記録に見積のない作業があっても出し分けない', async () => {
  const raw = plan('計画 A'), doc = project.normalize(JSON.parse(JSON.stringify(raw)));
  const no = doc.tasks.find((t) => t.id === 't1').no;
  const { page } = openViewer({ a: { raw, build: { source: 'file', builtAt: '2026-10-26T01:00:00Z', warnings: [], inferred: [], unestimated: [no] } } });
  await waitFor(() => titleOf(page) === '計画 A', '計画 A');
  page.byId('.tabs').fire('click', { target: pressed({ view: 'kanban' }) });
  assert.doesNotMatch(page.byId('kanbanView').innerHTML, /見積なし/);
});

// ---------- 共通の部品（plan-view）を直接 ----------
function planView(o, docOf) {
  const log = newLog(), T = loadToc(log), page = fakePage();
  const doc = project.normalize(sample(TODAY));
  if (docOf) docOf(doc);
  const calls = [], ui = { extra: 1 };
  const v = T.planView.createPlanView(Object.assign({
    window: page.window, ui, current: () => doc, analysis: () => schedule.analyze(doc, { today: TODAY }),
    renderHeader: () => calls.push('header'), renderPanel: (ctx) => calls.push('panel:' + (ctx.sel ? ctx.sel.id || ctx.sel.from : '-')),
    networkHint: () => 'network の案内',
    beforeView: () => calls.push('beforeView'), afterRender: () => calls.push('afterRender'),
    onSelect: () => { ui.extra = 0; calls.push('onSelect'); }
  }, o));
  return { v, ui, page, calls, doc, log };
}
const selOf = (ui) => (ui.sel ? Object.assign({}, ui.sel) : null);

test('共通の部品: タブはアイコンだけで描き、名前は title と aria-label で伝える', () => {
  const { page } = planView();
  const NAMES = { network: '逆算ネットワーク', timeline: '日程', resource: '担当者別', kanban: 'カンバン', summary: 'サマリー', list: '一覧' };
  const tabs = page.byId('.tabs').innerHTML.match(/<button[^>]*>/g) || [];
  const attr = (t, n) => (t.match(new RegExp('\\s' + n + '="([^"]*)"')) || [])[1];
  assert.deepEqual(tabs.map((t) => attr(t, 'data-view')), VIEWS, '6 つのビューをこの順に並べる');
  for (const t of tabs) {
    const v = attr(t, 'data-view');
    assert.equal(attr(t, 'title'), NAMES[v], v + ' の title');
    assert.equal(attr(t, 'aria-label'), NAMES[v], v + ' の aria-label');
    assert.equal(attr(t, 'aria-selected'), String(v === 'network'), '開いたときは逆算ネットワークを選ぶ');
  }
  assert.doesNotMatch(page.byId('.tabs').innerHTML.replace(/<[^>]*>/g, ''), /\S/, 'タブに文字を出さない');
});

test('共通の部品: 凡例の線の見本は、図の線と同じ class で描く', () => {
  const { page } = planView();
  const legend = page.byId('.legend').innerHTML;
  assert.match(legend, /リソース依存<\/span>/);
  assert.match(legend, /<line class="edge res"/, 'リソース依存の見本は図の .edge.res');
  assert.match(legend, /<span id="legendBridge" hidden><svg[^>]*><line class="edge bridge"/, '完了を飛ばしたつながりは、隠して始め、図の .edge.bridge で描く');
});

test('共通の部品: ui の既定値を埋め、ページだけの項目は残す', () => {
  const { ui } = planView();
  assert.deepEqual(Object.assign({}, ui), { extra: 1, view: 'network', sel: null, ownerFilter: null, hideDone: false, kanbanLanes: false, kanbanAllDone: false, day: null, timeScale: 'day' });
});

test('共通の部品: 描くときは、ヘッダー → 描き分けの前 → パネル → 描いたあと の順に呼ぶ。計画がなければ描かない', () => {
  const { v, calls, page } = planView();
  v.render();
  assert.deepEqual(calls, ['header', 'beforeView', 'panel:-', 'afterRender']);
  assert.equal(page.byId('stageHint').innerHTML, 'network の案内');
  const empty = planView({ current: () => null });
  empty.v.render();
  assert.deepEqual(empty.calls, []);
});

test('共通の部品: ほかのビューの案内は、山崩しの有無で書き分ける', () => {
  const on = planView({}, (d) => { d.project.leveling = true; }), off = planView({}, (d) => { d.project.leveling = false; });
  for (const p of [on, off]) { p.ui.view = 'timeline'; p.v.render(); }
  assert.match(on.page.byId('stageHint').innerHTML, /^山崩しした日程です/);
  assert.match(off.page.byId('stageHint').innerHTML, /^山崩しをしていない日程です/);
});

test('共通の部品: 図を押した所で選び、選んだときの後始末をしてから描き、選んだ箱まで動かす', () => {
  const { v, ui, calls, log, doc } = planView({ tapFirst: (t) => !!t.closest('[data-add-pred]') });
  const link = doc.links[0];
  v.render();
  log.tap(pressed({ node: 't1' }));
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't1' });
  assert.equal(ui.extra, 0, '後始末を呼ぶ');
  assert.ok(calls.indexOf('onSelect') < calls.indexOf('panel:t1'), '後始末は描く前');
  assert.deepEqual(log.viewport.slice(-1), [['reveal']], '選んだ箱まで動かす');
  log.tap(pressed({ 'add-pred': 't1' }));
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't1' }, '先に扱った操作では選び直さない');
  log.tap(pressed({ edge: link.from + '>' + link.to }));
  assert.deepEqual(selOf(ui), { kind: 'link', from: link.from, to: link.to });
  log.tap(pressed({ ids: 't3,t4' }));
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't3' }, '担当者別の欄は先頭の作業');
  log.tap(pressed({}));
  assert.equal(ui.sel, null, '何もない所を押すと選択を外す');
});

test('共通の部品: 担当者の絞り込みは、選択肢と印を出し、変えると選択を外し、担当者が消えたら外す', () => {
  const { v, ui, page, doc } = planView();
  v.render();
  assert.equal(page.byId('ownerFilterCtl').hidden, false);
  assert.match(page.byId('ownerFilter').innerHTML, /すべて.*（残り \d+）/s);
  page.byId('listView').fire('click', { target: pressed({ node: 't2' }) });
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't2' });
  page.byId('ownerFilter').fire('change', { target: { value: doc.members[0].id } });
  assert.equal(ui.sel, null);
  assert.equal(ui.ownerFilter, doc.members[0].id);
  assert.ok(page.byId('ownerFilterCtl').classList.contains('on'));
  doc.members = [];
  v.render();
  assert.equal(ui.ownerFilter, null, '担当者がいなくなれば絞り込みを外す');
  assert.equal(page.byId('ownerFilterCtl').hidden, true);
});

test('共通の部品: カンバンのクリック・Enter・「担当者ごとに分ける」で選び・描き直し、選んでいたカードにフォーカスを戻す', () => {
  const { v, ui, page } = planView();
  ui.view = 'kanban';
  v.render();
  const kb = page.byId('kanbanView');
  kb.fire('click', { target: pressed({ go: 't3' }) });
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't3' });
  kb.fire('click', { target: pressed({ act: 'kanbanAllDone' }) });
  assert.equal(ui.kanbanAllDone, true);
  kb.fire('change', { target: { id: 'kbLanes', checked: true } });
  assert.equal(ui.kanbanLanes, true);
  const c = card('t4', kb, page.document);
  let stopped = false;
  kb.fire('keydown', { key: 'Enter', target: c, stopPropagation: () => { stopped = true; } });
  assert.deepEqual(selOf(ui), { kind: 'task', id: 't4' });
  assert.ok(stopped, 'Enter をほかへ伝えない（ファイル版の document の Enter で前提を追加しない）');
  page.document.activeElement = c; // キーボードで t4 のカードにいる
  v.render();
  const now = page.document.activeElement;
  assert.ok(now !== c && now.dataset.node === 't4', '作り直したあとも、同じ作業のカードにフォーカスがある');
});

// ---------- ファイル版のコントローラー（本物のサービスで） ----------
function openFile(o) {
  o = o || {};
  const log = newLog(), T = loadToc(log, ['src/presentation/controller.js']), page = fakePage();
  const service = createProjectService({ doc: project.normalize(sample(TODAY)), today: () => TODAY, readOnly: true });
  const sync = createSyncService({ service, cache: { load: () => null, save: () => true, clear() {} } });
  const fileSync = o.fileSync || new Proxy({}, { get: (t, k) => (k === 'isSupported' ? () => false : k === 'recent' ? () => Promise.resolve([]) : () => Promise.resolve(null)) });
  T.controller.createController({ service, sync, fileSync, backups: o.backups, rosterWatch: o.rosterWatch, sample, window: page.window, app: { version: '1', reload: null }, tabUrl: o.tabUrl }).start({});
  return { page, log, service, sync };
}

test('ファイル版: 描くたびに山崩しの切り替え・元に戻すのボタン・閲覧と編集の印を合わせる', () => {
  const { page, service } = openFile();
  assert.equal(page.byId('levelCtl').hidden, true, 'ネットワーク図では山崩しの切り替えを出さない');
  assert.equal(page.byId('btnUndo').disabled, true);
  assert.ok(page.document.body.classList.contains('mode-view'), '開いたときは閲覧モード');
  page.byId('.tabs').fire('click', { target: pressed({ view: 'timeline' }) });
  assert.equal(page.byId('levelCtl').hidden, false);
  assert.equal(page.byId('levelToggle').checked, service.current().project.leveling !== false, '計画の山崩しの設定に合わせる');
  service.setReadOnly(false);
  service.updateTask('t1', { title: '直した' });
  assert.equal(page.byId('btnUndo').disabled, false, '変えたら元に戻せる');
  assert.ok(page.document.body.classList.contains('mode-edit'));
});

test('ファイル版: 「前提を追加」を押すと、選ばずに前提を足す。閲覧モードでは足さない', () => {
  const { log, service } = openFile();
  const before = service.current().tasks.length;
  log.tap(pressed({ 'add-pred': 't1' }));
  assert.equal(service.current().tasks.length, before, '閲覧モードでは足さない');
  assert.match(log.toasts.join(), /閲覧モード/);
  service.setReadOnly(false);
  log.tap(pressed({ 'add-pred': 't1' }));
  assert.equal(service.current().tasks.length, before + 1);
});

test('「前提を追加」「結果を追加」のボタン: 見るだけのページでは描かない（CSS で隠すのではない）。ファイル版は閲覧モードでも描く', async () => {
  const ADD = /node-add|data-add-pred|data-add-succ/;
  const viewer = openViewer({ a: { raw: plan('計画 A'), build: null } });
  await waitFor(() => titleOf(viewer.page) === '計画 A', '計画 A');
  const shown = viewer.page.byId('viewport').innerHTML;
  assert.match(shown, /data-node=/, 'ネットワーク図は描いている');
  assert.doesNotMatch(shown, ADD, '見るだけのページ');
  viewer.page.byId('.tabs').fire('click', { target: pressed({ view: 'kanban' }) });
  assert.doesNotMatch(viewer.page.byId('kanbanView').innerHTML, /draggable/, 'カンバンのカードも動かせない（同じ ui.fixed）');
  viewer.page.byId('.tabs').fire('click', { target: pressed({ view: 'network' }) });
  viewer.page.byId('hideDone').fire('change', { target: { checked: true } });
  assert.match(viewer.page.byId('viewport').innerHTML, /data-node=/);
  assert.doesNotMatch(viewer.page.byId('viewport').innerHTML, ADD, '描き直しても・完了を隠しても出さない');

  const file = openFile();
  const svg = file.page.byId('viewport').innerHTML, doc = file.service.current();
  const count = (re) => (svg.match(re) || []).length;
  assert.ok(file.page.document.body.classList.contains('mode-view'), '閲覧モードで開いている（隠すのは CSS の .mode-view）');
  assert.equal(count(/data-add-pred="/g), doc.tasks.length, 'ファイル版はすべての箱に「前提を追加」を描く');
  assert.equal(count(/data-add-succ="/g), doc.tasks.filter((t) => t.kind !== 'goal').length, 'ゴール以外に「結果を追加」を描く');
});

test('共通の部品: 「完了を隠す」はネットワーク図でだけ出し、入れると隠した数を出して全体を見せ直す。開き直すと全部を見せる', () => {
  const { v, ui, page, log } = planView();
  v.render();
  assert.equal(page.byId('hideDoneCtl').hidden, false);
  assert.equal(page.byId('hideDone').checked, false, '開いたときは全部を見せる');
  const all = (page.byId('viewport').innerHTML.match(/data-node=/g) || []).length;
  page.byId('hideDone').fire('change', { target: { checked: true } });
  assert.equal(ui.hideDone, true);
  assert.ok(page.byId('hideDoneCtl').classList.contains('on'));
  assert.equal(page.byId('hideDone').checked, true, 'チェックの状態を合わせる');
  assert.equal(page.byId('legendBridge').hidden, false, '隠している間は、飛ばしたつながりの凡例を出す');
  const shown = (page.byId('viewport').innerHTML.match(/data-node=/g) || []).length;
  const n = Number((page.byId('hideDoneCount').textContent.match(/（(\d+) 件）/) || [])[1]);
  assert.ok(n > 0 && shown === all - n, '隠した数だけ箱が減る');
  assert.deepEqual(log.viewport.slice(-1), [['show', 'network', true]], '並びが変わるので全体を見せる');
  page.byId('hideDone').fire('change', { target: { checked: false } });
  assert.equal(page.byId('hideDoneCount').textContent, '', '切ったら件数を消す');
  assert.equal(page.byId('legendBridge').hidden, true);
  ui.view = 'timeline';
  v.render();
  assert.equal(page.byId('hideDoneCtl').hidden, true, 'ほかのビューでは出さない');
  assert.equal(planView().ui.hideDone, false, '覚えておかない');
});

test('共通の部品: 番号の欄は、ネットワーク図でだけ出し、「45」「#45」でその箱を選んで画面の中に出す。ない番号はそう言う', () => {
  const { v, ui, page, log, doc } = planView();
  v.render();
  assert.equal(page.byId('jumpCtl').hidden, false);
  const t = doc.tasks[3], input = page.byId('jumpNo');
  input.value = String(t.no);
  input.fire('keydown', { key: 'Enter' });
  assert.deepEqual(selOf(ui), { kind: 'task', id: t.id });
  assert.deepEqual(log.viewport.slice(-1), [['reveal']], '選んだ箱まで動かす');
  assert.equal(page.byId('jumpMsg').textContent, '');
  assert.equal(v.jump('#' + doc.tasks[1].no), 'shown');
  assert.equal(ui.sel.id, doc.tasks[1].id, '「#」付きでも選ぶ');
  input.value = '#9999';
  input.fire('keydown', { key: 'Enter' });
  assert.equal(page.byId('jumpMsg').textContent, '#9999 はありません');
  assert.equal(ui.sel.id, doc.tasks[1].id, 'ない番号では選択を変えない');
  input.fire('input', {});
  assert.equal(page.byId('jumpMsg').textContent, '', '打ち直したら消す');
  assert.equal(v.jump('あいう'), 'invalid');
  assert.match(page.byId('jumpMsg').textContent, /番号で/);
  input.value = String(t.no);
  input.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(ui.sel.id, doc.tasks[1].id, '変換を確定する Enter では探さない');
  input.value = '#9999';
  input.fire('keydown', { key: 'Enter' });
  ui.view = 'timeline';
  v.render();
  assert.equal(page.byId('jumpCtl').hidden, true, 'ほかのビューでは出さない');
  assert.equal(page.byId('jumpMsg').textContent, '', '離れたら「ありません」を消す');
  input.value = '#5';
  page.byId('jumpMsg').textContent = 'x';
  input.fire('keydown', { key: 'Escape' });
  assert.equal(input.value, '', 'Esc で空にする');
  assert.equal(page.byId('jumpMsg').textContent, '');
});

test('共通の部品: 完了を隠していても、番号で選んだ完了の箱は出す', () => {
  const { v, ui, page, doc } = planView();
  const t = doc.tasks.find((x) => x.kind === 'task' && x.status === 'done');
  page.byId('hideDone').fire('change', { target: { checked: true } });
  assert.doesNotMatch(page.byId('viewport').innerHTML, new RegExp('data-node="' + t.id + '"'), '隠れている');
  assert.equal(v.jump('#' + t.no), 'shown');
  assert.equal(ui.sel.id, t.id);
  const tag = (page.byId('viewport').innerHTML.match(new RegExp('<g class="[^"]*" data-node="' + t.id + '"')) || [''])[0];
  assert.ok(tag.includes('selected') && tag.includes('kept-done'), '選んだので出す');
  assert.match(page.byId('hideDoneCount').textContent, /選んでいる 1 件は出しています/);
});

test('共通の部品: 「/」「#」のキーで番号の欄へ。入力中やほかのビューでは何もしない', () => {
  const { v, ui, page } = planView();
  v.render();
  const key = (k, target) => page.document.listeners.keydown.forEach((fn) => fn({ key: k, target: target || page.document.body, preventDefault() {} }));
  page.byId('jumpNo').value = '12';
  key('/');
  assert.equal(page.document.activeElement, page.byId('jumpNo'));
  assert.equal(page.byId('jumpNo').value, '12', '「/」は今の値を残す');
  page.document.activeElement = null;
  key('#');
  assert.equal(page.document.activeElement, page.byId('jumpNo'));
  assert.equal(page.byId('jumpNo').value, '#', '「#」はそのまま入れる');
  page.document.activeElement = null;
  page.document.listeners.keydown.forEach((fn) => fn({ key: '/', ctrlKey: true, target: page.document.body, preventDefault() {} }));
  assert.equal(page.document.activeElement, null, 'Ctrl を押しながらは横取りしない');
  const qs = page.document.querySelector;
  page.document.querySelector = (s) => (s === '.modal-back:not([hidden])' ? {} : qs(s));
  key('/');
  assert.equal(page.document.activeElement, null, '窓を開いているときは横取りしない');
  page.document.querySelector = qs;
  key('/', Object.assign(new El('x', page.document), { tagName: 'INPUT' }));
  assert.equal(page.document.activeElement, null, '入力中は横取りしない');
  ui.view = 'list';
  v.render();
  key('/');
  assert.equal(page.document.activeElement, null, 'ほかのビューでは何もしない');
});

test('ファイル版: 番号の欄の Enter では、選んだ作業に前提を足さない（ページの Enter と重ならない）', () => {
  const { page, service } = openFile();
  service.setReadOnly(false);
  const input = page.byId('jumpNo');
  input.tagName = 'INPUT';
  const n0 = service.current().tasks.length, t = service.current().tasks[3];
  input.value = '#' + t.no;
  const ev = { key: 'Enter', target: input, preventDefault() {}, stopPropagation() {} };
  input.fire('keydown', ev);
  page.document.listeners.keydown.forEach((fn) => fn(ev)); // 入力欄から document へ伝わる分
  assert.equal(service.current().tasks.length, n0, '前提を足さない');
  assert.ok(page.byId('panel').innerHTML.includes(t.title), 'パネルは選んだ作業を出す');
});

/** 設定の窓の中の入力欄（closest で .settings の中だとわかる） */
const settingEl = (id, props) => Object.assign({ id, tagName: 'INPUT', closest: (sel) => (sel === '.settings' ? {} : null) }, props);
test('ファイル版: プロジェクト設定はファイルメニューから窓で開き、パネルには出さない', () => {
  const { page, log, service } = openFile();
  const panelHtml = page.byId('panel').innerHTML;
  assert.doesNotMatch(panelHtml, /id="p-(start|ratio|level|weekends|national|extra)"/, '設定の欄はパネルに出さない');
  assert.doesNotMatch(panelHtml, /<h3>保存<\/h3>/, '保存の欄は出さない（ファイルメニューにある）');
  assert.match(panelHtml, /data-act="addGoal"/, '追加のボタンはパネルに残す');
  page.byId('menu').fire('click', { target: pressed({ cmd: 'settings' }) });
  assert.equal(log.modals.slice(-1)[0], 'プロジェクト設定');
  for (const id of ['p-start', 'p-ratio', 'p-level', 'p-weekends', 'p-national', 'p-extra']) assert.match(log.modal.html, new RegExp('id="' + id + '"'));
  assert.match(log.modal.html, /閲覧モードです/, '閲覧モードでは変えられないことを示す');
  for (const id of ['p-start', 'p-ratio', 'p-level', 'p-weekends', 'p-national', 'p-extra']) {
    assert.match(log.modal.html, new RegExp('id="' + id + '"[^>]*\\sdisabled\\b'), '閲覧モードでは ' + id + ' を止める');
  }
  log.modal.fn('close');
  assert.equal(log.modalOpen, false, '閉じるで閉じる');
  service.setReadOnly(false);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'settings' }) });
  assert.doesNotMatch(log.modal.html, /閲覧モードです|\sdisabled\b/, '編集モードでは止めない');
});

test('ファイル版: 設定の窓の入力は、編集モードのときだけ計画に入れる', () => {
  const { page, service } = openFile();
  const body = page.byId('modalBody');
  const weekends = service.current().project.nonWorking.weekends;
  body.fire('change', { target: settingEl('p-weekends', { checked: !weekends }) });
  assert.equal(service.current().project.nonWorking.weekends, weekends, '閲覧モードでは変えない');
  service.setReadOnly(false);
  body.fire('change', { target: settingEl('p-weekends', { checked: !weekends }) });
  assert.equal(service.current().project.nonWorking.weekends, !weekends);
  body.fire('input', { target: settingEl('p-start', { value: '2026-11-02' }) });
  assert.equal(service.current().project.startDate, '2026-11-02');
  body.fire('input', { target: settingEl('p-ratio', { value: '30' }) });
  assert.equal(service.current().project.bufferRatio, 0.3);
  const leveling = service.current().project.leveling !== false;
  body.fire('change', { target: settingEl('p-level', { checked: !leveling }) });
  assert.equal(service.current().project.leveling !== false, !leveling);
  body.fire('change', { target: settingEl('p-extra', { value: '2026-12-29〜2027-01-03', tagName: 'TEXTAREA' }) });
  assert.deepEqual(service.current().project.nonWorking.extra, ['2026-12-29〜2027-01-03']);
  const start = service.current().project.startDate;
  body.fire('input', { target: { id: 'p-start', value: '2026-12-01', tagName: 'INPUT', closest: () => null } });
  assert.equal(service.current().project.startDate, start, '設定の窓の外の同じ id は扱わない');
});

test('ファイル版: 設定の窓の文字の入力は、欄を離れるまでを 1 回分の元に戻すにする', () => {
  const { page, service } = openFile();
  service.setReadOnly(false);
  const body = page.byId('modalBody'), ratio = service.current().project.bufferRatio;
  const el = settingEl('p-ratio');
  body.fire('focusin', { target: el });
  assert.equal(service.isEditing(), true);
  body.fire('input', { target: Object.assign(el, { value: '3' }) });
  body.fire('input', { target: Object.assign(el, { value: '30' }) });
  body.fire('focusout', { target: el });
  assert.equal(service.isEditing(), false);
  assert.equal(page.byId('btnUndo').disabled, false);
  service.undo();
  assert.equal(service.current().project.bufferRatio, ratio, '1 回で入力の前に戻る');
  body.fire('focusin', { target: settingEl('p-level', { type: 'checkbox' }) });
  assert.equal(service.isEditing(), false, 'チェックは押すたびに 1 回分');
});

test('ファイル版: 設定の窓を Esc で閉じると、入力中の欄を確定してから閉じ、編集中を残さない', () => {
  const { page, service, log } = openFile();
  service.setReadOnly(false);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'settings' }) });
  const body = page.byId('modalBody');
  // 書きかけの「ほかの休み」。ブラウザと同じく、フォーカスを外すと change と focusout が起きる
  const extra = settingEl('p-extra', { tagName: 'TEXTAREA', value: '2026-12-29',
    blur() { body.fire('change', { target: extra }); body.fire('focusout', { target: extra }); } });
  body.fire('focusin', { target: extra });
  page.document.activeElement = extra;
  page.document.listeners.keydown.forEach((fn) => fn({ key: 'Escape', target: extra, preventDefault() {} }));
  assert.equal(log.modalOpen, false, '閉じる');
  assert.deepEqual(service.current().project.nonWorking.extra, ['2026-12-29'], '書いた休みを入れる');
  assert.equal(service.isEditing(), false, '編集中を残さない');
});

test('ファイル版: 進め方はたためて、描き直してもたたんだままにする', () => {
  const { page, service } = openFile();
  const panel = page.byId('panel');
  const howto = () => (panel.innerHTML.match(/<details[^>]*\bpn-howto\b[^>]*>/) || [''])[0];
  const isOpen = () => /\sopen\b/.test(howto());
  const toggle = (cls, open) => panel.fire('toggle', { target: { open, classList: { contains: (c) => c === cls } } });
  assert.ok(howto(), '進め方がある');
  assert.equal(isOpen(), true, '開いて始める');
  service.setReadOnly(false);
  toggle('pn-howto', false);
  service.updateTask('t1', { title: '直した' }); // 描き直す
  assert.equal(isOpen(), false, 'たたんだまま');
  toggle('mode-hist', true); // ほかの details（確定の記録）を開いても、進め方は変えない
  service.updateTask('t1', { title: 'また直した' });
  assert.equal(isOpen(), false);
  toggle('pn-howto', true);
  service.updateTask('t1', { title: '戻した' });
  assert.equal(isOpen(), true, '開き直せる');
});

// ---------- ファイル版: 担当者と名簿の窓 ----------
const rosterDomain = require('../src/domain/roster');
/** 名簿の見張りの偽物（roster-watch-service の窓口）。set で名簿の様子を変えて知らせる */
function fakeWatch(status) {
  const fns = [];
  return {
    started: 0, refreshed: 0,
    status: () => status, subscribe: (f) => fns.push(f), start() { this.started++; }, refresh() { this.refreshed++; },
    canPick: () => true, choose: async () => ({ ok: true, name: 'resources.json', remembered: true }), reload: async () => ({ ok: true, name: 'resources.json' }),
    set(s) { status = s; fns.forEach((f) => f(s)); }
  };
}
const rosterSource = (people) => ({
  mode: 'file', name: 'resources.json', remembered: true,
  source: { where: '名簿「resources.json」', copies: [], roster: rosterDomain.normalize({ kind: 'resources', schema: 1, org: 'org-x', editors: [], people: people.map(([name, id, retired]) => ({ id, name, retired: !!retired })) }) }
});
/** 窓の中のボタン（data-m）を押す */
const pressM = (log, m, id) => log.modal.fn(m, { dataset: id ? { id } : {} });
/** 窓の中の入力欄（closest で .members-win の中だとわかる） */
const memberEl = (id, value) => ({ tagName: 'INPUT', value, dataset: { member: id }, closest: (sel) => (sel === '.members-win' ? {} : null), blur() {} });

test('ファイル版: 担当者の管理はファイルメニューの「担当者と名簿…」の窓で行い、パネルには件数と「開く」だけを残す', () => {
  const watch = fakeWatch({ mode: 'none', name: '', source: undefined });
  const { page, log, service } = openFile({ rosterWatch: watch });
  assert.equal(watch.started, 1, '起動したら名簿を読み始める');
  const panelHtml = page.byId('panel').innerHTML;
  assert.doesNotMatch(panelHtml, /class="m-name"|id="m-new"/, '担当者の入力欄はパネルに出さない');
  assert.match(panelHtml, /3 人<\/span><button type="button" class="btn small" data-cmd="members">開く<\/button>/);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'members' }) });
  assert.equal(log.modals.slice(-1)[0], '担当者と名簿', '閲覧モードでも開ける');
  assert.equal(watch.refreshed, 1, '開いたときに名簿を読み直す');
  assert.match(log.modal.html, /data-member="m1"[^>]*disabled/, '閲覧モードでは止める');
  pressM(log, 'memberDel', 'm1');
  assert.equal(service.current().members.length, 3, '閲覧モードでは外さない');

  service.setReadOnly(false);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'members' }) });
  const body = page.byId('modalBody');
  body.fire('change', { target: memberEl('m1', '佐藤一郎') });
  assert.equal(service.current().members[0].name, '佐藤一郎', '名前を変える');
  pressM(log, 'memberUp', 'm2');
  assert.deepEqual(service.current().members.map((m) => m.id), ['m2', 'm1', 'm3']);
  pressM(log, 'memberDel', 'm3');
  assert.deepEqual(service.current().members.map((m) => m.id), ['m2', 'm1']);
  assert.match(log.toasts.slice(-1)[0], /「鈴木」をこの計画から外しました。\d+ 件のタスクが未定になりました。/);
  service.undo();
  assert.equal(service.current().members.length, 3, '元に戻すで戻る');

  // 追加欄で Enter: 欄にフォーカスがあっても描き直し、足した人を出す
  const input = new (page.byId('x').constructor)('mw-new', page.document);
  input.tagName = 'INPUT'; input.value = '新人'; input.inside = body; input.closest = (sel) => (sel === '.members-win' ? {} : null);
  const q = body.querySelector.bind(body);
  body.querySelector = (s) => (s === '#mw-new' ? input : q(s));
  page.document.activeElement = input;
  body.fire('keydown', { target: input, key: 'Enter' });
  assert.equal(service.current().members.slice(-1)[0].name, '新人');
  assert.match(body.innerHTML, /value="新人"/, '入力中でも、足したら描き直す');
  page.document.activeElement = null;
});

test('ファイル版: 窓で、閲覧モードの操作は知らせて止め、名簿から写した人の名前は変えずに欄を戻す', () => {
  const watch = fakeWatch(rosterSource([['高橋', 'p-taka']]));
  const { page, log, service } = openFile({ rosterWatch: watch });
  page.byId('menu').fire('click', { target: pressed({ cmd: 'members' }) });
  pressM(log, 'rosterAdd', 'p-taka');
  assert.equal(service.current().members.length, 3, '閲覧モードでは入れない');
  assert.match(log.toasts.slice(-1)[0], /閲覧モードです/, '閲覧モードだと知らせる');
  service.setReadOnly(false);
  pressM(log, 'rosterAdd', 'p-taka');
  const el = memberEl('m4', '別名');
  page.byId('modalBody').fire('change', { target: el });
  assert.equal(service.current().members[3].name, '高橋', '名簿から写した人の名前は変えない');
  assert.equal(el.value, '高橋', '欄を元の名前に戻す');
  assert.match(log.toasts.slice(-1)[0], /名簿から写した担当者なので/);
});

test('ファイル版: 窓で名簿の人を入れる・つなぐ・外す（担当があれば確かめる）・名前を合わせる。それぞれ元に戻す 1 回で戻る', () => {
  const watch = fakeWatch(rosterSource([['佐藤', 'p-sato'], ['高橋', 'p-taka'], ['鈴木', 'p-suzu', true]]));
  const { page, log, service } = openFile({ rosterWatch: watch });
  service.setReadOnly(false);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'members' }) });
  assert.match(log.modal.html, /data-m="rosterLink" data-id="p-sato"/, '同じ名前の独自の担当者がいれば、つなぐを出す');
  assert.match(log.modal.html, /data-m="rosterAdd" data-id="p-taka"/);
  const names = () => service.current().members.map((m) => [m.name, m.ref]);

  pressM(log, 'rosterAdd', 'p-taka');
  assert.deepEqual(names(), [['佐藤', null], ['田中', null], ['鈴木', null], ['高橋', 'p-taka']]);
  assert.equal(service.current().project.rosterOrg, 'org-x', '初めて写したときに組織を記録する');
  pressM(log, 'rosterLink', 'p-sato');
  assert.deepEqual(names()[0], ['佐藤', 'p-sato']);
  const owned = service.current().tasks.filter((t) => t.ownerId === 'm1').length;
  assert.ok(owned > 0);
  const winHtml = () => page.byId('modalBody').innerHTML;
  assert.match(winHtml(), /data-m="rosterRemove" data-id="p-taka"/, '入れたら窓を描き直す');
  pressM(log, 'rosterRemove', 'p-sato');
  assert.match(winHtml(), /外すと、担当している \d+ 件が「未定」に戻ります。/, '担当があれば確かめる');
  assert.equal(service.current().members.length, 4, 'まだ外さない');
  pressM(log, 'rosterRemoveYes', 'p-sato');
  assert.equal(service.current().members.length, 3);
  assert.equal(service.current().tasks.filter((t) => t.ownerId === 'm1').length, 0, '担当を未定に戻す');

  service.undo();
  assert.deepEqual(names()[0], ['佐藤', 'p-sato'], '外したのを戻す');
  service.undo();
  assert.deepEqual(names()[0], ['佐藤', null], 'つないだのを戻す');
  service.undo();
  assert.equal(service.current().members.length, 3, '入れたのを戻す');
  assert.equal(service.current().project.rosterOrg, null);

  // 名簿で名前が変わると、窓に違いが出て、名前を合わせられる
  pressM(log, 'rosterAdd', 'p-taka');
  watch.set(rosterSource([['佐藤', 'p-sato'], ['高橋一郎', 'p-taka']]));
  assert.match(winHtml(), /担当者「高橋」は、名簿では「高橋一郎」です。/, '名簿が変わると窓を描き直す');
  pressM(log, 'rosterSync');
  assert.equal(service.current().members[3].name, '高橋一郎');
  service.undo();
  assert.equal(service.current().members[3].name, '高橋');
});

test('ファイル版: 何も選んでいないときの気になる点に、名簿との違いの件数と「窓を開く」だけを出す。名簿を読めなければ選ぶよう知らせる', () => {
  const watch = fakeWatch({ mode: 'none', name: '', source: undefined });
  const { page, service } = openFile({ rosterWatch: watch });
  service.setReadOnly(false);
  const panel = () => page.byId('panel').innerHTML;
  assert.doesNotMatch(panel(), /roster-note/, '名簿を使っていない計画では何も言わない');
  watch.set(rosterSource([['高橋', 'p-taka']]));
  service.importRoster(watch.status().source.roster, { add: ['高橋'] });
  assert.doesNotMatch(panel(), /roster-note/, '違いがなければ出さない');
  watch.set(rosterSource([['高橋一郎', 'p-taka']]));
  assert.match(panel(), /<li class="warn roster-note"><span>名簿との違いが 1 件あります。<\/span><button type="button" class="btn small" data-cmd="members">窓を開く<\/button><\/li>/);
  watch.set({ mode: 'none', name: '', source: undefined });
  assert.match(panel(), /名簿を選ぶと写しの古さを確かめられます。/);
  watch.set({ mode: 'permission', name: 'resources.json', source: undefined });
  assert.match(panel(), /data-cmd="rosterReload">名簿を読み直す</);
});
// ---------- ファイル版: 計画の切り替えと、ほかのファイルの控え ----------
/** 最近のファイルを持つ fileSync の偽物。openRecent に渡された id を opened に残す */
function recentFiles(list) {
  const fsync = {
    opened: [], fail: false,
    isSupported: () => true,
    recent: () => Promise.resolve(list),
    pendingReconnect: () => Promise.resolve(null),
    openRecent: (id) => {
      fsync.opened.push(id);
      if (fsync.fail) return Promise.reject(new Error('許可されませんでした'));
      list.forEach((f) => { f.current = f.id === id; });
      return Promise.resolve({ ok: true, replaced: true, label: id, fixes: [] });
    },
    removeRecent: () => Promise.resolve()
  };
  return fsync;
}
const optionsOf = (el) => [...el.innerHTML.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);

test('ファイル版: ヘッダーの計画の切り替えは、最近のファイルを並べ、選ぶとこのタブで同期する。最後の項目で新しいタブで開く一覧を出す', async () => {
  const fsync = recentFiles([
    { id: 'a', name: 'a.json', project: '計画A', current: true },
    { id: 'b', name: 'b.json', project: '', current: false }
  ]);
  const { page, log } = openFile({ fileSync: fsync, tabUrl: (id) => '?file=' + id });
  const sw = page.byId('fileSwitch');
  await waitFor(() => sw.innerHTML, '切り替えを描く');
  assert.equal(page.byId('fileSwitchCtl').hidden, false);
  assert.deepEqual(optionsOf(sw), [['file:a', '計画A（a.json）'], ['file:b', 'b.json'], ['tab', '別の計画を新しいタブで開く…']]);
  assert.equal(sw.value, 'file:a');

  sw.value = 'file:b';
  sw.fire('change');
  await waitFor(() => log.toasts.length, '切り替えた知らせ');
  assert.deepEqual(fsync.opened, ['b']);
  await waitFor(() => sw.value === 'file:b' && /selected>b\.json/.test(sw.innerHTML), '同期したファイルを選んだ印');

  sw.value = 'tab';
  sw.fire('change');
  await waitFor(() => log.modals.includes('最近のファイルと同期'), '最近のファイルの一覧');
  assert.deepEqual(fsync.opened, ['b'], '新しいタブで開く項目では、このタブを切り替えない');
});

test('ファイル版: 切り替えられなかったら、切り替えを同期中のファイルに戻す。同期していなければその旨を出す', async () => {
  const fsync = recentFiles([{ id: 'a', name: 'a.json', project: '計画A', current: false }]);
  fsync.fail = true;
  const { page, log } = openFile({ fileSync: fsync });
  const sw = page.byId('fileSwitch');
  await waitFor(() => sw.innerHTML, '切り替えを描く');
  assert.deepEqual(optionsOf(sw)[0], ['', '（ファイルと同期していません）']);
  sw.value = 'file:a';
  sw.fire('change');
  await waitFor(() => log.toasts.length, '失敗の知らせ');
  await waitFor(() => sw.value === '', '同期していない印に戻す');
});

test('ファイル版: 最近のファイルの一覧の「新しいタブで開く」は、そのファイルの id を付けて新しいタブを開く', async () => {
  const fsync = recentFiles([{ id: 'a', name: 'a.json', project: '計画A', current: true }, { id: 'b', name: 'b.json', project: '計画B', current: false }]);
  const { page, log } = openFile({ fileSync: fsync, tabUrl: (id) => 'file:///tool/index.html?file=' + id });
  const opened = [];
  page.window.open = (u, t) => { opened.push([u, t]); return {}; };
  page.byId('fileSwitch').value = 'tab';
  page.byId('fileSwitch').fire('change');
  await waitFor(() => log.modal, '最近のファイルの一覧');
  assert.doesNotMatch(log.modal.html, /data-m="tab" data-id="a"/, '同期中のファイルには出さない');
  assert.match(log.modal.html, /data-m="tab" data-id="b"/);
  log.modal.fn('tab', { dataset: { id: 'b' } });
  assert.deepEqual(opened, [['file:///tool/index.html?file=b', '_blank']]);
  assert.deepEqual(fsync.opened, []);
});

test('ファイル版: 以前の版の一覧は、ほかのファイルの控えを分けて並べ、戻すボタンを出さない', () => {
  const backups = {
    list: () => [
      { id: 'o1', at: '2026-10-26T01:00:00Z', reason: 'open', name: '計画B', tasks: 3, other: true },
      { id: 'm1', at: '2026-10-26T00:00:00Z', reason: 'open', name: '計画A', tasks: 2, other: false }
    ]
  };
  const { log, page } = openFile({ backups });
  page.byId('menu').fire('click', { target: pressed({ cmd: 'backups' }) });
  const html = log.modal.html;
  const [mine, others] = html.split('ほかのファイルの控え');
  assert.ok(others, 'ほかのファイルの控えの見出しがある');
  assert.match(mine, /data-m="restore"[^>]*data-id="m1"/);
  assert.doesNotMatch(others, /data-m="restore"/);
  assert.match(others, /data-m="export"[^>]*data-id="o1"/);
});

test('ファイル版: 新しいタブで開くアドレスを渡されなければ、新しいタブで開く操作を出さない', async () => {
  const fsync = recentFiles([{ id: 'a', name: 'a.json', project: '計画A', current: true }, { id: 'b', name: 'b.json', project: '計画B', current: false }]);
  const { page, log } = openFile({ fileSync: fsync });
  const sw = page.byId('fileSwitch');
  await waitFor(() => sw.innerHTML, '切り替えを描く');
  assert.deepEqual(optionsOf(sw).map((o) => o[0]), ['file:a', 'file:b']);
  page.byId('menu').fire('click', { target: pressed({ cmd: 'fileRecent' }) });
  await waitFor(() => log.modal, '最近のファイルの一覧');
  assert.doesNotMatch(log.modal.html, /data-m="tab"/);
});

test('ファイル版: 切り替えの一覧は、後から頼んだ読み込みの結果だけを出す（古い結果が遅れて届いても上書きしない）', async () => {
  const pending = [];
  const fsync = recentFiles([]);
  fsync.recent = () => new Promise((resolve) => pending.push(resolve));
  const { page, log } = openFile({ fileSync: fsync });
  const sw = page.byId('fileSwitch');
  await waitFor(() => pending.length === 1, '開いたときの読み込み');
  page.byId('menu').fire('click', { target: pressed({ cmd: 'fileRecent' }) }); // 一覧のモーダル（切り替えは描き直さない）
  await waitFor(() => pending.length === 2, 'モーダルの読み込み');
  pending[1]([{ id: 'a', name: 'a.json', project: '計画A', current: false }]);
  await waitFor(() => log.modal, '最近のファイルの一覧');
  // 同期したあとの描き直しが先に届き、開いたときの読み込みが遅れて届く
  log.modal.fn('open', { dataset: { id: 'a' } });
  await waitFor(() => pending.length === 3, '同期したあとの読み込み');
  pending[2]([{ id: 'a', name: 'a.json', project: '計画A', current: true }]);
  await waitFor(() => sw.value === 'file:a', '新しい一覧');
  pending[0]([{ id: 'a', name: 'a.json', project: '計画A', current: false }]);
  await new Promise((r) => setImmediate(r));
  assert.equal(sw.value, 'file:a', '古い一覧で「同期していません」に戻さない');
});

test('ファイル版: このタブのファイルが最近のファイルの一覧になければ、別の計画を勧めず、開き直すよう知らせる', async () => {
  const fsync = recentFiles([]);
  fsync.pendingReconnect = () => Promise.resolve({ missing: true, message: '一覧にありません。開き直してください。' });
  const { page, log } = openFile({ fileSync: fsync });
  await waitFor(() => log.banners.length, '知らせ');
  assert.deepEqual(log.banners, ['一覧にありません。開き直してください。']);
  assert.equal(page.byId('saveState').textContent, 'ファイルと同期していません');
});

test('共通の部品: 横の縮尺（日・週・月）は日程・担当者別・サマリーで出し、押すと描き直して全体を見せる。ビューを変えても保つ', () => {
  const { v, ui, page, log } = planView();
  v.render();
  assert.equal(page.byId('scaleCtl').hidden, true, 'ネットワーク図では出さない');
  for (const view of ['timeline', 'resource', 'summary']) {
    page.byId('.tabs').fire('click', { target: pressed({ view }) });
    assert.equal(page.byId('scaleCtl').hidden, false, view + ' では出す');
  }
  page.byId('scaleCtl').fire('click', { target: pressed({ scale: 'month' }) });
  assert.equal(ui.timeScale, 'month');
  assert.deepEqual(log.viewport.slice(-1), [['show', 'summary', true]], '幅が変わるので全体を見せる');
  assert.match(page.byId('viewport').innerHTML, /年\d+月</, '月の縮尺は月の名前に年を付ける');
  page.byId('.tabs').fire('click', { target: pressed({ view: 'timeline' }) });
  assert.equal(ui.timeScale, 'month', 'ビューを変えても保つ');
  page.byId('.tabs').fire('click', { target: pressed({ view: 'kanban' }) });
  assert.equal(page.byId('scaleCtl').hidden, true, 'カンバンでは出さない');
});
