#!/usr/bin/env node
/*
 * CSS と JS を 1 つの HTML にまとめる。
 *   node scripts/build.js            -> dist/toc-network.html（メール添付やダブルクリックで開ける単体ファイル）
 *   node scripts/build.js --fragment -> dist/fragment.html（<html> や <body> を含まない埋め込み用）
 *   node scripts/build.js --viewer   -> dist/toc-viewer.html（見るだけのページ。隣の plans/ の計画を http で読む）
 *   node scripts/build.js --resources -> dist/toc-resources.html（名簿のエディタ。Chrome / Edge で名簿のファイルを開いて直す）
 * 見るだけのページを計画と一緒に配る形にするのは scripts/site.js（bundle を使う）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const PAGES = { viewer: 'viewer.html', resources: 'resources.html' };

/** まとめた HTML。kind: 'network'（既定）| 'fragment' | 'viewer' | 'resources' */
function bundle(kind) {
  const fragment = kind === 'fragment';
  const html = read(PAGES[kind] || 'index.html');
  const css = read('css/style.css');
  // 読み込む順番は HTML の <script src> をそのまま使う
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1])
    .map((p) => '<script>\n' + read(p).replace(/<\/script/gi, '<\\/script') + '\n</script>').join('\n');
  const fonts = html.match(/<link rel="stylesheet" href="https:\/\/fonts[^>]+>/)[0];
  const title = html.match(/<title>[^<]*<\/title>/)[0];
  const icon = (html.match(/<link rel="icon"[^>]+>/) || [''])[0]; // タブのアイコン（埋め込み用の断片には入れない。置く側のページのもの）
  const bodyTag = html.match(/<body[^>]*>/)[0];
  const body = html.slice(html.indexOf('<!--app:start-->'), html.indexOf('<!--app:end-->'));
  if (fragment) return [title, fonts, '<style>\n' + css + '\n</style>', body, scripts].join('\n');
  return [
    '<!doctype html>', '<html lang="ja">', '<head>', '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    title, icon, fonts, '<style>\n' + css + '\n</style>', '</head>', bodyTag, body, scripts, '</body>', '</html>'
  ].join('\n');
}

if (require.main === module) {
  const fragment = process.argv.includes('--fragment');
  const viewer = process.argv.includes('--viewer');
  const resources = process.argv.includes('--resources');
  if ([fragment, viewer, resources].filter(Boolean).length > 1) {
    console.error('--fragment・--viewer・--resources は 1 つだけ指してください（見るだけのページと名簿のエディタは、本文の印が要るため 1 ファイル版だけを作る）。');
    process.exit(1);
  }
  const kind = viewer ? 'viewer' : resources ? 'resources' : fragment ? 'fragment' : 'network';
  const out = bundle(kind);
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  const file = path.join(root, 'dist', { fragment: 'fragment.html', viewer: 'toc-viewer.html', resources: 'toc-resources.html' }[kind] || 'toc-network.html');
  fs.writeFileSync(file, out);
  console.log('wrote ' + path.relative(root, file) + ' (' + Math.round(out.length / 1024) + ' KB)');
}

module.exports = { bundle };
