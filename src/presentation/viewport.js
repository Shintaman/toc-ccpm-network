/*
 * 表示層: SVG の表示位置（ドラッグで移動、Ctrl+ホイールで拡大縮小、全体表示）
 * 表示（ネットワーク・日程）ごとに位置を覚えておく。クリック（動かさずに離した）は onTap に渡す。
 */
(function (root) {
  'use strict';

  function createViewport(svg, layer, stage, onTap) {
    var views = {}, current = 'network', bounds = null, drag = null;

    function vp() { return views[current] || (views[current] = { x: 0, y: 0, k: 1, fresh: true }); }
    function apply() {
      var v = vp();
      layer.setAttribute('transform', 'translate(' + v.x + ' ' + v.y + ') scale(' + v.k + ')');
    }
    function fit() {
      var W = stage.clientWidth, H = stage.clientHeight;
      if (!bounds || !W || !H) return;
      var b = bounds, v = vp();
      var k = Math.min(1.1, (W - 24) / b.w, (H - 40) / b.h);
      k = Math.max(current !== 'network' ? 0.6 : 0.72, k); // 文字が読める大きさは保つ
      v.k = k;
      v.x = Math.max(12, (W - b.w * k) / 2);
      v.y = Math.max(4, (H - 30 - b.h * k) / 2);
      if (b.w * k > W) v.x = current !== 'network' ? 12 : W - b.w * k - 12; // 収まらなければゴール側を見せる
      if (b.h * k > H - 30) v.y = 4;
      v.fresh = false;
      apply();
    }
    function zoomAt(f, cx, cy) {
      var v = vp(), k = Math.max(0.2, Math.min(2.5, v.k * f));
      v.x = cx - (cx - v.x) * (k / v.k);
      v.y = cy - (cy - v.y) * (k / v.k);
      v.k = k;
      apply();
    }

    svg.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      var v = vp();
      drag = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false, target: e.target, id: e.pointerId };
    });
    svg.addEventListener('pointermove', function (e) {
      if (!drag || drag.id !== e.pointerId) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > 5) {
        drag.moved = true;
        svg.classList.add('panning');
        try { svg.setPointerCapture(e.pointerId); } catch (err) { /* 古いブラウザ */ }
      }
      if (drag.moved) {
        var v = vp();
        v.x = drag.vx + dx;
        v.y = drag.vy + dy;
        apply();
      }
    });
    function end(e) {
      if (!drag || drag.id !== e.pointerId) return;
      var d = drag;
      drag = null;
      svg.classList.remove('panning');
      if (!d.moved && e.type === 'pointerup') onTap(d.target);
    }
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.addEventListener('wheel', function (e) {
      e.preventDefault();
      var rect = svg.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - rect.left, e.clientY - rect.top);
      } else {
        var v = vp();
        v.x -= e.shiftKey ? e.deltaY : e.deltaX;
        v.y -= e.shiftKey ? 0 : e.deltaY;
        apply();
      }
    }, { passive: false });

    return {
      /** 描き直した内容の大きさを伝える。初めて見る表示なら全体表示にする。 */
      show: function (name, newBounds, forceFit) {
        current = name;
        bounds = newBounds;
        if (forceFit || vp().fresh) fit(); else apply();
      },
      fit: fit,
      zoom: function (f) { zoomAt(f, stage.clientWidth / 2, stage.clientHeight / 2); },
      isDragging: function () { return !!drag; },
      /** 図の中の矩形が画面外なら、中央に来るように動かす */
      reveal: function (x, y, w, h) {
        var v = vp(), W = stage.clientWidth, H = stage.clientHeight;
        var sx = v.x + x * v.k, sy = v.y + y * v.k;
        if (sx < 30 || sy < 10 || sx + w * v.k > W - 10 || sy + h * v.k > H - 30) {
          v.x = W / 2 - (x + w / 2) * v.k;
          v.y = H / 2 - (y + h / 2) * v.k;
          apply();
        }
      },
      reapply: apply
    };
  }

  (root.Toc = root.Toc || {}).viewport = { createViewport: createViewport };
})(typeof self !== 'undefined' ? self : this);
