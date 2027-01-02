/* ================================================================
   LOOM — product page (product.html?slug=…, Atelye skin; redesign
   PR 5: canvas L301–L308 phone, W104 desktop).

   GET /api/products/:slug → name, live price, colours, sizes (none
   pre-selected: Tim's rule) and a gallery of the garment (front and
   back pictures, tinted to the chosen colour).
     Gallery   native scroll-snap (touch follows the finger, a mouse
               drags it), dots on the phone, thumbs on desktop. A tap
               opens the viewer: swipe between pictures, pinch or
               double-tap to zoom, drag to pan, swipe down to close.
     Size      radios; the size chart is a bottom sheet (LOOM_SHEET
               drag on the phone, a centred dialog on desktop).
     Cart      "Savatga" adds the plain garment (POST /api/cart through
               LOOM_CART). Without a size the size row shakes and says
               "O‘lchamni tanlang". A cart line with the same product,
               colour and size turns the button into − n + (LOOM_CART
               setQty / remove), so the page follows the cart.
     Design    phone: "Dizayn qo‘shasizmi?" → configurator / ready
               designs of this garment type. Desktop: Dizayn qo‘shish
               next to Savatga (W104).
     Added     desktop: the cart drawer opens on the added line
               (W107b); phone: toast "Savatga qo‘shildi · M, Oq".
     More      desktop: "Bunga ham qarang", other live garments
               (LOOM_CART.more).
   Telegram: the add button carries data-tma-main (shell.js puts it on
   the MainButton); once the size is in the cart the MainButton goes
   to the cart. Favourites heart (LOOM-388, assets/fav.js) sits on
   the picture's top-right corner.
   Not on sale or unknown slug (the API answers 404 to both) → a short
   message and the garments that are on sale.
================================================================ */
'use strict';
(function () {
  var root = document.getElementById('pd-root');
  if (!root) return;
  var body = document.body;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  var desk = window.matchMedia && window.matchMedia('(min-width: 900px)');
  function isDesk() { return !!(desk && desk.matches); }
  function calm() { return !!(reduce && reduce.matches); }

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
  function token() {
    try { return window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken(); }
    catch (e) { return null; }
  }
  function api() {
    if (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) return window.LOOM_CONFIG.API_BASE;
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? 'http://localhost:8787' : 'https://api.loomdesign.uz';
  }
  function lang() {
    try { return window.LOOM_I18N.getLang(); } catch (e) { return 'uz'; }
  }
  function price(n) {
    var I = window.LOOM_I18N;
    return I && I.formatPrice ? I.formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' so‘m';
  }
  var P = {
    bag: 'M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1',
    ruler: 'M3 8h18v8H3zM7 8v3M11 8v4M15 8v3M19 8v4',
    alert: 'M12 3l10 18H2zM12 10v4M12 17.5h.01',
    truck: 'M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    ret: 'M9 5l-5 5 5 5M4 10h10a5 5 0 010 10h-3',
    shirt: 'M8 4l-5 3 2 4 3-1v10h8V10l3 1 2-4-5-3a4 4 0 01-8 0z',
    expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
    x: 'M6 6l12 12M18 6L6 18',
    plus: 'M12 5v14M5 12h14',
    grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'
  };
  function ic(n, s) {
    return '<svg class="atl-ic' + (s ? ' atl-ic-s' : '') + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + P[n] + '"/></svg>';
  }

  /* Phone top bar: product name instead of the placeholder, plus the
     cart. Added before DOMContentLoaded so the shell's count fills it. */
  var barTitle = document.querySelector('.atl-mbar h1');
  if (barTitle) barTitle.textContent = t('atl.nav.catalog', 'Katalog');
  var mbar = document.querySelector('.atl-mbar-sub .atl-mhd-pill');
  if (mbar) {
    var cl = document.createElement('a');
    cl.className = 'atl-ib';
    cl.href = 'cart.html';
    cl.setAttribute('data-atl-cart-link', '');
    cl.setAttribute('aria-label', t('atl.nav.cart', 'Savat'));
    cl.innerHTML = ic('bag') + '<span class="atl-bdg" data-atl-cart hidden>0</span>';
    mbar.appendChild(cl);
  }

  var slug = new URLSearchParams(location.search).get('slug') || '';
  var S = { p: null, state: 'loading', color: 0, size: '', need: false, busy: false, gi: 0 };

  function colorsOf(p) {
    var c = p.config && Array.isArray(p.config.colors) ? p.config.colors : [];
    return c.filter(function (x) { return x && x.available !== false && /^#[0-9a-f]{6}$/i.test(x.hex || ''); });
  }
  function sizesOf(p) {
    var s = p.config && Array.isArray(p.config.sizes) ? p.config.sizes : [];
    return s.length ? s.map(String) : ['XS', 'S', 'M', 'L', 'XL', 'XXL'];
  }
  function colorName(c) {
    var l = lang();
    return c['name_' + l] || c.name_ru || c.name_en || c.hex;
  }
  function nameOf(p) {
    var I = window.LOOM_I18N;
    return (I && I.productName ? I.productName(p) : p.name_ru) || p.slug || '';
  }
  function fee() { return window.LOOM_CART && window.LOOM_CART.deliveryFee ? window.LOOM_CART.deliveryFee() : 30000; }
  function safePath(s) { return s && /^[\w\/.-]+$/.test(s) ? s : ''; }
  function curColor() { return S.p ? colorsOf(S.p)[S.color] || null : null; }

  /* Garment type → catalogue list (products-catalog.js TYPES). */
  var TYPES = [
    { k: 'tee', re: /^t-?shirt|^tee/ },
    { k: 'hoodie', re: /^hood/ },
    { k: 'sweat', re: /^sweatshirt/ }
  ];
  function typeOf(p) {
    for (var i = 0; i < TYPES.length; i++) if (TYPES[i].re.test(p.slug || '')) return TYPES[i].k;
    return '';
  }

  /* Photoreal transparent pictures, by slug (LOOM-343, LOOM-344); the
     front map is also in products-catalog.js and assets/home.js. A
     garment without one tints the configurator's flat art. */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-v1.webp'
  };
  var BACK = {
    'tshirt-regular': 'images/garments/tee-back-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-back-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-back-v1.webp'
  };
  function pictures(p) {
    var fa = (p.config && p.config.flat_art) || {};
    var out = [PHOTO[p.slug] || safePath(fa.front && (fa.front.src || fa.front.src_small)),
      BACK[p.slug] || safePath(fa.back && (fa.back.src || fa.back.src_small))].filter(Boolean);
    if (!out.length && /^https:\/\//.test(p.thumbnail_url || '')) out.push({ photo: p.thumbnail_url });
    return out;
  }

  /* Black (LOOM-359): the photo times #000 is #000 everywhere, so folds,
     seams and outline vanish. Same display tint as the configurator's 2D
     view (DARK_FABRIC in configurator.js; keep the numbers in step).
     Display only: the chosen colour is unchanged. */
  var DARK = { luma: 0.12, lift: 80, copies: 3 };
  function darkTint(hex) {
    var m = /^#([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    var n = parseInt(m[1], 16), rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    var k0 = Math.min(1, (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 / DARK.luma);
    var k = 1 - k0 * k0 * (3 - 2 * k0); // 1 at black, 0 from the threshold up
    return k > 0 ? { k: k, fill: 'rgb(' + rgb.map(function (v) { return Math.round(v + k * (Math.max(v, DARK.lift) - v)); }).join(',') + ')' } : null;
  }

  /* One picture: transparent art tinted to the colour, or a photo. */
  function garment(art, col, alt, lazy) {
    var ld = lazy ? ' loading="lazy"' : '';
    alt = esc(alt);
    if (art && art.photo) return '<span class="pd-g"><img src="' + esc(art.photo) + '" alt="' + alt + '" draggable="false"' + ld + '></span>';
    var u = 'url(' + art + ')', dk = darkTint(col && col.hex);
    var mask = '-webkit-mask-image:' + u + ';mask-image:' + u;
    if (dk) {
      return '<span class="pd-g is-tint is-dark" style="' + mask + '">' +
        '<span class="pd-tint" style="background:' + dk.fill + '"></span>' +
        '<img src="' + esc(art) + '" alt="' + alt + '" draggable="false"' + ld + '>' +
        new Array(DARK.copies + 1).join('<img class="pd-fold" src="' + esc(art) + '" alt="" draggable="false" style="opacity:' + dk.k.toFixed(3) + '"' + ld + '>') + '</span>';
    }
    return '<span class="pd-g is-tint">' +
      '<span class="pd-tint" style="background:' + (col ? col.hex : '#ffffff') + ';' + mask + '"></span>' +
      '<img src="' + esc(art) + '" alt="' + alt + '" draggable="false"' + ld + '></span>';
  }
  function altOf(i) {
    var col = curColor();
    return nameOf(S.p) + (col ? ', ' + colorName(col) : '') + ' — ' + t('atl.prod.photoN', '{n}-rasm').replace('{n}', i + 1);
  }

  function row(icon, b, s) {
    return '<div class="atl-row"><span class="atl-row-ico">' + ic(icon, 1) + '</span>' +
      '<span class="atl-row-tx"><b>' + esc(b) + '</b><i>' + esc(s) + '</i></span></div>';
  }

  /* ── cart line for the current pick ───────────────────────────── */
  function design() {
    var col = curColor();
    return S.p.product_type === 'ready'
      ? { ready: true, size: S.size }
      : { plain: true, shirtColor: col ? col.hex : '#FFFFFF', size: S.size };
  }
  function cartLine() {
    var C = window.LOOM_CART;
    if (!C || !S.p || !S.size) return null;
    var want = design();
    var items = (C.state && C.state.items) || [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i], d;
      if (it.product_id !== S.p.id) continue;
      try { d = JSON.parse(it.design_json || '{}'); } catch (e) { continue; }
      if (d.size !== want.size) continue;
      if (want.ready ? d.ready : d.plain && String(d.shirtColor || '').toUpperCase() === want.shirtColor.toUpperCase()) return it;
    }
    return null;
  }

  /* ── render ───────────────────────────────────────────────────── */
  function renderState() {
    root.removeAttribute('aria-busy');
    var bar = document.getElementById('pd-bar');
    if (bar) bar.remove();
    body.classList.remove('atl-abar-on');
    root.innerHTML = S.state === 'missing'
      ? '<div class="pd-off"><h1 class="atl-t1">' + esc(t('atl.prod.offT', 'Bu kiyim hozir sotuvda yo‘q')) + '</h1>' +
          '<p class="atl-lead">' + esc(t('atl.prod.offL', 'Hozir sotuvda bor kiyimlardan birini tanlang yoki katalogni oching.')) + '</p>' +
          '<a class="atl-btn atl-btn-p" href="catalog.html" data-tma-main>' + esc(t('atl.cart.toCatalog', 'Katalogga o‘tish')) + '</a></div>' +
        '<section class="atl-more" id="pd-more" hidden></section>'
      : '<div class="atl-empty">' +
          '<h1 class="atl-t2">' + esc(t('atl.state.errT', 'Nimadir noto‘g‘ri ketdi')) + '</h1>' +
          '<p class="atl-lead">' + esc(t('atl.state.errL', 'Sahifani yuklab bo‘lmadi. Internetni tekshirib, yangilang.')) + '</p>' +
          '<div class="atl-btns"><button type="button" class="atl-btn atl-btn-g" data-act="retry">' + esc(t('atl.reload', 'Yangilash')) + '</button></div></div>';
    if (S.state !== 'missing') return;
    if (barTitle) barTitle.textContent = t('atl.nav.catalog', 'Katalog');
    document.title = t('atl.prod.offT', 'Bu kiyim hozir sotuvda yo‘q') + ' — LOOM';
    if (window.LOOM_CART && window.LOOM_CART.more) window.LOOM_CART.more(document.getElementById('pd-more'), { title: t('atl.prod.onSale', 'Hozir sotuvda') });
  }

  function render() {
    if (S.state !== 'ok') { renderState(); return; }
    root.removeAttribute('aria-busy');
    root.removeAttribute('aria-live'); // the live parts below announce themselves
    var p = S.p;
    var type = p.product_type || 'custom';
    var custom = type === 'custom';
    var cols = colorsOf(p);
    var col = cols[S.color] || null;
    var nm = nameOf(p);
    var ty = typeOf(p);
    var tag = type === 'blank' ? t('atl.blankOnly', 'Faqat printsiz') : type === 'ready' ? t('catalog.readyBadge', 'Tayyor dizayn') : '';
    var desc = p['description_' + lang()];

    document.title = nm + ' — LOOM';
    if (barTitle) barTitle.textContent = nm;

    root.innerHTML =
      '<nav class="atl-only-d pd-crumb" aria-label="' + esc(t('atl.prod.crumb', 'Sahifa yo‘li')) + '"><ol>' +
        '<li><a href="index.html">' + esc(t('atl.nav.home', 'Bosh sahifa')) + '</a></li><li aria-hidden="true">/</li>' +
        '<li><a href="catalog.html">' + esc(t('atl.nav.catalog', 'Katalog')) + '</a></li><li aria-hidden="true">/</li>' +
        (ty ? '<li><a href="catalog.html?type=' + ty + '">' + esc(t('atl.cat.t.' + ty, ty)) + '</a></li><li aria-hidden="true">/</li>' : '') +
        '<li aria-current="page">' + esc(nm) + '</li></ol></nav>' +
      '<div class="pd-layout">' +
        '<section class="pd-gal" id="pd-gal" aria-label="' + esc(t('atl.prod.photos', 'Rasmlar')) + '"></section>' +
        '<div class="pd-info">' +
          '<div class="pd-head"><h1 class="atl-t1">' + esc(nm) + '</h1>' +
            '<p class="pd-price atl-num">' + esc(price(p.price)) + '</p>' +
            '<p class="pd-ship atl-only-m"><b>' + esc(t('atl.prod.delivery', 'Yetkazish {amount}').replace('{amount}', price(fee()))) + '.</b> ' +
              esc(t('atl.prod.deliverySub', 'Toshkentda ishlab chiqarishdan keyin 2–4 ish kuni')) + '</p>' +
            (tag ? '<span class="atl-tag">' + esc(tag) + '</span>' : '') + '</div>' +
          (desc ? '<p class="pd-desc atl-only-m">' + esc(desc) + '</p>' : '') +
          (cols.length ? '<fieldset class="pd-fs"><legend class="pd-lbl" id="pd-col-lbl"></legend>' +
            '<div class="pd-sws">' + cols.map(function (c, i) {
              return '<label class="pd-sw"><input type="radio" class="pd-sr" name="pd-col" value="' + i + '"' + (i === S.color ? ' checked' : '') + '>' +
                '<i style="background:' + c.hex + '"></i><span class="pd-sr">' + esc(colorName(c)) + '</span></label>';
            }).join('') + '</div></fieldset>' : '') +
          '<fieldset class="pd-fs" id="pd-size-grp" aria-describedby="pd-need">' +
            '<legend class="pd-lbl-row"><span class="pd-lbl" id="pd-size-lbl"></span>' +
              '<button type="button" class="atl-lnk pd-guide" data-act="guide" aria-haspopup="dialog">' + ic('ruler', 1) + esc(t('atl.prod.sizeTable', 'O‘lcham jadvali')) + '</button></legend>' +
            '<div class="pd-szs" id="pd-szs">' + sizesOf(p).map(function (z) {
              return '<label class="pd-sz"><input type="radio" class="pd-sr" name="pd-size" value="' + esc(z) + '"' + (z === S.size ? ' checked' : '') + '><span>' + esc(z) + '</span></label>';
            }).join('') + '</div>' +
            '<p class="pd-need" id="pd-need" aria-live="polite"></p>' +
          '</fieldset>' +
          '<div class="pd-buy atl-only-d" id="pd-buy"></div>' +
          (custom ? '<section class="pd-dz atl-only-m" aria-labelledby="pd-dz-h"><h2 id="pd-dz-h">' + esc(t('atl.prod.designQ', 'Dizayn qo‘shasizmi?')) + '</h2>' +
            '<div class="pd-dz-g">' +
              '<a class="pd-dz-a" href="configurator.html?slug=' + encodeURIComponent(p.slug) + '"><span class="pd-dz-i">' + ic('plus') + '</span><b>' + esc(t('atl.prod.ownDesign', 'O‘z dizayningiz')) + '</b></a>' +
              '<a class="pd-dz-b" href="catalog.html' + (ty ? '?type=' + ty : '') + '"><span class="pd-dz-i">' + ic('grid') + '</span><b>' + esc(t('atl.prod.readyDesigns', 'Tayyor dizaynlar')) + '</b></a>' +
            '</div></section>' : '') +
          '<div class="atl-lst pd-trust">' +
            row('truck', t('atl.prod.delivery', 'Yetkazish {amount}').replace('{amount}', price(fee())), t('atl.prod.deliverySub', 'Toshkentda ishlab chiqarishdan keyin 2–4 ish kuni')) +
            row('card', t('atl.prod.pay', 'Karta yoki qabul qilganda to‘lov'), t('atl.prod.paySub', 'Kartaga oldindan o‘tkazma yoki buyurtma yetganda kuryerga')) +
            '<a class="atl-row" href="privacy.html#terms"><span class="atl-row-ico">' + ic('ret', 1) + '</span><span class="atl-row-tx"><b>' +
              esc(t('atl.ret.title', 'Almashtirish va qaytarish')) + '</b><i>' + esc(t('atl.ret.sub', 'Printli — faqat nuqson yoki maketga mos kelmasa, printsiz — 14 kun ichida')) + '</i></span></a>' +
            (custom ? row('shirt', t('atl.prod.area', 'Bosma maydoni 30 × 40 sm'), t('atl.prod.areaSub', 'Rangi ekranda bosmadan biroz farq qilishi mumkin')) : '') +
          '</div>' +
          (desc ? '<section class="pd-about atl-only-d"><h2 class="atl-t3">' + esc(t('atl.prod.about', 'Tavsif')) + '</h2><p>' + esc(desc) + '</p></section>' : '') +
        '</div>' +
      '</div>' +
      '<section class="atl-more atl-only-d" id="pd-more" hidden></section>';
    if (window.LOOM_CART && window.LOOM_CART.more) window.LOOM_CART.more(document.getElementById('pd-more'), { exclude: p.id });

    var bar = document.getElementById('pd-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'pd-bar';
      bar.className = 'atl-abar atl-abar-fit pd-bar';
      bar.setAttribute('role', 'region');
      body.appendChild(bar);
      body.classList.add('atl-abar-on');
    }
    bar.setAttribute('aria-label', nameOf(p));
    renderGal();
    paint();
  }

  /* Swap a box's markup and keep keyboard focus on the same control
     (or the add/stepper control that replaced it). */
  function setHtml(el, html) {
    if (!el || el.__html === html) return;
    var a = document.activeElement;
    var had = a && el.contains(a) ? a.getAttribute('data-act') : null;
    el.innerHTML = html;
    el.__html = html;
    if (had) {
      var f = el.querySelector('[data-act="' + had + '"]:not([disabled])') || el.querySelector('[data-act="inc"],[data-act="add"]');
      if (f) f.focus();
    }
  }

  /* everything that follows colour, size, busy and the cart */
  function paint() {
    if (S.state !== 'ok') return;
    var p = S.p, col = curColor();
    var custom = (p.product_type || 'custom') === 'custom';
    var line = cartLine();
    var err = S.need && !S.size;

    var cl = document.getElementById('pd-col-lbl');
    if (cl) cl.innerHTML = esc(t('atl.prod.colorL', 'Rang:')) + ' <span>' + esc(col ? colorName(col) : '') + '</span>';
    var sl = document.getElementById('pd-size-lbl');
    if (sl) {
      sl.classList.toggle('is-err', err);
      sl.innerHTML = esc(t('atl.prod.sizeL', 'O‘lcham:')) + ' <span>' + esc(S.size || '—') + '</span>';
    }
    var szs = document.getElementById('pd-szs');
    if (szs) szs.classList.toggle('is-need', err);
    var nd = document.getElementById('pd-need');
    if (nd) nd.innerHTML = err ? ic('alert', 1) + esc(t('atl.prod.pickSize', 'O‘lchamni tanlang')) : '';

    var dis = S.busy ? ' disabled' : '';
    /* this page adds the garment without a print, so the button says so */
    var ready = p.product_type === 'ready';
    var addLbl = esc(ready ? t('atl.prod.addToCart', 'Savatga qo‘shish') : t('atl.prod.blankToCart', 'Printsiz savatga'));
    var step = line ? '<span class="pd-step" role="group" aria-label="' + esc(t('atl.prod.inCartN', 'Savatda: {n}').replace('{n}', line.quantity)) + '">' +
        '<button type="button" data-act="dec" aria-label="' + esc(line.quantity > 1 ? t('atl.cart.dec', 'Kamaytirish') : t('atl.cart.remove', 'O‘chirish')) + '">−</button>' +
        '<span class="pd-step-n"><b class="atl-num">' + esc(line.quantity) + '</b><small>' + esc(t('atl.prod.inCart', 'savatda')) + '</small></span>' +
        '<button type="button" data-act="inc" aria-label="' + esc(t('atl.cart.inc', 'Ko‘paytirish')) + '"' + (line.quantity >= 99 ? ' disabled' : '') + '>+</button></span>' : '';

    /* desktop panel (W104): Dizayn qo‘shish + Savatga; TMA main lives here */
    setHtml(document.getElementById('pd-buy'),
      '<div class="pd-buy-row' + (custom ? '' : ' pd-buy-1') + '">' +
        (custom ? '<a class="atl-btn atl-btn-p" href="configurator.html?slug=' + encodeURIComponent(p.slug) + '">' + ic('plus', 1) + esc(t('atl.prod.addDesign', 'Dizayn qo‘shish')) + '</a>' : '') +
        (line ? step : '<button type="button" class="atl-btn' + (custom ? '' : ' atl-btn-p') + '" data-act="add" data-tma-main' + dis + '>' + ic('bag', 1) + addLbl + '</button>') +
      '</div>' +
      (line ? '<a class="pd-go" href="cart.html" data-tma-main>' + esc(t('atl.cart.goCart', 'Savatga o‘tish')) + '</a>' : ''));

    /* phone bar */
    setHtml(document.getElementById('pd-bar'),
      '<div class="atl-abar-pr"><b>' + esc(price(p.price)) + '</b>' +
        (err ? '<span class="atl-warn">' + esc(t('atl.prod.noSize', 'O‘lcham tanlanmagan')) + '</span>'
          : '<span>' + esc(S.size ? t('atl.prod.sizeIs', 'O‘lcham: {size}').replace('{size}', S.size) : t('atl.prod.sizeNone', 'O‘lcham: —')) + '</span>') + '</div>' +
      (line ? step : '<button type="button" class="atl-btn atl-btn-p pd-cta" data-act="add"' + dis + '>' + (ready ? esc(t('atl.prod.toCartShort', 'Savatga')) : addLbl) + '</button>'));

    /* size chart: the picked size's row stands out */
    Array.prototype.forEach.call(document.querySelectorAll('#pd-sizes tbody tr'), function (tr) {
      tr.classList.toggle('is-on', !!S.size && tr.firstElementChild && tr.firstElementChild.textContent === S.size);
    });
  }

  /* ── gallery ──────────────────────────────────────────────────── */
  function renderGal() {
    var box = document.getElementById('pd-gal');
    if (!box) return;
    var pics = pictures(S.p), col = curColor(), n = pics.length;
    if (S.gi >= n) S.gi = 0;
    box.innerHTML =
      (n > 1 ? '<div class="pd-thumbs atl-only-d">' + pics.map(function (a, i) {
        return '<button type="button" class="atl-cv" data-act="thumb" data-i="' + i + '" aria-pressed="' + (i === S.gi) + '" aria-label="' + esc(t('atl.prod.photoN', '{n}-rasm').replace('{n}', i + 1)) + '">' + garment(a, col, '', true) + '</button>';
      }).join('') + '</div>' : '') +
      '<div class="pd-frame atl-cv">' +
        '<div class="pd-track" id="pd-track"' + (n > 1 ? ' tabindex="0" role="group" aria-label="' + esc(t('atl.prod.photos', 'Rasmlar')) + '"' : '') + '>' + pics.map(function (a, i) {
          return '<div class="pd-slide">' + garment(a, col, altOf(i), i > 0) + '</div>';
        }).join('') + '</div>' +
        (n > 1 ? '<span class="pd-dots" aria-hidden="true">' + pics.map(function (a, i) { return '<i' + (i === S.gi ? ' class="on"' : '') + '></i>'; }).join('') + '</span>' +
          '<span class="pd-count atl-only-d atl-num" aria-hidden="true">' + (S.gi + 1) + ' / ' + n + '</span>' : '') +
        '<button type="button" class="atl-ib pd-zbtn" data-act="zoom" aria-label="' + esc(t('atl.prod.zoom', 'To‘liq ekranda ko‘rish')) + '">' + ic('expand') + '</button>' +
        (window.LOOM_FAV ? window.LOOM_FAV.heart('product', S.p.id, nameOf(S.p)) : '') +
      '</div>';
    var tr = document.getElementById('pd-track');
    tr.scrollLeft = S.gi * tr.clientWidth;
    bindTrack(tr, n);
  }
  function paintGal() {
    var box = document.getElementById('pd-gal');
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll('.pd-dots i'), function (d, i) { d.classList.toggle('on', i === S.gi); });
    Array.prototype.forEach.call(box.querySelectorAll('[data-act="thumb"]'), function (b, i) { b.setAttribute('aria-pressed', String(i === S.gi)); });
    var c = box.querySelector('.pd-count');
    if (c) c.textContent = (S.gi + 1) + ' / ' + box.querySelectorAll('.pd-slide').length;
  }
  function galTo(i, smooth) {
    var tr = document.getElementById('pd-track');
    if (!tr) return;
    tr.scrollTo({ left: i * tr.clientWidth, behavior: smooth && !calm() ? 'smooth' : 'auto' });
  }

  /* Touch: native scroll-snap follows the finger and can be caught
     mid-flight. Mouse: a drag scrolls 1:1 with snap off, the release
     lands on the nearest picture (or the next one on a flick). A drag
     swallows the click; a plain click opens the viewer. */
  function bindTrack(tr, n) {
    var g = null, swallow = 0;
    tr.addEventListener('scroll', function () {
      var i = Math.round(tr.scrollLeft / Math.max(1, tr.clientWidth));
      if (i !== S.gi && i >= 0 && i < n) { S.gi = i; paintGal(); }
    }, { passive: true });
    tr.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'mouse' || e.button > 0 || n < 2) return;
      g = { x: e.clientX, s: tr.scrollLeft, pts: [], moved: false };
    });
    window.addEventListener('pointermove', function (e) {
      if (!g || e.pointerType !== 'mouse') return;
      var dx = e.clientX - g.x;
      if (!g.moved && Math.abs(dx) < 4) return;
      if (!g.moved) { g.moved = true; tr.style.scrollSnapType = 'none'; tr.style.scrollBehavior = 'auto'; }
      tr.scrollLeft = g.s - dx;
      g.pts.push([e.timeStamp, dx]);
      if (g.pts.length > 5) g.pts.shift();
    });
    window.addEventListener('pointerup', function () {
      if (!g) return;
      var was = g;
      g = null;
      if (!was.moved) return;
      swallow = Date.now();
      var p = was.pts, a = p[0], b = p[p.length - 1], v = a && b && b[0] > a[0] ? (b[1] - a[1]) / (b[0] - a[0]) : 0;
      var w = tr.clientWidth, i = Math.round(tr.scrollLeft / w);
      if (Math.abs(v) > 0.4) i = Math.round(was.s / w) + (v < 0 ? 1 : -1);
      i = Math.max(0, Math.min(n - 1, i));
      tr.scrollTo({ left: i * w, behavior: calm() ? 'auto' : 'smooth' });
      setTimeout(function () { tr.style.scrollSnapType = tr.style.scrollBehavior = ''; }, 450);
    });
    tr.addEventListener('keydown', function (e) {
      var i = S.gi + (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0);
      if (e.key === 'Enter') { e.preventDefault(); vOpen(S.gi, tr); }
      else if (i !== S.gi) { e.preventDefault(); if (i >= 0 && i < n) galTo(i, true); }
    });
    tr.addEventListener('click', function () {
      if (Date.now() - swallow < 400) return;
      vOpen(S.gi, tr);
    });
  }

  /* ── viewer: swipe, pinch / double-tap zoom, swipe down to close ── */
  var V = null, vi = 0, z = { s: 1, x: 0, y: 0 }, vOpener = null;
  function rubber(d) { return 40 * Math.log1p(Math.max(0, d) / 40); }
  function matrix(el) {
    var s = getComputedStyle(el).transform;
    return s && s !== 'none' ? new DOMMatrix(s) : new DOMMatrix();
  }
  function vBuild() {
    V = document.createElement('div');
    V.className = 'pd-vw';
    V.setAttribute('role', 'dialog');
    V.setAttribute('aria-modal', 'true');
    V.hidden = true;
    V.innerHTML = '<div class="pd-vw-bg"></div>' +
      '<div class="pd-vw-hd"><button type="button" class="atl-ib" data-vw="close"></button><b class="pd-vw-n atl-num" aria-live="polite"></b><span class="pd-vw-sp"></span></div>' +
      '<div class="pd-vw-st"><div class="pd-vw-tr"></div></div>' +
      '<div class="pd-vw-th"></div>';
    body.appendChild(V);
    V.bg = V.querySelector('.pd-vw-bg');
    V.hd = V.querySelector('.pd-vw-hd');
    V.st = V.querySelector('.pd-vw-st');
    V.tr = V.querySelector('.pd-vw-tr');
    V.th = V.querySelector('.pd-vw-th');
    V.n = V.querySelector('.pd-vw-n');
    V.addEventListener('click', function (e) {
      var b = e.target.closest('[data-vw]');
      if (!b) return;
      if (b.getAttribute('data-vw') === 'close') vClose();
      else vGo(parseInt(b.getAttribute('data-i'), 10) || 0, true);
    });
    V.addEventListener('keydown', vKey);
    bindViewer();
  }
  function vFill() {
    var pics = pictures(S.p), col = curColor();
    V.setAttribute('aria-label', t('atl.prod.photos', 'Rasmlar'));
    var c = V.querySelector('[data-vw="close"]');
    c.setAttribute('aria-label', t('atl.close', 'Yopish'));
    c.innerHTML = ic('x');
    V.tr.innerHTML = pics.map(function (a, i) {
      return '<div class="pd-vw-s"><div class="pd-vw-z">' + garment(a, col, altOf(i), false) + '</div></div>';
    }).join('');
    V.th.innerHTML = pics.length > 1 ? pics.map(function (a, i) {
      return '<button type="button" class="atl-cv" data-vw="go" data-i="' + i + '" aria-label="' + esc(t('atl.prod.photoN', '{n}-rasm').replace('{n}', i + 1)) + '">' + garment(a, col, '', false) + '</button>';
    }).join('') : '';
    V.count = pics.length;
  }
  function vZoomEl() { return V.tr.children[vi] && V.tr.children[vi].firstChild; }
  function setTrack(px, anim) {
    V.tr.classList.toggle('is-anim', !!anim);
    V.tr.style.transform = 'translate3d(' + px + 'px,0,0)';
  }
  function setZoom(anim) {
    var el = vZoomEl();
    if (!el) return;
    el.classList.toggle('is-anim', !!anim);
    el.style.transform = 'translate3d(' + z.x + 'px,' + z.y + 'px,0) scale(' + z.s + ')';
    V.st.classList.toggle('is-zoomed', z.s > 1.01);
  }
  function setDrop(d, anim) {
    var f = Math.max(0, 1 - Math.max(0, d) / (V.st.clientHeight * 0.6));
    [V.st, V.bg, V.hd, V.th].forEach(function (el) { el.classList.toggle('is-anim', !!anim); });
    V.st.style.transform = d ? 'translate3d(0,' + d + 'px,0)' : '';
    V.bg.style.opacity = V.hd.style.opacity = V.th.style.opacity = d ? String(f) : '';
  }
  function clampZ(soft) {
    var mx = (z.s - 1) * V.st.clientWidth / 2, my = (z.s - 1) * V.st.clientHeight / 2;
    function c(v, m) {
      if (v > m) return soft ? m + rubber(v - m) : m;
      if (v < -m) return soft ? -m - rubber(-m - v) : -m;
      return v;
    }
    z.x = c(z.x, mx); z.y = c(z.y, my);
  }
  function settleZoom() {
    if (z.s < 1.05) z = { s: 1, x: 0, y: 0 };
    else { z.s = Math.min(z.s, 4); clampZ(false); }
    setZoom(true);
  }
  function vGo(i, anim) {
    i = Math.max(0, Math.min(V.count - 1, i));
    if (i !== vi && z.s !== 1) { z = { s: 1, x: 0, y: 0 }; setZoom(false); }
    vi = i;
    setTrack(-vi * V.st.clientWidth, anim);
    V.n.textContent = V.count > 1 ? (vi + 1) + ' / ' + V.count : '';
    Array.prototype.forEach.call(V.th.children, function (b, j) { b.setAttribute('aria-current', String(j === vi)); });
    if (S.gi !== vi) { S.gi = vi; paintGal(); galTo(vi, false); }
  }
  function vOpen(i, from) {
    if (!S.p) return;
    if (!V) vBuild();
    vOpener = from || document.activeElement;
    vFill();
    V.hidden = false;
    V.classList.remove('is-out');
    document.documentElement.classList.add('pd-lock');
    z = { s: 1, x: 0, y: 0 };
    vi = i;
    vGo(i, false);
    setDrop(0, false);
    V.querySelector('[data-vw="close"]').focus();
  }
  function vClose(drop) {
    if (!V || V.hidden) return;
    if (drop) setDrop(V.st.clientHeight, true);
    V.classList.add('is-out');
    setTimeout(function () {
      V.hidden = true;
      V.classList.remove('is-out');
      setDrop(0, false);
      document.documentElement.classList.remove('pd-lock');
      var o = vOpener && document.contains(vOpener) ? vOpener : root.querySelector('[data-act="zoom"]');
      if (o) o.focus({ preventScroll: true });
    }, calm() ? 0 : 200);
  }
  function vKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); vClose(); }
    else if (e.key === 'ArrowRight') vGo(vi + 1, true);
    else if (e.key === 'ArrowLeft') vGo(vi - 1, true);
    else if (e.key === 'Tab') { // keep focus inside the dialog
      var f = V.querySelectorAll('button');
      if (!f.length) return;
      var a = f[0], b = f[f.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
      else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
    }
  }

  function bindViewer() {
    var pts = {}, g = null, tap = null;
    function count() { return Object.keys(pts).length; }
    function two() { var k = Object.keys(pts); return [pts[k[0]], pts[k[1]]]; }
    function center() { var r = V.st.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    /* catch whatever is mid-animation where it is now (interruptible) */
    function freeze() {
      var m = matrix(V.tr);
      setTrack(m.m41, false);
      var el = vZoomEl();
      if (el) { var q = matrix(el); z = { s: q.a, x: q.m41, y: q.m42 }; setZoom(false); }
      var d = matrix(V.st).m42;
      setDrop(d, false);
      return { track: m.m41, drop: d };
    }
    function start(x, y, f) {
      g = { mode: null, x0: x, y0: y, base: f.track, drop: f.drop, zx: z.x, zy: z.y, pts: [] };
    }
    V.st.addEventListener('pointerdown', function (e) {
      if (e.button > 0) return;
      try { V.st.setPointerCapture(e.pointerId); } catch (err) { /* old browser */ }
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      var f = freeze();
      if (count() === 1) start(e.clientX, e.clientY, f);
      else if (count() === 2) {
        var p2 = two(), C = center();
        var mid = { x: (p2[0].x + p2[1].x) / 2, y: (p2[0].y + p2[1].y) / 2 };
        setTrack(-vi * V.st.clientWidth, false); setDrop(0, false);
        g = { mode: 'pinch', d0: Math.hypot(p2[0].x - p2[1].x, p2[0].y - p2[1].y) || 1, s0: z.s,
          lx: (mid.x - C.x - z.x) / z.s, ly: (mid.y - C.y - z.y) / z.s };
      }
    });
    V.st.addEventListener('pointermove', function (e) {
      if (!pts[e.pointerId] || !g) return;
      pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      if (g.mode === 'pinch') {
        if (count() < 2) return;
        var p2 = two(), C = center();
        var mid = { x: (p2[0].x + p2[1].x) / 2, y: (p2[0].y + p2[1].y) / 2 };
        var s = Math.max(0.8, Math.min(5, g.s0 * Math.hypot(p2[0].x - p2[1].x, p2[0].y - p2[1].y) / g.d0));
        z = { s: s, x: mid.x - C.x - s * g.lx, y: mid.y - C.y - s * g.ly };
        setZoom(false);
        return;
      }
      var dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      g.pts.push([e.timeStamp, dx, dy]);
      if (g.pts.length > 5) g.pts.shift();
      if (!g.mode) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        g.mode = z.s > 1.01 ? 'pan' : g.drop > 0 || Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
      }
      if (g.mode === 'pan') {
        z.x = g.zx + dx; z.y = g.zy + dy;
        clampZ(true);
        setZoom(false);
      } else if (g.mode === 'x') {
        var o = g.base + dx, min = -(V.count - 1) * V.st.clientWidth;
        if (o > 0) o = rubber(o); else if (o < min) o = min - rubber(min - o);
        setTrack(o, false);
      } else {
        var d = g.drop + dy;
        setDrop(d >= 0 ? d : -rubber(-d), false);
      }
    });
    function up(e) {
      if (!pts[e.pointerId]) return;
      delete pts[e.pointerId];
      if (!g) return;
      if (g.mode === 'pinch') {
        if (count() === 1) { var k = Object.keys(pts)[0]; start(pts[k].x, pts[k].y, { track: -vi * V.st.clientWidth, drop: 0 }); g.mode = z.s > 1.01 ? 'pan' : null; }
        else { g = null; settleZoom(); }
        return;
      }
      if (count()) return;
      var was = g;
      g = null;
      var p = was.pts, a = p[0], b = p[p.length - 1];
      var dt = a && b ? b[0] - a[0] : 0;
      var vx = dt > 0 ? (b[1] - a[1]) / dt : 0, vy = dt > 0 ? (b[2] - a[2]) / dt : 0;
      var dx = b ? b[1] : 0, dy = b ? b[2] : 0;
      if (!was.mode) {
        if (e.type === 'pointercancel') return;
        /* double tap / double click: zoom in at the point, or back out */
        var now = e.timeStamp;
        if (tap && now - tap.t < 320 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 30) {
          tap = null;
          if (z.s > 1.01) z = { s: 1, x: 0, y: 0 };
          else {
            var C = center();
            z = { s: 2.4, x: (e.clientX - C.x) * -1.4, y: (e.clientY - C.y) * -1.4 };
            clampZ(false);
          }
          setZoom(true);
        } else tap = { t: now, x: e.clientX, y: e.clientY };
        return;
      }
      if (was.mode === 'pan') { settleZoom(); return; }
      if (was.mode === 'x') {
        var w = V.st.clientWidth, i = vi;
        if (e.type !== 'pointercancel') {
          if (dx < -w * 0.2 || vx < -0.4) i = vi + 1;
          else if (dx > w * 0.2 || vx > 0.4) i = vi - 1;
        }
        vGo(i, true);
        return;
      }
      var d = was.drop + dy;
      if (e.type !== 'pointercancel' && (d > V.st.clientHeight * 0.2 || vy > 0.4)) vClose(true);
      else setDrop(0, true);
    }
    V.st.addEventListener('pointerup', up);
    V.st.addEventListener('pointercancel', up);
    window.addEventListener('resize', function () { if (V && !V.hidden) { z = { s: 1, x: 0, y: 0 }; setZoom(false); vGo(vi, false); } });
  }

  /* ── size chart sheet ─────────────────────────────────────────── */
  var dim = document.getElementById('pd-dim');
  var sheet = document.getElementById('pd-sizes');
  var sOpener = null, sTimer = 0;
  function openSheet(from) {
    clearTimeout(sTimer);
    sOpener = from;
    sheet.style.transform = dim.style.opacity = '';
    dim.hidden = false;
    sheet.hidden = false;
    sheet.querySelector('[data-close]').focus();
  }
  /* Phone: slides down from where the finger left it (CSS transition
     on #pd-sizes); desktop: the centred dialog just goes. */
  function closeSheet() {
    if (sheet.hidden || sTimer) return;
    function done() {
      sTimer = 0;
      dim.hidden = sheet.hidden = true;
      sheet.style.transform = dim.style.opacity = '';
      var o = sOpener && document.contains(sOpener) ? sOpener : root.querySelector('[data-act="guide"]');
      if (o) o.focus({ preventScroll: true });
    }
    if (isDesk() || calm()) { done(); return; }
    sheet.style.transform = 'translateY(105%)';
    dim.style.opacity = '0';
    sTimer = setTimeout(done, 320);
  }
  dim.addEventListener('click', closeSheet);
  sheet.querySelector('[data-close]').addEventListener('click', closeSheet);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
  if (window.LOOM_SHEET) {
    window.LOOM_SHEET.attach(sheet, { onClose: closeSheet, backdrop: dim, scroller: sheet.querySelector('.pd-tbl-wrap'), enabled: function () { return !isDesk(); } });
  }

  /* ── add to cart ──────────────────────────────────────────────── */
  /* LOOM_TOAST (assets/toast.js). action: the phone has no "Savatga
     o‘tish" link next to the stepper, so its toast carries one. */
  function toast(msg, err, action) {
    if (window.LOOM_TOAST) window.LOOM_TOAST(msg, err ? 'error' : 'success', err ? 0 : 5000, action);
  }
  function toLogin() {
    var here = location.pathname.replace(/^\//, '') + location.search;
    location.href = 'login.html?next=' + encodeURIComponent(here || 'catalog.html');
  }
  function needSize() {
    S.need = true;
    paint();
    var szs = document.getElementById('pd-szs');
    if (!szs) return;
    szs.classList.remove('is-shake');
    void szs.offsetWidth; // replay the shake on every press
    szs.classList.add('is-shake');
    var grp = document.getElementById('pd-size-grp');
    if (grp && !isDesk()) grp.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
  }
  function addToCart() {
    var p = S.p, C = window.LOOM_CART;
    if (!S.size) { needSize(); return; }
    if (cartLine() || !C) return;
    // LOOM-363: no account = a guest account; sign-in only if the API has no guest route
    var A = window.LOOM_AUTH;
    if (!token() && !S.session) {
      S.busy = true; paint();
      (A && A.ensureSession ? A.ensureSession() : Promise.resolve(null)).then(function (u) {
        S.busy = false; paint();
        if (!u) { toLogin(); return; }
        S.session = true;
        addToCart();
      });
      return;
    }
    S.busy = true;
    paint();
    var size = S.size, col = curColor(), from = document.activeElement;
    C.add({ productId: p.id, designJson: JSON.stringify(design()), unitPrice: p.price, quantity: 1 })
      .then(function () {
        if (window.LOOM_TRACK) window.LOOM_TRACK.event('cfg_cart');
        /* desktop (W107b): the drawer opens on the added line; phone
           (L302): the stepper + "Savatga qo‘shildi · M, Oq" toast */
        var line = cartLine();
        if (isDesk() && line && C.openDrawer && C.drawerOn && C.drawerOn()) {
          var pic = pictures(p)[0];
          C.openDrawer(from, { added: { id: line.id, html: pic ? garment(pic, col, '', false) : '' } });
          return;
        }
        toast(t('cart.added', 'Savatga qo‘shildi') + ' · ' + size + (col ? ', ' + colorName(col) : ''), false,
          isDesk() ? null : { label: t('atl.cart.goCart', 'Savatga o‘tish'), run: C.open });
      })
      .catch(function (e) {
        if (e && e.status === 401) { toLogin(); return; }
        if (!e || !e.status) { toast(t('atl.state.offline', 'Internet yo‘q.'), true); return; }
        var k = { product_unavailable: 'cfg.productUnavailable', size_unavailable: 'cfg.sizeUnavailable', color_unavailable: 'cfg.colorUnavailable' }[e.code];
        toast((k && t(k, '')) || t('cfg.toastAddError', 'Qo‘shishda xatolik'), true);
      })
      .then(function () { S.busy = false; paint(); });
  }
  function step(d) {
    var C = window.LOOM_CART, line = cartLine();
    if (!C || !line) return;
    var q = line.quantity + d;
    if (q < 1) C.remove(line.id);
    else C.setQty(line.id, q);
  }

  /* ── events ───────────────────────────────────────────────────── */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    var a = el.getAttribute('data-act');
    if (a === 'add') { if (!S.busy) addToCart(); }
    else if (a === 'inc') step(1);
    else if (a === 'dec') step(-1);
    else if (a === 'guide') openSheet(el);
    else if (a === 'zoom') vOpen(S.gi, el);
    else if (a === 'thumb') galTo(parseInt(el.getAttribute('data-i'), 10) || 0, true);
    else if (a === 'retry') load();
  });
  root.addEventListener('change', function (e) {
    var el = e.target;
    if (el.name === 'pd-size') {
      S.size = el.value;
      S.need = false;
      paint();
    } else if (el.name === 'pd-col') {
      S.color = parseInt(el.value, 10) || 0;
      renderGal();
      paint();
    }
  });
  window.addEventListener('loom:cart', function () { if (!S.busy) paint(); });
  window.addEventListener('loom:langchange', function () {
    if (S.state === 'loading') return;
    var a = document.activeElement, sel = a && a.name ? 'input[name="' + a.name + '"][value="' + a.value + '"]' : '';
    render();
    if (sel) { var f = root.querySelector(sel); if (f) f.focus(); }
  });
  /* the track keeps its picture across a resize / rotation */
  window.addEventListener('resize', function () {
    var tr = document.getElementById('pd-track');
    if (tr) tr.scrollLeft = S.gi * tr.clientWidth;
  });

  function load() {
    if (!/^[\w-]{1,80}$/.test(slug)) { S.state = 'missing'; notFound(); return; }
    S.state = 'loading';
    fetch(api() + '/api/products/' + encodeURIComponent(slug))
      .then(function (r) {
        if (r.status === 404) return null;
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .then(function (p) {
        if (!p || !p.active) { S.state = 'missing'; notFound(); return; }
        S.p = p;
        S.state = 'ok';
        render();
      })
      .catch(function () { S.state = 'error'; render(); });
  }
  function notFound() {
    var m = document.createElement('meta');
    m.name = 'robots';
    m.content = 'noindex';
    document.head.appendChild(m);
    render();
  }

  load();
})();
