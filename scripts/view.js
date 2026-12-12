#!/usr/bin/env node
/*
 * scripts/site.js でつくったサイトのフォルダを、手元で開くための小さなサーバー（読むだけ）。
 *
 *   node scripts/view.js <サイトのフォルダ> [--port 8090]
 *
 * Pages に配るものと同じ（index.html・package.json・plans/ の計画）を配る。組み立て直すと、ページは 30 秒以内に取り込む。
 * ツールの画面を直したときは、site.js でつくり直す。
 * GitHub Codespaces の中で動かすと、転送したポートの名前（<Codespace の名前>-<ポート>.<転送の場所>）からの要求にも答える。
 * 転送したポートは既定で非公開（GitHub にログインした本人だけ）。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { planName } = require('./plans');

const PLAN = /^\/plans\/([^/]+)\.json$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };

function parseArgs(argv) {
  const o = { dir: null, port: 8090 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') o.port = Number(argv[++i]);
    else if (!o.dir) o.dir = argv[i];
  }
  if (!o.dir) throw new Error('使い方: node scripts/view.js <サイトのフォルダ> [--port 8090]');
  return o;
}

/** 配るファイルの場所。配らないものは null */
function resolve(pathname, dir) {
  if (pathname === '/' || pathname === '/index.html') return path.join(dir, 'index.html');
  if (pathname === '/package.json') return path.join(dir, 'package.json');
  const m = PLAN.exec(pathname);
  if (!m) return null;
  let stem;
  try { stem = decodeURIComponent(m[1]); } catch (e) { return null; }
  // 計画（<計画名>.json）・組み立ての記録（<計画名>.build.json）・一覧（index.json）だけ。
  // 計画名の規則（scripts/plans.js）を通らない名前は断るので、plans/ の外は指させない
  const n = planName(stem.replace(/\.build$/, ''));
  return n.name && !/\.json$/.test(stem) ? path.join(dir, 'plans', stem + '.json') : null;
}

/**
 * 手元の名前（と Codespaces の転送の名前）で来た要求か。ほかの名前（悪いサイトが自分の名前を 127.0.0.1 に向ける
 * DNS rebinding）からは、非公開のリポジトリの計画を読ませない
 */
function localHost(host, port, env) {
  env = env || {};
  const names = ['localhost:' + port, '127.0.0.1:' + port, '[::1]:' + port];
  if (env.CODESPACE_NAME && env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
    names.push((env.CODESPACE_NAME + '-' + port + '.' + env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN).toLowerCase());
  }
  return names.indexOf(String(host || '').toLowerCase()) >= 0;
}

function serve(o) {
  const dir = path.resolve(o.dir);
  const server = http.createServer((req, res) => {
    if (!localHost(req.headers.host, o.port, process.env)) { res.writeHead(403); res.end(); return; }
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { res.writeHead(400); res.end(); return; }
    const file = req.method === 'GET' ? resolve(pathname, dir) : null;
    if (!file) { res.writeHead(404); res.end(); return; }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
  });
  server.listen(o.port, '127.0.0.1', () => {
    console.log('見るだけのページ: http://localhost:' + o.port + '/');
    console.log('計画: ' + path.join(dir, 'plans'));
  });
  return server;
}

if (require.main === module) {
  try { serve(parseArgs(process.argv.slice(2))); } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { parseArgs, resolve, localHost };
