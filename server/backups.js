/*
 * 共有サーバーの過去の版（server.js から使う。Node.js だけで動く）
 *
 * チーム全員の保存が通る 1 か所に過去の版を残し、誰かの誤操作からでも戻せるようにする。
 * 保存は編集のたびに届くので、毎回は残さずに間引く:
 *   - 保存する前の内容を、前の控えから 1 時間以上たっていれば残す
 *   - サーバーを起動したとき（ツールを更新したあとなど）に、その時点の内容を残す
 *   - 直近 24 時間はすべて、それより前は 1 日 1 つ（その日の最後）を 30 日分残し、ほかは消す
 * 控えは backups/project-<日時>-v<版番号>.json。日時は UTC で、ファイル名に使えるように : を - にする。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NAME = /^project-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})Z-v(\d+)\.json$/;

function parseName(name) {
  const m = NAME.exec(name);
  if (!m) return null;
  const iso = m[1].replace(/T(\d{2})-(\d{2})-(\d{2})$/, 'T$1:$2:$3') + 'Z';
  return { name, at: Date.parse(iso), version: Number(m[2]) };
}

function createBackups(opts) {
  const dir = opts.dir;
  const now = opts.now || (() => Date.now());
  const interval = opts.intervalMs || HOUR;
  const keepAll = opts.keepAllMs || DAY;
  const keepDays = opts.keepDays || 30;

  function entries() {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return names.map(parseName).filter(Boolean).sort((a, b) => b.at - a.at || b.version - a.version);
  }

  function write(doc, version) {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date(now()).toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
    const name = 'project-' + stamp.replace(/Z$/, '') + 'Z-v' + version + '.json';
    const tmp = path.join(dir, name + '.tmp');
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
    fs.renameSync(tmp, path.join(dir, name));
    prune();
    return name;
  }

  /** 直近は全部、それより前は 1 日 1 つ（その日の最後）を keepDays 日分 */
  function prune() {
    const t = now();
    const days = new Set();
    for (const e of entries()) {
      const age = t - e.at;
      let keep = age < keepAll;
      if (!keep && age < keepDays * DAY) {
        const day = new Date(e.at).toISOString().slice(0, 10);
        keep = !days.has(day);
        days.add(day);
      }
      if (!keep) { try { fs.unlinkSync(path.join(dir, e.name)); } catch (err) { /* 消せなければ次の機会に */ } }
    }
  }

  return {
    /** 保存する前に呼ぶ。前の控えから interval 以上たっていれば、上書きされる内容を残す */
    beforeSave(doc, version) {
      if (!doc) return null;
      const last = entries()[0];
      if (last && now() - last.at < interval) return null;
      return write(doc, version);
    },
    /** 起動したときの内容を残す（直前の控えと同じ版なら残さない） */
    atStart(doc, version) {
      if (!doc) return null;
      const last = entries()[0];
      if (last && last.version === version) return null;
      return write(doc, version);
    },
    /** 一覧（新しい順）。名前・タスク数も添える */
    list() {
      return entries().map((e) => {
        let name = '', tasks = 0;
        try {
          const d = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8'));
          name = (d.project && d.project.name) || '';
          tasks = (d.tasks || []).filter((x) => x && (x.kind || 'task') === 'task').length;
        } catch (err) { /* 読めない控えも一覧には出す */ }
        return { id: e.name, at: new Date(e.at).toISOString(), version: e.version, name, tasks };
      });
    },
    /** 控えの中身。名前が控えの形でなければ null（ほかのファイルを読ませない） */
    read(name) {
      if (!parseName(name)) return null;
      try { return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); } catch (e) { return null; }
    }
  };
}

module.exports = { createBackups, parseName };
