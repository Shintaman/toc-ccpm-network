/*
 * ファイルの書き込み（scripts/ と server.js から使う。Node.js だけで動く）
 *
 * 途中で失敗しても（権限、空き容量、ファイルの大きさの上限など）、書きかけのファイルを残さない。
 * 失敗したときは例外に、書こうとしたファイル（target）と、途中のファイルを消せたか（cleaned）、
 * 消せずに残ったファイル（leftover）を付けて投げ直す。消すのは、この関数が自分で作ったファイルだけ。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 書き込みの呼び口。テストはここを差し替えて、書いている途中の失敗を起こす（fs そのものは差し替えない） */
const io = { writeSync: (fd, buf, off, len) => fs.writeSync(fd, buf, off, len) };

/** 自分で作った file を消し、消せたかを例外に付ける */
function discard(e, file) {
  try { fs.unlinkSync(file); e.cleaned = true; } catch (e2) { e.leftover = file; }
  return e;
}

/**
 * fd に text を書き切って閉じる。失敗したら file（この関数の呼び手が wx で作ったもの）を消す。
 * 閉じるときの失敗（ネットワークのフォルダなど）では fd はもう放されているので、二度は閉じない
 */
function writeAndClose(fd, text, file) {
  const buf = Buffer.from(text, 'utf8');
  try {
    for (let off = 0; off < buf.length;) off += io.writeSync(fd, buf, off, buf.length - off);
  } catch (e) {
    try { fs.closeSync(fd); } catch (e2) { /* 消すほうを優先する */ }
    throw discard(e, file);
  }
  try { fs.closeSync(fd); } catch (e) { throw discard(e, file); }
}

/** 新しく作る。あれば作らない（同時に作られたときも）。-> { ok } | { exists } */
function createFile(file, text) {
  let fd;
  try { fd = fs.openSync(file, 'wx'); } catch (e) {
    if (e.code === 'EEXIST') return { exists: true };
    e.target = file;
    throw e; // まだ何も作っていない
  }
  try { writeAndClose(fd, text, file); } catch (e) { e.target = file; throw e; }
  return { ok: true };
}

/**
 * 書き込む先のファイル。シンボリックリンクは OS にたどらせ、リンク先に書く（リンクは普通のファイルに変えない）。
 * リンク先がまだない・循環している・たどれないリンクには手を付けず、brokenLink を付けて投げる（自前ではたどらない）。
 */
function linkTarget(file) {
  try { return fs.realpathSync(file); } catch (e) {
    let st;
    try { st = fs.lstatSync(file); } catch (e2) { return file; } // まだないファイル（新しく作る）
    e.path = file;
    if (st.isSymbolicLink()) e.brokenLink = true;
    throw e;
  }
}

/**
 * 置き換える。同じフォルダの一時ファイルに書き切ってから置き換えるので、途中で失敗しても元のファイルはそのまま。
 * シンボリックリンクはリンク先を置き換え（リンクは残す）、元のファイルの権限も引き継ぐ。
 */
function replaceFile(file, text) {
  const target = linkTarget(file);
  let mode = null;
  try { mode = fs.statSync(target).mode & 0o7777; } catch (e) { /* まだないファイル */ }
  const tmp = path.join(path.dirname(target), '.' + path.basename(target) + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp');
  let opened = false;
  try {
    const fd = fs.openSync(tmp, 'wx', mode === null ? 0o666 : mode);
    opened = true;
    writeAndClose(fd, text, tmp);
    if (mode !== null) fs.chmodSync(tmp, mode); // umask で落ちた分を戻す
    fs.renameSync(tmp, target);
  } catch (e) {
    if (opened && !e.cleaned && !e.leftover) discard(e, tmp);
    e.target = target;
    throw e;
  }
}

module.exports = { createFile, replaceFile, io };
