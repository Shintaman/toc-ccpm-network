/*
 * ドメイン層: 名簿（組織で共有する人の一覧）
 *
 * 組織ごとに 1 つ。置き場所は、計画を集めるフォルダの中の DIR/FILE（_toc-ccpm-network/resources.json）。
 * 場所の名前はここで決め、ファイルを読むのは scripts/plans.js（コマンドと共有サーバー）。計画は名簿の人を担当者として写し、担当者の ref に人の ID を持つ（members.js）。
 * 保存・通信・画面には依存しない。文書はそのまま JSON に書き出せる形にする。
 *
 *   {
 *     kind: 'resources',
 *     schema: 1,                                // 名簿の形式の版（計画の schema とは別に数える）
 *     org: 'org-…',                             // 組織の ID（でたらめな文字列）。計画の rosterOrg と比べ、どの名簿から写したかを見分ける
 *     editors: [人の ID],                       // 名簿を直してよい人（people にいる、退いていない人の id）
 *     people: [{ id: 'p-…', name, retired }]    // 人。id はでたらめな文字列
 *   }
 *
 * 規則:
 * - ID は通し番号にしない（別々に作った名簿や手で足した人と重ならないように）。一度使った ID は使い回さない。
 * - 人は消さない。辞めた・抜けた人は retired にする（計画に写した担当者の ref が指す先を残すため）。
 * - 名前は空にできず、退いた人も含めて重ならない（計画は名前で担当者を探し、退いた人の写しも計画に残るため）。
 * - 読み込みで、組織や人の ID は直さない（付け直すと、写した計画の rosterOrg・ref とのつながりが切れる）。壊れていたら断る。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.Toc = root.Toc || {}).roster = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KIND = 'resources';
  var SCHEMA = 1;
  /** 組織で共有するファイルを置くサブフォルダ（. で始めない: Mac のファイルを選ぶ画面で見えるように）と、名簿のファイル名 */
  var DIR = '_toc-ccpm-network';
  var FILE = 'resources.json';
  var ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

  /** 前後の空白を除いた文字列（名前など。null・undefined は空） */
  function trimmed(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  /** ID の値（空白を除いた文字列）。文字列でなければ空 */
  function idText(v) { return typeof v === 'string' ? v.trim() : ''; }

  /** 0 以上 1 未満のでたらめな数。使えれば暗号用の乱数を使う */
  function defaultRandom() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.getRandomValues === 'function') {
      var a = new Uint32Array(1);
      c.getRandomValues(a);
      return a[0] / 4294967296;
    }
    return Math.random();
  }

  /** でたらめな ID（prefix + 12 文字）。taken にある ID は避ける。random はテストで差し替える */
  function randomId(prefix, taken, random) {
    var rnd = random || defaultRandom;
    for (var tries = 0; tries < 100; tries++) {
      var s = prefix;
      for (var i = 0; i < 12; i++) s += ALPHABET[Math.floor(rnd() * ALPHABET.length) % ALPHABET.length];
      if (!taken || !taken[s]) return s;
    }
    throw new Error('重ならない ID を作れませんでした。'); // 乱数が壊れているときだけ
  }

  function idsOf(r) {
    var ids = {};
    r.people.forEach(function (p) { ids[p.id] = true; });
    return ids;
  }

  /** 新しい名簿（人も、名簿を直せる人もいない）。opts: { random? } */
  function create(opts) {
    return { kind: KIND, schema: SCHEMA, org: randomId('org-', null, opts && opts.random), editors: [], people: [] };
  }

  /** このツールより新しい形式の名簿か */
  function isNewer(raw) { return !!raw && typeof raw === 'object' && Number(raw.schema) > SCHEMA; }

  /** 名簿のデータか（kind が KIND のもの。中身が正しいかは normalize で確かめる） */
  function isRoster(raw) { return !!raw && typeof raw === 'object' && !Array.isArray(raw) && raw.kind === KIND; }

  /** 読めない名簿の断り。refused を付ける（コマンドが、思わぬ失敗と分けて断りとして出せるように） */
  function refused(text) { var e = new Error(text); e.refused = true; return e; }
  function refuse(text) { return refused('この名簿は読めません。' + text + '名簿を直すか、正しい名簿の JSON を選んでください。'); }

  /**
   * 名簿の衝突の写しらしいファイル名か（DIR の中の resources*.json のうち、名簿そのもの FILE でないもの）。
   * 共有ドライブは同時に書かれると「resources (1).json」のような写しを作り、片方の変更がそちらに残る。
   */
  function isCopyName(f) {
    var base = FILE.replace(/\.json$/, '');
    return f !== FILE && f.slice(0, base.length) === base && /\.json$/.test(f);
  }

  /**
   * 読み込んだ名簿を今の形式にそろえる。
   * 断る（例外）: 名簿でないデータ（kind が 'resources' でない）、新しい版の形式（e.newer）、
   *   組織の ID（org）がない、人の一覧（people）が一覧でない、ID のない人・ID が重なった人がいる。
   * 直す（fixes に { kind, text } を足す。kind: 'org' / 'editors' / 'person'）: ID の前後の空白、名前のない・重なった人の名前（ID を添える）、
   *   真偽値でない retired、名簿にいない人・退いた人を指す editors。
   */
  function normalize(raw, fixes) {
    var fix = function (kind, text) { if (fixes) fixes.push({ kind: kind, text: text }); };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw refused('名簿のデータが読めません。名簿の JSON を選んでください。');
    if (!isRoster(raw)) {
      var what = Array.isArray(raw.tasks) ? 'これは計画のデータです。' : 'これは名簿のデータではありません（kind が "' + KIND + '" ではありません）。';
      throw refused(what + '名簿の JSON を選んでください。');
    }
    if (isNewer(raw)) {
      var e = new Error('この名簿は新しい版のツールで保存されています（名簿の形式 ' + Number(raw.schema) + '。このツールは ' + SCHEMA + ' まで）。'
        + 'ツールを最新にしてから開いてください（この版で開いて保存すると、新しい版で入れた情報が消えるため開きません）。');
      e.newer = true;
      throw e;
    }
    if (raw.org !== undefined && raw.org !== null && typeof raw.org !== 'string') throw refuse('組織の ID（org）が文字列ではありません。');
    var org = idText(raw.org);
    if (!org) throw refuse('組織の ID（org）がありません。');
    if (org !== raw.org) fix('org', '組織の ID（org）の前後の空白を除きました。');
    if (!Array.isArray(raw.people)) throw refuse('人の一覧（people）がありません。');
    var ids = {};
    raw.people.forEach(function (p, i) {
      var obj = !!p && typeof p === 'object';
      var id = obj ? idText(p.id) : '';
      var who = (i + 1) + ' 人め' + (obj && trimmed(p.name) ? '（' + trimmed(p.name) + '）' : '');
      if (obj && p.id !== undefined && p.id !== null && typeof p.id !== 'string') throw refuse(who + 'の ID（id）が文字列ではありません。');
      if (!id) throw refuse(who + 'に ID（id）がありません。');
      if (ids[id]) throw refuse('ID「' + id + '」の人が 2 人います。');
      ids[id] = true;
    });

    var out = { kind: KIND, schema: SCHEMA, org: org, editors: [], people: [] };
    // 付け替える名前は、ほかの人がもともと持っている名前も避ける（その人の名前を奪わないように）
    var names = {}, original = {};
    raw.people.forEach(function (p) { original[trimmed(p.name)] = true; });
    raw.people.forEach(function (p) {
      var id = idText(p.id), name = trimmed(p.name);
      if (id !== p.id) fix('person', 'ID「' + id + '」の前後の空白を除きました。');
      if (!name) {
        name = '（名前なし ' + id + '）';
        for (var j = 2; names[name] || original[name]; j++) name = '（名前なし ' + id + '・' + j + '）';
        fix('person', 'ID ' + id + ' の人に名前がないので、「' + name + '」にしました。');
      }
      if (names[name]) {
        var renamed = name + '（' + id + '）';
        for (var k = 2; names[renamed] || original[renamed]; k++) renamed = name + '（' + id + '・' + k + '）'; // 付け替えた名前もほかと重ならないように
        fix('person', '「' + name + '」がほかの人と重なっていたので、ID ' + id + ' の人を「' + renamed + '」にしました。');
        name = renamed;
      }
      names[name] = true;
      if (p.retired !== undefined && typeof p.retired !== 'boolean') fix('person', '「' + name + '」の retired が真偽値でないので、退いていないとみなしました。');
      out.people.push({ id: id, name: name, retired: p.retired === true });
    });

    var given = raw.editors === undefined || raw.editors === null ? [] : raw.editors;
    if (!Array.isArray(given)) { fix('editors', '名簿を直せる人（editors）が一覧の形でないので、空にしました。'); given = []; }
    var seen = {};
    var retired = {};
    out.people.forEach(function (p) { if (p.retired) retired[p.id] = true; });
    given.forEach(function (x) {
      var id = idText(x);
      if (!ids[id]) { fix('editors', '名簿を直せる人（editors）の「' + String(x) + '」は名簿の人の ID ではないので、外しました。'); return; }
      if (retired[id]) { fix('editors', '名簿を直せる人（editors）の「' + id + '」は退いた人なので、外しました。'); return; }
      if (id !== x) fix('editors', '名簿を直せる人（editors）の「' + id + '」の前後の空白を除きました。');
      if (seen[id]) { fix('editors', '名簿を直せる人（editors）の「' + id + '」が重なっていたので、1 つにしました。'); return; }
      seen[id] = true;
      out.editors.push(id);
    });
    return out;
  }

  function find(r, id) {
    for (var i = 0; i < r.people.length; i++) if (r.people[i].id === id) return r.people[i];
    return null;
  }

  function findByName(r, name) {
    var n = trimmed(name);
    for (var i = 0; i < r.people.length; i++) if (r.people[i].name === n) return r.people[i];
    return null;
  }

  /** 退いていない人（登録順） */
  function active(r) { return r.people.filter(function (p) { return !p.retired; }); }

  function checkName(r, name, exceptId) {
    var n = trimmed(name);
    if (!n) return { ok: false, reason: '名前を入力してください。' };
    var dup = findByName(r, n);
    if (dup && dup.id !== exceptId) {
      return { ok: false, reason: '「' + n + '」はすでに名簿にいます' + (dup.retired ? '（退いた人）' : '') + '。同じ名前の人なら、名字と名前など見分けられる名前にしてください。' };
    }
    return { ok: true, name: n };
  }

  /** 人を足す。opts: { random? } */
  function add(r, name, opts) {
    var c = checkName(r, name, null);
    if (!c.ok) return c;
    var p = { id: randomId('p-', idsOf(r), opts && opts.random), name: c.name, retired: false };
    r.people.push(p);
    return { ok: true, person: p };
  }

  /** 名前を変える（写した計画の担当者の名前は、取り込み直すまで前のまま） */
  function rename(r, id, name) {
    var p = find(r, id);
    if (!p) return { ok: false, reason: '名簿にその人が見つかりません。' };
    var c = checkName(r, name, id);
    if (!c.ok) return c;
    p.name = c.name;
    return { ok: true, person: p };
  }

  /** 退いた印を付ける（消さない）。退いた人は新しく計画に写さないが、写した計画の担当者はそのまま */
  function retire(r, id) {
    var p = find(r, id);
    if (!p) return { ok: false, reason: '名簿にその人が見つかりません。' };
    p.retired = true;
    r.editors = r.editors.filter(function (e) { return e !== id; }); // 退いた人は名簿を直せない（戻しても、直せる人には戻さない）
    return { ok: true, person: p };
  }

  /** 退いた印を外す（戻ってきた人。同じ ID のまま使う） */
  function restore(r, id) {
    var p = find(r, id);
    if (!p) return { ok: false, reason: '名簿にその人が見つかりません。' };
    p.retired = false;
    return { ok: true, person: p };
  }

  /** 名簿を直せる人を置き換える。ids は名簿の人の ID（重なりは 1 つにする）。名簿にいない ID・退いた人があれば断る */
  function setEditors(r, ids) {
    if (!Array.isArray(ids)) return { ok: false, reason: '名簿を直せる人を、人の ID の一覧で指してください。' };
    var out = [], seen = {};
    for (var i = 0; i < ids.length; i++) {
      var id = idText(ids[i]);
      var p = find(r, id);
      if (!p) return { ok: false, reason: '「' + String(ids[i]) + '」は名簿の人の ID ではありません。' };
      if (p.retired) return { ok: false, reason: '「' + p.name + '」は退いた人なので、名簿を直せる人にできません。' };
      if (!seen[id]) { seen[id] = true; out.push(id); }
    }
    r.editors = out;
    return { ok: true, editors: out };
  }

  return {
    KIND: KIND, SCHEMA: SCHEMA, DIR: DIR, FILE: FILE, isCopyName: isCopyName, isRoster: isRoster, isNewer: isNewer, create: create, normalize: normalize,
    find: find, findByName: findByName, active: active,
    add: add, rename: rename, retire: retire, restore: restore, setEditors: setEditors
  };
});
