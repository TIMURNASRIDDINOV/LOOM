/* ================================================================
   LOOM — one designer print on the oversize tee (design.html,
   address /design/<id> or design.html?id=<id>).

   GET /api/artworks → the print; GET /api/products/tshirt-regular →
   live price, colours, sizes, print area. Price = tee + markup.
     Stage   the tee as a camera: "На футболке" / "Принт вблизи".
     Cart    the same order the configurator makes: a design_json v2
             with one front image, the print master PNG (transparent,
             print area only), a front and a back mockup. No print
             file = no cart line. The line turns the button into − n +.
     Edit    "Изменить в конструкторе" hands the print over in
             sessionStorage (loom_pending_art), as the market did.
   The size and place maths below repeat configurator.js
   (applyPrintArea, firstImageScale, drawElementIn, _printScale,
   PHOTO_ART). backend/scripts/design-page-test.mjs compares the two
   and sends the payload through the real cart route.
================================================================ */
'use strict';
(function () {
  /* ── geometry, shared with the test ───────────────────────────── */
  var TEX = 2048, REF = { w: 928, h: 1120 };
  var SEED = {
    front: { x: 621.4077537536621, y: 449.80019195556645, w: 769.0009597778321 },
    back: { x: 669.6164901733398, y: 322.6587879943848, w: 768.8689483642579 }
  };
  /* PHOTO_ART['tshirt-regular'].front.print: the print area on the tee picture */
  var BOX = { x: 0.308, y: 0.165, w: 0.39 };
  /* where the cards put the top of a print on that picture (market.js teeArt) */
  var TOP = 0.185;
  var K = TEX * 0.30 / REF.w; // long edge / rect width at scalePct 100

  /** configurator.js applyPrintArea: the product's print rects in texture px. */
  function rects(pa) {
    var pc = (pa && pa.platen_cm) || { w: 30, h: 40 };
    var wf = Number(pa && pa.width_frac) || 0.55, tf = pa && pa.top_frac != null ? Number(pa.top_frac) : 0.20;
    var out = { platen: { w: Number(pc.w), h: Number(pc.h) } };
    ['front', 'back'].forEach(function (v) {
      var d = SEED[v], w = d.w * wf / 0.55;
      out[v] = { x: d.x + (d.w - w) / 2, y: d.y + tf * w - 0.20 * d.w, w: w, h: w * pc.h / pc.w };
    });
    return out;
  }
  /** Size as firstImageScale, place at the top of the chest. w, h: the image's px. */
  function place(w, h, r) {
    var long = Math.max(w, h);
    var share = 28 / 30 * Math.min(long / w, (r.h / r.w) * (long / h));
    var pct = Math.round(Math.max(10, Math.min(200, 100 * share / K)));
    var side = pct / 100 * K;                 // long edge, in rect widths
    var iw = side * w / long, ih = side * h / long * r.w / r.h; // in rect widths / heights
    var ny = Math.min((TOP - BOX.y) / (BOX.w * r.h / r.w) + ih / 2, 1 - ih / 2);
    return { scalePct: pct, nx: 0.5, ny: +ny.toFixed(5), iw: iw, ih: ih };
  }
  /* Prints sold on the white tee only. A JPG has no transparency, so black
     fabric shows its box; the listed fighters have a black signature. Fixed the
     file? Take the id out (a JPG becomes a PNG by uploading it again). */
  var BLACK_INK = [10, 11, 12, 13, 14, 15, 17, 18, 19];
  function whiteOnly(a) { return /\.jpe?g$/i.test(a.image_key || '') || BLACK_INK.indexOf(a.id) >= 0; }

  /** design_json v2, the keys and order of configurator.js _buildDesignJson. */
  function designJson(a, dims, color, size, pa) {
    var R = rects(pa), p = place(dims.w, dims.h, R.front);
    var box = function (r) { return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }; };
    return JSON.stringify({
      v: 2, shirtColor: color, size: size, texSize: TEX, refRect: REF, platenCm: R.platen,
      front: { printRect: box(R.front), elements: [{
        id: 'art-' + a.id, type: 'image', nx: p.nx, ny: p.ny, rotation: 0,
        name: (a.title || 'artwork').replace(/[^\w\-. ]+/g, '_').slice(0, 60) + '.png',
        /* key stays null: the configurator then reads the picture through the
           cart line's own logo file (logoKey), which it may open; /api/uploads
           serves only files this buyer uploaded. */
        scalePct: p.scalePct, key: null,
        artworkId: a.id, artworkPrice: a.markup || 0, artworkAuthor: a.author || null, artworkKey: a.image_key || null
      }] },
      back: { printRect: box(R.back), elements: [] }
    });
  }
  window.LOOM_DESIGN = { rects: rects, place: place, designJson: designJson, whiteOnly: whiteOnly };

  /* ── page ─────────────────────────────────────────────────────── */
  var $ = function (id) { return document.getElementById(id); };
  var ds = $('ds');
  if (!ds) return;
  var SLUG = 'tshirt-regular';
  var TEE = 'images/home/hero-tee-v1.webp', TEE_BACK = 'images/garments/tee-back-v1.webp';
  var stage = $('ds-stage'), cam = $('ds-cam'), print = $('ds-print'), bar = $('ds-bar'), guide = $('ds-guide');
  var calm = matchMedia('(prefers-reduced-motion: reduce)'), desk = matchMedia('(min-width: 900px)');

  function t(key, fb) {
    try { var s = window.LOOM_I18N.t(key); return s && s !== key ? s : fb; } catch (e) { return fb; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function api() { return (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'; }
  function money(n) { return window.LOOM_I18N ? window.LOOM_I18N.formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' сум'; }
  function say(msg) { $('ds-live').textContent = msg; } // the stepper is redrawn whole, so it cannot be a live region
  function toast(msg, err) { if (window.LOOM_TOAST) window.LOOM_TOAST(msg, err ? 'error' : 'success'); }

  /* <base href="/"> sends "#main" (skip link) to the home page: keep it here */
  [].forEach.call(document.querySelectorAll('a[href^="#"]'), function (a) {
    a.setAttribute('href', location.pathname + location.search + a.getAttribute('href'));
  });
  /* phone top bar: the cart, as on the product page */
  var mbar = document.querySelector('.atl-mbar-sub .atl-mhd-pill');
  if (mbar) {
    mbar.insertAdjacentHTML('beforeend', '<a class="atl-ib" href="cart.html" data-atl-cart-link aria-label="' + esc(t('atl.nav.cart', 'Корзина')) + '" data-i18n-attr="aria-label:atl.nav.cart">' +
      '<svg class="atl-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1"/></svg><span class="atl-bdg" data-atl-cart hidden>0</span></a>');
  }

  var id = Number((/^\/design\/(\d{1,9})\/?$/.exec(location.pathname) || [])[1] || new URLSearchParams(location.search).get('id'));
  var S = { state: 'loading', a: null, p: null, list: [], dims: null, color: 0, size: '', view: 'tee', need: false, busy: false, files: {} };

  function colors() {
    return ((S.p.config && S.p.config.colors) || []).filter(function (c) { return c && c.available !== false && /^#[0-9a-f]{6}$/i.test(c.hex || '') && !(whiteOnly(S.a) && tint(c.hex).k > 0); });
  }
  function color() { return colors()[S.color] || { hex: '#FFFFFF' }; }
  function colorName(c) { return c['name_' + window.LOOM_I18N.getLang()] || c.name_ru || c.hex; }
  function area() { return S.p.config && S.p.config.print_area; }
  function total(a) { return Number(S.p.price) + Number(a.markup || 0); }
  function json() { return designJson(S.a, S.dims, color().hex, S.size, area()); }
  /* the cart line made of exactly this print, colour and size */
  function line() {
    var C = window.LOOM_CART;
    if (!C || S.state !== 'ok' || !S.size) return null;
    var want = json();
    return ((C.state && C.state.items) || []).filter(function (i) { return i.product_id === S.p.id && i.design_json === want; })[0] || null;
  }

  /* Dark fabric: numbers of product.js darkTint / configurator.js DARK_FABRIC */
  function tint(hex) {
    var n = parseInt(hex.slice(1), 16), rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    var q = Math.min(1, (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255 / 0.12), k = 1 - q * q * (3 - 2 * q);
    return { k: k, fill: 'rgb(' + rgb.map(function (v) { return Math.round(v + k * (Math.max(v, 80) - v)); }).join(',') + ')' };
  }

  /* ── the designer's file ──────────────────────────────────────── */
  function load(src, cors) {
    return new Promise(function (ok, no) {
      var i = new Image();
      if (cors) i.crossOrigin = 'anonymous';
      i.onload = function () { ok(i); };
      i.onerror = function () { no(new Error('image ' + src)); };
      i.src = src;
    });
  }
  /* 2 MB: fetched only for the close-up or once a size is picked */
  function full() {
    if (!S.full) {
      S.full = load(S.a.image_url, true).then(function (img) {
        S.dims = { w: img.naturalWidth, h: img.naturalHeight };
        print.src = img.src;
        frame(); // not still: the close-up may be on its way
        paint();
        return img;
      });
      S.full.catch(function () { S.full = null; }); // the next tap tries again
    }
    return S.full;
  }

  /* ── stage ────────────────────────────────────────────────────── */
  function frame(still) {
    if (!S.dims || !S.p) return;
    var w = stage.clientWidth, h = stage.clientHeight, d = desk.matches, seg = d ? 92 : 76;
    var s = d ? Math.min(w * 0.96, (h - seg + 30) * 1.04) : Math.min(w * 1.14, (h - seg + 40) * 1.12);
    var r = rects(area()).front, p = place(S.dims.w, S.dims.h, r), bh = BOX.w * r.h / r.w;
    var pw = s * BOX.w * p.iw, ph = s * bh * p.ih, cy = s * (BOX.y + p.ny * bh);
    var top = d ? Math.max(0, (h - seg - s) / 2) : -s * 0.025;
    var close = S.view === 'close';
    if (still) stage.classList.add('is-still');
    cam.style.top = top + 'px';
    var set = {
      '--s': s + 'px', '--pw': pw + 'px', '--ph': ph + 'px', '--oy': cy + 'px',
      '--px': s * (BOX.x + p.nx * BOX.w) - pw / 2 + 'px', '--py': cy - ph / 2 + 'px',
      '--z': close ? Math.min((w - 32) / pw, (h - seg - 32) / ph) : 1,
      '--ty': (close ? (h - seg) / 2 - cy - top : 0) + 'px'
    };
    for (var k in set) cam.style.setProperty(k, set[k]);
    if (still) { void stage.offsetWidth; stage.classList.remove('is-still'); }
  }
  function look(v) {
    if (S.state !== 'ok') return;
    S.view = v;
    stage.classList.toggle('is-close', v === 'close');
    [].forEach.call(stage.querySelectorAll('[data-view]'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === v)); });
    frame();
    if (v === 'close') full().catch(function () { /* the small picture stays */ });
  }
  /* the name shrinks until its longest word fits; 20 px is the floor, then it may break */
  function fit() {
    var n = $('ds-name');
    n.style.cssText = '';
    var f = parseFloat(getComputedStyle(n).fontSize);
    while (n.scrollWidth > n.clientWidth && f > 20) n.style.fontSize = --f + 'px';
    if (n.scrollWidth > n.clientWidth) n.style.overflowWrap = 'anywhere';
  }

  /* ── render ───────────────────────────────────────────────────── */
  function renderState() {
    var miss = S.state === 'missing', box = $('ds-state');
    ds.hidden = bar.hidden = $('ds-more').hidden = true;
    document.body.classList.remove('atl-abar-on');
    box.hidden = false;
    if (miss) document.title = t('atl.ds.goneT', 'Такого рисунка нет') + ' — LOOM';
    box.innerHTML = miss
      ? '<div class="atl-empty atl-center"><span class="atl-cv"><span class="ds-404">404</span></span>' +
        '<h1 class="atl-t2">' + esc(t('atl.ds.goneT', 'Такого рисунка нет')) + '</h1>' +
        '<p class="atl-lead">' + esc(t('atl.ds.goneL', 'Его могли убрать, или в ссылке опечатка. Остальные рисунки — в маркете.')) + '</p>' +
        '<div class="atl-btns"><a class="atl-btn atl-btn-p" href="market.html" data-tma-main>' + esc(t('atl.nav.market', 'Маркет')) + '</a>' +
        '<a class="atl-btn" href="index.html">' + esc(t('atl.nav.home', 'Главная')) + '</a></div></div>'
      : '<div class="atl-empty" role="alert"><h1 class="atl-t2">' + esc(t('atl.state.errT', 'Что-то пошло не так')) + '</h1>' +
        '<p class="atl-lead">' + esc(t('atl.state.errL', 'Не удалось загрузить страницу. Проверьте интернет и обновите её.')) + '</p>' +
        '<div class="atl-btns"><button type="button" class="atl-btn atl-btn-g" data-act="retry">' + esc(t('atl.reload', 'Обновить')) + '</button></div></div>';
  }
  function render() {
    if (S.state === 'loading') return;
    if (S.state !== 'ok') { renderState(); return; }
    var a = S.a, n = $('ds-name'), h = String(a.author || '').replace(/^@/, '');
    $('ds-state').hidden = true;
    ds.hidden = bar.hidden = false;
    ds.removeAttribute('aria-busy');
    document.body.classList.add('atl-abar-on');
    document.title = t('atl.ds.doc', '{name} — футболка с принтом | LOOM').replace('{name}', function () { return a.title; });
    var can = document.querySelector('link[rel="canonical"]');
    if (can) can.href = 'https://loomdesign.uz/design/' + a.id;

    n.textContent = a.title;
    n.className = 'ds-name' + (a.title.length > 22 ? ' is-long' : a.title.length > 9 ? ' is-mid' : '');
    $('ds-price').textContent = $('ds-bar-price').textContent = money(total(a));
    $('ds-by').innerHTML = esc(t('atl.ds.by', 'Рисунок')) + ' ' + (/^[a-z0-9_.]{3,24}$/i.test(h)
      ? '<a href="designer.html?handle=' + encodeURIComponent(h) + '">@' + esc(h) + '</a>' : esc(a.author || 'LOOM'));
    print.alt = t('atl.ds.alt', 'Принт {name} на футболке').replace('{name}', function () { return a.title; });
    $('ds-fav').innerHTML = window.LOOM_FAV ? window.LOOM_FAV.heart('artwork', a.id, a.title) : '';

    $('ds-cols').innerHTML = colors().map(function (c, i) {
      return '<label class="ds-col"><input class="ds-sr" type="radio" name="ds-col" value="' + i + '"' + (i === S.color ? ' checked' : '') + '><i style="background:' + c.hex + '"></i>' + esc(colorName(c)) + '</label>';
    }).join('');
    $('ds-szs').innerHTML = ((S.p.config && S.p.config.sizes) || []).map(function (z) {
      return '<label class="ds-sz"><input class="ds-sr" type="radio" name="ds-size" value="' + esc(z) + '"' + (z === S.size ? ' checked' : '') + '>' + esc(z) + '</label>';
    }).join('');

    var rest = S.list.filter(function (x) { return x.id !== a.id; });
    var same = rest.filter(function (x) { return x.author === a.author; });
    var by = same.length > 1, more = (by ? same : rest).slice(0, 12);
    $('ds-more').hidden = !more.length;
    $('ds-more-h').textContent = by ? t('atl.ds.moreBy', 'Ещё рисунки {author}').replace('{author}', a.author) : t('atl.ds.more', 'Другие рисунки');
    $('ds-row').innerHTML = more.map(function (x) {
      return '<a class="ds-it" href="/design/' + esc(x.id) + '"><span class="atl-cv"><img src="' + esc(x.thumb_url || x.image_url) + '" alt="" loading="lazy" decoding="async"></span><b translate="no">' + esc(x.title) + '</b><small>' + esc(money(total(x))) + '</small></a>';
    }).join('');
    dye();
    frame(true);
    paint();
    fit();
  }
  function dye() {
    var c = tint(color().hex);
    stage.style.setProperty('--fill', c.fill);
    stage.style.setProperty('--fold', c.k.toFixed(3));
    stage.classList.toggle('is-dark', c.k > 0);
  }

  /* Swap markup and keep keyboard focus on the same control */
  function setHtml(el, html) {
    if (el.__html === html) return;
    var f = document.activeElement, had = f && el.contains(f) ? f.getAttribute('data-act') : null;
    el.innerHTML = el.__html = html;
    if (had) {
      f = el.querySelector('[data-act="' + had + '"]:not([disabled])') || el.querySelector('[data-act="inc"],[data-act="add"]');
      if (f) f.focus();
    }
  }
  /* everything that follows colour, size, busy and the cart */
  function paint() {
    if (S.state !== 'ok') return;
    var l = line(), err = S.need && !S.size;
    $('ds-sizes').classList.toggle('is-need', err);
    $('ds-err').textContent = err ? t('atl.prod.pickSize', 'Выберите размер') : '';
    $('ds-bar-size').textContent = S.size ? t('atl.prod.sizeIs', 'Размер: {size}').replace('{size}', S.size)
      : (window.LOOM_I18N.productName ? window.LOOM_I18N.productName(S.p) : S.p.name_ru);
    $('ds-fee').textContent = t('atl.ds.fee', '{amount}. По Ташкенту 2–4 рабочих дня после производства.')
      .replace('{amount}', money(window.LOOM_CART ? window.LOOM_CART.deliveryFee() : 30000));
    [].forEach.call($('ds-tb').rows, function (r) { r.classList.toggle('is-on', r.cells[0].textContent === S.size); });
    var buy = function (main) {
      return l
        ? '<div class="ds-step" role="group" aria-label="' + esc(t('atl.prod.inCartN', 'В корзине: {n}').replace('{n}', l.quantity)) + '">' +
          '<button type="button" data-act="dec" aria-label="' + esc(l.quantity > 1 ? t('atl.cart.dec', 'Уменьшить') : t('atl.cart.remove', 'Удалить')) + '">−</button>' +
          '<span>' + esc(l.quantity + ' ' + t('atl.prod.inCart', 'в корзине')) + '</span>' +
          '<button type="button" data-act="inc" aria-label="' + esc(t('atl.cart.inc', 'Увеличить')) + '"' + (l.quantity >= 99 ? ' disabled' : '') + '>+</button></div>' +
          (main ? '<a class="atl-lnk" href="cart.html" data-tma-main>' + esc(t('atl.cart.goCart', 'Перейти в корзину')) + '</a>' : '')
        : '<button type="button" class="atl-btn atl-btn-p ds-cta" data-act="add"' + (main ? ' data-tma-main' : '') + (S.busy ? ' aria-disabled="true"' : '') + '>' + // not disabled: it would drop keyboard focus
          esc(S.busy ? t('atl.ds.busy', 'Готовим…') : t('atl.prod.toCartShort', 'В корзину')) + '</button>';
    };
    /* the desktop copy also feeds Telegram's MainButton (shell.js) */
    [['ds-buy', true], ['ds-bar-buy', false]].forEach(function (b) {
      var el = $(b[0]), had = el.querySelector('.ds-step');
      setHtml(el, buy(b[1]));
      if (l && !had) el.querySelector('.ds-step').classList.add('is-pop'); // only when the button turns into it
    });
  }

  /* ── print file and mockups (configurator.js captureProofs) ───── */
  function canvas(w, h) { var c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h); return c; }
  function blob(c, type, q) {
    return new Promise(function (ok, no) {
      c.toBlob(function (b) { c.width = c.height = 0; if (b) ok(b); else no(new Error('canvas')); }, type, q); // 0: iOS frees the memory
    });
  }
  /* image in a print rect, as drawElementIn */
  function drawArt(ctx, img, r) {
    var w = img.naturalWidth, h = img.naturalHeight, p = place(w, h, rects(area()).front);
    var f = p.scalePct / 100 * (TEX * 0.30) * (r.w / REF.w) / Math.max(w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, r.x + p.nx * r.w - w * f / 2, r.y + p.ny * r.h - h * f / 2, w * f, h * f);
  }
  /* 235 dpi, at most 12 MP (iOS) and 14.5 MiB (POST /api/uploads takes 15); never under 150 dpi */
  function printFile(img) {
    var R = rects(area()), r = R.front, inch = R.platen.w / 2.54 / r.w;
    var min = inch * 150, s = Math.min(inch * 235, Math.sqrt(12e6 / (r.w * r.h)));
    return (function go() {
      var c = canvas(r.w * s, r.h * s), ctx = c.getContext('2d');
      ctx.scale(s, s);
      drawArt(ctx, img, { x: 0, y: 0, w: r.w, h: r.h });
      return blob(c, 'image/png').then(function (b) {
        if (b.size <= 14.5 * 1048576 || s <= min) return b;
        s = Math.max(min, s * Math.sqrt(14.5 * 1048576 / b.size) * 0.95);
        return go();
      });
    })();
  }
  function mockup(tee, hex, img) {
    var N = 900, l = canvas(N, N), x = l.getContext('2d'), c = tint(hex), i;
    x.drawImage(tee, 0, 0, N, N);
    if (hex.toUpperCase() !== '#FFFFFF') {
      x.globalCompositeOperation = 'multiply';
      x.globalAlpha = c.k;
      for (i = 0; i < 3 && c.k > 0; i++) x.drawImage(tee, 0, 0, N, N);
      x.globalAlpha = 1;
      x.fillStyle = c.fill;
      x.fillRect(0, 0, N, N);
      x.globalCompositeOperation = 'destination-in';
      x.drawImage(tee, 0, 0, N, N);
    }
    var o = canvas(N, N), y = o.getContext('2d'), r = rects(area()).front;
    y.fillStyle = '#F2F0EB'; // JPEG has no alpha; a white tee needs a ground
    y.fillRect(0, 0, N, N);
    y.save();
    y.shadowColor = 'rgba(19, 19, 17, 0.22)';
    y.shadowBlur = N * 0.09;
    y.shadowOffsetX = N * 0.022;
    y.shadowOffsetY = N * 0.030;
    y.drawImage(l, 0, 0);
    y.restore();
    if (img) drawArt(y, img, { x: BOX.x * N, y: BOX.y * N, w: BOX.w * N, h: BOX.w * N * r.h / r.w });
    return blob(o, 'image/jpeg', 0.85);
  }
  function upload(b, name) {
    var fd = new FormData(), tok = window.LOOM_AUTH.getToken();
    fd.append('file', new File([b], name, { type: b.type }));
    return fetch(api() + '/api/uploads', { method: 'POST', body: fd, credentials: 'include', headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
      .then(function (r) {
        if (!r.ok) throw Object.assign(new Error('upload'), { status: r.status });
        return r.json();
      }).then(function (j) { if (!j.key) throw new Error('upload'); return j.key; });
  }
  /* each file is made and sent once per visit: the print is the same for every
     size and colour, a mockup for every size */
  function once(k, make) {
    if (!S.files[k]) {
      S.files[k] = make();
      S.files[k].catch(function () { delete S.files[k]; });
    }
    return S.files[k];
  }
  function proofs(img, hex) {
    var soft = function () { return null; }; // a mockup is a preview: the order is fine without it
    return Promise.all([
      once('print', function () { return printFile(img).then(function (b) { return upload(b, 'front-print.png'); }); }),
      once('front' + hex, function () { return load(TEE).then(function (g) { return mockup(g, hex, img); }).then(function (b) { return upload(b, 'front-mockup.jpg'); }); }).catch(soft),
      once('back' + hex, function () { return load(TEE_BACK).then(function (g) { return mockup(g, hex); }).then(function (b) { return upload(b, 'back-mockup.jpg'); }); }).catch(soft)
    ]);
  }

  /* ── cart ─────────────────────────────────────────────────────── */
  function toLogin() {
    location.href = 'login.html?next=' + encodeURIComponent(location.pathname.replace(/^\//, '') + location.search);
  }
  function needSize() {
    S.need = true;
    paint();
    $('ds-sizes').scrollIntoView({ block: 'center', behavior: calm.matches ? 'auto' : 'smooth' });
    var row = $('ds-szs'), i = row.querySelector('input');
    if (i) i.focus({ preventScroll: true });
    /* shake once the row has scrolled into view, clear of the phone bar */
    row.classList.remove('is-shake');
    if (S.seen) S.seen.disconnect();
    S.seen = new IntersectionObserver(function (es, o) {
      if (!es[0].isIntersecting) return;
      o.disconnect();
      row.classList.add('is-shake');
    }, { threshold: 0.95, rootMargin: '0px 0px -75px 0px' });
    S.seen.observe(row);
  }
  function add() {
    var C = window.LOOM_CART, from = document.activeElement;
    if (!C) return;
    if (!S.size) { needSize(); return; }
    if (line()) return;
    var size = S.size, col = color();
    S.busy = true;
    paint();
    say(t('atl.ds.busy', 'Готовим…'));
    /* LOOM-363: no account = a guest account; sign-in only if the API has no guest route */
    window.LOOM_AUTH.ensureSession().then(function (u) {
      if (!u) throw Object.assign(new Error('session'), { status: navigator.onLine === false ? 0 : 401 });
      return full();
    }).then(function (img) {
      return proofs(img, col.hex);
    }).then(function (k) {
      return C.add({
        productId: S.p.id, designJson: designJson(S.a, S.dims, col.hex, size, area()),
        logoKey: S.a.image_key, backLogoKey: null, frontPrintKey: k[0], backPrintKey: null,
        frontMockupKey: k[1], backMockupKey: k[2], modelKey: null, unitPrice: total(S.a), quantity: 1
      });
    }).then(function () {
      if (window.LOOM_TRACK) window.LOOM_TRACK.event('cfg_cart');
      var l = line();
      S.busy = false;
      paint(); // now, so that the drawer returns focus to a button that stays
      if (!document.contains(from)) from = document.activeElement;
      if (desk.matches && l && C.drawerOn()) C.openDrawer(from, { added: { id: l.id } });
      else toast(t('cart.added', 'Добавлено в корзину') + ' · ' + size + ', ' + colorName(col));
    }).catch(function (e) {
      if (e.status === 401) { toLogin(); return; }
      if (e.code === 'invalid_file_key') S.files = {}; // another account signed in meanwhile: send the files again
      var k = { product_unavailable: 'cfg.productUnavailable', size_unavailable: 'cfg.sizeUnavailable', color_unavailable: 'cfg.colorUnavailable' }[e.code];
      toast(k ? t(k, '') : t('atl.ds.addErr', 'Не удалось добавить в корзину. Проверьте интернет и попробуйте ещё раз.'), true);
    }).then(function () { S.busy = false; paint(); });
  }
  function step(d) {
    var l = line();
    if (!l) return;
    if (l.quantity + d < 1) { window.LOOM_CART.removeLater(l.id); return; } // its toast has Undo and is read out
    window.LOOM_CART.setQty(l.id, l.quantity + d);
    say(t('atl.prod.inCartN', 'В корзине: {n}').replace('{n}', l.quantity));
  }

  /* ── events ───────────────────────────────────────────────────── */
  document.addEventListener('touchstart', function () {}, { passive: true }); // iOS Safari shows :active only with one
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-act], [data-view]');
    if (b) {
      if (b.hasAttribute('data-view')) { look(b.getAttribute('data-view')); return; }
      var a = b.getAttribute('data-act');
      if (a === 'add') { if (!S.busy) add(); }
      else if (a === 'inc') step(1);
      else if (a === 'dec') step(-1);
      else if (a === 'guide') guide.showModal();
      else if (a === 'guide-x') guide.close();
      else if (a === 'retry') start();
      return;
    }
    if (e.target === guide) { guide.close(); return; }
    if (e.target.closest('#ds-edit') && S.a) {
      try {
        sessionStorage.setItem('loom_pending_art', JSON.stringify({
          id: S.a.id, title: S.a.title, image_url: S.a.image_url, image_key: S.a.image_key, markup: S.a.markup || 0, author: S.a.author || null
        }));
      } catch (err) { /* private mode: the configurator just opens empty */ }
      return;
    }
    if (e.target.closest('#ds-stage') && !e.target.closest('.atl-fav, .ds-seg')) look(S.view === 'tee' ? 'close' : 'tee');
  });
  ds.addEventListener('change', function (e) {
    if (e.target.name === 'ds-col') { S.color = Number(e.target.value); dye(); }
    else if (e.target.name === 'ds-size') { S.size = e.target.value; S.need = false; full().catch(function () { /* add() says it */ }); }
    paint();
  });
  window.addEventListener('loom:cart', function () { if (!S.busy) paint(); });
  window.addEventListener('loom:langchange', render);
  window.addEventListener('resize', function () { if (S.state === 'ok') { frame(true); fit(); } });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (S.state === 'ok') fit(); });

  /* ── load ─────────────────────────────────────────────────────── */
  function get(path) {
    return fetch(api() + path).then(function (r) { if (r.status === 404) return null; if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  /* ponytail: reads the whole public list (40 a page, one page today) to find
     one print; add GET /api/artworks/:id when the list passes 400. */
  function prints(n, acc) {
    return get('/api/artworks?page=' + n).then(function (j) {
      acc = acc.concat(j.items || []);
      return (j.items || []).length && j.total > acc.length && n < 10 ? prints(n + 1, acc) : acc;
    });
  }
  function start() {
    S.state = 'loading';
    $('ds-state').hidden = true;
    ds.hidden = false;
    ds.setAttribute('aria-busy', 'true');
    Promise.all([prints(1, []), get('/api/products/' + SLUG)]).then(function (r) {
      S.list = r[0].filter(function (x) { return /^https?:\/\//.test(x.image_url || ''); });
      S.p = r[1];
      S.a = S.list.filter(function (x) { return x.id === id; })[0];
      if (!S.a || !S.p || !S.p.active) { // no such print, or the tee is off sale
        document.head.insertAdjacentHTML('beforeend', '<meta name="robots" content="noindex">');
        S.state = 'missing';
        render();
        return;
      }
      /* the designer's app sent width and height: trust the picture when they differ */
      print.onload = function () {
        var w = print.naturalWidth, h = print.naturalHeight;
        if (!S.dims || Math.abs(S.dims.w / S.dims.h / (w / h) - 1) > 0.01) { S.dims = { w: w, h: h }; frame(); paint(); }
        print.hidden = false;
      };
      S.dims = { w: S.a.width || 1, h: S.a.height || 1 };
      print.src = S.a.thumb_url || S.a.image_url;
      S.state = 'ok';
      render();
    }).catch(function () { S.state = 'error'; render(); });
  }
  start();
})();
