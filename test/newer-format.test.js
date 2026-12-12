'use strict';
// 新しい版のツールで保存したデータを、この版で開かない・上書きしない
const test = require('node:test');
const assert = require('node:assert/strict');
const project = require('../src/domain/project');
const { createProjectService } = require('../src/application/project-service');
const { createSyncService } = require('../src/application/sync-service');
const sample = require('../src/infrastructure/sample-project');

const TODAY = '2026-10-12';
const make = () => createProjectService({ doc: project.normalize(sample(TODAY)), today: () => TODAY });
const newer = (s) => Object.assign(s.snapshot(), { schema: project.SCHEMA + 1 });
const tick = () => new Promise((r) => setTimeout(r, 5));

test('新しい形式のデータは normalize で newer の例外にし、置き換えない', () => {
  const s = make();
  const raw = newer(s);
  assert.equal(project.isNewer(raw), true);
  assert.throws(() => project.normalize(raw), (e) => e.newer === true);
  const before = JSON.stringify(s.current());
  assert.throws(() => s.replace(raw), (e) => e.newer === true);
  assert.equal(JSON.stringify(s.current()), before);
  // 今の形式と古い形式は開ける
  assert.equal(project.isNewer(s.snapshot()), false);
  assert.equal(project.normalize(Object.assign(s.snapshot(), { schema: 2 })).schema, project.SCHEMA);
});

test('共有先が新しい形式になったら、取り込まずに同期を止める', async () => {
  const s = make();
  let remoteDoc = null;
  const saves = [];
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 0, pollMs: 0 });
  const states = [];
  sync.onStatus((st) => states.push(st.state));
  await sync.connect({ kind: 'file', label: 'plan.json', save: async (d) => { saves.push(d); return { ok: true }; }, poll: async () => remoteDoc });
  const name = s.current().project.name;
  remoteDoc = Object.assign(newer(s), { project: Object.assign(s.snapshot().project, { name: '新しい版' }) });
  sync.checkNow();
  await tick();
  assert.equal(s.current().project.name, name);
  assert.equal(sync.remoteInfo(), null);
  assert.equal(states.at(-1), 'blocked');
  s.renameProject('止めたあとの編集');
  await tick();
  assert.equal(saves.length, 0);
});

test('保存の衝突で相手が新しい形式なら、上書きを選ばせずに同期を止める', async () => {
  const s = make();
  const conflicts = [];
  const sync = createSyncService({ service: s, cache: { save() {} }, debounceMs: 0, pollMs: 0 });
  sync.onConflict((c) => conflicts.push(c));
  await sync.connect({ kind: 'server', label: '共有サーバー', poll: async () => null, save: async () => ({ conflict: true, doc: newer(s), adopt() {} }) });
  s.renameProject('自分');
  await tick();
  assert.equal(conflicts.length, 0);
  assert.equal(sync.remoteInfo(), null);
});
