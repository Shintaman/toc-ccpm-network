#!/usr/bin/env node
/*
 * 配る前に版を上げたか確かめる（.githooks/pre-push が main を送るときに呼ぶ）。
 *   node scripts/check-version.js [比べる相手（既定 origin/main）] [送るもの（既定 HEAD）]
 * 配るファイル（docs・test・*.md・ドットで始まる開発用の設定以外）が変わったのに、package.json の version が
 * 比べる相手より新しくなければ止める。版を上げ忘れると、前の版のまま使っている人に「新しい版を配りました」が出ないため。
 */
'use strict';
const { execFileSync } = require('child_process');

/**
 * a が b より新しい版か。画面の src/infrastructure/app-version.js と同じ比べ方（コマンドはインフラ層を使わないので
 * ここに持つ。test/version.test.js が同じ答えになるかを確かめる）
 */
function isNewer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  if (x.length !== 3 || x.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > (y[i] || 0);
  return false;
}

/** 配る人に届くファイルか（説明・テスト・開発用の設定は除く） */
function isShipped(file) { return !/^(docs|test)\//.test(file) && !/\.md$/.test(file) && !/^\./.test(file); }

/** 止める理由（止めなくてよければ null）。files: 変わったファイル、before / after: 比べる相手と送るものの版 */
function problem(files, before, after) {
  const shipped = files.filter(isShipped);
  if (!shipped.length || isNewer(after, before)) return null;
  return '版が上がっていません（' + before + ' → ' + after + '）。配るファイルが変わっています: ' +
    shipped.slice(0, 5).join(', ') + (shipped.length > 5 ? ' ほか' : '');
}

/**
 * `git diff --name-only -z` の出力をファイル名の一覧にする。-z なしだと、日本語などのファイル名は
 * "docs/\346..." のように引用符付きで出て、docs/ の始まりで見分けられない
 */
function namesOf(output) { return output.split('\0').filter(Boolean); }

function main() {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  const base = process.argv[2] || 'origin/main', head = process.argv[3] || 'HEAD';
  const versionAt = (ref) => JSON.parse(git('show', ref + ':package.json')).version;
  const why = problem(namesOf(git('diff', '--name-only', '-z', base, head)), versionAt(base), versionAt(head));
  if (!why) return;
  console.error(why);
  console.error('package.json の version と src/infrastructure/app-version.js の VERSION を上げてから送ってください（docs/development.md）。');
  process.exit(1);
}

if (require.main === module) main();
module.exports = { isNewer, isShipped, problem, namesOf };
