/* ================================================================
   LOOM — search (search.html?q=…). Redesign 2026-12, canvas L206–L208
   (phone) and W103 / W103b (desktop).

   No search API: the page loads the same live data as the catalogue
   (GET /api/products, GET /api/artworks) and filters it here. A garment
   matches on its ru/uz/en names, slug and type words; a designer print
   on its title, tags and designer. Latin and Cyrillic both match:
   lowercase, apostrophes (' ‘ ’ ʻ) dropped, Cyrillic spelled in Uzbek
   Latin, kh/h folded into x (Хабиб = Khabib, худи = xudi = hoodie), and
   names folded by sound (Макгрегор = McGregor, Рик и Морти = Rick and
   Morty). When not every word matches, find() drops filler and colour
   words and understands garment synonyms; a garment that is off sale
   (поло, кепка) says "soon" and shows what is on sale. Checks:
   .claude/page-audit/rig/check-search.mjs, through LOOM_SEARCH.find.

   States (main[data-st]): idle (recent searches + popular chips),
   loading, hits (count + cards, same targets as the catalogue, then a
   "your own design" tile, W103), none (picture, "O‘zim yarataman" to
   the configurator, which takes no text param; on desktop also a line
   of copy and the popular chips, W103b).

   Typing filters live and keeps ?q= in the URL; Enter submits the GET
   form. Recent searches: localStorage, 6 at most, saved when a query
   is opened (URL, Enter or chip) or a result is tapped.
================================================================ */
'use strict';
(function () {
  var main = document.getElementById('main');
  var hitsEl = document.getElementById('sr-hits');
  if (!main || !hitsEl) return;
  var h1 = document.getElementById('sr-h1');
  var status = document.getElementById('sr-status');
  var noneEl = document.getElementById('sr-none');
  var idleEl = document.getElementById('sr-idle');
  h1.removeAttribute('data-i18n'); /* this script owns the heading */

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
  function price(n) {
    var I = window.LOOM_I18N;
    return I && I.formatPrice ? I.formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' so‘m';
  }
  /* /uz/ and /en/ pages link within their language (tools/build-locales.mjs) */
  var L10N = /^\/(uz|en)(?:\/|$)/.exec(location.pathname);
  var SR = L10N ? '/' + L10N[1] + '/search' : 'search.html';

  /* ── matching ────────────────────────────────────────────────── */
  var CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i',
    ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h' };
  function norm(s) {
    s = String(s == null ? '' : s).toLowerCase().replace(/['‘’ʻʼ`´]/g, '');
    s = s.replace(/[а-яёўқғҳ]/g, function (c) { return CYR[c]; });
    if (s.normalize) s = s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
    return s.replace(/kh/g, 'x').replace(/h/g, 'x').replace(/[^a-z0-9]+/g, ' ')
      /* by sound, the same on both sides: Mc/Mac, ck, c, q, w, y, double letters */
      .replace(/\bma?c(?=[a-z]{3})/g, 'mak').replace(/c(?!x)/g, 'k').replace(/q/g, 'k').replace(/w/g, 'v').replace(/y/g, 'i')
      .replace(/([a-z])\1/g, '$1').trim();
  }
  /* type words in three languages; the regexes are the catalogue's (products-catalog.js).
     `says`: how a word for this garment starts, in a query */
  function starts(list) { return new RegExp('^(' + list.split(' ').map(norm).join('|') + ')'); }
  var TYPES = [
    { k: 'tee', re: /^t-?shirt|^tee/, words: 'futbolka futbolkalar tshirts t-shirt tee футболки майка', says: starts('футбол tshirt shirt tees майк mayka оверсайз oversize') },
    { k: 'hoodie', re: /^hood/, words: 'xudi xudilar hudi hoodies худи толстовка', says: starts('худи hudi hoodie толстовк кофт kofta') },
    { k: 'sweat', re: /^sweatshirt/, words: 'svitshotlar sweatshirts свитшоты', says: starts('свитшот свитер sviter sweatshirt sweater кофт kofta') }
  ];
  /* off sale on purpose; the names are the catalogue's (atl.cat.t.*) */
  var OFF = [
    { k: 'polo', re: /^polo$/ },
    { k: 'cap', re: starts('кепк kepka бейсболк beysbolka caps') },
    { k: 'pants', re: starts('штан брюк джоггер shim pants jogger sweatpants') },
    { k: 'zip', re: starts('молни zip zamok') }
  ];
  function wordset(list) { var o = {}; norm(list).split(' ').forEach(function (w) { o[w] = 1; }); return o; }
  var FILLER = wordset('с со и на в для из под мой моя моё купить заказать принт принты принтом принтами рисунок рисунком картинка картинкой дизайн дизайном print prints printed printli design designs dizayn dizaynli rasm rasmli va bilan uchun with and the an for on my');
  var COLOUR = wordset('белый белая белое белые белую чёрный чёрная чёрное чёрные чёрную черный черная черное черные черную oq qora white black');
  var DARK = wordset('чёрный чёрная чёрное чёрные чёрную черный черная черное черные черную qora black');
  /* Photoreal pictures by slug; the same map is in products-catalog.js and assets/home.js. */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-640-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-640-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-640-v1.webp'
  };
  /* popular chips: the garments, then designer searches that have hits today */
  var POPULAR = ['Khabib', 'UFC', 'Tarantino'];

  var items = null, failed = false, artsFailed = false;
  /* the configurator's ready templates and the couple set (products-catalog.js TPLS), printed on the tee */
  var TPLS = [['only-you', 'Only You', 'пара парный парные парная juft juftlik couple matching love любовь'], ['girlfriend', 'Girlfriend', 'пара парный парные парная juftlik couple любовь'], ['wifey', 'I ♥ my Wifey', 'пара парный парные wife жена juftlik couple любовь'], ['super-hot', 'Super Hot Girlfriend', 'пара парный парные juftlik couple']];
  function build(products, arts) {
    var tee = products.filter(function (p) { return p.slug === 'tshirt-regular'; })[0] || products[0];
    var list = products.map(function (p) {
      var ty = TYPES.filter(function (x) { return x.re.test(p.slug || ''); })[0];
      return {
        p: p, k: ty && ty.k, href: 'product.html?slug=' + encodeURIComponent(p.slug), price: p.price,
        img: PHOTO[p.slug] || (/^https:\/\//.test(p.thumbnail_url || '') ? p.thumbnail_url : ''),
        hay: norm([p.slug, p.name_ru, p.name_uz, p.name_en, ty ? ty.words : ''].join(' '))
      };
    });
    /* a designer print opens its own page, on the tee */
    return list.concat(arts.map(function (a) {
      return {
        a: a, name: window.LOOM_SHELL.artName(a.title), by: a.author, img: a.thumb_url || a.image_url,
        href: '/design/' + a.id,
        price: tee ? Number(tee.price) + Number(a.markup || 0) : 0,
        hay: norm([a.title, a.tags, a.author].join(' '))
      };
    }), !tee || tee.slug !== 'tshirt-regular' ? [] : TPLS.map(function (x) {
      return { tpl: 1, name: x[1], img: 'images/templates/' + x[0] + '-v1.webp', price: tee.price,
        href: 'configurator.html?slug=tshirt-regular&tpl=' + x[0], hay: norm(x[1] + ' ' + x[2]) };
    }));
  }
  function off(q) {
    var words = norm(q).split(' ');
    return OFF.filter(function (x) { return words.some(function (w) { return x.re.test(w); }); })[0] || null;
  }
  function find(q) {
    var words = norm(q).split(' ').filter(Boolean);
    if (!words.length || !items) return [];
    function all(list) {
      return items.filter(function (it) { return list.every(function (w) { return it.hay.indexOf(w) !== -1; }); });
    }
    function garments(types) { return items.filter(function (it) { return it.p && (!types.length || types.indexOf(it.k) !== -1); }); }
    var exact = all(words);
    var types = [], dark = false, colour = false;
    var rest = words.filter(function (w) {
      var ty = TYPES.filter(function (x) { return x.says.test(w); });
      ty.forEach(function (x) { types.push(x.k); });
      if (DARK[w]) dark = true;
      if (COLOUR[w]) colour = true;
      return !ty.length && !FILLER[w] && !COLOUR[w];
    });
    /* only a garment: the garment, and for the tee the prints shown on it
       (they are shown on white) */
    if (!rest.length && types.length) {
      return garments(types).concat(types.indexOf('tee') !== -1 && !dark ? items.filter(function (it) { return it.a; }) : []);
    }
    if (!rest.length && colour) return garments([]);
    if (exact.length) return exact;
    if (off(q)) return garments([]);
    if (!rest.length) return items.filter(function (it) { return it.a; });
    var hits = all(rest);
    if (!hits.length) {
      /* any word, most matches first */
      hits = items.map(function (it) {
        return { it: it, n: rest.filter(function (w) { return w.length > 2 && it.hay.indexOf(w) !== -1; }).length };
      }).filter(function (x) { return x.n; }).sort(function (a, b) { return b.n - a.n; }).map(function (x) { return x.it; });
    }
    return hits.concat(types.length ? garments(types).filter(function (g) { return hits.indexOf(g) === -1; }) : []);
  }
  window.LOOM_SEARCH = { find: find, off: off };

  /* ── recent searches ─────────────────────────────────────────── */
  var KEY = 'loom_search_recent';
  function recent() {
    try { var r = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(r) ? r : []; }
    catch (e) { return []; }
  }
  function remember(q) {
    q = String(q || '').trim().slice(0, 60);
    if (!q) return;
    var r = recent().filter(function (x) { return norm(x) !== norm(q); });
    try { localStorage.setItem(KEY, JSON.stringify([q].concat(r).slice(0, 6))); } catch (e) { /* private mode */ }
  }

  /* ── render ──────────────────────────────────────────────────── */
  var CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2"/></svg>';
  function chip(q, label, icon) {
    return '<li><a class="sr-chip" href="' + SR + '?q=' + encodeURIComponent(q) + '">' + (icon || '') + esc(label || q) + '</a></li>';
  }
  /* a designer print on the oversize tee photo (calibrated chest box; same
     markup as assets/home.js teeArt) */
  function teeArt(src) {
    return '<span class="atl-cv atl-gtile" style="padding:4%"><span style="position:relative;display:block;width:100%;aspect-ratio:1;isolation:isolate">' +
      '<img src="images/home/hero-tee-640-v1.webp" width="640" height="640" alt="" loading="lazy" decoding="async" style="position:absolute;inset:0">' +
      '<img src="' + esc(src) + '" alt="" loading="lazy" decoding="async" style="position:absolute;left:31%;top:18.5%;width:38%;height:42%;object-position:50% 0;mix-blend-mode:multiply"></span></span>';
  }
  function card(it) {
    var I = window.LOOM_I18N;
    var name = it.p ? ((I && I.productName ? I.productName(it.p) : it.p.name_ru) || it.p.slug) : it.name;
    var F = window.LOOM_FAV;
    var h = '<a class="atl-pc" href="' + esc(it.href) + '">' +
      (it.a ? teeArt(it.img) : it.tpl ? '<span class="atl-cv atl-gtile" style="padding:4%"><img src="' + esc(it.img) + '" width="640" height="640" alt="" loading="lazy" decoding="async"></span>' : '<span class="atl-cv atl-gtile">' + (it.img ? '<img src="' + esc(it.img) + '" alt="" loading="lazy" decoding="async">' : '') + '</span>') +
      '<span class="atl-pc-nm">' + esc(name) + '</span>' +
      (it.by ? '<span class="sr-by">' + esc(it.by) + '</span>' : '') +
      (it.price ? '<span class="atl-pc-pr">' + esc(it.tpl ? t('atl.land.from', '{price}dan').replace('{price}', price(it.price)) : price(it.price)) + '</span>' : '') + '</a>';
    return F && !it.tpl ? F.wrap(h, it.p ? 'product' : 'artwork', it.p ? it.p.id : it.a.id, name) : h;
  }
  /* closing tile: your own design on the garment the results are about
     (the first garment hit), else on the tee */
  function ownTile(hits) {
    var g = hits.filter(function (it) { return it.p; })[0] || items.filter(function (it) { return it.p && it.p.slug === 'tshirt-regular'; })[0];
    if (!g) return '';
    var ty = TYPES.filter(function (x) { return x.re.test(g.p.slug || ''); })[0];
    return '<a class="sr-own" href="configurator.html?slug=' + encodeURIComponent(g.p.slug) + '">' +
      (g.img ? '<img src="' + esc(g.img) + '" alt="" loading="lazy" decoding="async">' : '') +
      '<b>' + esc(ty ? t('atl.sr.own.' + ty.k, '') || t('atl.cat.createT', 'O‘z dizayningizni yarating') : t('atl.cat.createT', 'O‘z dizayningizni yarating')) + '</b>' +
      '<span>' + esc(t('atl.cat.create', 'Yaratish')) + '</span></a>';
  }
  function inputs() { return document.querySelectorAll('input[name="q"]'); }
  function query() {
    var v = '';
    [].forEach.call(inputs(), function (i) { if (!v && i.offsetParent !== null) v = i.value; });
    return (v || (inputs()[0] || {}).value || '').trim();
  }

  function render() {
    var q = query();
    var st = !q ? 'idle' : items ? 'hits' : failed ? 'err' : 'loading';
    var hits = st === 'hits' ? find(q) : [];
    /* a print may be missing only because the prints did not load */
    if (st === 'hits' && !hits.length) st = artsFailed ? 'err' : 'none';
    var soon = st === 'hits' && hits.every(function (it) { return it.p; }) ? off(q) : null;
    main.setAttribute('data-st', st);

    h1.textContent = st === 'none' ? t('atl.sr.none', '“{q}” topilmadi').replace('{q}', q)
      : st === 'idle' ? t('atl.sr.h1', 'Qidiruv') : t('atl.sr.for', '“{q}” bo‘yicha natijalar').replace('{q}', q);
    status.textContent = soon ? t('atl.sr.soon', '{name} — tez orada. Hozir sotuvda:').replace('{name}', t('atl.cat.t.' + soon.k, soon.k)) : st === 'hits' ? t('atl.sr.count', '{n} ta mahsulot topildi').replace('{n}', hits.length)
      : st === 'none' ? h1.textContent : st === 'loading' ? t('atl.sr.loading', 'Katalog yuklanmoqda…')
      : st === 'err' ? t('atl.sr.err', 'Katalogni yuklab bo‘lmadi.') : '';
    idleEl.hidden = st !== 'idle';
    hitsEl.hidden = st !== 'hits';
    noneEl.hidden = st !== 'none';
    document.getElementById('sr-retry').hidden = st !== 'err';
    document.getElementById('sr-none-img').hidden = st !== 'none';
    hitsEl.innerHTML = hits.length ? hits.map(card).join('') + ownTile(hits) : '';

    if (st === 'idle' || st === 'none') {
      var r = recent();
      document.getElementById('sr-recent').hidden = !r.length;
      document.getElementById('sr-recent-l').innerHTML = r.map(function (x) { return chip(x, x, CLOCK); }).join('');
      /* garments that are on sale, then designer searches with hits */
      var pop = TYPES.filter(function (ty) {
        return !items || items.some(function (it) { return it.p && ty.re.test(it.p.slug || ''); });
      }).map(function (ty) { var w = t('atl.sr.q.' + ty.k, ty.k); return [w, w]; });
      if (items) POPULAR.forEach(function (w) { if (find(w).length) pop.push([w, w]); });
      var chips = pop.map(function (x) { return chip(x[0], x[1]); }).join('');
      document.getElementById('sr-pop-l').innerHTML = chips;
      document.getElementById('sr-none-pop').innerHTML = chips;
    }
  }

  /* ── input ───────────────────────────────────────────────────── */
  var timer = 0;
  document.addEventListener('input', function (e) {
    if (!e.target.matches || !e.target.matches('input[name="q"]')) return;
    var v = e.target.value;
    [].forEach.call(inputs(), function (i) { if (i !== e.target) i.value = v; });
    clearTimeout(timer);
    timer = setTimeout(function () {
      var q = v.trim();
      try { history.replaceState(null, '', q ? location.pathname + '?q=' + encodeURIComponent(q) : location.pathname); } catch (err) { /* file:// */ }
      render();
    }, 150);
  });
  function focusInput() {
    var vis = [].filter.call(inputs(), function (i) { return i.offsetParent !== null; })[0];
    if (vis) vis.focus();
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-sr-clear], #sr-recent-x, #sr-retry, #sr-hits a') : null;
    if (!el) return;
    if (el.id === 'sr-retry') { failed = artsFailed = false; items = null; render(); load(); return; }
    if (el.id === 'sr-recent-x') {
      try { localStorage.removeItem(KEY); } catch (err) { /* private mode */ }
      render();
      focusInput();
      return;
    }
    if (el.hasAttribute('data-sr-clear')) {
      [].forEach.call(inputs(), function (i) { i.value = ''; });
      try { history.replaceState(null, '', location.pathname); } catch (err) { /* file:// */ }
      render();
      focusInput();
      return;
    }
    remember(query()); // a result
  });
  window.addEventListener('loom:langchange', render);

  /* ── start ───────────────────────────────────────────────────── */
  var q0 = (new URLSearchParams(location.search).get('q') || '').trim();
  [].forEach.call(inputs(), function (i) { i.value = q0; });
  if (q0) remember(q0);
  render();
  if (!q0) focusInput();

  var base = api();
  /* every page of designer prints (one page today) */
  function artPage(n, acc) {
    return fetch(base + '/api/artworks?page=' + n).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(function (j) {
      var got = (j && j.items) || [];
      acc = acc.concat(got);
      return got.length && j.total > acc.length && n < 10 ? artPage(n + 1, acc) : acc;
    }).catch(function () { artsFailed = true; return acc; });
  }
  function load() { Promise.all([
    fetch(base + '/api/products').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }),
    artPage(1, [])
  ]).then(function (res) {
    var products = (res[0].products || []).filter(function (p) { return p.active !== false && p.active !== 0; });
    items = build(products, res[1].filter(function (a) { return /^https:\/\//.test(a.image_url || ''); }));
    render();
  }).catch(function () { failed = true; render(); }); }
  load();
})();
