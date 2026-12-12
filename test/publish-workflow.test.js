'use strict';
// 共通のワークフロー（.github/workflows/publish.yml）の作りを確かめる。YAML の読み手は使わず、字下げと正規表現で見る。
// 権限・環境・課金は GitHub の側の動きなので、ここでは確かめない（変えたら Actions で pages あり・なしを 1 回ずつ動かす）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const text = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'publish.yml'), 'utf8');
const jobsText = text.slice(text.search(/^jobs:$/m));
// 2 字下げのジョブ名で区切る
const jobs = {};
for (const m of jobsText.matchAll(/^  ([\w-]+):\n([\s\S]*?)(?=^  [\w-]+:\n|(?![\s\S]))/gm)) jobs[m[1]] = m[2];

test('ジョブは publish（Pages に配る）と build（配らない）の 2 つで、どちらか一方だけが動く', () => {
  assert.deepEqual(Object.keys(jobs), ['publish', 'build']);
  assert.match(jobs.publish, /^    if: inputs\.pages$/m);
  assert.match(jobs.build, /^    if: \$\{\{ !inputs\.pages \}\}$/m);
});

test('publish は 1 つのジョブで Pages に配るまで行い、配るのに要る権限と環境を持つ', () => {
  for (const p of ['contents: read', 'issues: read', 'pages: write', 'id-token: write']) assert.match(jobs.publish, new RegExp('^      ' + p + '$', 'm'), p);
  assert.match(jobs.publish, /^    environment:\n      name: github-pages$/m);
  assert.match(jobs.publish, /uses: actions\/upload-pages-artifact@/);
  assert.match(jobs.publish, /^        id: deploy\n        uses: actions\/deploy-pages@/m);
  assert.doesNotMatch(jobsText, /^\s+needs:/m, 'ジョブを分けると 1 回の分が増える');
});

test('build は publish と同じ手順をアンカーで写し、Pages の権限・環境・成果物を持たない', () => {
  const anchors = [...jobs.publish.matchAll(/^      - &([\w-]+)$/gm)].map((m) => m[1]);
  const aliases = [...jobs.build.matchAll(/^      - \*([\w-]+)$/gm)].map((m) => m[1]);
  assert.deepEqual(aliases, anchors, 'publish の手順にアンカーを付けたら、build にも同じ順で写す');
  // publish にだけある手順は、Pages に配る 2 つだけ
  const steps = [...jobs.publish.matchAll(/^      - (?!&)(.*)$/gm)].map((m) => m[1]);
  assert.deepEqual(steps, ['name: Pages に配るものを残す', 'name: Pages に配る']);
  assert.doesNotMatch(jobs.build, /^    (permissions|environment):/m);
  assert.doesNotMatch(jobs.build, /pages-artifact|deploy-pages/);
});

test('publish と build は、同じランナー・時間の上限・env・同時実行の決まりで動く', () => {
  const line = (job, key) => (jobs[job].match(new RegExp('^    ' + key + ': (.*)$', 'm')) || [])[1];
  for (const key of ['runs-on', 'timeout-minutes']) {
    assert.ok(line('publish', key), 'publish に ' + key + ' がない');
    assert.equal(line('build', key), line('publish', key), key + ' がそろっていない');
  }
  assert.equal(line('publish', 'env'), '&env');
  assert.equal(line('build', 'env'), '*env');
  assert.equal(line('publish', 'concurrency'), '&concurrency');
  assert.equal(line('build', 'concurrency'), '*concurrency');
  assert.equal((jobs.publish.match(/^          persist-credentials: false\b/gm) || []).length, 2, 'checkout にトークンを残さない');
});
