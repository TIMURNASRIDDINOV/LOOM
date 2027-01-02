/* ================================================================
   LOOM — shared bag (cart). One module for every page.

   Usage: <body data-cart> + <script src="assets/cart.js"></script>
   (after config.js / i18n.js / auth.js; layout.js provides the nav
   button #navCartBtn + badge #cartCount).

   Owns: cart state, API calls (quantity → PATCH, remove → DELETE),
   authenticated mockup thumbnails and the background 3D model upload.
   The cart UI is one page for every entry point: cart.html
   (assets/cart-page.js). open() goes there (LOOM-325).

   Public API: window.LOOM_CART = { load, sync, add, remove, removeLater,
   setQty, uploadModel, open, state, updateBadge, openDrawer(from,
   {added}), drawerOn, more(box, opts), deliveryFee, reorder(orderId),
   products(), plainInto(img, item) }

   state = { items, total (items only), delivery, payable (items +
   delivery), failed (true when the last load could not reach the
   server) }. Every change fires `loom:cart` on window.
================================================================ */
'use strict';
(function () {
  if (window.LOOM_CART) return;

  var ATELYE = !!document.querySelector('link[href*="assets/atelye.css"]');
  /* Flat Tashkent delivery per order (backend DELIVERY_FEE_UZS in
     lib/pricing.ts). The server cart's `delivery` wins once it has lines;
     this is only for pages that show the fee before anything is added. */
  var DELIVERY_FEE = 30000;
  function deliveryFee() { return state.delivery || DELIVERY_FEE; }
  var EMPTY = function () { return { items: [], total: 0, delivery: 0, payable: 0 }; };
  var state = EMPTY();
  var thumbCache = {};   // itemId → objectURL (authenticated blob fetch)
  var want = {};         // itemId → quantity change the server has not confirmed yet

  function api() {
    if (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) return window.LOOM_CONFIG.API_BASE;
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? 'http://localhost:8787' : 'https://api.loomdesign.uz';
  }
  function t(key, fallback) {
    try {
      var s = window.LOOM_I18N && window.LOOM_I18N.t(key);
      return s && s !== key ? s : fallback;
    } catch (e) { return fallback; }
  }
  function fmt(n) {
    try {
      if (window.LOOM_I18N && window.LOOM_I18N.formatPrice) return window.LOOM_I18N.formatPrice(n);
    } catch (e) { /* fall through */ }
    return new Intl.NumberFormat('ru-RU').format(n) + ' ' + t('cfg.currency', 'сум');
  }
  function authHeaders(json) {
    var h = json ? { 'Content-Type': 'application/json' } : {};
    var token = window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken();
    if (token) h['Authorization'] = 'Bearer ' + token;
    return h;
  }

  /* ── tiny toast (pages without configurator.js need one) ────── */
  function toast(msg, type) {
    if (window.LOOM_TOAST) { window.LOOM_TOAST(msg, type); return; } // LOOM-373: shared stack
    var el = document.getElementById('loom-toast');
    if (el) el.remove();
    el = document.createElement('div');
    el.id = 'loom-toast';
    if (ATELYE) {
      el.className = 'atl-toast' + (type === 'error' ? ' atl-toast-err' : '');
      el.setAttribute('role', type === 'error' ? 'alert' : 'status');
      el.textContent = msg;
      document.body.appendChild(el);
      setTimeout(function () { el.remove(); }, 2600);
      return;
    }
    el.style.cssText =
      'position:fixed;bottom:24px;left:50%;transform:translateX(-50%) translateY(8px);z-index:10001;' +
      'padding:0.8rem 1.3rem;border-radius:2px;font-family:var(--font-body);font-size:0.85rem;font-weight:500;' +
      'color:var(--on-accent);box-shadow:var(--menu-shadow);opacity:0;transition:opacity .25s ease,transform .25s ease;' +
      'background:' + (type === 'error' ? 'var(--danger)' : 'var(--ok)');
    el.textContent = msg;
    document.body.appendChild(el);
    requestAnimationFrame(function () {
      el.style.opacity = '1';
      el.style.transform = 'translateX(-50%) translateY(0)';
    });
    setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () { el.remove(); }, 300);
    }, 2600);
  }

  /* ── badge ──────────────────────────────────────────────────── */
  function updateBadge() {
    var n = state.items.reduce(function (s, i) { return s + (i.quantity || 1); }, 0);
    var el = document.getElementById('cartCount');
    if (el) { el.textContent = n; el.classList.toggle('show', n > 0); }
    // pages without the bottom nav (product, order) have no #cartCount: tell the shell
    else if (window.LOOM_SHELL && window.LOOM_SHELL.setCount) window.LOOM_SHELL.setCount(n);
    try { window.dispatchEvent(new CustomEvent('loom:cart', { detail: state })); } catch (e) { /* old browser */ }
  }

  /* ── API ────────────────────────────────────────────────────── */
  function sync(json) {
    if (json && Array.isArray(json.items)) state = hidePending(json);
    updateBadge();
    return state;
  }
  /* keep: a failed reload leaves the lines on screen (after a failed change) */
  async function load(keep) {
    keep = keep === true;
    try {
      var res = await fetch(api() + '/api/cart', { headers: authHeaders(false), credentials: 'include' });
      if (res.ok) {
        var json = await res.json();
        // a colour we have no name for: the product list knows it
        if ((json.items || []).some(function (i) { var h = hexOf(i); return h && !colorName(h); })) await products();
        state = hidePending(json);
      } else if (!keep) { state = EMPTY(); state.failed = res.status !== 401; }
    } catch (e) { if (!keep) { state = EMPTY(); state.failed = true; } }
    updateBadge();
    return state;
  }
  async function add(payload) {
    var res = await fetch(api() + '/api/cart', {
      method: 'POST', headers: authHeaders(true), credentials: 'include',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      var e = await res.json().catch(function () { return {}; });
      throw Object.assign(new Error(e.error || 'add failed'), { status: res.status, code: e.code });
    }
    sync(await res.json());
    return state;
  }
  /* Order again (LOOM-396): each line of an own order goes back into the
     cart through POST /api/cart with the same product, design and files.
     The server checks every line again (on sale, files owned), so a line
     it refuses is skipped and counted; the rest are added. */
  async function reorder(orderId) {
    var res = await fetch(api() + '/api/me/orders/' + encodeURIComponent(orderId), { headers: authHeaders(false), credentials: 'include' });
    if (!res.ok) { toast(t('atl.reorder.none', 'Mahsulotlarni savatga qo‘shib bo‘lmadi'), 'error'); return; }
    var items = ((await res.json()) || {}).items || [];
    var failed = 0;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      try {
        await add({ productId: it.product_id, designJson: it.design_json, quantity: it.quantity || 1,
          logoKey: it.logo_key, frontPrintKey: it.front_print_key, backPrintKey: it.back_print_key,
          frontMockupKey: it.front_mockup_key, backMockupKey: it.back_mockup_key,
          backLogoKey: it.back_logo_key, modelKey: it.model_key });
      } catch (e) { failed++; }
    }
    if (failed === items.length) { toast(t('atl.reorder.none', 'Mahsulotlarni savatga qo‘shib bo‘lmadi'), 'error'); return; }
    if (failed) toast(t('atl.reorder.some', '{n} ta mahsulot endi sotuvda yo‘q yoki uning fayli topilmadi').replace('{n}', failed), 'warning');
    var go = { label: t('atl.nav.cart', 'Savat'), run: open };
    if (window.LOOM_TOAST) window.LOOM_TOAST(t('atl.reorder.done', 'Savatga qayta qo‘shildi'), 'success', 4000, go);
    else toast(t('atl.reorder.done', 'Savatga qayta qo‘shildi'), 'success');
  }
  async function remove(id) {
    if (want[id]) { clearTimeout(want[id].timer); delete want[id]; }
    try {
      var res = await fetch(api() + '/api/cart/' + encodeURIComponent(id), {
        method: 'DELETE', headers: authHeaders(false), credentials: 'include',
        keepalive: true, // a delayed removal may be sent while the page closes
      });
      if (res.ok || res.status === 404) { // 404: already gone, in another tab
        if (res.ok) sync(await res.json()); else await load(true);
        return true;
      }
    } catch (e) { /* said below */ }
    changeFailed();
    return false;
  }
  function changeFailed() {
    toast(t('atl.cart.saveErr', 'Savat o‘zgarmadi. Internetni tekshirib, qayta urinib ko‘ring.'), 'error');
    load(true);
  }
  function retotal() {
    state.total = state.items.reduce(function (s, i) { return s + i.unit_price * i.quantity; }, 0);
    state.payable = state.total + (state.delivery || 0);
  }
  function setQty(id, qty) {
    qty = Math.max(1, Math.min(99, qty | 0));
    var item = state.items.find(function (i) { return i.id === id; });
    if (!item) return;
    var w = want[id] || (want[id] = { was: item.quantity });
    item.quantity = w.qty = qty; // optimistic
    retotal();
    updateBadge();
    clearTimeout(w.timer);
    w.timer = setTimeout(function () { sendQty(id); }, 350);
  }
  /* One PATCH at a time per line, always with the newest quantity. Resolves
     true once the server has it; on a failure the line goes back to the last
     quantity the server confirmed. now: the page is closing, do not wait for
     the PATCH on its way. */
  function sendQty(id, now) {
    var w = want[id];
    if (!w) return Promise.resolve(true);
    clearTimeout(w.timer);
    if (w.busy && !now) return w.busy.then(function (ok) { return ok && sendQty(id); });
    var sent = w.qty;
    w.busy = fetch(api() + '/api/cart/' + encodeURIComponent(id), {
      method: 'PATCH', headers: authHeaders(true), credentials: 'include', keepalive: true,
      body: JSON.stringify({ quantity: sent }),
    }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    }).then(function (json) {
      w.busy = null;
      w.was = sent;
      if (want[id] === w && w.qty === sent) delete want[id];
      sync(json);
      return true;
    }).catch(function () {
      w.busy = null;
      if (want[id] !== w) return true; // the line was removed meanwhile
      clearTimeout(w.timer);
      delete want[id];
      var item = state.items.find(function (i) { return String(i.id) === String(id); });
      if (item) item.quantity = w.was;
      retotal();
      updateBadge();
      changeFailed();
      return false;
    });
    return w.busy;
  }

  /* ── remove with Undo (LOOM-382) ──────────────────────────────
     The line leaves the cart at once (badge, totals, every view), and a
     toast offers Undo for 5 s. Only then is the DELETE sent. Leaving the
     page, or going to checkout, sends the waiting deletes first. */
  var pending = {}; // itemId → send()
  function hidePending(json) {
    if (json && Array.isArray(json.items) && Object.keys(pending).length + Object.keys(want).length) {
      json.items = json.items.filter(function (i) { return !pending[i.id]; });
      // an older answer must not undo a newer tap
      json.items.forEach(function (i) { if (want[i.id]) i.quantity = want[i.id].qty; });
      json.total = json.items.reduce(function (s, i) { return s + i.unit_price * i.quantity; }, 0);
      json.payable = json.total + (json.delivery || 0);
    }
    return json;
  }
  function removeLater(id) {
    var at = state.items.findIndex(function (i) { return String(i.id) === String(id); });
    if (at < 0 || !window.LOOM_TOAST) return remove(id); // no toast, no Undo
    var item = state.items.splice(at, 1)[0], key = item.id, dismiss = null, sent = null;
    if (want[key]) clearTimeout(want[key].timer); // a waiting quantity goes only with Undo
    retotal();
    updateBadge();
    var timer = setTimeout(send, 5000);
    function back() {
      delete pending[key];
      if (!state.items.some(function (i) { return i.id === key; })) state.items.splice(Math.min(at, state.items.length), 0, item);
      retotal();
      updateBadge();
    }
    function send() {
      clearTimeout(timer);
      if (sent) return sent;
      if (!pending[key]) return Promise.resolve(true);
      if (want[key]) item.quantity = want[key].was;
      if (dismiss) dismiss();
      sent = remove(key).then(function (ok) {
        if (ok) delete pending[key]; else back();
        return ok;
      });
      return sent;
    }
    pending[key] = send;
    dismiss = window.LOOM_TOAST(t('atl.cart.removed', 'Savatdan olib tashlandi'), 'info', 5000, {
      label: t('atl.cart.undo', 'Qaytarish'),
      run: function () {
        if (!pending[key] || sent) return;
        clearTimeout(timer);
        back();
        sendQty(key);
      },
    });
    return Promise.resolve();
  }
  /* Sends every waiting removal and quantity. Resolves true when all landed. */
  function flush(now) {
    return Promise.all(Object.keys(pending).map(function (k) { return pending[k](); })
      .concat(Object.keys(want).filter(function (k) { return !pending[k]; }).map(function (k) { return sendQty(k, now); })))
      .then(function (r) { return r.every(Boolean); });
  }
  window.addEventListener('pagehide', function () { flush(true); });
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href="checkout.html"]');
    if (!a || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    // a line that is no longer sold would only be refused at the very end
    if (state.items.some(function (i) { return i.unavailable; })) {
      e.preventDefault();
      var del = document.querySelector('[data-cp-off]');
      if (!del) { location.href = 'cart.html'; return; }
      toast(t('atl.cart.offHold', 'Avval sotuvda yo‘q mahsulotni o‘chiring.'), 'warning');
      del.scrollIntoView({ block: 'center' });
      del.focus({ preventScroll: true });
      return;
    }
    if (!Object.keys(pending).length && !Object.keys(want).length) return;
    e.preventDefault();
    if (a.getAttribute('aria-busy') === 'true') return;
    a.setAttribute('aria-busy', 'true');
    flush().then(function (ok) {
      a.removeAttribute('aria-busy');
      if (ok) location.href = a.href;
    });
  });

  /* ── 3D review model: background upload that outlives the page ──
     (LOOM-206) The bag item already carries the model's reserved key. The
     .glb (~6 MB, ~30 s on a slow mobile uplink) waits in IndexedDB until its
     PUT lands, and every page with the bag (checkout too) resumes an upload
     that leaving a page cut off. */
  var saving = Promise.resolve();
  var putting = {};
  function models(mode, fn) {
    return new Promise(function (resolve) {
      try {
        var open = indexedDB.open('loom-models', 1);
        open.onupgradeneeded = function () { open.result.createObjectStore('glb', { keyPath: 'key' }); };
        open.onerror = function () { resolve(null); };
        open.onsuccess = function () {
          var db = open.result, req;
          try { req = fn(db.transaction('glb', mode).objectStore('glb')); } catch (e) { db.close(); resolve(null); return; }
          req.onsuccess = function () { db.close(); resolve(req.result); };
          req.onerror = function () { db.close(); resolve(null); };
        };
      } catch (e) { resolve(null); }
    });
  }
  function putModel(key, blob) {
    if (putting[key]) return;
    putting[key] = true;
    fetch(api() + '/api/uploads/' + key, {
      method: 'PUT', headers: Object.assign(authHeaders(false), { 'Content-Type': 'model/gltf-binary' }),
      credentials: 'include', body: blob,
    }).then(function (res) {
      // Stored, or never will be (not ours, already there, invalid): forget it.
      // 401, 429 and 5xx stay for the next page.
      if (res.ok || [400, 404, 409].indexOf(res.status) >= 0) {
        return models('readwrite', function (s) { return s.delete(key); });
      }
    }).catch(function () { /* page left or offline: resumed on the next page */ })
      .then(function () { delete putting[key]; });
  }
  // Resolves once the .glb is built and kept on the device; the upload runs on.
  function uploadModel(key, glb) {
    saving = Promise.resolve(glb).then(function (blob) {
      if (!key || !blob) return;
      return models('readwrite', function (s) { return s.put({ key: key, blob: blob, at: Date.now() }); })
        .then(function () { putModel(key, blob); });
    });
    return saving;
  }
  function resumeModels() {
    models('readonly', function (s) { return s.getAll(); }).then(function (rows) {
      (rows || []).forEach(function (r) {
        if (Date.now() - r.at > 7 * 864e5) models('readwrite', function (s) { return s.delete(r.key); });
        else putModel(r.key, r.blob);
      });
    });
  }

  /* ── thumbnails: authenticated blob → objectURL ─────────────── */
  function thumbInto(imgEl, item) {
    /* the side with the print: a back-only print shows the back (LOOM-405) */
    var back = item.back_mockup_key && item.back_print_key && !item.front_print_key;
    var key = back ? 'back-mockup' : item.front_mockup_key ? 'front-mockup' : item.back_mockup_key ? 'back-mockup' : null;
    if (!key) { plainInto(imgEl, item); return; }
    var cacheKey = item.id + ':' + key;
    if (thumbCache[cacheKey]) { imgEl.src = thumbCache[cacheKey]; imgEl.style.display = 'block'; return; }
    fetch(api() + '/api/cart/' + item.id + '/file/' + key, { headers: authHeaders(false), credentials: 'include' })
      .then(function (r) { return r.ok ? r.blob() : null; })
      .then(function (blob) {
        if (!blob) return;
        var url = URL.createObjectURL(blob);
        thumbCache[cacheKey] = url;
        imgEl.src = url;
        imgEl.style.display = 'block';
      })
      .catch(function () { /* icon fallback stays */ });
  }

  /* GET /api/products once per page: garments on sale */
  var productsP = null;
  function products() {
    productsP = productsP || fetch(api() + '/api/products')
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        var list = d.products || [];
        list.forEach(function (p) {
          ((p.config && p.config.colors) || []).forEach(function (c) {
            var k = String(c.hex || '').toUpperCase();
            if (k && !COLOR_NAMES[k]) COLOR_NAMES[k] = { ru: c.name_ru, uz: c.name_uz, en: c.name_en };
          });
        });
        return list;
      })
      .catch(function () { productsP = null; return []; });
    return productsP;
  }
  /* A garment without a print has no mockup: its photo in the line's colour,
     the same multiply tint and black lift as product.js (DARK, LOOM-359). */
  var PHOTO = {
    'tshirt-regular': 'images/home/hero-tee-640-v1.webp',
    'hoodie-regular': 'images/garments/hoodie-front-640-v1.webp',
    'sweatshirt': 'images/garments/sweatshirt-front-640-v1.webp',
  };
  function hexOf(item) {
    try { var h = JSON.parse(item.design_json || '{}').shirtColor; return /^#[0-9a-f]{6}$/i.test(h || '') ? h : ''; } catch (e) { return ''; }
  }
  function plainInto(imgEl, item) {
    var hex = hexOf(item);
    try { if (!hex || !JSON.parse(item.design_json).plain) return; } catch (e) { return; }
    products().then(function (list) {
      var p = list.filter(function (x) { return x.id === item.product_id; })[0];
      var src = p && PHOTO[p.slug];
      if (!src || !imgEl.parentNode) return;
      var n = parseInt(hex.slice(1), 16), dark = Math.max(n >> 16, (n >> 8) & 255, n & 255) < 24;
      var u = 'url(' + src + ')', bg = (dark ? [u, u, u, u] : [u]).map(function (x) { return x + ' center/contain no-repeat'; }).join(',');
      var old = imgEl.previousElementSibling;
      if (old) old.remove();
      imgEl.insertAdjacentHTML('beforebegin', '<span aria-hidden="true" style="display:block;width:100%;height:100%;background:' + bg + ',' + (dark ? '#505050' : hex) +
        ';background-blend-mode:multiply;-webkit-mask:' + u + ' center/contain no-repeat;mask:' + u + ' center/contain no-repeat"></span>');
    });
  }

  /* ── design summary line (colour · size · text · logo) ──────── */
  var COLOR_NAMES = { '#FFFFFF': { ru: 'Белый', uz: 'Oq', en: 'White' }, '#000000': { ru: 'Чёрный', uz: 'Qora', en: 'Black' }, '#1F2937': { ru: 'Тёмный', uz: 'To‘q', en: 'Dark' } };
  function colorName(hex) {
    if (!hex) return '';
    var lang = (window.LOOM_I18N && window.LOOM_I18N.getLang()) || 'ru';
    var e = COLOR_NAMES[String(hex).toUpperCase()];
    return e ? (e[lang] || e.ru || '') : ''; // never show a colour code
  }
  function summarize(designJson) {
    var d = {};
    try { d = JSON.parse(designJson || '{}'); } catch (e) { d = {}; }
    var bits = [];
    if (colorName(d.shirtColor)) bits.push(colorName(d.shirtColor));
    if (d.size) bits.push(d.size);
    var txt = d.front && d.front.text && d.front.text.content;
    if (txt) bits.push('«' + txt + '»');
    if (d.front && d.front.image && d.front.image.name) bits.push(t('cfg.layerLogo', 'Логотип'));
    /* v2 (LOOM-405): name the side the print is on */
    if (d.v === 2) {
      var f = !!(d.front && d.front.elements && d.front.elements.length);
      var k = !!(d.back && d.back.elements && d.back.elements.length);
      if (f && k) bits.push(t('cart.onBoth', 'принт спереди и на спине'));
      else if (k) bits.push(t('cart.onBack', 'принт на спине'));
      else if (f) bits.push(t('cart.onFront', 'принт спереди'));
    }
    if (d.plain) bits.push(t('cart.plain', 'Без принта'));
    return bits;
  }
  function productName(item) {
    var lang = window.LOOM_I18N && window.LOOM_I18N.getLang ? window.LOOM_I18N.getLang() : 'ru';
    return item['product_name_' + lang] || item.product_name_ru || item.product_name || item.product_name_en || item.product_name_uz || t('cart.item', 'Футболка');
  }

  /* ── open: the one cart page ──────────────────────────────────
     A 3D model still being kept on the device would be lost with the
     page: wait for it (≤ 5 s), then go. */
  function open() {
    return Promise.race([saving, new Promise(function (r) { setTimeout(r, 5000); })])
      .then(function () { location.href = 'cart.html'; });
  }

  /* ── mini-cart (LOOM-333 desktop drawer, LOOM-382 phone sheet) ──
     On an Atelye page the header Savat link (desktop) and the floating
     cart (phone) open the mini-cart instead of leaving the page: lines,
     the server's totals and Rasmiylashtirish directly under Jami. From
     900 px it is a 460 px drawer on the right; below that a bottom sheet
     that follows the finger (LOOM_SHEET) and closes on a drag down.
     Focus moves in and is kept there; Esc, the dimmer and the close
     button shut it and focus goes back to the opener. The cart and
     checkout pages and Telegram keep the plain link. */
  var DESK = '(min-width: 900px)';
  var dr = null, drOpener = null, drTimer = 0, drAdded = null;
  function isDesk() { return !!(window.matchMedia && window.matchMedia(DESK).matches); }
  function calm() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }
  var DI = {
    x: 'M6 6l12 12M18 6L6 18',
    shirt: 'M8 4l-5 3 2 4 2-1v10h10V10l2 1 2-4-5-3a4 4 0 01-8 0z',
    edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  };
  function dic(n, small) { return '<svg class="atl-ic' + (small ? ' atl-ic-s' : '') + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + DI[n] + '"/></svg>'; }
  function desc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function drawerOn() {
    var page = document.body.getAttribute('data-page');
    // the configurator loads cfg-atelye.css, not atelye.css (LOOM-338)
    var cfg = document.documentElement.classList.contains('cfg-atelye-d');
    return (ATELYE || cfg) &&
      page !== 'cart' && page !== 'checkout' &&
      !document.documentElement.classList.contains('tma') &&
      (isDesk() || !cfg);
  }
  /* it.html: the page's own picture markup (product.js: the garment
     tinted to the chosen colour); otherwise the icon until the mockup */
  function thumb(it, small) {
    return '<span class="atl-cv atl-thumb">' + (it && it.html ? it.html : dic('shirt', small) + '<img alt="" decoding="async" style="display:none">') + '</span>';
  }
  /* W107b: right after "Savatga" on the product page (desktop) the
     drawer opens with the added line on top, the other lines under it,
     and Rasmiylashtirish + Savatni ochish. No steppers here: the page
     behind keeps its own − n +. */
  function addedHtml(items) {
    var a = items.filter(function (i) { return String(i.id) === String(drAdded.id); })[0];
    var rest = items.filter(function (i) { return i !== a; });
    var n = items.reduce(function (s, i) { return s + (i.quantity || 1); }, 0);
    var restN = rest.reduce(function (s, i) { return s + (i.quantity || 1); }, 0);
    var meta = function (it) { return summarize(it.design_json).join(' · '); };
    var delivery = state.delivery || 0;
    var payable = typeof state.payable === 'number' ? state.payable : (state.total || 0) + delivery;
    return '<div class="atl-drw-hd atl-drw-hd-ok"><span class="atl-drw-ok" aria-hidden="true"><svg class="atl-ic atl-ic-s" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>' +
        '<h2 class="atl-t3" id="atl-drw-h" role="status">' + desc(t('cart.added', 'Savatga qo‘shildi')) + '</h2>' +
        '<button type="button" class="atl-ib" data-drw-close aria-label="' + desc(t('atl.close', 'Yopish')) + '">' + dic('x') + '</button></div>' +
      (a ? '<div class="atl-drw-add" data-id="' + desc(a.id) + '">' + thumb(drAdded) +
        '<span class="atl-row-tx"><b>' + desc(productName(a)) + '</b>' + (meta(a) ? '<i>' + desc(meta(a)) + '</i>' : '') +
        '<b class="atl-num">' + desc(fmt(a.unit_price * a.quantity)) + '</b></span></div>' : '') +
      '<div class="atl-drw-bd">' + (rest.length ?
        '<p class="atl-drw-more"><b>' + desc(t('atl.cart.alsoIn', 'Savatda yana')) + '</b><span>' + desc(t('atl.cart.nItems', '{n} ta mahsulot').replace('{n}', restN)) + '</span></p>' +
        rest.map(function (it) {
          return '<div class="atl-drw-mini" data-id="' + desc(it.id) + '">' + thumb(null, 1) +
            '<span class="atl-row-tx"><b>' + desc(productName(it)) + '</b>' + (meta(it) ? '<i>' + desc(meta(it)) + '</i>' : '') + '</span>' +
            '<b class="atl-num">' + desc(fmt(it.unit_price * it.quantity)) + '</b></div>';
        }).join('') : '') + '</div>' +
      '<div class="atl-drw-ft"><div class="atl-price-lines">' +
        '<div><span>' + desc(t('atl.sum.delivery', 'Yetkazib berish')) + '</span><span>' + desc(fmt(delivery)) + '</span></div>' +
        '<div class="atl-price-tot"><span>' + desc(t('atl.cart.totalN', 'Jami · {n} ta').replace('{n}', n)) + '</span><span>' + desc(fmt(payable)) + '</span></div></div>' +
        '<a class="atl-btn atl-btn-p atl-btn-w" href="checkout.html">' + desc(t('atl.cart.checkout', 'Rasmiylashtirish')) + '</a>' +
        '<a class="atl-btn atl-btn-w" href="cart.html">' + desc(t('atl.cart.open', 'Savatni ochish')) + '</a>' +
        '<p class="atl-sm atl-drw-note">' + desc(t('atl.prod.deliverySub', 'Toshkentda ishlab chiqarishdan keyin 2–4 ish kuni') + '. ' + t('atl.cart.payWays', 'Karta yoki qabul qilganda to‘lov') + '.') + '</p></div>';
  }
  function drawerHtml() {
    var items = state.items || [];
    if (drAdded && items.length) return addedHtml(items);
    var n = items.reduce(function (s, i) { return s + (i.quantity || 1); }, 0);
    var title = n ? t('atl.cart.titleN', 'Savat · {n}').replace('{n}', n) : t('atl.cart.title', 'Savat');
    var head = '<div class="atl-sheet-grab" aria-hidden="true"></div><div class="atl-drw-hd"><h2 class="atl-t3" id="atl-drw-h">' + desc(title) + '</h2>' +
      '<button type="button" class="atl-ib" data-drw-close aria-label="' + desc(t('atl.close', 'Yopish')) + '">' + dic('x') + '</button></div>';
    if (!items.length) {
      return head + '<div class="atl-drw-bd"><div class="atl-empty">' +
        '<p class="atl-t3">' + desc(t('atl.cart.empty', 'Savat bo‘sh')) + '</p>' +
        '<p class="atl-sm">' + desc(t('atl.cart.emptyLead', '')) + '</p>' +
        '<div class="atl-btns" style="width:100%"><a class="atl-btn atl-btn-p" href="catalog.html">' + desc(t('atl.cart.toCatalog', 'Katalogga o‘tish')) + '</a>' +
        '<a class="atl-btn" href="configurator.html">' + desc(t('atl.nav.create', 'Dizayn yaratish')) + '</a></div></div></div>';
    }
    var lines = items.map(function (it) {
      var meta = summarize(it.design_json).join(' · ');
      var design = true;
      try { design = !JSON.parse(it.design_json || '{}').plain; } catch (e) { design = true; }
      return '<div class="atl-row atl-drw-row" data-id="' + desc(it.id) + '">' +
        '<span class="atl-cv atl-thumb">' + dic('shirt', 1) + '<img alt="" decoding="async" style="display:none"></span>' +
        '<span class="atl-row-tx"><span class="atl-drw-top"><b>' + desc(productName(it)) + '</b><b class="atl-num">' + desc(fmt(it.unit_price * it.quantity)) + '</b></span>' +
          (meta ? '<i>' + desc(meta) + '</i>' : '') +
          (it.unavailable ? '<span class="atl-warn">' + desc(t('cfg.productUnavailable', 'Bu mahsulot hozir mavjud emas')) + '</span>' : '') +
          '<span class="atl-drw-ctl"><span class="atl-qty" role="group">' +
            '<button type="button" data-drw="dec" aria-label="' + desc(t('atl.cart.dec', 'Kamaytirish')) + '"' + (it.quantity <= 1 ? ' disabled' : '') + '>−</button>' +
            '<output>' + desc(it.quantity) + '</output>' +
            '<button type="button" data-drw="inc" aria-label="' + desc(t('atl.cart.inc', 'Ko‘paytirish')) + '"' + (it.quantity >= 99 ? ' disabled' : '') + '>+</button></span>' +
            (design ? '<a class="atl-ib" href="configurator.html?item=' + encodeURIComponent(it.id) + '" aria-label="' + desc(t('atl.cart.edit', 'O‘zgartirish')) + '">' + dic('edit', 1) + '</a>' : '') +
            '<button type="button" class="atl-ib" data-drw="del" aria-label="' + desc(t('atl.cart.remove', 'O‘chirish')) + '">' + dic('trash', 1) + '</button>' +
          '</span></span></div>';
    }).join('');
    var delivery = state.delivery || 0;
    var payable = typeof state.payable === 'number' ? state.payable : (state.total || 0) + delivery;
    return head + '<div class="atl-drw-bd atl-lst">' + lines + '</div>' +
      '<div class="atl-drw-ft"><div class="atl-price-lines">' +
        '<div><span>' + desc(t('atl.sum.items', 'Mahsulotlar')) + '</span><span>' + desc(fmt(state.total || 0)) + '</span></div>' +
        '<div><span>' + desc(t('atl.sum.delivery', 'Yetkazib berish')) + '</span><span>' + desc(fmt(delivery)) + '</span></div>' +
        '<div class="atl-price-tot"><span>' + desc(t('atl.sum.total', 'Jami')) + '</span><span>' + desc(fmt(payable)) + '</span></div></div>' +
        '<a class="atl-btn atl-btn-p atl-btn-w" href="checkout.html">' + desc(t('atl.cart.checkout', 'Rasmiylashtirish')) + '</a>' +
        '<p class="atl-sm">' + desc(t('atl.cart.prepayNote', '')) + '</p></div>';
  }
  function paintDrawer() {
    if (!dr || dr.panel.hidden) return;
    var a = document.activeElement, keep = null, inside = !!a && dr.panel.contains(a);
    if (inside) {
      var row = a.closest('[data-id]');
      keep = a.hasAttribute('data-drw') && row ? '[data-id="' + row.getAttribute('data-id') + '"] [data-drw="' + a.getAttribute('data-drw') + '"]' : null;
    }
    dr.panel.innerHTML = drawerHtml();
    (state.items || []).forEach(function (it) {
      var img = dr.panel.querySelector('[data-id="' + it.id + '"] img');
      if (!img || img.getAttribute('src') || !img.style.display) return;
      img.addEventListener('load', function () { var svg = img.previousElementSibling; if (svg) svg.remove(); }, { once: true });
      thumbInto(img, it);
    });
    var f = keep && dr.panel.querySelector(keep);
    // the focused button went with the repaint: keep focus in the panel
    if (inside && !document.contains(a)) (f && !f.disabled ? f : dr.panel.querySelector('[data-drw-close]')).focus({ preventScroll: true });
  }
  function focusables() {
    return Array.prototype.filter.call(dr.panel.querySelectorAll('a[href],button:not([disabled])'), function (el) { return el.offsetParent !== null; });
  }
  // Built once: the sheet gesture binds window listeners for good.
  function buildDrawer() {
    var dim = document.createElement('div');
    dim.className = 'atl-dim atl-drw-dim';
    dim.hidden = true;
    var panel = document.createElement('aside');
    panel.className = 'atl-drw';
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'atl-drw-h');
    document.body.appendChild(dim);
    document.body.appendChild(panel);
    dr = { dim: dim, panel: panel };
    dim.addEventListener('click', closeDrawer);
    if (window.LOOM_SHEET) {
      window.LOOM_SHEET.attach(panel, {
        onClose: closeDrawer, backdrop: dim,
        scroller: { contains: function (n) { var b = panel.querySelector('.atl-drw-bd'); return !!b && b.contains(n); }, get scrollTop() { var b = panel.querySelector('.atl-drw-bd'); return b ? b.scrollTop : 0; } },
        enabled: function () { return !isDesk(); },
      });
    }
    panel.addEventListener('click', function (e) {
      if (e.target.closest('[data-drw-close]')) return closeDrawer();
      var b = e.target.closest('button[data-drw]');
      if (!b || b.disabled) return;
      var id = b.closest('[data-id]').getAttribute('data-id');
      var it = state.items.find(function (i) { return String(i.id) === id; });
      if (!it) return;
      var act = b.getAttribute('data-drw');
      if (act === 'del') { b.disabled = true; removeLater(it.id); }
      else setQty(it.id, it.quantity + (act === 'inc' ? 1 : -1));
    });
    panel.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); return closeDrawer(); }
      if (e.key !== 'Tab') return;
      var all = focusables();
      if (!all.length) return;
      var first = all[0], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }
  /* opts.added = { id, html }: the W107b "Savatga qo‘shildi" view */
  function openDrawer(from, opts) {
    if (!dr) buildDrawer();
    drAdded = opts && opts.added || null;
    if (!dr.panel.hidden && !drTimer) { paintDrawer(); return; }
    clearTimeout(drTimer);
    drTimer = 0;
    drOpener = from || null;
    var p = dr.panel, d = dr.dim;
    p.hidden = d.hidden = false;
    paintDrawer();
    document.documentElement.classList.add('atl-drw-open');
    if (!isDesk() && !calm()) {
      // phone: slide up from below (a CSS transition, so a drag can catch it)
      p.style.transition = d.style.transition = 'none';
      p.style.transform = 'translateY(100%)';
      d.style.opacity = '0';
      void p.offsetHeight;
      p.style.transition = d.style.transition = '';
    }
    p.style.transform = d.style.opacity = '';
    p.querySelector('[data-drw-close]').focus({ preventScroll: true });
  }
  function closeDrawer() {
    if (!dr || dr.panel.hidden || drTimer) return;
    var p = dr.panel, d = dr.dim;
    function done() {
      drTimer = 0;
      drAdded = null;
      p.hidden = d.hidden = true;
      p.style.transform = d.style.opacity = '';
      document.documentElement.classList.remove('atl-drw-open');
      var o = drOpener && document.contains(drOpener) && drOpener.offsetParent ? drOpener
        : document.querySelector(isDesk() ? '.atl-hdr [data-atl-cart-link]' : '.atl-fab-cart');
      if (o) o.focus({ preventScroll: true });
    }
    if (isDesk() || calm()) { done(); return; }
    p.style.transform = 'translateY(105%)';
    d.style.opacity = '0';
    drTimer = setTimeout(done, 320);
  }
  window.addEventListener('loom:cart', paintDrawer);
  window.addEventListener('loom:langchange', paintDrawer);
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[data-atl-cart-link]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !drawerOn()) return;
    e.preventDefault();
    // the toast's link: hand focus back to the header link, not the vanishing toast
    openDrawer(a.closest('.atl-toast') ? document.querySelector('.atl-hdr [data-atl-cart-link]') : a);
  }, true); // capture: runs before motion.js's page-leave wipe on the configurator (LOOM-338)

  /* ── "Bunga ham qarang" (canvas L501 / W104 / W107) ─────────────
     Up to 4 live garments from GET /api/products, drawn with the
     catalogue card (LOOM_FAV.card: picture, name, price, heart) and a
     button that opens the product page: nothing is added without a
     size (no default size, Tim's rule). opts: { exclude: productId,
     title, sub }. Hidden when the API gives nothing to show. */
  function more(box, opts) {
    if (!box) return;
    opts = opts || {};
    products().then(function (list) {
      list = list.filter(function (p) { return p.active && (p.product_type || 'custom') !== 'ready' && p.id !== opts.exclude; }).slice(0, 4);
      box.hidden = !list.length;
      if (!list.length) return;
      var F = window.LOOM_FAV;
      box.innerHTML = '<div class="atl-more-hd"><span><h2 class="atl-t3" id="' + desc(box.id || 'atl-more') + '-h">' + desc(opts.title || t('atl.more.title', 'Bunga ham qarang')) + '</h2>' +
          (opts.sub ? '<span class="atl-sm">' + desc(opts.sub) + '</span>' : '') + '</span>' +
          '<a class="atl-lnk" href="catalog.html">' + desc(t('atl.more.all', 'Hammasi')) + '</a></div>' +
        '<div class="atl-pgrid-r atl-more-row">' + list.map(function (p) {
          var href = 'product.html?slug=' + encodeURIComponent(p.slug);
          var card = F ? F.card(Object.assign({ type: 'product' }, p))
            : '<a class="atl-pc" href="' + desc(href) + '"><span class="atl-pc-nm">' + desc(productName({ product_name_ru: p.name_ru, product_name_uz: p.name_uz, product_name_en: p.name_en })) + '</span><span class="atl-pc-pr">' + desc(fmt(p.price)) + '</span></a>';
          return '<div class="atl-more-it">' + card + '<a class="atl-btn atl-more-go" href="' + desc(href) + '">' + desc(t('atl.more.pick', 'O‘lchamni tanlash')) + '</a></div>';
        }).join('') + '</div>';
      box.setAttribute('aria-labelledby', (box.id || 'atl-more') + '-h');
    });
  }

  /* ── boot ───────────────────────────────────────────────────── */
  function boot() {
    var btn = document.getElementById('navCartBtn');
    if (btn) btn.addEventListener('click', open);
    /* checkout.js and cart-page.js own the cart fetch on their pages
       (checkout must load AFTER the auth gate; loading here too would
       duplicate the request and race a not-yet-logged-in 401 into the
       state). */
    var page = document.body.getAttribute('data-page');
    if (page !== 'checkout' && page !== 'cart') load();
    resumeModels();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.LOOM_CART = {
    productName: productName,
    load: load, sync: sync, add: add, remove: remove, removeLater: removeLater, setQty: setQty, uploadModel: uploadModel,
    open: open, updateBadge: updateBadge, toast: toast, openDrawer: openDrawer, closeDrawer: closeDrawer, drawerOn: drawerOn,
    more: more, deliveryFee: deliveryFee, reorder: reorder, products: products, plainInto: plainInto,
    thumbInto: thumbInto, summarize: summarize,
    get state() { return state; },
  };
})();
