/*
 * 表示層: お知らせ（トースト）、お知らせ帯、ダイアログ
 *
 * お知らせ帯は 1 つだけ。急がない知らせ（opts.later、新しい版の知らせなど）は、ほかの知らせ（保存の衝突、
 * 新しい形式のデータ、初回の案内など）を消さないように、それが閉じられるまで待たせる。
 * 急がない知らせを出している間にほかの知らせが来たら、そちらを出し、閉じられたら急がない知らせに戻す。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./format'));
  else (root.Toc = root.Toc || {}).shell = factory(root.Toc.format);
})(typeof self !== 'undefined' ? self : this, function (fmt) {
  'use strict';

  function createShell(doc) {
    var toastEl = doc.getElementById('toast'), toastTimer = null;
    var bannerEl = doc.getElementById('banner'), bannerHandler = null;
    var shown = null, waiting = null; // 出している知らせ、待たせている急がない知らせ
    var modal = doc.getElementById('modal'), modalHandler = null;
    var esc = fmt.esc;

    bannerEl.addEventListener('click', function (e) {
      var b = e.target.closest('[data-banner]');
      if (b && bannerHandler) bannerHandler(b.dataset.banner);
    });
    modal.addEventListener('click', function (e) {
      if (e.target === modal) { closeModal(); return; }
      var b = e.target.closest('[data-m]');
      if (b && modalHandler) modalHandler(b.dataset.m, b);
    });

    function showBanner(b) {
      bannerEl.className = 'banner' + (b.kind ? ' ' + b.kind : '');
      bannerEl.innerHTML = '<span class="grow">' + esc(b.text) + '</span>' + b.actions.map(function (a) {
        return '<button type="button" class="btn small" data-banner="' + a[0] + '">' + esc(a[1]) + '</button>';
      }).join('');
      bannerEl.hidden = false;
      bannerHandler = b.onAction;
      shown = b;
    }

    function closeModal() {
      modal.hidden = true;
      doc.getElementById('modalBody').innerHTML = '';
      modalHandler = null;
    }

    return {
      toast: function (msg) {
        toastEl.textContent = msg;
        toastEl.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { toastEl.hidden = true; }, 3400);
      },
      /** actions: [[id, ラベル], ...]、onAction(id)。opts.later: 急がない知らせ（ほかの知らせが閉じられるまで待つ） */
      banner: function (kind, text, actions, onAction, opts) {
        var b = { kind: kind, text: text, actions: actions, onAction: onAction, later: !!(opts && opts.later) };
        var busy = shown && !bannerEl.hidden;
        if (b.later && busy && !shown.later) { waiting = b; return; }
        if (!b.later && busy && shown.later) waiting = shown;
        showBanner(b);
      },
      /** 今の知らせを閉じる。待たせていた急がない知らせがあれば、それを出す */
      hideBanner: function () {
        bannerEl.hidden = true;
        bannerHandler = null;
        shown = null;
        if (waiting) { var w = waiting; waiting = null; showBanner(w); }
      },
      /** html の中の [data-m] ボタンが押されると onAction(m, button) */
      openModal: function (title, html, onAction) {
        doc.getElementById('modalTitle').textContent = title;
        doc.getElementById('modalBody').innerHTML = html;
        modal.hidden = false;
        modalHandler = onAction;
      },
      closeModal: closeModal,
      isModalOpen: function () { return !modal.hidden; }
    };
  }

  return { createShell: createShell };
});
