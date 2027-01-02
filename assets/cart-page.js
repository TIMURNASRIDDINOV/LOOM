/* ================================================================
   LOOM — cart page (cart.html, the Savat tab). PRD-216, LOOM-323.

   Data and API calls come from assets/cart.js (window.LOOM_CART);
   this file only draws the page. Lines: garment thumb, name, design
   summary, price, quantity, edit (configurator.html?item=ID), remove.
   Totals: items, delivery and the payable total from the server cart.
   Phone: an action bar with the total replaces the bottom nav while
   the cart has items. Telegram: the visible CTA is the MainButton.
   No login needed to look: without a session the cart is empty, and
   login is asked at checkout.
================================================================ */
'use strict';
(function () {
  var C = window.LOOM_CART;
  if (!C) return;

  function t(key, fallback) {
    try {
      var s = window.LOOM_I18N && window.LOOM_I18N.t(key);
      return s && s !== key ? s : fallback;
    } catch (e) { return fallback; }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function som(n) {
    try { if (window.LOOM_I18N && window.LOOM_I18N.formatPrice) return window.LOOM_I18N.formatPrice(n); } catch (e) { /* fall through */ }
    return new Intl.NumberFormat('ru-RU').format(n || 0) + ' so‘m';
  }
  function $(id) { return document.getElementById(id); }
  var P = {
    shirt: 'M8 4l-5 3 2 4 2-1v10h10V10l2 1 2-4-5-3a4 4 0 01-8 0z',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
    heart: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.3a4.3 4.3 0 017.5 2.5C19.5 15.4 12 20 12 20z',
  };
  function ic(n) { return '<svg class="atl-ic atl-ic-s" viewBox="0 0 24 24" aria-hidden="true"><path d="' + P[n] + '"/></svg>'; }
  function hasDesign(item) {
    try { return !JSON.parse(item.design_json || '{}').plain; } catch (e) { return true; }
  }
  function count(s) { return s.items.reduce(function (n, i) { return n + (i.quantity || 1); }, 0); }

  /* One line for both layouts (cart.html grid areas). Phone, canvas
     L501: picture, name, line price, size · colour, "Dizaynni tahrirlash ›"
     for an own design, and a pill − n + on the right; − at 1 takes the
     line out (Undo in the toast). Desktop, canvas W107: the same plus
     Sevimlilarga (LOOM_FAV: data-fav, signed out → its sign-in toast) and
     O‘chirish next to − n +, line price top right. */
  function line(it) {
    var meta = C.summarize(it.design_json).join(' · ');
    var F = window.LOOM_FAV;
    var off = it.unavailable;
    var edit = hasDesign(it) && !off
      ? '<a class="cp-ed" href="configurator.html?item=' + encodeURIComponent(it.id) + '">' + ic('edit') + esc(t('atl.cart.editDesign', 'Dizaynni tahrirlash')) + '</a>'
      : '';
    var fav = F && it.product_id
      ? '<button type="button" class="atl-cart-act" data-fav="product:' + esc(it.product_id) + '" aria-pressed="' + F.on('product', it.product_id) + '">' + ic('heart') + esc(t('atl.cart.toFav', 'Sevimlilarga')) + '</button>'
      : '';
    return '<div class="atl-row atl-cart-row' + (off ? ' is-off' : '') + '" data-id="' + esc(it.id) + '">' +
        '<span class="atl-cv atl-thumb">' + ic('shirt') + '<img alt="" loading="lazy" decoding="async" style="display:none"></span>' +
        '<b class="cp-nm">' + esc(C.productName(it)) + '</b>' +
        '<b class="cp-pr atl-num" data-price></b>' +
        (meta ? '<i class="cp-mt">' + esc(meta) + '</i>' : '') +
        edit +
        (off ? '<span class="cp-off"><span class="atl-warn">' + esc(t('atl.cart.off', 'Endi sotuvda yo‘q. Buyurtma berish uchun uni o‘chiring.')) + '</span>' +
          '<button type="button" class="atl-btn" data-act="del" data-cp-off>' + esc(t('atl.cart.remove', 'O‘chirish')) + '</button></span></div>' :
        '<span class="atl-cart-ctl">' +
          '<span class="atl-qty" role="group" aria-label="' + esc(C.productName(it)) + '">' +
            '<button type="button" data-act="dec">−</button>' +
            '<output aria-live="polite" data-qty></output>' +
            '<button type="button" data-act="inc" aria-label="' + esc(t('atl.cart.inc', 'Ko‘paytirish')) + '">+</button>' +
          '</span>' +
          fav +
          '<button type="button" class="atl-cart-act" data-act="del">' + ic('trash') + esc(t('atl.cart.remove', 'O‘chirish')) + '</button>' +
        '</span>' +
      '</div>');
  }

  var drawnIds = null, drawnLang = null;
  function render() {
    var s = C.state;
    var items = s.items || [];
    $('cp-loading').hidden = true;
    $('cp-error').hidden = !s.failed;
    $('cp-empty').hidden = !!s.failed || items.length > 0;
    $('cp-filled').hidden = !items.length;
    $('cp-bar').hidden = !items.length;
    document.body.classList.toggle('atl-abar-on', items.length > 0);
    // Telegram MainButton follows the visible main action
    $('cp-cta').toggleAttribute('data-tma-main', items.length > 0);
    $('cp-empty-cta').toggleAttribute('data-tma-main', !items.length && !s.failed);

    var n = count(s);
    var h = document.querySelector('.atl-mbar h1');
    var title = n ? t('atl.cart.titleN', 'Savat · {n}').replace('{n}', n) : t('atl.cart.title', 'Savat');
    if (h) h.textContent = title;
    paintMore(items.length);
    var h1 = $('cp-h1');
    if (h1) {
      h1.removeAttribute('data-i18n');
      h1.hidden = !items.length && !s.failed;
      h1.innerHTML = esc(t('atl.cart.title', 'Savat')) + (n ? ' <span>' + esc(t('atl.cart.nItems', '{n} ta mahsulot').replace('{n}', n)) + '</span>' : '');
    }
    document.title = 'LOOM — ' + t('atl.cart.title', 'Savat');
    if (!items.length) { drawnIds = null; return; }

    // Rebuild the list only when the lines change; quantity updates patch
    // in place so focus stays on the +/− button.
    var lang = window.LOOM_I18N && window.LOOM_I18N.getLang ? window.LOOM_I18N.getLang() : '';
    var ids = items.map(function (i) { return i.id + (i.unavailable ? '!' : ''); }).join(',');
    var box = $('cp-items');
    if (ids !== drawnIds || lang !== drawnLang) {
      box.innerHTML = items.map(line).join('');
      items.forEach(function (it) {
        var img = box.querySelector('[data-id="' + it.id + '"] img');
        if (!img) return;
        img.addEventListener('load', function () { var svg = img.previousElementSibling; if (svg) svg.remove(); }, { once: true });
        C.thumbInto(img, it);
      });
      drawnIds = ids; drawnLang = lang;
    }
    items.forEach(function (it) {
      var row = box.querySelector('[data-id="' + it.id + '"]');
      if (!row) return;
      row.querySelector('[data-price]').textContent = som(it.unit_price * it.quantity);
      if (it.unavailable) return; // no stepper, only Remove
      row.querySelector('[data-qty]').textContent = it.quantity;
      // − at 1 takes the line out (canvas L501), so it says so
      row.querySelector('[data-act="dec"]').setAttribute('aria-label', it.quantity <= 1 ? t('atl.cart.remove', 'O‘chirish') : t('atl.cart.dec', 'Kamaytirish'));
      row.querySelector('[data-act="inc"]').disabled = it.quantity >= 99;
    });
    var delivery = s.delivery || 0;
    $('cp-ship').textContent = t('atl.prod.delivery', 'Yetkazish {amount}').replace('{amount}', som(C.deliveryFee())) + '.';
    $('cp-ship-pay').textContent = t('atl.prod.deliverySub', 'Toshkentda ishlab chiqarishdan keyin 2–4 ish kuni') + '.';
    $('cp-ship-m').textContent = title;
    $('cp-sub-l').textContent = $('cp-sub-l-m').textContent = t('atl.cart.itemsN', 'Mahsulotlar · {n} ta').replace('{n}', n);
    // with an unsold line the server refuses the whole order
    var hold = items.some(function (i) { return i.unavailable; });
    [$('cp-cta'), document.querySelector('.cp-bar-go')].forEach(function (a) {
      if (hold) a.setAttribute('aria-disabled', 'true'); else a.removeAttribute('aria-disabled');
    });
    var payable = typeof s.payable === 'number' ? s.payable : (s.total || 0) + delivery;
    $('cp-sub').textContent = $('cp-sub-m').textContent = som(s.total || 0);
    $('cp-deliv').textContent = $('cp-deliv-m').textContent = som(delivery);
    $('cp-total').textContent = $('cp-total-m').textContent = som(payable);
    $('cp-bar-total').textContent = som(payable);
    var sr = document.querySelector('[data-cp-sr]');
    if (sr) sr.textContent = ' · ' + som(payable);
  }

  /* "Bunga ham qarang" under the cart (L501 / W107); the empty cart
     (W107c, desktop only) shows the same garments under "Ko‘p sotiladi". */
  var moreFor = null;
  function paintMore(n) {
    var box = $('cp-more');
    if (!box || !C.more) return;
    var full = n > 0;
    box.classList.toggle('atl-only-d', !full);
    if (moreFor === full && box.childElementCount) return;
    moreFor = full;
    C.more(box, full
      ? { sub: t('atl.more.oneFee', 'Bitta buyurtmada — yetkazish bir marta, {fee}').replace('{fee}', som(C.deliveryFee())) }
      : { title: t('atl.more.hot', 'Ko‘p sotiladi') });
  }

  function boot() {
    if (window.LOOM_FAV) window.LOOM_FAV.load();
    $('cp-items').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-act]');
      if (!b || b.disabled) return;
      var id = b.closest('[data-id]').getAttribute('data-id');
      var it = C.state.items.find(function (i) { return String(i.id) === id; });
      if (!it) return;
      var act = b.getAttribute('data-act');
      if (act === 'del' || (act === 'dec' && it.quantity <= 1)) {
        b.disabled = true;
        // gone at once, sent after 5 s unless Undo (cart.js, LOOM-382)
        (C.removeLater || C.remove)(it.id).then(function () {
          // the line is gone: keep keyboard focus on the page, not on <body>
          var next = Array.prototype.filter.call(document.querySelectorAll('#cp-items button, #cp-empty-cta'), function (x) { return x.offsetParent; })[0];
          if (next) next.focus({ preventScroll: true });
        });
      } else {
        C.setQty(it.id, it.quantity + (act === 'inc' ? 1 : -1));
      }
    });
    var reload = document.querySelector('[data-cp-reload]');
    if (reload) reload.addEventListener('click', function () { location.reload(); });
    window.addEventListener('loom:cart', render);
    window.addEventListener('loom:langchange', function () { drawnLang = null; moreFor = null; render(); });
    C.load();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
