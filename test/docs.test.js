'use strict';
// docs の中の相対リンクが、あるファイルを指しているかを確かめる（節の名前までは見ない）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const markdowns = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? markdowns(p) : e.name.endsWith('.md') ? [p] : [];
});

test('docs と README の相対リンクは、あるファイルを指す', () => {
  for (const file of [path.join(ROOT, 'README.md'), ...markdowns(path.join(ROOT, 'docs'))]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)\s#]+)/g)) {
      if (/^[a-z]+:/.test(target)) continue; // https: や mailto: は見ない
      const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
      assert.ok(fs.existsSync(resolved), path.relative(ROOT, file) + ' → ' + target + ' がない');
    }
  }
});
