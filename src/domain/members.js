/*
 * ドメイン層: 担当者（リソース）
 *
 * タスクは担当者を id（ownerId）で指すので、名前を変えても割り当ては崩れない。
 * 規則: 名前は空にできない / 同じ名前は 2 人登録できない / 削除するとその人の担当は「未定」に戻る。
 * ref のある担当者は名簿（roster.js）から写した人。名前は名簿のものなので、計画の中では変えられない
 * （名簿で変える）。割り当て・並べ替え・この計画から外すことはできる。ref が null なら、この計画だけの担当者。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./project'));
  else (root.Toc = root.Toc || {}).members = factory(root.Toc.project);
})(typeof self !== 'undefined' ? self : this, function (project) {
  'use strict';

  function find(doc, id) {
    for (var i = 0; i < doc.members.length; i++) if (doc.members[i].id === id) return doc.members[i];
    return null;
  }

  function findByName(doc, name) {
    var n = String(name).trim();
    for (var i = 0; i < doc.members.length; i++) if (doc.members[i].name === n) return doc.members[i];
    return null;
  }

  /** 名簿から写した担当者か（ref がある） */
  function fromRoster(m) { return !!(m && m.ref); }

  function nameOf(doc, id) {
    var m = id ? find(doc, id) : null;
    return m ? m.name : '';
  }

  /** 担当しているタスクの数（使い始める前に終わっていた作業も含む。削除すると担当が外れる数） */
  function assignedCount(doc, id) {
    return doc.tasks.filter(function (t) { return t.ownerId === id; }).length;
  }

  /**
   * 担当者ごとの状態の件数（数え方は project.statusCounts）。登録順に [{ id, todo, doing, done, total, preStart }]。
   * 担当未定の作業（数えるもの）があれば最後に id: null。担当者を登録していない（一人で計画している）ときは空。
   */
  function statusByOwner(doc) {
    if (!doc.members.length) return [];
    var sd = doc.project.startDate;
    function of(id) {
      return Object.assign({ id: id }, project.statusCounts(doc.tasks.filter(function (t) { return (t.ownerId || null) === id; }), sd));
    }
    var out = doc.members.map(function (m) { return of(m.id); });
    var none = of(null);
    if (none.total) out.push(none);
    return out;
  }

  function checkName(doc, name, exceptId) {
    var n = String(name == null ? '' : name).trim();
    if (!n) return { ok: false, reason: '名前を入力してください。' };
    var dup = findByName(doc, n);
    if (dup && dup.id !== exceptId) return { ok: false, reason: '「' + n + '」はすでに登録されています。' };
    return { ok: true, name: n };
  }

  function add(doc, name) {
    var c = checkName(doc, name, null);
    if (!c.ok) return c;
    var m = { id: project.nextId(doc.members, 'm'), name: c.name, ref: null };
    doc.members.push(m);
    return { ok: true, member: m };
  }

  function rename(doc, id, name) {
    var m = find(doc, id);
    if (!m) return { ok: false, reason: '担当者が見つかりません。' };
    // 名簿から写した人は、同じ名前のまま確かめる（画面で名前の欄を離れたとき）ことだけ受け付ける
    if (fromRoster(m) && String(name == null ? '' : name).trim() !== m.name) {
      return { ok: false, reason: '「' + m.name + '」は名簿から写した担当者なので、この計画では名前を変えられません。名前は名簿で変えてください。' };
    }
    var c = checkName(doc, name, id);
    if (!c.ok) return c;
    m.name = c.name;
    return { ok: true, member: m };
  }

  function remove(doc, id) {
    if (!find(doc, id)) return { ok: false, reason: '担当者が見つかりません。' };
    var unassigned = 0;
    doc.tasks.forEach(function (t) { if (t.ownerId === id) { t.ownerId = null; unassigned++; } });
    doc.members = doc.members.filter(function (m) { return m.id !== id; });
    return { ok: true, unassigned: unassigned };
  }

  /** 並べ替え（一覧やプルダウンの順番） */
  function move(doc, id, delta) {
    var i = doc.members.findIndex(function (m) { return m.id === id; });
    var j = i + delta;
    if (i < 0 || j < 0 || j >= doc.members.length) return { ok: false };
    var tmp = doc.members[i];
    doc.members[i] = doc.members[j];
    doc.members[j] = tmp;
    return { ok: true };
  }

  return {
    find: find, findByName: findByName, nameOf: nameOf, fromRoster: fromRoster, assignedCount: assignedCount, statusByOwner: statusByOwner,
    add: add, rename: rename, remove: remove, move: move
  };
});
