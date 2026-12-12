/*
 * アプリケーション層: 計画の画面で名簿を読み、見張る（写しの古さを確かめる・名簿の人を計画に入れる元）
 *
 * 名簿は読むだけ（直すのは名簿のエディタ）。読んだ名簿は、ドメイン層の roster-import.js の「名簿の見つかり方」（source）にして渡す。
 * - 共有サーバーにつないでいるときは、サーバーの名簿（配っている計画と同じフォルダの名簿）を読む。
 * - 手元のファイルと同期しているときは、利用者が選んだ名簿のファイルを読む。選んだ名簿はその計画（最近のファイルの id）と一緒に覚え、
 *   次にその計画を開いたら読み直す。読み直したページで許可が要るときは、利用者がボタンを押すまで待つ（reload）。
 *   覚えて読み直せないブラウザでは、選んだ中身を 1 回だけ読む（useText）。
 *   ファイルと同期していない計画で選んだ名簿は、その計画をファイルに保存して同期したとき（id が付いたとき）、
 *   その id に名簿を覚えていなければ、そのまま覚えて読み続ける。
 * - 開いたとき（start・refresh）と、同期と同じ間隔（既定 4 秒）で読み直す。ファイルは更新日時と大きさが変わったときだけ中身を読む（読み先が見る）。
 * - 見つかり方が変わったときだけ知らせる（subscribe）。
 *
 * 名簿の読み先（store。インフラ層の rosterReader.createRosterReader が満たす約束）:
 *   isSupported()                -> boolean  名簿のファイルを選んで覚え、読み直せるか
 *   pick()                       -> Promise<handle>  名簿のファイルを選ぶ（やめたら AbortError の失敗）
 *   open(handle, { ask })        -> Promise<reader>  読む許可を確かめる（ask なら尋ねる。許可がなければ e.permission の失敗）
 *     reader: { name, read() -> Promise<null | { text } | { error, missing }> }（null は前に読んだときから変わっていない）
 *   saved(planId)                -> Promise<handle | null>  その計画と一緒に覚えた名簿
 *   remember(planId, handle)     -> Promise<boolean>
 *   server()                     -> Promise<{ status, json? } | { error }>  共有サーバーの名簿（json は { roster, reason?, newer?, copies? }）
 * handle は中身を見ずに受け渡すだけ（名前 name だけ読む）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../domain/roster'), require('../domain/roster-import'));
  else (root.Toc = root.Toc || {}).rosterWatchService = factory(root.Toc.roster, root.Toc.rosterImport);
})(typeof self !== 'undefined' ? self : this, function (roster, rosterImport) {
  'use strict';

  var SERVER_WHERE = '共有サーバーが配っている計画と同じフォルダの名簿';

  function whereOf(name) { return '名簿「' + name + '」'; }

  /** 名簿の JSON（まだそろえていない）を見つかり方にする。extra: { copies } */
  function fromRaw(raw, where, extra) {
    try {
      return rosterImport.sourceOf(Object.assign({}, extra, { roster: roster.normalize(raw) }), where);
    } catch (e) {
      return rosterImport.sourceOf(Object.assign({}, extra, { reason: where + ': ' + e.message, newer: !!e.newer }), where);
    }
  }

  /** 読んだ文字列を見つかり方にする。{ source, raw }（raw は JSON として読めたときの中身） */
  function fromText(text, where) {
    var raw;
    try { raw = JSON.parse(text); } catch (e) {
      return { source: rosterImport.sourceOf({ reason: where + 'を JSON として読めません。' }, where), raw: undefined };
    }
    return { source: fromRaw(raw, where), raw: raw };
  }

  /** 読み手の結果（{ text } | { error, missing }）を見つかり方にする */
  function fromRead(r, name) {
    var where = whereOf(name);
    if (r.missing) return rosterImport.sourceOf({}, where);
    if (r.error !== undefined) return rosterImport.sourceOf({ reason: where + 'を読めません: ' + r.error }, where);
    return fromText(r.text, where).source;
  }

  /** 名簿でないファイルを選んだときの断り */
  function notRoster(name) {
    return '「' + name + '」は名簿ではありません。計画を集めるフォルダの ' + roster.DIR + '/' + roster.FILE + ' を選んでください。';
  }

  /**
   * @param {object} opts.sync   同期サービス（remoteInfo() で共有サーバーにつないでいるかを見る）
   * @param {object} opts.scope  このタブの内容がどのファイルのものか（file-scope。id() が最近のファイルの id）
   * @param {object} opts.store  名簿の読み先（上の約束）
   * @param {number} [opts.pollMs] 読み直す間隔（既定 4000。0 なら自分では読み直さない）
   */
  function createRosterWatchService(opts) {
    var sync = opts.sync, scope = opts.scope, store = opts.store;
    var pollMs = opts.pollMs == null ? 4000 : opts.pollMs;
    // mode: 'none'（名簿を読んでいない）/ 'file'（選んだファイルを読み直す）/ 'permission'（覚えた名簿を読むには許可が要る）/
    //       'once'（選んだ中身を 1 回だけ読んだ）/ 'server'（共有サーバーの名簿）
    var state = { mode: 'none', name: '', source: undefined, remembered: false };
    var reader = null, handle = null;
    var planId;        // 名簿を選び直す元にした計画（最近のファイルの id。まだ見ていなければ undefined）
    var generation = 0; // 読み先が変わるたびに進める（遅れて届いた古い読み先の結果を捨てるため）
    var listeners = [], timer = null, running = null;

    function key() { return JSON.stringify([state.mode, state.name, state.remembered, state.source]); }
    function set(patch) {
      var before = key();
      Object.assign(state, patch);
      if (key() !== before) listeners.slice().forEach(function (fn) { fn(status()); });
    }
    /** pollSeconds: 読み直す間隔（秒。画面の案内に出す。自分で読み直さないなら 0） */
    function status() { return { mode: state.mode, name: state.name, source: state.source, remembered: state.remembered, pollSeconds: pollMs / 1000 }; }

    /** 読み先を外す（計画が変わった・共有サーバーにつないだ） */
    function reset() {
      generation++;
      reader = null;
      handle = null;
      set({ mode: 'none', name: '', source: undefined, remembered: false });
    }

    function readFile() {
      var g = generation, rd = reader;
      return rd.read().then(function (r) {
        if (g !== generation || !r) return;
        set({ source: fromRead(r, rd.name) });
      });
    }

    /** その計画と一緒に覚えた名簿がなければ、今読んでいる名簿をその計画に覚えて読み続ける（ファイルに保存して同期したとき） */
    function carryTo(id) {
      var g = generation, h = handle;
      return store.saved(id).then(function (saved) {
        if (g !== generation) return;
        if (saved) return attachSaved(id);
        return store.remember(id, h).then(function (remembered) {
          if (g !== generation) return;
          set({ remembered: !!remembered });
          return readFile();
        });
      });
    }

    function readServer() {
      var g = generation;
      return store.server().then(function (r) {
        if (g !== generation) return;
        var src;
        if (r.error !== undefined) src = rosterImport.sourceOf({ reason: '共有サーバーから名簿を読めません: ' + r.error }, SERVER_WHERE);
        else if (r.status === 404) {
          src = rosterImport.sourceOf({ reason: '共有サーバーの版が古く、名簿を配っていません（サーバーのツールを最新にしてください）。', oldServer: true }, SERVER_WHERE);
        } else if (!r.json) src = rosterImport.sourceOf({ reason: '共有サーバーから名簿を読めませんでした（' + r.status + '）。' }, SERVER_WHERE);
        else if (!r.json.roster) src = rosterImport.sourceOf(r.json, SERVER_WHERE);
        // サーバーがそろえた名簿を、この画面でも確かめる（サーバーと画面の版が違うこともある）
        else src = fromRaw(r.json.roster, SERVER_WHERE, { copies: r.json.copies });
        set({ mode: 'server', name: '', source: src, remembered: false });
      });
    }

    /** 読み手 rd を使い始める（名前を出し、すぐ読む） */
    function use(rd, h, remembered) {
      generation++;
      reader = rd;
      handle = h;
      set({ mode: 'file', name: rd.name, source: undefined, remembered: remembered });
      return readFile();
    }

    /** その計画と一緒に覚えた名簿を読み始める（許可が要れば待つ） */
    function attachSaved(id) {
      reset();
      if (!id || !store.isSupported()) return Promise.resolve();
      var g = generation;
      return store.saved(id).then(function (h) {
        if (!h || g !== generation) return;
        return store.open(h, { ask: false }).then(function (rd) {
          if (g === generation) return use(rd, h, true);
        }, function (e) {
          if (g !== generation) return;
          handle = h;
          if (e && e.permission) set({ mode: 'permission', name: h.name, source: undefined, remembered: true });
          else set({ mode: 'file', name: h.name, source: rosterImport.sourceOf({ reason: whereOf(h.name) + 'を読めません: ' + (e && e.message) }, whereOf(h.name)), remembered: true });
        });
      });
    }

    /** 1 回分の見回り。読み先が変わっていれば選び直し、変わっていなければ読み直す */
    function tick() {
      if (running) return running;
      var info = sync.remoteInfo();
      var job;
      if (info && info.kind === 'server') {
        if (state.mode !== 'server') { reset(); planId = undefined; }
        job = readServer();
      } else {
        if (state.mode === 'server') reset();
        var id = scope.id() || null;
        if (id !== planId) {
          var carry = planId === null && id && state.mode === 'file' && reader && store.isSupported();
          planId = id;
          job = carry ? carryTo(id) : attachSaved(id);
        } else if (state.mode === 'file' && reader) job = readFile();
        else job = Promise.resolve();
      }
      running = job.catch(function () { /* 読めなかった回は次の見回りで読み直す */ }).then(function () { running = null; });
      return running;
    }

    var api = {
      /** 今の名簿の様子。{ mode, name, source, remembered }（source は roster-import.js の見つかり方。読んでいなければ undefined） */
      status: status,
      subscribe: function (fn) {
        listeners.push(fn);
        return function () { listeners = listeners.filter(function (l) { return l !== fn; }); };
      },
      /** 名簿のファイルを選んで覚え、読み直せるか（できなければ、画面はふつうのファイル選択で選んで useText に渡す） */
      canPick: function () { return store.isSupported(); },
      /** すぐ読み直す（窓を開いたとき） */
      refresh: tick,
      /** 見回りを始める（すぐ 1 回読む） */
      start: function () {
        if (!timer && pollMs > 0) timer = setInterval(tick, pollMs);
        return tick();
      },
      stop: function () { if (timer) { clearInterval(timer); timer = null; } },
      /**
       * 名簿のファイルを選んで読み、この計画と一緒に覚える（ファイルと同期していれば）。
       * -> { ok: true, name, remembered } | { ok: false, reason }（名簿でないファイルは使わない）。選ぶのをやめたら AbortError の失敗
       */
      choose: function () {
        return store.pick().then(function (h) {
          return store.open(h, { ask: true }).then(function (rd) {
            return rd.read().then(function (r) {
              if (r && r.text !== undefined) {
                var got = fromText(r.text, whereOf(rd.name));
                if (got.raw !== undefined && !roster.isRoster(got.raw)) return { ok: false, reason: notRoster(rd.name) };
              }
              var info = sync.remoteInfo();
              if (info && info.kind === 'server') return { ok: false, reason: '共有サーバーにつないでいる間は、サーバーの名簿を読みます。' };
              var id = scope.id() || null;
              planId = id;
              var remembering = id ? store.remember(id, h) : Promise.resolve(false);
              return remembering.then(function (remembered) {
                // 初めに読んだ中身をそのまま使う（読み手は同じ中身をもう一度は返さない）
                generation++;
                reader = rd;
                handle = h;
                set({ mode: 'file', name: rd.name, remembered: !!remembered, source: r ? fromRead(r, rd.name) : undefined });
                return { ok: true, name: rd.name, remembered: !!remembered };
              });
            });
          });
        });
      },
      /** 覚えた名簿を、許可を尋ねて読み直す（利用者がボタンを押したときに呼ぶ）。-> { ok, reason? } */
      reload: function () {
        if (!handle) return Promise.resolve({ ok: false, reason: '読み直す名簿がありません。名簿を選んでください。' });
        var h = handle, remembered = state.remembered;
        return store.open(h, { ask: true }).then(function (rd) {
          return use(rd, h, remembered).then(function () { return { ok: true, name: rd.name }; });
        }, function (e) { return { ok: false, reason: e && e.message || String(e) }; });
      },
      /** ふつうのファイル選択で選んだ中身を 1 回だけ読む（覚えない）。-> { ok, reason? } */
      useText: function (name, text) {
        var got = fromText(text, whereOf(name));
        if (got.raw !== undefined && !roster.isRoster(got.raw)) return { ok: false, reason: notRoster(name) };
        generation++;
        reader = null;
        handle = null;
        set({ mode: 'once', name: name, source: got.source, remembered: false });
        return { ok: true, name: name };
      }
    };
    return api;
  }

  return { createRosterWatchService: createRosterWatchService };
});
