/* ================================================================
   LOOM — home page (index.html), Atelye; redesign 2026-12 (canvas L101/W101).

   1. Intro loader: wordmark, bar and 000–100 counter, then the red
      curtain wipes into the page. index.html's head script decides
      whether it plays (html.atl-intro); a tap skips it.
   2. First visit (canvas L102): one sheet, "Yaratishni boshlash" or
      "Avval do‘konni ko‘raman". Shown once; a visitor who already chose
      a language is not on a first visit (the language lives in the
      menu and the footer). ?welcome shows it on demand. Never inside
      Telegram (it has its own first-visit flow).
   3. Seasonal banner: the next holiday by Tashkent date, countdown.
   4. Juftlik to'plamlari: vertical auto carousel.
   5. Scroll fallback for the header/banner scroll animations
      (index.html CSS) where scroll-driven animations are missing.
   6. Tavsiya qilamiz: garments (GET /api/products) and designer
      prints (GET /api/artworks), up to 30 cards, last row veiled.
   7. Dizaynsiz kiyimlar (desktop, W101): the blank garments with
      live price, colours and sizes.
   Desktop, signed in: unpaid-order strip under the header. Phone: open-order pill next to the floating cart.
================================================================ */
'use strict';
(function () {
  var d = document.documentElement;
  var $ = function (id) { return document.getElementById(id); };
  var I = function () { return window.LOOM_I18N; };
  function t(key, fb) {
    try { var s = I() && I().t(key); return s && s !== key ? s : fb; } catch (e) { return fb; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function api() { return (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'; }
  function money(n) { return I() ? I().formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' so‘m'; }
  var q = new URLSearchParams(location.search);
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var desk = window.matchMedia && matchMedia('(min-width: 900px)').matches;

  /* ── 1. Intro loader ─────────────────────────────────────────── */
  var afterIntro = [];
  function introDone() { afterIntro.splice(0).forEach(function (f) { f(); }); }

  function intro() {
    var el = $('atl-splash');
    if (!el || !d.classList.contains('atl-intro')) return introDone();
    clearTimeout(window.__atlIntroFailsafe);
    window.scrollTo(0, 0);
    var hold = !!window.__atlIntroHold;
    var coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
    /* desktop: the whole intro (count + wipe) stays within 1.2 s */
    var D = reduce ? 0 : desk ? 600 : (coarse ? 1100 : 1600);
    var WIPE = desk ? 480 : 880;
    el.style.setProperty('--atl-intro-d', D + 'ms');
    var n = $('atl-splash-n'), t0 = performance.now(), raf = 0, ended = false;

    (function count(now) {
      var p = Math.min(1, ((now || t0) - t0) / (D || 1));
      n.textContent = String(Math.round(100 * (1 - Math.pow(1 - p, 3)))).padStart(3, '0');
      if (p < 1) raf = requestAnimationFrame(count);
    })();

    function finish() {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(raf);
      n.textContent = '100';
      function off() { d.classList.remove('atl-intro'); introDone(); }
      var cur = el.querySelector('.atl-splash-cur');
      if (reduce || !cur.animate) return off();
      /* the curtain rises over the loader, the loader goes, the curtain lifts off */
      var wipe = cur.animate([
        { transform: 'translateY(100%)' },
        { transform: 'translateY(0)', offset: 0.5 },
        { transform: 'translateY(-100%)' }
      ], { duration: WIPE, easing: 'cubic-bezier(.2, 0, 0, 1)' });
      setTimeout(function () {
        el.style.background = 'none';
        [].forEach.call(el.children, function (c) { if (c !== cur) c.style.visibility = 'hidden'; });
      }, WIPE / 2);
      wipe.onfinish = off;
    }
    el.addEventListener('click', finish);
    if (!hold) setTimeout(finish, desk ? D : D + 120);
  }

  /* ── 2. First visit: one sheet (canvas L102) ─────────────────── */
  /* Phone: a bottom sheet that follows the finger (LOOM_SHEET, Vaul
     curve, same pattern as the cart drawer in assets/cart.js); desktop:
     a centred card (CSS keyframe). Esc, the backdrop, a drag down or
     "Avval do‘konni ko‘raman" close it; "Yaratishni boshlash" goes to
     the configurator. Either way it does not come back. */
  var ONB_KEY = 'loom_onb';
  function wantsOnboarding() {
    if (d.classList.contains('tma')) return false;
    if (q.has('welcome')) return true;
    try { return !localStorage.getItem(ONB_KEY) && !localStorage.getItem('loom_lang'); }
    catch (e) { return false; }
  }
  function isDesk() { return window.matchMedia && matchMedia('(min-width: 900px)').matches; }

  function onboarding() {
    var box = $('hm-wel'), dim = $('hm-wel-dim');
    if (!box || !wantsOnboarding()) return;
    var opener = document.activeElement, timer = 0;
    function seen() { try { localStorage.setItem(ONB_KEY, '1'); } catch (e) {} }
    function setInert(on) {
      [].forEach.call(document.body.children, function (el) {
        if (el !== box && el !== dim && el.tagName !== 'SCRIPT' && el.id !== 'loom-consent') el.inert = on;
      });
    }
    function close() {
      if (box.hidden || timer) return;
      seen();
      document.removeEventListener('keydown', onKey);
      function done() {
        timer = 0;
        box.hidden = dim.hidden = true;
        box.style.transform = dim.style.opacity = '';
        d.classList.remove('atl-onb-open');
        setInert(false);
        if (opener && opener.focus && document.contains(opener)) opener.focus({ preventScroll: true });
      }
      if (isDesk() || reduce) return done();
      box.style.transform = 'translateY(105%)';
      dim.style.opacity = '0';
      timer = setTimeout(done, 320);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); return close(); }
      if (e.key !== 'Tab') return;
      var f = [].filter.call(box.querySelectorAll('a[href],button'), function (x) { return x.offsetParent; });
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }
    box.addEventListener('click', function (e) {
      if (e.target.closest('[data-wel-close]')) close();
      else if (e.target.closest('[data-wel-go]')) seen();
    });
    dim.addEventListener('click', close);
    if (window.LOOM_SHEET) window.LOOM_SHEET.attach(box, { onClose: close, backdrop: dim, enabled: function () { return !isDesk(); } });

    box.hidden = dim.hidden = false;
    d.classList.add('atl-onb-open');
    setInert(true);
    document.addEventListener('keydown', onKey);
    if (!isDesk() && !reduce) {
      /* slide up from below: a CSS transition, so a drag can catch it */
      box.style.transition = dim.style.transition = 'none';
      box.style.transform = 'translateY(100%)';
      dim.style.opacity = '0';
      void box.offsetHeight;
      box.style.transition = dim.style.transition = '';
    }
    box.style.transform = dim.style.opacity = '';
    $('hm-wel-h').focus({ preventScroll: true });
  }
  afterIntro.push(onboarding);
  intro();

  /* ── 3. Seasonal banner (canvas HOL) ─────────────────────────── */
  /* Hard-coded for now: the admin banner editor is a later backend PR
     that will serve this list from the API. One entry per holiday:
     month (0-based), day, i18n key part, background, text colour,
     photo, photo x-position, CTA (create = configurator, pair/gift =
     the configurator's ready templates, for a couple or one tee). */
  var SEASONS = [
    { m: 0, d: 1, k: 'ny', bg: '#25463b', fg: '#ffffff', img: 'images/home/season-newyear.webp', x: '55%', cta: 'create' },
    { m: 0, d: 14, k: 'jan14', bg: '#284361', fg: '#ffffff', img: 'images/home/season-jan14.webp', x: '70%', cta: 'create' },
    { m: 1, d: 14, k: 'feb14', bg: '#cd493e', fg: '#ffffff', img: 'images/home/season-feb14.webp', x: '70%', cta: 'pair' },
    { m: 2, d: 8, k: 'mar8', bg: '#f5d5d2', fg: '#111418', img: 'images/home/season-mar8.webp', x: '68%', cta: 'gift' }
  ];
  var TZ = 5 * 3600e3; /* Tashkent, UTC+5, no DST */
  /* the next holiday from `now`, and when it starts (ms) */
  function nextSeason(now) {
    var yr = new Date(now + TZ).getUTCFullYear();
    return SEASONS.map(function (h) {
      var at = [yr, yr + 1].map(function (y) { return Date.UTC(y, h.m, h.d) - TZ; })
        .filter(function (a) { return a > now; })[0];
      return { h: h, at: at };
    }).sort(function (a, b) { return a.at - b.at; })[0];
  }
  /* ponytail: one runnable check, `?seasontest` in the console */
  if (q.has('seasontest')) {
    console.assert(nextSeason(Date.UTC(2026, 11, 17)).h.k === 'ny', 'Dec 17: New Year');
    console.assert(nextSeason(Date.UTC(2026, 11, 31, 19, 0)).h.k === 'jan14', '1 Jan 00:00 Tashkent: 14 Jan');
    console.assert(nextSeason(Date.UTC(2027, 1, 14, 12)).h.k === 'mar8', '14 Feb noon: 8 Mar');
    console.assert(nextSeason(Date.UTC(2027, 2, 9)).h.k === 'ny', '9 Mar: next New Year');
  }

  function setKey(el, key, fb) {
    el.setAttribute('data-i18n', key);
    el.textContent = t(key, fb);
  }
  function season() {
    var a = $('hm-ban');
    if (!a) return;
    var s = nextSeason(Date.now()), h = s.h, light = h.fg === '#ffffff';
    var st = document.body.style;
    st.setProperty('--hm-bg', h.bg);
    st.setProperty('--hm-fg', h.fg);
    st.setProperty('--hm-pill', light ? 'rgba(255, 255, 255, .14)' : 'rgba(255, 255, 255, .5)');
    st.setProperty('--hm-box', light ? 'rgba(17, 20, 24, .2)' : 'rgba(255, 255, 255, .5)');
    st.setProperty('--hm-cta', light ? 'rgba(17, 20, 24, .24)' : 'rgba(255, 255, 255, .6)');
    a.style.setProperty('--hm-pos', h.x);
    var ph = $('hm-ban-ph');
    if (ph.getAttribute('src') !== h.img) ph.src = h.img;
    var pre = 'atl.home.sea.' + h.k + '.';
    setKey($('hm-ban-t'), pre + 'until', '');
    setKey($('hm-ban-sub'), pre + 'sub', '');
    setKey($('hm-ban-name'), pre + 'name', '');
    setKey($('hm-ban-date'), pre + 'date', '');
    setKey($('hm-ban-cta'), h.cta === 'create' ? 'atl.nav.create' : 'atl.home.sea.cta' + (h.cta === 'pair' ? 'Pair' : 'Gift'), '');
    a.href = h.cta === 'create' ? 'configurator.html' : 'configurator.html?slug=tshirt-regular&tpl' + (h.cta === 'pair' ? '&pair=1' : '');

    function tick() {
      var l = Math.max(0, s.at - Date.now());
      if (!l) return season(); /* the holiday started: move to the next one */
      var p2 = function (n) { return String(n).padStart(2, '0'); };
      var v = [Math.floor(l / 864e5), p2(Math.floor(l / 36e5) % 24), p2(Math.floor(l / 6e4) % 60)];
      var bs = $('hm-ban-cd').querySelectorAll('b');
      v.forEach(function (x, i) { bs[i].textContent = x; });
      var label = t('atl.home.cd.aria', '{name}: {d} kun {h} soat {m} daqiqa qoldi')
        .replace('{name}', t(pre + 'name', '')).replace('{d}', v[0]).replace('{h}', v[1]).replace('{m}', v[2]);
      $('hm-ban-cd').setAttribute('aria-label', label);
      a.setAttribute('aria-label', label + '. ' + t(pre + 'sub', '') + '. ' + $('hm-ban-cta').textContent);
    }
    clearInterval(season.timer);
    season.timer = setInterval(tick, 30000);
    season.tick = tick;
    tick();
  }
  window.addEventListener('loom:langchange', function () { if (season.tick) season.tick(); });

  /* ── 4. Juftlik to'plamlari: vertical auto carousel ──────────── */
  /* 3.5 s per slide; pauses while touched, hovered or focused; no
     rotation with reduced motion. Hidden slides are aria-hidden and
     the card's label names the visible one. */
  function pairs() {
    var card = $('hm-pair'), track = $('hm-pair-track');
    if (!card) return;
    var slides = track.children, dots = card.querySelectorAll('.hm-pair-dots i');
    var i = 0, hold = false, last = Date.now();
    function paint() {
      track.style.transform = 'translateY(' + (-100 * i) + '%)';
      [].forEach.call(slides, function (s, k) { s.setAttribute('aria-hidden', String(k !== i)); });
      [].forEach.call(dots, function (d, k) { d.classList.toggle('is-on', k === i); });
      card.setAttribute('aria-label', t('atl.home.pairs', 'Juftlik to‘plamlari') + ': ' + slides[i].textContent.trim());
    }
    function on() { hold = true; }
    function off() { hold = false; last = Date.now(); }
    ['pointerenter', 'pointerdown', 'focusin'].forEach(function (e) { card.addEventListener(e, on); });
    ['pointerleave', 'pointerup', 'pointercancel', 'focusout'].forEach(function (e) { card.addEventListener(e, off); });
    if (!reduce) setInterval(function () {
      if (hold || document.hidden || Date.now() - last < 3500) return;
      i = (i + 1) % slides.length;
      last = Date.now();
      paint();
    }, 500);
    window.addEventListener('loom:langchange', paint);
    paint();
  }

  /* ── 5. Scroll fallback ──────────────────────────────────────── */
  /* Browsers without CSS scroll-driven animations get the header and
     banner progress as --hm-h (0..1 over 160 px) and --hm-p (over
     252 px); reduced motion snaps the header at 160 px. */
  function scrollFallback() {
    if (desk || (window.CSS && CSS.supports && CSS.supports('animation-timeline: scroll()'))) return;
    var queued = false;
    function paint() {
      queued = false;
      var y = window.scrollY || 0;
      d.style.setProperty('--hm-h', reduce ? (y >= 160 ? '1' : '0') : Math.min(1, y / 160).toFixed(3));
      d.style.setProperty('--hm-p', reduce ? '0' : Math.min(1, y / 252).toFixed(3));
    }
    window.addEventListener('scroll', function () {
      if (!queued) { queued = true; requestAnimationFrame(paint); }
    }, { passive: true });
    paint();
  }

  /* ── 6. Tavsiya qilamiz ──────────────────────────────────────── */
  /* Garments (GET /api/products) and designer prints (GET /api/artworks),
     shuffled and repeated up to 30 cards. The last row is veiled under
     the catalogue button: inert, so out of reach for taps, focus and
     readers. A designer print is shown on the tee (teeArt) and a tap hands
     it to the configurator, as assets/market.js tryOn. */
  function productName(p) {
    return I() && I().productName ? I().productName(p) : (p.name_ru || p.slug || '');
  }
  /* Photoreal transparent pictures, by slug (LOOM-344); the same map is in
     products-catalog.js and assets/product.js. */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-v1.webp'
  };
  var MAX = 30, garments = null, works = [], pinned = [];
  /* Prints shown first, by artwork id: KHABIB, ISLAM MAKHACHEV, McGregor. */
  var PIN = [15, 14, 18];
  /* A print on the oversize tee photo, composed in the browser so any print
     the admin adds gets it. Chest box on the 1200 px tee: 456x504 at
     (372, 222), top-aligned (prints carry their own margin). Same markup
     in market.js, search.js and products-catalog.js. */
  function teeArt(src) {
    return '<span class="atl-cv atl-gtile" style="padding:4%"><span style="position:relative;display:block;width:100%;aspect-ratio:1;isolation:isolate">' +
      '<img src="images/home/hero-tee-v1.webp" alt="" decoding="async" style="position:absolute;inset:0">' +
      '<img src="' + esc(src) + '" alt="" loading="lazy" decoding="async" style="position:absolute;left:31%;top:18.5%;width:38%;height:42%;object-position:50% 0;mix-blend-mode:multiply"></span></span>';
  }
  function card(c) {
    var F = window.LOOM_FAV;
    var h = '<a class="atl-pc" href="' + esc(c.href) + '"' + (c.art ? ' data-art="' + esc(c.art) + '"' : '') + '>' +
      (c.art ? teeArt(c.img) : '<span class="atl-cv atl-gtile">' + (c.img ? '<img src="' + esc(c.img) + '" alt="" loading="lazy" decoding="async">' : '') + '</span>') +
      '<span class="atl-pc-nm">' + esc(c.name) + '</span>' +
      (c.price ? '<span class="atl-pc-pr">' + esc(money(c.price)) + '</span>' : '') + '</a>';
    return F && c.fav ? F.wrap(h, c.fav[0], c.fav[1], c.name) : h;
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), x = a[i]; a[i] = a[j]; a[j] = x; }
    return a;
  }
  var order = null;
  function renderRec() {
    var box = $('home-rec');
    if (!garments) return;
    var tee = garments.filter(function (p) { return p.slug === 'tshirt-regular'; })[0];
    var pool = garments.map(function (p) {
      return { href: 'product.html?slug=' + encodeURIComponent(p.slug), img: PHOTO[p.slug] || p.thumbnail_url, name: productName(p), price: p.price, fav: ['product', p.id] };
    });
    function work(a) {
      /* a print on the oversize tee: garment price + the designer's markup */
      return { href: 'configurator.html?slug=tshirt-regular', art: a.id, img: a.thumb_url || a.image_url, name: a.title, price: tee ? Number(tee.price) + Number(a.markup || 0) : 0, fav: ['artwork', a.id] };
    }
    var top = pinned.map(work);
    pool = pool.concat(works.map(work));
    if (!pool.length && !top.length) return;
    /* shuffled once per visit; a language switch keeps the order */
    if (!order) {
      order = [];
      while (pool.length && order.length < MAX - top.length) order = order.concat(shuffle(pool.map(function (_, k) { return k; })));
      order = order.slice(0, MAX - top.length);
    }
    box.innerHTML = top.concat(order.map(function (k) { return pool[k]; })).map(card).join('');
    veil();
  }
  function veil() {
    var box = $('home-rec');
    if (!order) return; /* static cards (no live data): nothing veiled */
    var cols = getComputedStyle(box).gridTemplateColumns.split(' ').length || 2;
    var n = box.children.length, cut = n <= cols ? n : n - (n % cols || cols);
    [].forEach.call(box.children, function (c, k) { c.inert = k >= cut; });
  }
  /* ── 7. Dizaynsiz kiyimlar (desktop) ─────────────────────────── */
  function blankCard(p) {
    var L = I() ? I().getLang() : 'ru';
    var cfg = (p.config && typeof p.config === 'object') ? p.config : {};
    var cols = (cfg.colors || []).filter(function (c) { return c.available !== false; })
      .map(function (c) { return c['name_' + L] || c.name_ru || ''; }).filter(Boolean);
    var sz = cfg.sizes || [];
    var meta = [cols.join(', '), sz.length ? sz[0] + (sz.length > 1 ? '–' + sz[sz.length - 1] : '') : ''].filter(Boolean).join(' · ');
    var href = 'product.html?slug=' + encodeURIComponent(p.slug);
    var TY = { 'tshirt-regular': 'atl.cat.tee', 'hoodie-regular': 'atl.cat.hoodie', 'sweatshirt': 'atl.cat.sweat' };
    var nm = TY[p.slug] ? t(TY[p.slug], productName(p)) : productName(p);
    var img = PHOTO[p.slug] || p.thumbnail_url || '';
    return '<article class="atl-blank"><a class="atl-blank-img" href="' + href + '" tabindex="-1" aria-hidden="true">' +
        (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" decoding="async">' : '') + '</a>' +
      '<div class="atl-blank-tx"><span class="atl-blank-hd"><a href="' + href + '">' + esc(nm) + '</a><b>' + esc(t('atl.land.from', '{price}').replace('{price}', money(p.price))) + '</b></span>' +
        '<span class="atl-blank-meta">' + esc(meta) + '</span>' +
        '<span class="atl-blank-b"><a class="atl-btn atl-btn-p" href="configurator.html?slug=' + encodeURIComponent(p.slug) + '">' + esc(t('atl.blank.add', 'Dizayn qo‘shish')) + '</a>' +
        '<a class="atl-btn" href="' + href + '">' + esc(t('atl.blank.buy', 'Dizaynsiz olish')) + '</a></span></div></article>';
  }
  function renderBlanks() {
    var box = $('home-blanks');
    if (!box || !garments) return;
    var list = garments.filter(function (p) { return (p.product_type || 'custom') === 'custom'; }).slice(0, 3);
    if (list.length) box.innerHTML = list.map(blankCard).join('');
  }
  window.addEventListener('loom:langchange', renderBlanks);
  /* the ready templates are static cards in index.html, printed on the tee: its live price */
  function renderTplPrice() {
    if (!garments) return;
    var tee = garments.filter(function (p) { return p.slug === 'tshirt-regular'; })[0];
    if (!tee) { $('home-tpl').parentNode.hidden = true; return; } /* tee off sale */
    [].forEach.call(document.querySelectorAll('#home-tpl .atl-pc-pr'), function (el) {
      el.textContent = t('atl.land.from', '{price}').replace('{price}', money(tee.price));
    });
  }
  window.addEventListener('loom:langchange', renderTplPrice);

  function loadRec() {
    var base = api();
    Promise.all([
      fetch(base + '/api/products').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
      fetch(base + '/api/artworks?page=1').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
    ]).then(function (res) {
      /* garments only: ready-made designs live in the catalogue */
      garments = (res[0].products || []).filter(function (p) {
        return p.active !== false && (p.product_type || 'custom') !== 'ready';
      });
      var all = ((res[1] && res[1].items) || []).filter(function (a) { return a.image_url; });
      all.forEach(function (a) { arts[a.id] = a; });
      pinned = PIN.map(function (id) { return arts[id]; }).filter(Boolean);
      works = all.filter(function (a) { return pinned.indexOf(a) === -1; }).slice(0, 12);
      renderRec();
      renderBlanks();
      renderTplPrice();
    }).catch(function () { /* the static cards from index.html stay */ });
  }
  window.addEventListener('loom:langchange', renderRec);
  /* a print card hands the artwork to the configurator (assets/market.js tryOn) */
  var arts = {};
  var recBox = $('home-rec');
  if (recBox) recBox.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-art]');
    var a = el && arts[el.getAttribute('data-art')];
    if (!a) return;
    try {
      sessionStorage.setItem('loom_pending_art', JSON.stringify({
        id: a.id, title: a.title, image_url: a.image_url, image_key: a.image_key,
        markup: a.markup || 0, author: a.author || null
      }));
    } catch (err) { /* private mode: the configurator just opens empty */ }
  });
  if (window.matchMedia) {
    ['(min-width: 600px)', '(min-width: 900px)'].forEach(function (m) {
      var mq = matchMedia(m);
      if (mq.addEventListener) mq.addEventListener('change', veil);
    });
  }

  /* Desktop, signed in: a dark strip under the header while an order
     still waits for its card transfer (links to the payment screen). */
  var unpaid = null;
  function paintStrip() {
    var old = $('home-strip');
    if (old) old.remove();
    if (!unpaid) return;
    var min = Math.ceil((unpaid.pay_deadline - Date.now()) / 60000);
    if (min < 1) return;
    var el = document.createElement('div');
    el.id = 'home-strip';
    el.className = 'atl-home-strip';
    el.setAttribute('role', 'status');
    el.innerHTML = '<svg class="atl-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2"/></svg>' +
      '<span>' + esc(t('atl.home.unpaid', 'Buyurtma {id}: {left}').replace('{id}', '#' + unpaid.id)
        .replace('{left}', t('atl.orders.payWithin', '{min} daqiqa ichida to‘lang').replace('{min}', min))) + '</span>' +
      '<a class="atl-btn atl-btn-p" href="order.html?id=' + encodeURIComponent(unpaid.id) + '">' + esc(t('atl.co.toPay', 'To‘lovga o‘tish')) + '</a>';
    var hd = document.querySelector('.atl-hdr');
    if (hd) hd.parentNode.insertBefore(el, hd.nextSibling);
  }
  /* Phone (canvas L101/L507, LOOM-396): the newest open order as a small
     dark pill next to the floating cart, "status · date", to its page. */
  var openOrder = null;
  var UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr'];
  function day(ms) {
    var dt = new Date(Number(ms)), lg = I() ? I().getLang() : 'uz';
    if (lg === 'uz') return dt.getDate() + '-' + UZ_MONTHS[dt.getMonth()];
    return dt.toLocaleDateString(lg === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'long' });
  }
  function ordStatus(o) {
    if (o.status === 'shipped') return t('atl.st.shipped', 'Yo‘lda');
    if (o.status === 'producing') return t('atl.st.production', 'Ishlab chiqarishda');
    if (o.payment_method === 'p2p' && o.status === 'new') {
      if (o.payment_status === 'pending') return t('atl.st.review', 'To‘lov tekshirilmoqda');
      if (o.payment_status !== 'paid') return t('atl.st.awaiting', 'To‘lov kutilmoqda');
    }
    return t('atl.ordbar.new', 'Qabul qilindi');
  }
  function paintBar() {
    var old = $('home-ordbar');
    if (old) old.remove();
    if (!openOrder) return;
    var el = document.createElement('a');
    el.id = 'home-ordbar';
    el.className = 'atl-ordbar';
    el.href = 'order.html?id=' + encodeURIComponent(openOrder.id);
    var line = ordStatus(openOrder) + ' · ' + day(openOrder.created_at);
    el.setAttribute('aria-label', t('atl.trk.title', 'Buyurtma holati') + ' #' + openOrder.id + ': ' + line);
    el.innerHTML = '<span class="atl-ordbar-i"><svg class="atl-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10"/></svg></span>' +
      '<span>' + esc(line) + '</span><svg class="atl-ic atl-ic-s" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
    document.body.appendChild(el);
  }
  function loadUnpaid() {
    var tok = window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken();
    var cached = false;
    try { cached = !!sessionStorage.getItem('loom_user'); } catch (e) { /* private mode */ }
    if (d.classList.contains('tma') || (!tok && !cached)) return;
    fetch(api() + '/api/me/orders', { credentials: 'include', headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var now = Date.now(), list = (j && j.orders) || [];
        if (!desk) {
          openOrder = list.filter(function (o) { return o.status !== 'delivered' && o.status !== 'cancelled'; })
            .sort(function (a, b) { return b.created_at - a.created_at; })[0] || null;
          return paintBar();
        }
        unpaid = list.filter(function (o) {
          return o.payment_method === 'p2p' && o.status === 'new' &&
            (o.payment_status === 'unpaid' || o.payment_status === 'failed') && o.pay_deadline > now;
        }).sort(function (a, b) { return a.pay_deadline - b.pay_deadline; })[0] || null;
        paintStrip();
      })
      .catch(function () { /* no strip */ });
  }
  window.addEventListener('loom:langchange', function () { paintStrip(); paintBar(); });

  season();
  pairs();
  scrollFallback();
  loadUnpaid();
  loadRec();
})();
