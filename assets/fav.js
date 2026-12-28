/* ================================================================
   LOOM — favourites on the account (LOOM-388).

   Usage: <script src="assets/fav.js?v=N"></script> after auth.js and
   toast.js. Public API: window.LOOM_FAV = {
     wrap(cardHtml, type, id, name)  card + heart in one .atl-fw box
     heart(type, id, name)           the heart button alone
     load(fresh)                     Promise<items | null | false>
                                     (null = signed out, false = failed)
     card(item)                      a favourites-list card for account.html
     on(type, id)                    true when the item is saved
   }
   Any button with data-fav="type:id" (the heart, or the cart line's
   "Sevimlilarga") toggles the item and follows its aria-pressed.
   type: 'product' (a garment) or 'artwork' (a designer print).

   API: GET /api/me/favourites, PUT / DELETE /api/me/favourites/:type/:id
   (backend/src/routes/favourites.ts). The list is fetched once per page
   load, only on pages that call wrap()/heart()/load().

   A tap flips the heart at once (aria-pressed) and the request follows;
   a failed request flips it back and shows LOOM_TOAST. Signed out (or a
   guest checkout account): a toast with "Kirish" opens login.html and
   the tapped item is saved after sign-in (sessionStorage).
   Every heart for the same item on the page follows the same state.
   Fires `loom:favchange` on window after each change.
================================================================ */
'use strict';
(function () {
  if (window.LOOM_FAV) return;

  var PENDING = 'loom_fav_pending';
  var HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.3a4.3 4.3 0 017.5 2.5C19.5 15.4 12 20 12 20z"/></svg>';
  /* Photoreal pictures by slug (LOOM-344); same map as home.js,
     products-catalog.js and product.js. */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-v1.webp'
  };

  function t(key, fallback) {
    try { var s = window.LOOM_I18N && window.LOOM_I18N.t(key); return s && s !== key ? s : fallback; }
    catch (e) { return fallback; }
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function api() { return (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'; }
  function req(method, path) {
    var h = {};
    var tok = window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken();
    if (tok) h.Authorization = 'Bearer ' + tok;
    return fetch(api() + '/api/me/favourites' + path, { method: method, headers: h, credentials: 'include' });
  }
  function toast(msg, kind, action) {
    if (window.LOOM_TOAST) window.LOOM_TOAST(msg, kind, null, action);
  }

  var set = {};        // 'product:12' → true
  var items = null;    // last list from the API
  var signedIn = null; // null until the first answer
  var loading = null;
  var busy = {};       // 'product:12' → true while its PUT / DELETE runs
  var gen = 0;         // only the newest GET may rebuild the set

  function load(fresh) {
    if (loading && !fresh) return loading;
    var my = ++gen;
    loading = req('GET', '').then(function (r) {
      if (r.status === 401) { signedIn = false; return null; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json().then(function (d) {
        if (my !== gen) return items;
        signedIn = true;
        items = d.items || [];
        /* an item with a request in flight keeps the state the user chose */
        var next = {};
        items.forEach(function (it) { next[it.type + ':' + it.id] = true; });
        Object.keys(busy).forEach(function (k) { if (set[k]) next[k] = true; else delete next[k]; });
        set = next;
        paint();
        flushPending();
        return items;
      });
    }).catch(function () { loading = null; return false; });
    return loading;
  }

  function heart(type, id, name) {
    if (signedIn === null) load();
    var k = type + ':' + id;
    return '<button type="button" class="atl-fav" data-fav="' + esc(k) + '" aria-pressed="' + !!set[k] + '" aria-label="' +
      esc(t('atl.fav.label', 'Sevimlilar: {name}').split('{name}').join(name || '')) + '"><span>' + HEART + '</span></button>';
  }
  function wrap(html, type, id, name) {
    return '<div class="atl-fw">' + html + heart(type, id, name) + '</div>';
  }
  function paint(only) {
    [].forEach.call(document.querySelectorAll('[data-fav]'), function (b) {
      var k = b.getAttribute('data-fav');
      if (!only || only === k) b.setAttribute('aria-pressed', String(!!set[k]));
    });
  }

  function send(k, on) {
    var p = k.split(':');
    return req(on ? 'PUT' : 'DELETE', '/' + p[0] + '/' + p[1]).then(function (r) {
      if (r.ok) return;
      return r.json().catch(function () { return {}; }).then(function (d) {
        throw Object.assign(new Error(d.code || 'HTTP ' + r.status), { status: r.status, code: d.code });
      });
    });
  }
  /* At most one request per item. Taps while it runs only change set[k];
     when it ends, one more request follows if the wish changed. Only the
     last request's failure flips the heart back and shows the toast. */
  function sync(k) {
    if (busy[k]) return;
    var on = !!set[k];
    busy[k] = true;
    send(k, on).then(function () {
      delete busy[k];
      if (!!set[k] !== on) { sync(k); return; }
      window.dispatchEvent(new CustomEvent('loom:favchange', { detail: { key: k, on: on } }));
    }, function (e) {
      delete busy[k];
      if (!!set[k] !== on) { sync(k); return; }
      set[k] = !on;
      paint(k);
      if (e.status === 401) { signedIn = false; askSignIn(k); return; }
      toast(e.code === 'favourites_full' ? t('atl.fav.full', 'Sevimlilar to‘ldi: ko‘pi bilan 200 ta') : t('atl.fav.err', 'Sevimlilarni saqlab bo‘lmadi. Qayta urinib ko‘ring.'), 'error');
    });
  }

  function askSignIn(k) {
    try { sessionStorage.setItem(PENDING, k); } catch (e) { /* private mode */ }
    var go = function () { location.href = 'login.html?next=' + encodeURIComponent(location.pathname.replace(/^\//, '') + location.search + location.hash); };
    if (window.LOOM_TOAST) toast(t('atl.fav.signIn', 'Sevimlilarni saqlash uchun kiring'), 'info', { label: t('atl.acc.signInBtn', 'Kirish'), run: go });
    else go();
  }
  /* back from login: save the heart that was tapped while signed out */
  function flushPending() {
    var k = null;
    try { k = sessionStorage.getItem(PENDING); sessionStorage.removeItem(PENDING); } catch (e) { /* private mode */ }
    if (!k || !/^(product|artwork):\d+$/.test(k) || set[k]) return;
    set[k] = true;
    paint(k);
    sync(k);
  }

  function toggle(btn) {
    var k = btn.getAttribute('data-fav');
    if (signedIn === false) { askSignIn(k); return; }
    if (signedIn === null) { load().then(function () { if (signedIn !== null) toggle(btn); else toast(t('atl.fav.err', 'Sevimlilarni saqlab bo‘lmadi. Qayta urinib ko‘ring.'), 'error'); }); return; }
    var on = !set[k];
    set[k] = on;
    paint(k);
    if (on) {
      /* pop on the way in only (no pop for hearts drawn already filled) */
      btn.classList.remove('is-pop');
      void btn.offsetWidth;
      btn.classList.add('is-pop');
    }
    sync(k);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-fav]');
    if (!b) return;
    e.preventDefault();
    toggle(b);
  });

  /* account.html list: a garment opens its page, a print opens the
     configurator on the tee (same hand-off as the market). */
  function card(it) {
    var I = window.LOOM_I18N;
    var money = function (n) { return I && I.formatPrice ? I.formatPrice(n) : Number(n).toLocaleString('ru-RU') + ' so‘m'; };
    var name, href, img, pr, art = '';
    if (it.type === 'product') {
      name = (I && I.productName ? I.productName(it) : it.name_ru) || it.slug;
      href = 'product.html?slug=' + encodeURIComponent(it.slug);
      img = PHOTO[it.slug] || it.thumbnail_url;
      pr = money(it.price);
    } else {
      name = it.title;
      href = 'configurator.html?slug=tshirt-regular';
      img = it.thumb_url || it.image_url;
      pr = it.markup ? '+ ' + money(it.markup) : '';
      art = ' data-fav-art="' + esc(it.id) + '"';
    }
    return wrap('<a class="atl-pc" href="' + esc(href) + '"' + art + '>' +
      '<span class="atl-cv atl-gtile">' + (img ? '<img src="' + esc(img) + '" alt="" loading="lazy" decoding="async">' : '') + '</span>' +
      '<span class="atl-pc-nm">' + esc(name) + '</span>' +
      (pr ? '<span class="atl-pc-pr">' + esc(pr) + '</span>' : '') + '</a>', it.type, it.id, name);
  }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-fav-art]');
    var w = a && (items || []).filter(function (x) { return x.type === 'artwork' && String(x.id) === a.getAttribute('data-fav-art'); })[0];
    if (!w) return;
    try {
      sessionStorage.setItem('loom_pending_art', JSON.stringify({
        id: w.id, title: w.title, image_url: w.image_url, image_key: w.image_key, markup: w.markup || 0, author: null
      }));
    } catch (err) { /* private mode: the configurator just opens empty */ }
  });

  function on(type, id) { return !!set[type + ':' + id]; }

  window.LOOM_FAV = { wrap: wrap, heart: heart, load: load, card: card, on: on };
})();
