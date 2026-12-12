/*
 * 表示層: 「担当者と名簿…」の窓（ファイルのメニューから開く）と、右のパネルに出す名簿の知らせ
 *
 * HTML を組み立てて返すだけ。入力の扱いはコントローラー、規則はドメイン層（members.js・roster-import.js）、
 * 名簿を読むのはアプリケーション層の roster-watch-service.js（その様子 status を受け取る）。
 * 窓の中:
 * - 担当者: 名前の変更・並べ替え・削除・追加。名簿から写した人には印を付け、名前を変えられないようにする
 * - 名簿: 選ぶ（編集のときだけ）・読み直す（許可が要るとき）と、名簿のエディタの案内（リンクは付けない。Pages・共有サーバーでは配っていないため）
 * - 名簿との違い（roster-import.js の review）と、写した人の名前を名簿に合わせる操作
 * - 名簿の人: この計画に入れる・外す・同じ名前の独自の担当者を同じ人としてつなぐ（roster-import.js の people）
 * 見るだけ（閲覧モード）では、担当者の欄を止め、名簿は違いの一覧だけを出す（入れる・外す・名前を合わせる・選ぶを出さない）。
 * 名前の違う独自の担当者を名簿の人につなぐ操作（計画の #50）は、担当者の欄の独自の担当者の行に足す。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../domain/members'), require('../domain/roster'), require('../domain/roster-import'), require('./format'));
  } else {
    var T = root.Toc;
    T.membersWindow = factory(T.members, T.roster, T.rosterImport, T.format);
  }
})(typeof self !== 'undefined' ? self : this, function (members, roster, rosterImport, fmt) {
  'use strict';

  var esc = fmt.esc;
  var EDITOR_NOTE = '名簿を直すときは、名簿のエディタ（resources.html）で直します。';

  function btn(m, label, extra) {
    extra = extra || {};
    return '<button type="button" class="btn small' + (extra.cls ? ' ' + extra.cls : '') + '" data-m="' + m + '"' +
      (extra.id ? ' data-id="' + esc(extra.id) + '"' : '') + (extra.title ? ' title="' + esc(extra.title) + '"' : '') + '>' + esc(label) + '</button>';
  }

  /** 担当者の一覧と管理（名前の変更・並べ替え・削除・追加）。ro なら入力欄とボタンを止める */
  function membersSection(doc, ro) {
    var off = ro ? ' disabled' : '';
    var h = '<section class="pn-sec"><h3>担当者</h3>';
    if (doc.members.length) {
      h += '<ul class="members">' + doc.members.map(function (m, i) {
        var n = members.assignedCount(doc, m.id), fromRoster = members.fromRoster(m);
        // 名簿から写した人は名前を変えない（ドメインの members.rename も断る）。読むだけの欄にして印を付ける
        // 名前の違う独自の担当者を名簿の人につなぐ操作（#50）は、独自の担当者（!fromRoster）の行に足す
        return '<li' + (fromRoster ? ' class="from-roster"' : '') + '><input class="m-name" data-member="' + esc(m.id) + '" value="' + esc(m.name) + '" aria-label="担当者の名前" autocomplete="off"' +
          (fromRoster ? ' readonly title="名簿から写した人です。名前は名簿で変えます。"' : '') + off + '>' +
          (fromRoster ? '<span class="chip roster-mark" title="名簿から写した人">名簿</span>' : '') +
          '<span class="m-count num" title="担当しているタスク">' + n + '件</span>' +
          '<button type="button" class="x" data-m="memberUp" data-id="' + esc(m.id) + '" aria-label="上へ" title="上へ"' + (i === 0 || ro ? ' disabled' : '') + '>↑</button>' +
          '<button type="button" class="x del" data-m="memberDel" data-id="' + esc(m.id) + '" aria-label="' + esc(m.name) + 'をこの計画から外す" title="この計画から外す"' + off + '>×</button></li>';
      }).join('') + '</ul>';
    } else {
      h += '<p class="help">まだ登録されていません。担当者を登録すると、同じ人の作業が重ならないように日程を組みます。</p>';
    }
    if (!ro) {
      h += '<div class="inline-add"><input id="mw-new" placeholder="名前を入力して追加（この計画だけの担当者）" aria-label="追加する担当者の名前" autocomplete="off">' +
        btn('memberAdd', '追加') + '</div>';
    }
    h += '<p class="help">名前を変えると、担当しているタスクにもそのまま反映されます。外した人の担当は「未定」に戻ります。「名簿」の印の人は名簿から写した人で、名前は名簿で変えます。</p></section>';
    return h;
  }

  /** 名簿の様子（どれを読んでいるか）と、選ぶ・読み直すボタン */
  function sourceLine(doc, st, ro) {
    // 読み直す間隔は見張り（roster-watch-service）が決める
    var every = st.pollSeconds ? 'を、' + st.pollSeconds + ' 秒ごとに読み直しています。' : 'を読んでいます。', h = '';
    if (st.mode === 'server') h += '<p>' + esc('共有サーバーが配っている計画と同じフォルダの名簿' + every) + '</p>';
    else if (st.mode === 'file') {
      h += '<p>名簿「<b>' + esc(st.name) + '</b>」' + esc(every) +
        (st.remembered ? 'この計画と一緒に覚えているので、次にこの計画を開いたときも読み直します。' : '') + '</p>';
    } else if (st.mode === 'once') {
      h += '<p>名簿「<b>' + esc(st.name) + '</b>」を読みました。このブラウザでは読み直せないので、名簿が変わったら選び直してください（Chrome・Edge なら覚えて読み直します）。</p>';
    } else if (st.mode === 'permission') {
      h += '<p>この計画と一緒に覚えた名簿「<b>' + esc(st.name) + '</b>」を読むには、許可が要ります。</p>' +
        '<div class="btn-row">' + btn('rosterReload', '名簿を読み直す', { cls: 'primary' }) + '</div>';
    } else {
      h += '<p class="help">' + (rosterImport.usesRoster(doc) ? '名簿を選ぶと写しの古さを確かめられます。' : '名簿を選ぶと、名簿の人をこの計画に入れられます。') + '</p>';
    }
    if (!ro && st.mode !== 'server') {
      h += '<div class="btn-row">' + btn('rosterPick', st.mode === 'none' || st.mode === 'permission' ? '名簿を選ぶ…' : '名簿を選び直す…') + '</div>';
    }
    h += '<p class="help">名簿は、計画を集めるフォルダの ' + esc(roster.DIR + '/' + roster.FILE) + ' です。' + esc(EDITOR_NOTE) + '</p>';
    return h;
  }

  /** 名簿との違い（重さは check と同じ）と、写した人の名前を合わせる操作 */
  function diffSection(doc, st, ro) {
    var rv = rosterImport.review(doc, st.source);
    if (!rv.items.length) {
      return st.source && st.source.roster && rosterImport.usesRoster(doc) ? '<p class="help">名簿との違いはありません。</p>' : '';
    }
    var h = '<ul class="warns">' + rv.items.map(function (x) { return '<li class="' + x.level + '">' + esc(x.text) + '</li>'; }).join('') + '</ul>';
    if (rv.counts.renamed && !ro) {
      h += '<div class="btn-row">' + btn('rosterSync', '名前を名簿に合わせる', { title: '名簿から写した担当者の名前を、名簿の名前にします（元に戻すで戻せます）' }) + '</div>';
    }
    return h;
  }

  /** 名簿の人ごとの、入れる・外す・つなぐ。confirm: 外すのを確かめている人の ID */
  function peopleSection(doc, st, confirm) {
    var r = st.source && st.source.roster;
    if (!r) return '';
    var v = rosterImport.people(doc, r);
    if (v.blocked) return ''; // 組織が違うことは違いの一覧に出ている
    if (!v.people.length) return '<p class="help">名簿に人がいません。</p>';
    return '<h4>名簿の人</h4><ul class="roster-people">' + v.people.map(function (p) {
      var name = '<span class="rp-name">' + esc(p.name) + '</span>' + (p.retired ? '<span class="chip">退いた</span>' : '');
      var state, act = '';
      if (p.memberId) {
        state = 'この計画にいます' + (p.assigned ? '（担当 ' + p.assigned + ' 件）' : '');
        if (confirm === p.id) {
          act = '<span class="rp-confirm">外すと、担当している ' + p.assigned + ' 件が「未定」に戻ります。</span>' +
            btn('rosterRemoveYes', '外す', { id: p.id, cls: 'danger' }) + btn('rosterRemoveNo', 'やめる', { id: p.id });
        } else act = btn('rosterRemove', 'この計画から外す', { id: p.id });
      } else if (p.retired) {
        state = '名簿で退いています';
      } else if (p.clash === 'local') {
        state = '同じ名前の、この計画だけの担当者がいます。同じ人ならつなぎます（担当はそのまま）。別の人なら、上の担当者の名前を変えてから入れてください。';
        act = btn('rosterLink', '同じ人としてつなぐ', { id: p.id });
      } else if (p.clash === 'renamed') {
        state = '名前を名簿に合わせていない担当者と、名前が重なります。先に「名前を名簿に合わせる」を押してください。';
      } else if (p.clash === 'stale') {
        state = '同じ名前の担当者が、名簿にいない人を指しています。その担当者を外すか、名簿か計画を直してください。';
      } else {
        state = 'この計画にいません';
        act = btn('rosterAdd', 'この計画に入れる', { id: p.id, cls: 'primary' });
      }
      return '<li' + (p.memberId ? ' class="in"' : '') + '><div class="rp-main">' + name + '<span class="rp-state">' + esc(state) + '</span></div>' +
        (act ? '<div class="rp-act">' + act + '</div>' : '') + '</li>';
    }).join('') + '</ul>' +
      '<p class="help">入れた人は、名簿の名前のまま担当者になります。入れる・外す・名前を合わせるは、どれも「元に戻す」で戻せます。</p>';
  }

  /**
   * 窓の中身。st: roster-watch-service の status()、opts: { readOnly, confirm }（confirm: 外すのを確かめている名簿の人の ID）
   */
  function render(doc, st, opts) {
    opts = opts || {};
    var ro = !!opts.readOnly;
    st = st || { mode: 'none', source: undefined };
    var h = '<div class="members-win">';
    if (ro) h += '<p class="pn-mode">' + esc(opts.viewOnlyNote || '閲覧モードです。変更するには右上の「編集」に切り替えてください。') + '</p>';
    h += membersSection(doc, ro);
    h += '<section class="pn-sec"><h3>名簿</h3>' + sourceLine(doc, st, ro) + diffSection(doc, st, ro) + (ro ? '' : peopleSection(doc, st, opts.confirm)) + '</section>';
    return h + '</div>';
  }

  /**
   * 何も選んでいないときのパネルの「気になる点」に出す 1 行。なければ null。
   * -> { level, text, cmd, label }（cmd: 押したときのコマンド。'members' は窓を開く、'rosterReload' は名簿を読み直す）
   */
  function note(doc, st) {
    st = st || { mode: 'none' };
    var rv = rosterImport.review(doc, st.source);
    var items = rv.items.filter(function (x) { return x.level !== 'info'; });
    if (items.length) {
      var bad = items.some(function (x) { return x.level === 'bad'; });
      return { level: bad ? 'bad' : 'warn', text: '名簿との違いが ' + items.length + ' 件あります。', cmd: 'members', label: '窓を開く' };
    }
    if (st.source || !rosterImport.usesRoster(doc)) return null;
    if (st.mode === 'permission') {
      return { level: 'info', text: '名簿「' + st.name + '」を読み直すと、写しの古さを確かめられます。', cmd: 'rosterReload', label: '名簿を読み直す' };
    }
    return { level: 'info', text: '名簿を選ぶと写しの古さを確かめられます。', cmd: 'members', label: '窓を開く' };
  }

  /** 名簿の人の ID から、名簿の人（なければ null） */
  function person(st, id) {
    var r = st && st.source && st.source.roster;
    return r ? roster.find(r, id) : null;
  }

  return { render: render, note: note, person: person, EDITOR_NOTE: EDITOR_NOTE };
});
