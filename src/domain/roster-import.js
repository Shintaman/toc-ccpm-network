/*
 * ドメイン層: 名簿（roster.js）を計画に取り込む・写しの古さに気づく
 *
 * 計画の担当者の ref は、その計画と同じフォルダの名簿の人を指す。計画の rosterOrg は写した名簿の組織（名簿の org）。
 * - 取り込み（importRoster）: 写した人（ref のある担当者）の名前を名簿に合わせ、指した名簿の人だけを担当者として写す
 *   （名簿の人をみな計画に入れることはしない。入れるかは計画ごとに決める）。
 *   退いた人の写しは残す（割り当てを崩さない）。初めて誰かを写すとき rosterOrg に名簿の org を入れ、違う組織の名簿は断る。
 *   名簿と同じ名前の独自の担当者（ref が null）がいれば、黙ってまとめずに止め、links（名前の一覧）で指された人だけ同じ人としてつなぐ。
 * - 見比べ（review）: 写しと名簿を直接比べる（名簿の版の番号は使わない）。名簿がない・読めないことも、名簿を使っている計画なら知らせる。
 *   名簿にいて計画にいない人は知らせない（入れるかは計画ごとに決めるので、違いではない）。一覧（outside）としては返す。
 * - 名簿の人の一覧（people）: 名簿の人ごとの、この計画との関わり（画面で入れる・外す・つなぐを出し分ける）。
 *
 * 保存・通信・画面には依存しない。名簿を探して読むのは呼ぶ側（コマンドは scripts/toc.js、共有サーバーは server.js、画面は roster-watch-service.js）。
 *
 * 名簿の見つかり方（source。呼ぶ側が作る）:
 *   { where, roster, copies? }                 名簿がある（roster は roster.normalize 済み）
 *   { where }                                  名簿がない
 *   { where, reason, newer?, oldServer? }      名簿を読めない（新しい版の形式、古い共有サーバーなど）
 *   where は名簿を探した場所を表す名詞句（「名簿「/…/resources.json」」など。そのまま文に入れる）、copies は名簿の衝突の写しのファイル名。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./project'), require('./roster'));
  else (root.Toc = root.Toc || {}).rosterImport = factory(root.Toc.project, root.Toc.roster);
})(typeof self !== 'undefined' ? self : this, function (project, roster) {
  'use strict';

  /** 句点で終わる文にする（読めない理由のあとに文を続けるため） */
  function sentence(text) { return /。$/.test(text) ? text : text + '。'; }

  /** 担当者が、終わっていない作業（未着手・作業中）を担当しているか。退いた人の注意はこのときだけ出す */
  function hasOpenWork(doc, memberId) {
    return doc.tasks.some(function (t) { return t.kind === 'task' && t.ownerId === memberId && t.status !== 'done'; });
  }

  /** 名簿を使っている計画か（名簿から写した組織か、写した担当者がある） */
  function usesRoster(doc) {
    return !!doc.project.rosterOrg || doc.members.some(function (m) { return !!m.ref; });
  }

  /** where: 名簿を探した場所（source.where。なければ「この名簿」） */
  function orgMismatch(doc, r, where) {
    return '計画が写した名簿の組織（' + doc.project.rosterOrg + '）と、' + (where || 'この名簿') + 'の組織（' + r.org + '）が違います。'
      + '別の組織のフォルダから写した計画です。担当者の名簿の ID（ref）は、この名簿の人を指しません。';
  }

  /** 名簿にいて、この計画に写していない、退いていない人（[{ id, name }]） */
  function outsideOf(doc, r) {
    var copied = {};
    doc.members.forEach(function (m) { if (m.ref) copied[m.ref] = true; });
    return roster.active(r).filter(function (p) { return !copied[p.id]; }).map(function (p) { return { id: p.id, name: p.name }; });
  }

  function emptyResult() { return { items: [], counts: { renamed: 0, retired: 0 }, outside: [] }; }

  /**
   * 写しと名簿を比べる。-> { items: [{ level, kind, text, hint? }], counts: { renamed, retired }, outside: [{ id, name }] }
   * hint: コマンドでの直し方（コマンドは text に続けて出す。画面は画面の操作を出すので使わない）
   * level: 'bad'（問題）/ 'warn'（注意）/ 'info'（知らせ）。
   * kind: 'org'（組織が違う）/ 'missing'（名簿にいない ref）/ 'renamed'（名前が違う）/ 'retired'（名簿で退いた）
   * outside: 名簿にいて計画にいない、退いていない人（知らせない。画面の「計画にいない名簿の人」）。組織が違えば空。
   * 名簿を使っていない計画（rosterOrg がない）では items を返さない（取り込むかは計画の持ち主が決める）。
   */
  function compare(doc, r, where) {
    var out = emptyResult(), items = out.items, counts = out.counts;
    if (doc.project.rosterOrg && doc.project.rosterOrg !== r.org) {
      items.push({ level: 'bad', kind: 'org', text: orgMismatch(doc, r, where) });
      return out;
    }
    out.outside = outsideOf(doc, r);
    if (!doc.project.rosterOrg) return out;
    doc.members.forEach(function (m) {
      if (!m.ref) return;
      var p = roster.find(r, m.ref);
      if (!p) {
        items.push({ level: 'bad', kind: 'missing', text: '担当者「' + m.name + '」の名簿の ID（' + m.ref + '）の人が、名簿にいません。名簿の人は消さない決まりなので、名簿か計画を手で書き換えたおそれがあります。' });
        return;
      }
      if (p.name !== m.name) {
        counts.renamed++;
        // 直し方はコマンドと画面で違うので、文（text）に入れず hint に分ける（コマンドは text のあとに付ける）
        items.push({ level: 'warn', kind: 'renamed', text: '担当者「' + m.name + '」は、名簿では「' + p.name + '」です。', hint: 'roster import で名簿の名前に合わせられます。' });
      }
      // 退いた人は、終わっていない作業を担当しているときだけ知らせる（終わった作業の担当者として残すのはふつうのこと）
      if (p.retired && hasOpenWork(doc, m.id)) {
        counts.retired++;
        items.push({ level: 'warn', kind: 'retired', text: '担当者「' + p.name + '」は、名簿で退いています。担当している作業を、ほかの人に割り当て直すか確かめてください。' });
      }
    });
    return out;
  }

  /**
   * 名簿の見つかり方（source）から、計画に知らせることを作る。source が undefined なら名簿を探していないので何も返さない。
   * 名簿を使っていない計画で名簿がない・読めないときも、何も返さない。
   * -> { items, counts, outside }（compare と同じ形。kind は 'none'（名簿がない）/ 'unreadable'（読めない）/ 'copies'（衝突の写し）も使う）
   */
  function review(doc, source) {
    var empty = emptyResult();
    if (!source) return empty;
    var uses = usesRoster(doc), out;
    if (source.roster) out = compare(doc, source.roster, source.where);
    else if (!uses) out = empty;
    else if (source.reason) {
      out = { items: [{ level: source.oldServer ? 'info' : 'warn', kind: 'unreadable',
        text: sentence(source.reason) + '写した担当者が名簿と同じかを確かめられません。' }], counts: empty.counts, outside: [] };
    } else {
      out = { items: [{ level: 'warn', kind: 'none',
        text: 'この計画は名簿から担当者を写していますが、' + source.where + 'が見つかりません。写した担当者が名簿と同じかを確かめられません。' }], counts: empty.counts, outside: [] };
    }
    // 衝突の写しも、名簿を使っている計画にだけ知らせる（名簿と関係のない計画の check を落とさない）
    if (uses && source.copies && source.copies.length) {
      out = { items: out.items.concat([{ level: 'warn', kind: 'copies',
        text: '名簿の衝突の写し（' + source.copies.join('、') + '）があります。共有ドライブが、同時に書かれた名簿の片方を別のファイルに残したものです。'
          + '名簿を直す人が中身を見比べて名簿に入れ、写しを消してください。' }]), counts: out.counts, outside: out.outside };
    }
    return out;
  }

  /**
   * 名簿を取り込めない理由（source に名簿がないとき）。取り込めるなら null。画面とコマンドで同じ断り方にする
   */
  function unavailable(source) {
    if (!source) return '名簿を探していないので、取り込めません。';
    if (source.roster) return null;
    if (source.reason) return sentence(source.reason) + '取り込んでいません。';
    return source.where + 'が見つかりません。取り込んでいません（名簿は、計画を集めるフォルダの ' + roster.DIR + '/' + roster.FILE + ' に置きます）。';
  }

  /**
   * 名簿の形（scripts/plans.js の rosterState・共有サーバーの GET /api/roster が返す { roster, reason?, newer?, copies? }）を source にする。
   * where は名簿を探した場所の名詞句、quiet は読めなくても知らせにとどめるか（古い共有サーバーなど）
   */
  function sourceOf(state, where) {
    var copies = state && Array.isArray(state.copies) ? state.copies : [];
    if (state && state.roster) return { where: where, roster: state.roster, copies: copies };
    if (state && state.reason) return { where: where, reason: String(state.reason), newer: !!state.newer, oldServer: !!state.oldServer, copies: copies };
    return { where: where, copies: copies };
  }

  /** 名前の一覧（前後の空白を除き、空と重なりを落とす） */
  function nameList(xs) {
    var out = [];
    (xs || []).forEach(function (n) {
      var t = String(n == null ? '' : n).trim();
      if (t && out.indexOf(t) < 0) out.push(t);
    });
    return out;
  }

  /**
   * 名簿を取り込む（doc を書き換える）。
   * 写した人（ref のある担当者）の名前を名簿に合わせ（opts.sync === false なら合わせない）、指した名簿の人だけを担当者として写す。
   * opts: {
   *   add: [名前]   この計画に入れる名簿の人（退いていない人。もう写した人は何もしない）
   *   all: true     退いていない名簿の人をみな入れる
   *   link: [名前]  名簿と同じ名前の独自の担当者のうち、同じ人としてつなぐ人（その名簿の人を入れることにもなる）
   *   sync: false   写した人の名前を合わせない（画面で 1 人を入れるとき。名前は「名前を合わせる」で別に合わせる）
   * }
   * 計画の rosterOrg は、初めて誰かを写したとき（足した・つないだとき）に記録する。
   * -> { ok: true, added, renamed: [{ from, to }], retired, linked, missing, org }（名前の一覧。retired は名簿で退き、終わっていない作業を担当している人。org は初めて写した組織）
   *  | { ok: false, reason, conflicts?: [{ name, memberId, personId }] }（断ったときは doc を変えない）
   */
  function importRoster(doc, r, opts) {
    opts = opts || {};
    var link = nameList(opts.link), add = nameList(opts.add), sync = opts.sync !== false;
    if (doc.project.rosterOrg && doc.project.rosterOrg !== r.org) {
      return { ok: false, reason: orgMismatch(doc, r) + 'この計画には取り込みません。' };
    }
    // byRef: 名簿の人を写した担当者 / locals: この計画だけの担当者 / stale: 名簿にいない人を指す担当者（名前はそのまま残る）
    // copiedNames: 写した担当者の今の名前（名前を合わせないとき、足す人と重ならないかを見る）
    var byRef = {}, locals = {}, stale = {}, copiedNames = {}, missing = [];
    doc.members.forEach(function (m) {
      if (!m.ref) locals[m.name] = m;
      else if (roster.find(r, m.ref)) { byRef[m.ref] = m; copiedNames[m.name] = true; }
      else { stale[m.name] = m; missing.push(m.name); }
    });

    // 指した名前が、名簿の入れられる人か（つなぐ名前は、同じ名前の独自の担当者がいるかをあとで確かめる）
    var unknown = [], retiredPick = [];
    add.concat(link).forEach(function (n) {
      var p = roster.findByName(r, n);
      if (!p) { if (unknown.indexOf(n) < 0) unknown.push(n); } else if (p.retired && !byRef[p.id] && retiredPick.indexOf(n) < 0) retiredPick.push(n);
    });
    if (unknown.length) {
      return { ok: false, reason: '名簿に「' + unknown.join('」「') + '」はいません（名前は名簿のとおりに書きます）。取り込んでいません。' };
    }
    if (retiredPick.length) {
      return { ok: false, reason: '「' + retiredPick.join('」「') + '」は名簿で退いているので、この計画に入れられません。取り込んでいません。' };
    }
    var picked = {};
    add.concat(link).forEach(function (n) { picked[n] = true; });

    var renames = [], adds = [], links = [], conflicts = [], clashes = [], staleClashes = [], held = [], retired = [];
    r.people.forEach(function (p) {
      var m = byRef[p.id];
      if (m) {
        if (sync && m.name !== p.name) {
          // 名簿の名前に合わせると、名簿の人でない担当者と名前が重なる（同じ人なら担当者を 1 人にまとめる操作が要る）
          if (stale[p.name]) staleClashes.push(p.name);
          else if (locals[p.name]) clashes.push(p.name);
          else renames.push({ member: m, from: m.name, to: p.name });
        }
        if (p.retired && hasOpenWork(doc, m.id)) retired.push(p.name);
        return;
      }
      if (p.retired || !(opts.all || picked[p.name])) return; // 退いた人・指していない人は写さない
      var local = locals[p.name];
      if (stale[p.name]) staleClashes.push(p.name);
      else if (!sync && copiedNames[p.name]) held.push(p.name); // 名前を合わせていない写した人の今の名前と重なる
      else if (!local) adds.push(p);
      else if (link.indexOf(p.name) >= 0) links.push({ member: local, person: p });
      else conflicts.push({ name: p.name, memberId: local.id, personId: p.id });
    });

    var linkable = links.map(function (x) { return x.member.name; }).concat(conflicts.map(function (x) { return x.name; }));
    var stray = link.filter(function (n) { return linkable.indexOf(n) < 0; });
    if (stray.length) {
      return { ok: false, reason: '--link の「' + stray.join('」「') + '」は、名簿と同じ名前の独自の担当者ではありません。'
        + (linkable.length ? 'つなげるのは: ' + linkable.join('、') + '。' : 'つなげる担当者はいません。') + '取り込んでいません。' };
    }
    if (staleClashes.length) {
      // 名簿にいない ref の担当者は名簿から写した人として扱うので、member rename では名前を変えられない
      return { ok: false, reason: '名簿の「' + staleClashes.join('」「') + '」を、その名前で写せません（同じ名前の担当者が、名簿にいない人の ID を指しています）。'
        + 'check の問題（名簿にない ref）を先に片付けてください（その担当者を member remove で外すか、名簿か計画を直す）。取り込んでいません。' };
    }
    if (clashes.length) {
      return { ok: false, reason: '名簿の「' + clashes.join('」「') + '」を、その名前で写せません（この計画だけの担当者に、同じ名前の人がいます）。'
        + 'member rename で、その担当者の名前を変えてから取り込み直してください。取り込んでいません。' };
    }
    if (held.length) {
      return { ok: false, reason: '名簿の「' + held.join('」「') + '」を、その名前で写せません（名簿で名前が変わる前の、同じ名前の写した担当者がいます）。'
        + '先に、写した担当者の名前を名簿に合わせてください。取り込んでいません。' };
    }
    if (conflicts.length) {
      var names = conflicts.map(function (x) { return x.name; });
      return {
        ok: false, conflicts: conflicts,
        reason: '名簿と同じ名前の、この計画だけの担当者がいます: ' + names.join('、') + '。黙ってまとめずに止めました（取り込んでいません）。'
          + '同じ人なら --link <名前> を付けて取り込み直すと、名簿の人としてつなぎます（' + names.map(function (n) { return '--link ' + n; }).join(' ') + '）。'
          + '同じ名前の別の人なら、member rename で名前を変えてから取り込み直してください。'
      };
    }

    var org = null;
    if (!doc.project.rosterOrg && (adds.length || links.length)) { doc.project.rosterOrg = r.org; org = r.org; }
    // 名前の入れ替え（A↔B）でも途中で重ならないよう、写した担当者の名前は一度に置き換える
    renames.forEach(function (x) { x.member.name = x.to; });
    links.forEach(function (x) { x.member.ref = x.person.id; });
    adds.forEach(function (p) { doc.members.push({ id: project.nextId(doc.members, 'm'), name: p.name, ref: p.id }); });
    return {
      ok: true,
      added: adds.map(function (p) { return p.name; }),
      renamed: renames.map(function (x) { return { from: x.from, to: x.to }; }),
      retired: retired,
      linked: links.map(function (x) { return x.person.name; }),
      missing: missing,
      org: org
    };
  }

  /**
   * 名簿の人ごとの、この計画との関わり（画面の「名簿の人」の一覧で、入れる・外す・つなぐを出し分ける）。
   * -> { blocked: 理由 | null, people: [{ id, name, retired, memberId, assigned, open, clash, localId }] }（名簿の順）
   *   memberId: この人を写した担当者（いなければ null）。assigned: その担当者が担当する作業の数（外すと未定に戻る数）。
   *   open: その担当者が終わっていない作業を担当しているか
   *   clash: 写していない人を入れようとするとぶつかるもの。'local'（同じ名前の独自の担当者。localId がその人。同じ人ならつなぐ）/
   *          'stale'（同じ名前の担当者が名簿にいない人を指す）/ 'renamed'（名前を合わせていない写した担当者と同じ名前）/ null
   *   blocked: この名簿から入れられない理由（組織が違う）。そのときは people を空にする
   */
  function people(doc, r) {
    if (doc.project.rosterOrg && doc.project.rosterOrg !== r.org) return { blocked: orgMismatch(doc, r), people: [] };
    var byRef = {}, byName = {};
    doc.members.forEach(function (m) { byName[m.name] = m; if (m.ref) byRef[m.ref] = m; });
    function count(id) { return doc.tasks.filter(function (t) { return t.ownerId === id; }).length; }
    return {
      blocked: null,
      people: r.people.map(function (p) {
        var m = byRef[p.id] || null, same = m ? null : byName[p.name] || null;
        var clash = !same ? null : !same.ref ? 'local' : roster.find(r, same.ref) ? 'renamed' : 'stale';
        return {
          id: p.id, name: p.name, retired: p.retired, memberId: m ? m.id : null,
          assigned: m ? count(m.id) : 0, open: m ? hasOpenWork(doc, m.id) : false,
          clash: clash, localId: clash === 'local' ? same.id : null
        };
      })
    };
  }

  return {
    usesRoster: usesRoster, compare: compare, review: review, unavailable: unavailable, sourceOf: sourceOf,
    importRoster: importRoster, people: people
  };
});
