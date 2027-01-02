/* ================================================================
   LOOM — catalogue (catalog.html). Redesign 2026-12, canvas L201–L205
   (phone) and W102a / W102 (desktop).

   catalog.html            garment tiles + "your own design" tiles; on
                           desktop also a row per garment, couples and
                           gifts, the create band and delivery/payment.
   catalog.html?type=tee   one garment: section tabs (desktop, W102),
                           the create card (3 ways into the
                           configurator), editable templates (tee only),
                           ready designer prints on that garment, the
                           blank garment (Dizayn qo‘shish / Dizaynsiz
                           olish) and the garments coming soon.

   Landing pages load this file too, for [data-land-works="<slug>"]: a row
   of four ready prints on that garment.

   Data: GET /api/products (garments, prices, colours) and
   GET /api/artworks?page=1 (designer prints). The static tiles and
   cards in catalog.html stay when the API fails.

   A designer print opens the configurator on that garment with the
   print placed, through the same sessionStorage hand-off as the market
   (the configurator reads loom_pending_art); on the tee it opens /design/<id>.
================================================================ */
'use strict';
(function () {
  var home = document.getElementById('ct-home');
  var box = document.getElementById('ct-type');
  /* landing pages (futbolka-, hudi-, svitshot-s-printom): only four ready prints on that garment */
  var land = document.querySelector('[data-land-works]');
  if (!land && (!home || !box)) return;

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
  function api() {
    if (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) return window.LOOM_CONFIG.API_BASE;
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? 'http://localhost:8787' : 'https://api.loomdesign.uz';
  }
  function lang() { var I = window.LOOM_I18N; return (I && I.getLang && I.getLang()) || 'ru'; }
  function name(p) {
    var I = window.LOOM_I18N;
    return (I && I.productName ? I.productName(p) : p.name_ru) || p.slug || '';
  }
  function price(n) {
    var I = window.LOOM_I18N;
    return I && I.formatPrice ? I.formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' so‘m';
  }
  function from(n) { return t('atl.land.from', '{price}dan').replace('{price}', price(n)); }

  /* Garment types in canvas order. `sold`: on sale today, so its page can
     offer "create" before the API answers. `re` finds the live product by slug;
     a type with no live product shows as "Tez orada" (polo, cap and
     joggers are off sale on purpose; there is no zip hoodie yet). */
  var TYPES = [
    { k: 'tee', re: /^t-?shirt|^tee/, bg: '#eef3fb', img: 'images/home/hero-tee-640-v1.webp', wide: 1, sold: 1 },
    { k: 'hoodie', re: /^hood/, bg: '#f3eee8', img: 'images/garments/hoodie-front-640-v1.webp', sold: 1 },
    { k: 'sweat', re: /^sweatshirt/, bg: '#eef6ef', img: 'images/garments/sweatshirt-front-640-v1.webp', sold: 1 },
    { k: 'polo', re: /^polo/, bg: '#fbeeee', img: 'images/catalog/polo.webp' },
    { k: 'cap', re: /^cap/, bg: '#f2f0fa', img: 'images/catalog/cap.webp' },
    { k: 'pants', re: /^(sweat)?pants|^jogger/, bg: '#f4f5f7', img: 'images/catalog/pants.webp' },
    { k: 'zip', re: /^zip/, bg: '#fff4d6', img: 'images/catalog/zip-hoodie.webp' }
  ];
  /* Photoreal transparent pictures, by slug; the same map is in
     assets/product.js and assets/home.js. */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-640-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-640-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-640-v1.webp'
  };
  function artOf(p) {
    return PHOTO[p.slug] || (/^https:\/\//.test(p.thumbnail_url || '') ? p.thumbnail_url : '');
  }
  /* the first live product of each type, in API display order */
  function liveOf(k) {
    var ty = TYPES.filter(function (x) { return x.k === k; })[0];
    return ty && products ? products.filter(function (p) { return ty.re.test(p.slug || '') && (p.product_type || 'custom') !== 'ready'; })[0] : null;
  }
  function colors(p) {
    return ((p.config && p.config.colors) || []).filter(function (c) { return c.available !== false && /^#[0-9a-f]{3,8}$/i.test(c.hex || ''); });
  }

  /* /uz/ and /en/ pages link within their language (tools/build-locales.mjs) */
  var L10N = /^\/(uz|en)(?:\/|$)/.exec(location.pathname);
  var CAT = L10N ? '/' + L10N[1] + '/catalog' : 'catalog.html';
  var HOME = L10N ? '/' + L10N[1] + '/' : 'index.html';

  var products = null, works = [], failed = false;
  var type = (/[?&]type=([a-z]+)/.exec(location.search) || [])[1] || '';
  if (!TYPES.some(function (x) { return x.k === type; })) type = '';

  /* ── default view ─────────────────────────────────────────────── */
  function tile(ty) {
    var p = liveOf(ty.k), cls = 'ct-tile' + (ty.wide ? ' ct-w' : '');
    var head = '<img class="ct-tile-img" src="' + esc(p ? artOf(p) || ty.img : ty.img) + '" alt="" decoding="async"' + (p ? '' : ' loading="lazy"') + '>' +
      '<b class="ct-tile-t">' + esc(t('atl.cat.t.' + ty.k, ty.k)) + '</b>';
    if (!p) {
      return '<div class="' + cls + ' ct-soon" aria-disabled="true" style="--tb:' + ty.bg + '">' + head +
        '</div>';
    }
    var cs = colors(p), L = lang();
    var thumbs = ty.k === 'tee' && works.length
      ? '<span class="ct-thumbs" aria-hidden="true">' + works.slice(0, 3).map(function (a) {
        return '<span>' + teeArt(a.thumb_url || a.image_url) + '</span>';
      }).join('') + '</span>' : '';
    return '<a class="' + cls + '" href="' + CAT + '?type=' + ty.k + '" style="--tb:' + ty.bg + '">' + head +
      '<span class="ct-tile-pr">' + esc(from(p.price)) + '</span>' +
      (cs.length ? '<span class="ct-dots" role="img" aria-label="' + esc(t('atl.cat.colors', 'Ranglar: {list}').replace('{list}', cs.map(function (c) { return c['name_' + L] || c.name_ru || c.hex; }).join(', '))) + '">' +
        cs.map(function (c) { return '<i style="background:' + c.hex + '"></i>'; }).join('') + '</span>' : '') +
      thumbs + '</a>';
  }

  function fw(h, type, id, nm) { return window.LOOM_FAV ? window.LOOM_FAV.wrap(h, type, id, nm) : h; }
  function garmentCard(p) {
    var art = artOf(p);
    return fw('<a class="atl-pc" href="product.html?slug=' + encodeURIComponent(p.slug) + '">' +
      '<span class="atl-cv atl-gtile">' + (art ? '<img src="' + esc(art) + '" alt="" loading="lazy" decoding="async">' : '') + '</span>' +
      '<span class="atl-pc-nm">' + esc(name(p)) + '</span>' +
      '<span class="atl-pc-pr">' + esc(price(p.price)) + '</span></a>', 'product', p.id, name(p));
  }
  /* a designer print on garment p's photo, chest box calibrated on the
     1200 px pictures (tee and sweatshirt share it; the hoodie's sits under
     the hood). Same markup as assets/home.js teeArt. */
  var CHEST = { 'hoodie-regular': 'top:24%;height:33%' };
  function teeArt(src, p) {
    var g = (p && PHOTO[p.slug]) || 'images/home/hero-tee-640-v1.webp';
    return '<span class="atl-cv atl-gtile" style="padding:4%"><span style="position:relative;display:block;width:100%;aspect-ratio:1;isolation:isolate">' +
      '<img src="' + esc(g) + '" width="640" height="640" alt="" loading="lazy" decoding="async" style="position:absolute;inset:0">' +
      '<img src="' + esc(src) + '" alt="" loading="lazy" decoding="async" style="position:absolute;left:31%;width:38%;' + ((p && CHEST[p.slug]) || 'top:18.5%;height:42%') + ';object-position:50% 0;mix-blend-mode:multiply"></span></span>';
  }
  /* a designer print on garment p: garment price + the designer's markup */
  function workCard(a, p) {
    var nm = window.LOOM_SHELL ? window.LOOM_SHELL.artName(a.title) : a.title;
    // the tee has a page per print; other garments open the configurator
    return fw('<a class="atl-pc" ' + (p.slug === 'tshirt-regular' ? 'href="/design/' + esc(a.id) + '">'
      : 'href="configurator.html?slug=' + encodeURIComponent(p.slug) + '" data-art="' + esc(a.id) + '">') +
      teeArt(a.thumb_url || a.image_url, p) +
      '<span class="atl-pc-nm">' + esc(nm) + '</span>' +
      '<span class="atl-pc-pr">' + esc(price(Number(p.price) + Number(a.markup || 0))) + '</span></a>', 'artwork', a.id, nm);
  }

  /* The configurator's ready templates (configurator.js TPLS), printed on the
     back of the tee: template mode works on the tee only (_tplIsTee), so other
     garments have no such section. Pictures: tplDraw on the configurator's own
     2D tee. The same cards are static in index.html. */
  var TPL = 'configurator.html?slug=tshirt-regular&amp;tpl';
  var TPLS = [['only-you', 'Only You'], ['girlfriend', 'Girlfriend'], ['wifey', 'I ♥ my Wifey'], ['super-hot', 'Super Hot Girlfriend']];
  function tplCard(x, p) {
    return '<a class="atl-pc" href="' + TPL + '=' + x[0] + '"><span class="atl-cv atl-gtile" style="padding:4%">' +
      '<img src="images/templates/' + x[0] + '-v1.webp" width="640" height="640" alt="" loading="lazy" decoding="async"></span>' +
      '<span class="atl-pc-nm">' + esc(x[1]) + '</span>' +
      (p ? '<span class="atl-pc-pr">' + esc(from(p.price)) + '</span>' : '') + '</a>';
  }

  /* blank garment card (shared .atl-blank in assets/atelye.css): colours
     and sizes come from the API, nothing else is claimed */
  function blankCard(p) {
    var L = lang(), sz = (p.config && p.config.sizes) || [];
    var meta = [colors(p).map(function (c) { return c['name_' + L] || c.name_ru || ''; }).filter(Boolean).join(', '),
      sz.length ? sz[0] + (sz.length > 1 ? '–' + sz[sz.length - 1] : '') : ''].filter(Boolean).join(' · ');
    var href = 'product.html?slug=' + encodeURIComponent(p.slug), art = artOf(p);
    return '<article class="atl-blank atl-blank-wide"><a class="atl-blank-img" href="' + href + '" tabindex="-1" aria-hidden="true">' +
        (art ? '<img src="' + esc(art) + '" alt="" loading="lazy" decoding="async">' : '') + '</a>' +
      '<div class="atl-blank-tx"><span class="atl-blank-hd"><a href="' + href + '">' + esc(name(p)) + '</a><b>' + esc(price(p.price)) + '</b></span>' +
        '<span class="atl-blank-meta">' + esc(meta) + '</span>' +
        '<span class="atl-blank-b"><a class="atl-btn atl-btn-p" href="configurator.html?slug=' + encodeURIComponent(p.slug) + '">' + esc(t('atl.blank.add', 'Dizayn qo‘shish')) + '</a>' +
        '<a class="atl-btn" href="' + href + '">' + esc(t('atl.blank.buy', 'Dizaynsiz olish')) + '</a></span></div></article>';
  }

  function renderHome() {
    var tiles = document.getElementById('ct-tiles');
    var soon = TYPES.filter(function (x) { return !liveOf(x.k); });
    tiles.innerHTML = TYPES.filter(function (x) { return liveOf(x.k); }).map(tile).join('');
    document.getElementById('ct-soon-tiles').innerHTML = soon.map(tile).join('');
    document.getElementById('ct-soon-sec').hidden = !soon.length;
    /* desktop rows: the blank garment + three designer prints on it */
    [].forEach.call(home.querySelectorAll('[data-row]'), function (row) {
      var p = liveOf(row.getAttribute('data-row'));
      if (!p) { row.closest('.ct-row').hidden = true; return; }
      row.innerHTML = garmentCard(p) + works.slice(0, 3).map(function (a) { return workCard(a, p); }).join('');
    });
  }

  /* ── one garment (?type=) ─────────────────────────────────────── */
  var PLUS = '<svg viewBox="0 0 256 256" width="16" height="16" aria-hidden="true"><path d="M228,128a12,12,0,0,1-12,12H140v76a12,12,0,0,1-24,0V140H40a12,12,0,0,1,0-24h76V40a12,12,0,0,1,24,0v76h76A12,12,0,0,1,228,128Z"/></svg>';
  var ARROW = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  function renderType() {
    var ty = TYPES.filter(function (x) { return x.k === type; })[0];
    var title = t('atl.cat.t.' + ty.k, ty.k);
    var p = products ? liveOf(ty.k) : null;
    var head = '<nav class="ct-crumbs atl-only-d" aria-label="' + esc(t('atl.cat.crumbs', 'Sahifa yo‘li')) + '"><ol>' +
      '<li><a href="' + HOME + '">' + esc(t('atl.nav.home', 'Bosh sahifa')) + '</a></li><li aria-hidden="true">/</li>' +
      '<li><a href="' + CAT + '">' + esc(t('atl.cat.h1', 'Katalog')) + '</a></li><li aria-hidden="true">/</li>' +
      '<li aria-current="page">' + esc(title) + '</li></ol></nav>' +
      '<h1 class="atl-t1 ct-h1 atl-only-d">' + esc(title) + '</h1>';
    /* off-sale garments (polo, cap, joggers, zip hoodie): no notify button, there is no backend for it */
    var soonList = products ? TYPES.filter(function (x) { return !liveOf(x.k); }) : [];
    var hasWorks = !!(p && works.length);
    /* section tabs (W102) */
    var hasTpl = ty.k === 'tee';
    var tabs = [['#ct-type', 'atl.cat.all', 'Hammasi'], hasTpl && ['#ct-tp', 'atl.cat.tplTab', 'Shablonlar'], hasWorks && ['#ct-rd', 'atl.cat.ready', 'Tayyor dizaynlar'],
      p && ['#ct-bl', 'atl.cat.optBlank', 'Bo‘sh kiyim'], soonList.length && ['#ct-soon', 'atl.cat.soon', 'Tez orada']].filter(Boolean);
    if (p) {
      head += '<nav class="ct-tabs" aria-label="' + esc(t('atl.cat.tabsAria', 'Sahifa bo‘limlari')) + '">' + tabs.map(function (x, i) {
        return '<a href="' + x[0] + '"' + (i ? '' : ' aria-current="true"') + '>' + esc(t(x[1], x[2])) + '</a>';
      }).join('') + '</nav>';
    }

    if (products && !p) {
      box.innerHTML = head + '<p class="ct-empty">' + esc(t('atl.cat.soonL', 'Bu kiyim tez orada sotuvga chiqadi.')) + '</p>' +
        '<div class="atl-btns"><a class="atl-btn" href="' + CAT + '">' + esc(t('atl.cat.back', 'Katalogga qaytish')) + '</a></div>';
      return;
    }
    /* no answer yet, or none at all */
    var wait = products ? '' : failed
      ? '<div class="atl-empty" role="alert"><h2 class="atl-t2">' + esc(t('atl.state.errT', 'Nimadir noto‘g‘ri ketdi')) + '</h2>' +
        '<p class="atl-lead">' + esc(t('atl.sr.err', 'Katalogni yuklab bo‘lmadi. Internetni tekshirib, qayta urining.')) + '</p>' +
        '<button type="button" class="atl-btn atl-btn-g" data-ct-retry>' + esc(t('cat.retry', 'Qayta urinish')) + '</button></div>'
      : '<div class="atl-pgrid atl-pgrid-r ct-grid4" aria-busy="true" aria-label="' + esc(t('atl.sr.loading', 'Katalog yuklanmoqda…')) + '">' +
        new Array(5).join('<div class="atl-pc"><span class="atl-skel atl-gtile"></span><span class="atl-skel" style="height:14px;width:70%"></span></div>') + '</div>';
    if (wait && !ty.sold) { box.innerHTML = head + wait; return; }
    var slug = p ? p.slug : '';
    var cfg = 'configurator.html' + (slug ? '?slug=' + encodeURIComponent(slug) : '');
    var garment = p ? artOf(p) || ty.img : ty.img;
    var print = works[0] ? works[0].thumb_url || works[0].image_url : 'images/home/hero-print-suzani-v1.png';
    var step = function (key, fb, extra) {
      return '<li><a href="' + cfg + '"><span class="ct-step-art"><img src="' + esc(garment) + '" alt="" decoding="async">' + extra + '</span>' +
        '<span>' + esc(t(key, fb)) + '</span></a></li>';
    };
    var html = head +
      '<section class="ct-make" aria-labelledby="ct-mk">' +
        '<div class="ct-make-h"><h2 id="ct-mk">' + esc(t('atl.cat.createT', 'O‘z dizayningizni yarating')) + '</h2>' +
          '<a class="ct-make-btn" href="' + cfg + '">' + PLUS + esc(t('atl.cat.create', 'Yaratish')) + '</a>' +
          (p ? '<span class="ct-make-pr">' + esc(from(p.price)) + '</span>' : '') + '</div>' +
        '<ol class="ct-steps">' +
          step('atl.cat.optBlank', 'Bo‘sh kiyim', '') +
          step('atl.cat.optImg', 'Rasm qo‘ying', '<span class="ct-step-pr ct-step-up"><img src="' + esc(print) + '" alt=""></span>') +
          step('atl.cat.optReady', 'Tayyor', '<span class="ct-step-pr"><img src="' + esc(print) + '" alt=""></span>') +
        '</ol>' +
      '</section>';
    if (hasTpl) {
      html += '<section class="ct-sec" aria-labelledby="ct-tp"><div class="ct-row-h"><h2 class="ct-h2" id="ct-tp">' + esc(t('atl.cat.tpl', 'Tahrirlanadigan shablonlar')) + '</h2>' +
        '<a class="ct-all" href="' + TPL + '"><span>' + esc(t('atl.cat.tplAll', 'Barcha shablonlar')) + '</span>' + ARROW + '</a></div>' +
        '<div class="atl-pgrid atl-pgrid-r ct-grid4">' + TPLS.map(function (x) { return tplCard(x, p); }).join('') + '</div></section>';
    }
    html += wait;
    if (hasWorks) {
      html += '<section class="ct-sec" id="ct-rd" aria-labelledby="ct-rd-h"><div class="ct-row-h"><h2 class="ct-h2" id="ct-rd-h">' + esc(t('atl.cat.ready', 'Tayyor dizaynlar')) + '</h2>' +
        '<a class="ct-all" href="market.html"><span>' + esc(t('atl.cat.readyAll', 'Barcha dizaynlar')) + '</span>' + ARROW + '</a></div>' +
        '<div class="atl-pgrid atl-pgrid-r ct-grid4">' + works.map(function (a) { return workCard(a, p); }).join('') + '</div></section>';
    }
    if (p) {
      html += '<section class="ct-sec" aria-labelledby="ct-bl"><h2 class="ct-h2" id="ct-bl">' + esc(t('atl.cat.optBlank', 'Bo‘sh kiyim')) + '</h2>' +
        '<div class="atl-blanks">' + blankCard(p) + '</div></section>';
    }
    if (soonList.length) {
      html += '<section class="ct-sec" id="ct-soon" aria-labelledby="ct-sn"><h2 class="ct-h2" id="ct-sn">' + esc(t('atl.cat.soon', 'Tez orada')) + '</h2>' +
        '<div class="ct-soonl">' + soonList.map(function (x) {
          return '<article class="ct-soonc" aria-disabled="true"><span class="ct-soonc-i"><img src="' + esc(x.img) + '" alt="" loading="lazy" decoding="async"></span>' +
            '<span class="ct-soonc-t"><span class="ct-soonc-b">' + esc(t('atl.cat.soon', 'Tez orada')) + '</span><b>' + esc(t('atl.cat.t.' + x.k, x.k)) + '</b></span></article>';
        }).join('') + '</div></section>';
    }
    box.innerHTML = html;
  }

  /* a landing page: nothing shows until there are prints to show */
  function renderLand() {
    var p = (products || []).filter(function (x) { return x.slug === land.getAttribute('data-land-works'); })[0];
    var sec = land.closest('section');
    sec.hidden = !(p && works.length);
    if (!sec.hidden) land.innerHTML = works.slice(0, 4).map(function (a) { return workCard(a, p); }).join('');
  }

  function render() {
    if (land) renderLand();
    else if (type) renderType();
    else if (products) renderHome();
  }

  if (type && !land) {
    home.hidden = true;
    box.hidden = false;
    /* the phone bar title (assets/shell.js) is the page heading here */
    var mt = document.querySelector('.atl-mtitle');
    if (mt) mt.classList.remove('atl-sr');
    render(); /* the create card works before the API answers */
  }

  /* designer print on a hoodie or sweatshirt: hand the artwork to the configurator */
  document.addEventListener('click', function (e) {
    var tab = e.target.closest && e.target.closest('.ct-tabs a');
    if (tab) [].forEach.call(tab.parentNode.children, function (x) { x.setAttribute('aria-current', String(x === tab)); });
    if (e.target.closest && e.target.closest('[data-ct-retry]')) { failed = false; render(); load(); return; }
    var a = e.target.closest && e.target.closest('[data-art]');
    if (!a) return;
    var w = works.filter(function (x) { return String(x.id) === a.getAttribute('data-art'); })[0];
    if (!w) return;
    try {
      sessionStorage.setItem('loom_pending_art', JSON.stringify({
        id: w.id, title: w.title, image_url: w.image_url, image_key: w.image_key,
        markup: w.markup || 0, author: w.author || null
      }));
    } catch (err) { /* private mode: the configurator just opens empty */ }
  });
  window.addEventListener('loom:langchange', render);

  var base = api();
  function load() { Promise.all([
    fetch(base + '/api/products').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
    fetch(base + '/api/artworks?page=1').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
  ]).then(function (res) {
    products = (res[0] && res[0].products || []).filter(function (p) { return p.active !== false && p.active !== 0; });
    works = ((res[1] && res[1].items) || []).filter(function (a) { return /^https:\/\//.test(a.image_url || ''); }).slice(0, 12);
    render();
  }).catch(function () { failed = true; if (type) render(); /* else the static tiles and cards stay */ }); }
  load();
})();
