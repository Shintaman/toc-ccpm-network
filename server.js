#!/usr/bin/env node
/*
 * 同じ LAN のメンバーで 1 つのデータを使うための小さなサーバー（Node.js だけで動く、追加パッケージ不要）。
 *
 *   node server.js                       # http://<このPCのIP>:8080 で公開、データは data/project.json
 *   node server.js --port 3000 --data ~/shared/toc.json
 *   node server.js --backups ~/shared/toc-backups     # 過去の版の置き場（既定は下の DEFAULT_BACKUPS）
 *   node server.js --data ~/toc-plans/x.json --plan x  # 配っている計画の名前を名乗る（toc-ccpm-network serve が付ける）
 *
 * 画面のファイルを配り、GET/PUT /api/project で JSON を 1 つ読み書きする。
 * GET /api/roster は、データと同じフォルダの名簿（_toc-ccpm-network/resources.json）を毎回読んで返す（読むだけ。いつも 200）:
 *   { roster, fixes } / { roster: null }（ない）/ { roster: null, reason, newer? }（読めない）。衝突の写しがあれば copies も付ける。
 * 保存のたびに版番号を 1 つ上げ、古い版をもとにした保存は 409 で断る（上書き事故の防止）。
 * 今のデータより古い形式（schema）での保存も 409 で断る。古い版のツールは知らない項目を捨てるため、
 * 上書きを許すと新しい版で入れた情報が消える。
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { createBackups } = require('./server/backups');
const { replaceFile } = require('./scripts/files');
const plans = require('./scripts/plans');

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const PORT = Number(arg('port', process.env.PORT || 8080));
const HOST = arg('host', '0.0.0.0');
const DEFAULT_DATA = path.join(__dirname, 'data', 'project.json');
const DATA = path.resolve(arg('data', DEFAULT_DATA).replace(/^~(?=$|\/)/, os.homedir()));
const PLAN = arg('plan', null);
const BACKUPS = path.resolve(arg('backups', defaultBackups(DATA)).replace(/^~(?=$|\/)/, os.homedir()));
const backups = createBackups({ dir: BACKUPS });
const ROOT = __dirname;
// package.json は画面が新しい版を見つけるために読む（src/infrastructure/app-version.js）
const STATIC = /^\/(index\.html|package\.json|css\/[\w-]+\.css|src\/(?:[\w-]+\/)*[\w-]+\.js)$/;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const MAX_BODY = 5 * 1024 * 1024;

/**
 * 過去の版の置き場所の既定。データの隣に新しく作ると、データをバージョン管理しているリポジトリに混ざるので、
 * ツールの data/backups の下に、データの場所ごとに分けて置く（同じ名前のデータでも混ざらないよう、場所から作った印を付ける）。
 */
function defaultBackups(data) {
  if (data === DEFAULT_DATA) return path.join(__dirname, 'data', 'backups');
  const id = crypto.createHash('sha1').update(data).digest('hex').slice(0, 8);
  return path.join(__dirname, 'data', 'backups', path.basename(data, '.json') + '-' + id);
}

/**
 * 以前の版の既定（データの隣の backups/）に控えが残っていれば、その場所を返す。
 * そこは同じフォルダのデータすべてで共有していたので、どのデータの控えか見分けられない。引き継がずに知らせるだけにする。
 */
function legacyBackups(data) {
  const dir = path.join(path.dirname(data), 'backups');
  try { return fs.readdirSync(dir).some((f) => /^project-.*\.json$/.test(f)) && dir !== BACKUPS ? dir : null; } catch (e) { return null; }
}

let current = { version: 0, doc: null };
try {
  const doc = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  current = { version: Number(doc && doc.project && doc.project.revision) || 1, doc };
} catch (e) {
  if (e.code !== 'ENOENT') {
    console.error('データファイルを読めませんでした: ' + DATA + '\n' + e.message);
    process.exit(1);
  }
}
try { backups.atStart(current.doc, current.version); } catch (e) { console.error('過去の版を残せませんでした: ' + e.message); }

function save(doc) {
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  replaceFile(DATA, JSON.stringify(doc, null, 2));
}

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/project') {
    if (req.method === 'GET') return send(res, 200, PLAN ? Object.assign({ plan: PLAN }, current) : current);
    if (req.method === 'PUT') {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { send(res, 413, { error: 'データが大きすぎます' }); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { return send(res, 400, { error: 'JSON として読めません' }); }
        if (!body || !body.doc || !Array.isArray(body.doc.tasks)) return send(res, 400, { error: 'tasks がありません' });
        if (body.baseVersion !== null && body.baseVersion !== undefined && body.baseVersion !== current.version) {
          return send(res, 409, current);
        }
        if (current.doc && (Number(body.doc.schema) || 0) < (Number(current.doc.schema) || 0)) {
          return send(res, 409, Object.assign({ error: '古い版のツールからの保存は受け付けません。ツールを最新にしてください。' }, current));
        }
        const version = current.version + 1;
        const doc = body.doc;
        doc.project = Object.assign({}, doc.project, { revision: version });
        try { backups.beforeSave(current.doc, current.version); } catch (e) { console.error('過去の版を残せませんでした: ' + e.message); }
        try { save(doc); } catch (e) { return send(res, 500, { error: '保存に失敗しました: ' + e.message }); }
        current = { version, doc };
        return send(res, 200, { version });
      });
      return;
    }
    return send(res, 405, { error: 'GET か PUT を使ってください' });
  }
  if (url.pathname === '/api/roster') {
    if (req.method !== 'GET') return send(res, 405, { error: 'GET を使ってください' });
    // 名簿を直すのは専用のエディタなので、ここでは覚えずに毎回読む（ファイル同期で外から書き換わる）
    return send(res, 200, plans.rosterState(path.dirname(DATA)));
  }
  if (url.pathname === '/api/backups' && req.method === 'GET') {
    const id = url.searchParams.get('id');
    if (!id) return send(res, 200, { backups: backups.list() });
    const doc = backups.read(id);
    return doc ? send(res, 200, { doc }) : send(res, 404, { error: 'その控えはありません' });
  }
  const p = url.pathname === '/' ? '/index.html' : url.pathname;
  if (req.method !== 'GET' || !STATIC.test(p)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  fs.readFile(path.join(ROOT, p), (err, buf) => {
    if (err) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    send(res, 200, buf, TYPES[path.extname(p)]);
  });
});

server.listen(PORT, HOST, () => {
  const addrs = [];
  Object.values(os.networkInterfaces()).forEach((list) => (list || []).forEach((a) => {
    if (a.family === 'IPv4' && !a.internal) addrs.push(a.address);
  }));
  console.log('AI エージェントと進める TOC-CCPM の計画を共有しています');
  console.log('  このPC:     http://localhost:' + PORT);
  addrs.forEach((a) => console.log('  同じLANから: http://' + a + ':' + PORT));
  console.log('  データ:     ' + DATA);
  if (PLAN) console.log('  計画:       ' + PLAN);
  const legacy = DATA !== DEFAULT_DATA && legacyBackups(DATA);
  if (legacy) console.log('  （以前の版の控えが ' + legacy + ' に残っています。使うなら --backups ' + legacy + ' を付けて起動してください）');
  console.log('  過去の版:   ' + BACKUPS);
});
