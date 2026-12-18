/* ================================================================
   LOOM — home page (index.html), Atelye; redesign 2026-12 (canvas L101/W101).

   1. Intro loader: wordmark, bar and 000–100 counter, then the red
      curtain wipes into the page. index.html's head script decides
      whether it plays (html.atl-intro); a tap skips it.
   2. First-visit onboarding: three skippable cards, language picked
      on the first. Shown once; a visitor who already chose a language
      is not on a first visit. ?welcome (or ?welcome=2|3) shows it on
      demand. Never inside Telegram (it has its own first-visit flow).
   3. Seasonal banner: the next holiday by Tashkent date, countdown.
   4. Juftlik to'plamlari: vertical auto carousel.
   5. Scroll fallback for the header/banner scroll animations
      (index.html CSS) where scroll-driven animations are missing.
   6. Tavsiya qilamiz: garments (GET /api/products) and designer
      prints (GET /api/artworks), up to 30 cards, last row veiled.
   Desktop, signed in: unpaid-order strip under the header.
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

  /* ── 2. Onboarding ───────────────────────────────────────────── */
  var ONB_KEY = 'loom_onb';
  var TEE = '<img src="images/home/hero-tee-v1.webp" alt="" width="1200" height="1200">';
  var ART = [
    '<span class="atl-onb-g">' + TEE + '</span>',
    '<span class="atl-onb-g">' + TEE + '<img class="atl-hero-pr" src="images/home/hero-print-suzani-v1.png" alt="" width="800" height="800"></span>',
    '<span class="atl-onb-g"><img class="atl-onb-pay" src="images/home/onb-pay-v1.webp" alt="" width="600" height="600"></span>'
  ];

  function wantsOnboarding() {
    if (d.classList.contains('tma')) return false;
    if (q.has('welcome')) return true;
    try { return !localStorage.getItem(ONB_KEY) && !localStorage.getItem('loom_lang'); }
    catch (e) { return false; }
  }

  function onboarding() {
    var box = $('atl-onb');
    if (!box || !wantsOnboarding()) return;
    var card = Math.min(3, Math.max(1, parseInt(q.get('welcome'), 10) || 1));
    var opener = document.activeElement;

    function close() {
      try { localStorage.setItem(ONB_KEY, '1'); } catch (e) {}
      box.hidden = true;
      d.style.overflow = '';
      d.classList.remove('atl-onb-open');
      setInert(false);
      document.removeEventListener('keydown', onKey);
      if (opener && opener.focus) opener.focus();
    }
    function btn(cls, href, key, fb, attr) {
      return (href ? '<a class="atl-btn ' + cls + '" href="' + href + '"' : '<button type="button" class="atl-btn ' + cls + '"') +
        ' ' + (attr || '') + '>' + esc(t(key, fb)) + (href ? '</a>' : '</button>');
    }
    /* desktop: one dialog, the three cards side by side */
    function renderDesk(focus) {
      box.classList.add('atl-onb-d');
      $('atl-onb-art').hidden = true;
      $('atl-onb-dots').hidden = true;
      $('atl-onb-skip').hidden = true;
      $('atl-onb-l').hidden = true;
      $('atl-onb-h').textContent = t('atl.onb.title', 'LOOM qanday ishlaydi');
      var cur = I() ? I().getLang() : 'ru';
      [].forEach.call($('atl-onb-lang').children, function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-lang') === cur));
      });
      var top = box.querySelector('.atl-onb-top');
      if (!top.querySelector('[data-onb-x]')) {
        top.insertAdjacentHTML('beforeend', '<button type="button" class="atl-ib" data-onb-close data-onb-x>' +
          '<svg class="atl-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>');
      }
      top.querySelector('[data-onb-x]').setAttribute('aria-label', t('atl.close', 'Yopish'));
      var cards = $('atl-onb-cards');
      if (!cards) {
        cards = document.createElement('div');
        cards.id = 'atl-onb-cards';
        cards.className = 'atl-onb-cards';
        $('atl-onb-l').parentNode.insertBefore(cards, $('atl-onb-btns'));
      }
      cards.innerHTML = ART.map(function (a, i) {
        return '<div class="atl-onb-card"><span class="atl-cv">' + a + '</span>' +
          '<b class="atl-t3">' + esc(t('atl.onb.t' + (i + 1), '')) + '</b><p>' + esc(t('atl.onb.l' + (i + 1), '')) + '</p></div>';
      }).join('');
      $('atl-onb-btns').innerHTML = btn('', '', 'atl.skip', 'O‘tkazib yuborish', 'data-onb-close') +
        btn('atl-btn-p', 'configurator.html', 'atl.nav.create', 'Dizayn yaratish', 'data-onb-done');
      if (focus) $('atl-onb-h').focus();
    }
    function render(focus) {
      if (desk) return renderDesk(focus);
      $('atl-onb-art').innerHTML = ART[card - 1];
      $('atl-onb-h').textContent = t('atl.onb.t' + card, '');
      $('atl-onb-l').textContent = t('atl.onb.l' + card, '');
      var dots = $('atl-onb-dots');
      dots.setAttribute('aria-label', card + ' / 3');
      [].forEach.call(dots.children, function (i, k) { i.classList.toggle('atl-on', k === card - 1); });
      $('atl-onb-lang').hidden = card !== 1;
      $('atl-onb-skip').hidden = card === 1;
      var cur = I() ? I().getLang() : 'ru';
      [].forEach.call($('atl-onb-lang').children, function (b) {
        b.setAttribute('aria-pressed', String(b.getAttribute('data-lang') === cur));
      });
      $('atl-onb-btns').innerHTML = card < 3
        ? btn('atl-btn-g', '', 'atl.next', 'Keyingi', 'data-onb-next') +
          (card === 1 ? btn('', '', 'atl.skip', 'O‘tkazib yuborish', 'data-onb-close') : '')
        : btn('atl-btn-p', 'configurator.html', 'atl.nav.create', 'Dizayn yaratish', 'data-onb-done') +
          btn('', 'catalog.html', 'atl.home.toCatalog', 'Katalogni ko‘rish', 'data-onb-done');
      if (focus) $('atl-onb-h').focus();
    }
    /* the page behind the dialog is out of reach for focus and readers */
    function setInert(on) {
      [].forEach.call(document.body.children, function (el) {
        if (el !== box && el.tagName !== 'SCRIPT' && el.id !== 'loom-consent') el.inert = on;
      });
    }
    function onKey(e) {
      if (e.key === 'Escape') return close();
      if (e.key !== 'Tab') return;
      var f = [].filter.call(box.querySelectorAll('a[href],button,[tabindex="0"]'), function (x) { return x.offsetParent; });
      if (!f.length) return;
      if (e.shiftKey && (document.activeElement === f[0] || !box.contains(document.activeElement))) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    }

    box.addEventListener('click', function (e) {
      var b = e.target.closest('button,a');
      if (!b) return;
      if (b.hasAttribute('data-lang')) { if (I()) I().setLang(b.getAttribute('data-lang')); return; }
      if (b.hasAttribute('data-onb-next')) { card++; render(true); return; }
      if (b.hasAttribute('data-onb-close')) return close();
      if (b.hasAttribute('data-onb-done')) { try { localStorage.setItem(ONB_KEY, '1'); } catch (x) {} }
    });
    window.addEventListener('loom:langchange', function () { if (!box.hidden) render(false); });
    document.addEventListener('keydown', onKey);
    render(false);
    box.hidden = false;
    d.style.overflow = 'hidden';
    d.classList.add('atl-onb-open');
    setInert(true);
    $('atl-onb-h').focus();
  }
  afterIntro.push(onboarding);
  intro();

  /* ── 3. Seasonal banner (canvas HOL) ─────────────────────────── */
  /* Hard-coded for now: the admin banner editor is a later backend PR
     that will serve this list from the API. One entry per holiday:
     month (0-based), day, i18n key part, background, text colour,
     photo, photo x-position, CTA (create = configurator, pair/gift =
     templates). */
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
    /* TODO(redesign templates PR): pair/gift go to the templates page once it exists. */
    a.href = h.cta === 'create' ? 'configurator.html' : 'catalog.html';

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
     readers. Admin-picked ready designs come in a later PR. */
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
  var MAX = 30, garments = null, works = [];
  function card(c) {
    var F = window.LOOM_FAV;
    var h = '<a class="atl-pc" href="' + esc(c.href) + '">' +
      '<span class="atl-cv atl-gtile">' + (c.img ? '<img src="' + esc(c.img) + '" alt="" loading="lazy" decoding="async">' : '') + '</span>' +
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
    }).concat(works.map(function (a) {
      /* a print on the oversize tee: garment price + the designer's markup */
      return { href: 'market.html', img: a.image_url, name: a.title, price: tee ? Number(tee.price) + Number(a.markup || 0) : 0, fav: ['artwork', a.id] };
    }));
    if (!pool.length) return;
    /* shuffled once per visit; a language switch keeps the order */
    if (!order) {
      order = [];
      while (order.length < MAX) order = order.concat(shuffle(pool.map(function (_, k) { return k; })));
      order = order.slice(0, MAX);
    }
    box.innerHTML = order.map(function (k) { return card(pool[k]); }).join('');
    veil();
  }
  function veil() {
    var box = $('home-rec');
    if (!order) return; /* static cards (no live data): nothing veiled */
    var cols = getComputedStyle(box).gridTemplateColumns.split(' ').length || 2;
    var n = box.children.length, cut = n <= cols ? n : n - (n % cols || cols);
    [].forEach.call(box.children, function (c, k) { c.inert = k >= cut; });
  }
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
      works = ((res[1] && res[1].items) || []).filter(function (a) { return a.image_url; }).slice(0, 12);
      renderRec();
    }).catch(function () { /* the static cards from index.html stay */ });
  }
  window.addEventListener('loom:langchange', renderRec);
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
  function loadUnpaid() {
    var tok = window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken();
    var cached = false;
    try { cached = !!sessionStorage.getItem('loom_user'); } catch (e) { /* private mode */ }
    if (!desk || d.classList.contains('tma') || (!tok && !cached)) return;
    fetch(api() + '/api/me/orders', { credentials: 'include', headers: tok ? { Authorization: 'Bearer ' + tok } : {} })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        var now = Date.now();
        unpaid = ((j && j.orders) || []).filter(function (o) {
          return o.payment_method === 'p2p' && o.status === 'new' &&
            (o.payment_status === 'unpaid' || o.payment_status === 'failed') && o.pay_deadline > now;
        }).sort(function (a, b) { return a.pay_deadline - b.pay_deadline; })[0] || null;
        paintStrip();
      })
      .catch(function () { /* no strip */ });
  }
  window.addEventListener('loom:langchange', paintStrip);

  season();
  pairs();
  scrollFallback();
  loadUnpaid();
  loadRec();
})();
