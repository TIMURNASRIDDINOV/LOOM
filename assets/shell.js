/* ================================================================
   LOOM — Atelye site shell (PRD-216, LOOM-323). Styles: atelye.css.
   Replaces layout.js + nav.js on every Atelye page (the configurator
   keeps the old pair).

   Usage — load after config.js / i18n.js / auth.js / tma.js and before
   page scripts, at the end of <body>:
     <body data-page="catalog" [data-title="Klassik futbolka"]
           [data-back="catalog.html"] [data-no-nav] [data-no-footer]>
       <main id="main"> ... </main>
       <script src="assets/shell.js?v=13"></script>

     data-page      home | catalog | product | cart | checkout | order |
                    login | account | market | designers | designer |
                    lab | help | legal | search | 404 — marks the active link
     data-title     phone top bar shows Back + this title instead of
                    the logo (sub pages)
     data-title-key i18n key for data-title (re-translated on language
                    change; data-title stays the Uzbek fallback)
     data-back      where Back goes when there is no history
                    (default index.html); also the Telegram BackButton
     data-no-footer no footer

   Static fallback: a page may carry <header class="atl-hdr"
   data-atl-static> and <footer class="atl-foot" data-atl-static> for
   no-JS crawlers; the shell removes every [data-atl-static] first.

   Draws: skip link, phone header (redesign 2026-12, canvas L101: one
   grey pill with the wordmark or Back, a Qidirish link (the input
   itself on search.html) and the hamburger; sub pages put their title under it), the phone side menu,
   desktop header (logo, Do‘kon, Katalog, Market, search form,
   favourites, cart, profile, Yaratish; a row of category pills under
   it; LOOM-394), the phone floating
   cart + back-to-top buttons (no bottom tab bar any more), the footer
   and an offline strip at the top of <main> while the browser reports
   no connection.

     data-no-nav    no floating cart (pages with their own action bar)

   Cart count: the floating cart badge is #cartCount, so cart.js (when
   the page loads it) keeps writing there; the shell mirrors that number
   into the header badge. Without cart.js the shell fetches the count
   once for a logged-in user.

   Telegram Mini App (html.tma, set by tma.js): no bars, no footer.
   The page marks its main CTA with [data-tma-main]; the shell mirrors
   its text and disabled state into Telegram's MainButton, hides the
   page button (html.tma-main) and forwards MainButton clicks to it.
   Sub pages (not home) get Telegram's BackButton.

   window.LOOM_SHELL = { setCount, syncMain, artName }
     artName(title)  a print's name for display; a camera or messenger
                     file name becomes "Nomsiz print"
================================================================ */
'use strict';
(function () {
  var body = document.body;
  if (!body || window.LOOM_SHELL) return;

  var root = document.documentElement;
  var page = body.getAttribute('data-page') || '';
  var title = body.getAttribute('data-title') || '';
  var titleKey = body.getAttribute('data-title-key') || '';
  var backHref = body.getAttribute('data-back') || 'index.html';
  var isTma = root.classList.contains('tma');

  /* ── helpers ─────────────────────────────────────────────────── */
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
  /* text with its i18n key, so i18n.js re-translates on language change */
  function tx(key, fallback) {
    return '<span data-i18n="' + key + '">' + esc(t(key, fallback)) + '</span>';
  }
  function lbl(key, fallback) {
    return 'aria-label="' + esc(t(key, fallback)) + '" data-i18n-attr="aria-label:' + key + '"';
  }
  var P = {
    back: 'M15 5l-7 7 7 7',
    home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z',
    grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    plus: 'M12 5v14M5 12h14',
    bag: 'M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1',
    user: 'M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0',
    help: 'M12 3a9 9 0 100 18 9 9 0 000-18zM9.5 9.5a2.5 2.5 0 015 0c0 2-2.5 2-2.5 4M12 17h.01',
    search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4',
    sun: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5',
    moon: 'M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z',
    globe: 'M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
    down: 'M6 9l6 6 6-6',
    check: 'M5 12.5l4.5 4.5L19 7',
    box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
    pin: 'M12 21s-7-6.5-7-12a7 7 0 0114 0c0 5.5-7 12-7 12zM12 11a2 2 0 100-4 2 2 0 000 4z',
    menu: 'M4 7h16M4 12h16M4 17h16',
    heart: 'M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0112 7.3a4.3 4.3 0 017.5 2.5C19.5 15.4 12 20 12 20z',
    x: 'M6 6l12 12M18 6L6 18',
    up: 'M12 19V5M6 11l6-6 6 6',
    chev: 'M9 6l6 6-6 6',
    basket: 'M3.5 9.5h17l-1.5 8.6a2 2 0 01-2 1.65H7a2 2 0 01-2-1.65zM8 9.5L11 4.5M16 9.5L13 4.5M10 13v3.5M14 13v3.5',
    store: 'M4 9l1.5-5h13L20 9M4 9h16v11H4zM10 20v-5h4v5',
    people: 'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.5a3.5 3.5 0 010 6.5M18 14a6 6 0 013.5 6',
    pen: 'M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3',
    share: 'M18 8a3 3 0 100-6 3 3 0 000 6zM6 15a3 3 0 100-6 3 3 0 000 6zM18 22a3 3 0 100-6 3 3 0 000 6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4',
    trash: 'M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
    spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z'
  };
  function ic(n, small) {
    return '<svg class="atl-ic' + (small ? ' atl-ic-s' : '') + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + P[n] + '"/></svg>';
  }
  function token() {
    try { return window.LOOM_AUTH && window.LOOM_AUTH.getToken && window.LOOM_AUTH.getToken(); }
    catch (e) { return null; }
  }
  /* Telegram/phone logins hold a cookie, not a token; auth.js caches
     their /me in sessionStorage. Either one means "maybe signed in". */
  function signedIn() {
    if (token()) return true;
    try { return !!sessionStorage.getItem('loom_user'); } catch (e) { return false; }
  }
  function api() {
    if (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) return window.LOOM_CONFIG.API_BASE;
    return location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? 'http://localhost:8787' : 'https://api.loomdesign.uz';
  }
  function cur(on) { return on ? ' aria-current="page"' : ''; }
  /* The /me copy auth.js keeps for this tab (desktop header avatar). */
  function cachedUser() {
    try { return JSON.parse(sessionStorage.getItem('loom_user') || 'null'); } catch (e) { return null; }
  }

  var ACTIVE = { product: 'catalog', designer: 'designers', checkout: 'cart', order: 'account', login: 'account' };
  var active = ACTIVE[page] || page;
  /* account.html shows its own signed-out screen, so the link never
     depends on how (or whether) the visitor is signed in. */
  var profileHref = 'account.html';
  var wm = 'LOOM<i></i>';

  /* ── language picker (header + footer) ───────────────────────── */
  var LANG_NAMES = { uz: 'O‘zbekcha', ru: 'Русский', en: 'English' };
  function langSelect(id) {
    var I = window.LOOM_I18N;
    var langs = (I && I.LANGS) || ['uz', 'ru', 'en'];
    var now = I ? I.getLang() : 'uz';
    return '<select class="atl-lang" id="' + id + '" ' + lbl('atl.nav.language', 'Til') + '>' +
      langs.map(function (l) {
        return '<option value="' + l + '"' + (l === now ? ' selected' : '') + '>' + esc(LANG_NAMES[l] || l) + '</option>';
      }).join('') + '</select>';
  }

  /* ── markup ──────────────────────────────────────────────────── */
  var skip = '<a class="atl-skip" href="#main">' + tx('atl.nav.skipToMain', 'Asosiy qismga o‘tish') + '</a>';

  /* LOOM-361: the theme button sits in the desktop header and footer
     (phone: Profil > Sozlamalar > Mavzu, LOOM-403) */
  var themeIb = '<button type="button" class="atl-ib" data-atl-theme></button>';
  /* Phone header (canvas L101/L201/L601): white sticky bar, one grey
     pill. Home: wordmark; sub pages: Back. Qidirish opens search.html;
     on search.html (canvas L206) the pill holds the real input: a GET
     form, so Enter reloads with ?q= and assets/search.js renders.
     A sub page's title sits under the bar (visually hidden when <main>
     already shows its own heading); page scripts still write it
     through `.atl-mbar h1`. */
  var isSearch = page === 'search';
  var q0 = isSearch ? (new URLSearchParams(location.search).get('q') || '') : '';
  var qBox = isSearch
    ? '<form class="atl-mhd-q atl-mhd-in" role="search" action="' + esc(location.pathname) + '" method="get">' + ic('search', 1) +
        '<input type="search" name="q" enterkeyhint="search" autocomplete="off" value="' + esc(q0) + '"' +
        ' placeholder="' + esc(t('atl.sr.ph', 'Masalan: xudi, Khabib…')) + '" data-i18n-attr="placeholder:atl.sr.ph;aria-label:atl.sr.label"' +
        ' aria-label="' + esc(t('atl.sr.label', 'Katalog bo‘yicha qidiruv')) + '">' +
        '<button type="button" class="atl-mhd-x" data-sr-clear ' + lbl('atl.sr.clearQ', 'So‘rovni o‘chirish') + '>' + ic('x', 1) + '</button></form>'
    : '<a class="atl-mhd-q" href="search.html">' + ic('search', 1) + tx('atl.nav.search', 'Qidirish') + '</a>';
  var mbar =
    '<header class="atl-mbar' + (title ? ' atl-mbar-sub' : '') + '">' +
      (page === 'cart'
      /* LOOM-403: the cart (canvas L501) has no pill, only Back and, on the
         right, Ulashish + Savatni tozalash (wired below, shown with items) */
      ? '<div class="atl-mhd"><div class="atl-mhd-pill atl-mhd-bare">' +
          '<a class="atl-ib" href="' + esc(backHref) + '" data-atl-back ' + lbl('atl.nav.back', 'Orqaga') + '>' + ic('back') + '</a>' +
          '<button type="button" class="atl-ib" data-atl-cart-share hidden ' + lbl('atl.cart.share', 'Ulashish') + '>' + ic('share') + '</button>' +
          '<button type="button" class="atl-ib" data-atl-cart-clear hidden ' + lbl('atl.cart.clear', 'Savatni tozalash') + '>' + ic('trash') + '</button>' +
        '</div></div>'
      : '<div class="atl-mhd"><div class="atl-mhd-pill">' +
        (title || isSearch
          ? '<a class="atl-ib" href="' + esc(backHref) + '" data-atl-back ' + lbl('atl.nav.back', 'Orqaga') + '>' + ic('back') + '</a>'
          : '<a class="atl-wm" translate="no" href="index.html" ' + lbl('atl.nav.homeAria', 'LOOM bosh sahifa') + '>' + wm + '</a>') +
        qBox +
        '<button type="button" class="atl-ib" aria-expanded="false" aria-controls="atl-side" data-atl-menu ' + lbl('atl.nav.menu', 'Menyu') + '>' + ic('menu') + '</button>' +
      '</div></div>') +
      (title ? '<h1 class="atl-mtitle">' + (titleKey ? tx(titleKey, title) : esc(title)) + '</h1>' : '') +
    '</header>';

  /* Phone side menu (canvas `menuOpen`, Dokon menuItems): profile card,
     then exactly the canvas four: Katalog, Sevimlilar, Buyurtmalar,
     Mening dizaynlarim. LOOM-403 dropped the rest: Dizayn yaratish and
     Market are on the home page, Savat is the floating cart, Yordam,
     language and theme are in Profil (hub, Sozlamalar), LOOM Lab and
     Dizaynerlar in the footer. */
  var SIDE = [
    ['catalog.html', 'grid', 'atl.nav.catalog', 'Katalog'],
    ['account.html#favourites', 'heart', 'atl.nav.favs', 'Sevimlilar'],
    ['order.html', 'box', 'atl.acc.grpOrders', 'Buyurtmalar'],
    ['account.html#designs', 'pen', 'atl.cat.ownMine', 'Mening dizaynlarim']
  ];
  var SIDE_ACTIVE = { 'catalog.html': 'catalog', 'order.html': 'order' };
  var side =
    '<div class="atl-side" id="atl-side" hidden>' +
      '<div class="atl-side-bg" data-atl-menu-close></div>' +
      '<div class="atl-side-p" role="dialog" aria-modal="true" ' + lbl('atl.nav.menu', 'Menyu') + '>' +
        '<div class="atl-side-top">' +
          '<a class="atl-wm" translate="no" href="index.html" ' + lbl('atl.nav.homeAria', 'LOOM bosh sahifa') + '>' + wm + '</a>' +
          '<button type="button" class="atl-side-x" data-atl-menu-close ' + lbl('atl.nav.menuClose', 'Menyuni yopish') + '>' + ic('x', 1) + '</button>' +
        '</div>' +
        '<a class="atl-side-me" href="' + profileHref + '" data-atl-side-me></a>' +
        '<nav ' + lbl('atl.nav.main', 'Asosiy') + '>' +
          SIDE.map(function (m) {
            var on = SIDE_ACTIVE[m[0]] === page || (m[0] === 'catalog.html' && active === 'catalog');
            return '<a class="atl-side-i" href="' + m[0] + '"' + cur(on) + '>' + ic(m[1]) + tx(m[2], m[3]) + '</a>';
          }).join('') +
        '</nav>' +
      '</div>' +
    '</div>';

  /* Desktop header (canvas W101/W102): wordmark, Do‘kon / Katalog /
     Market, an inline search (GET form to search.html), favourites,
     cart, profile and the red Yaratish. Under it, a row of round
     category pills (live garments) and a "Tez orada" pill for the
     garments that are off sale on purpose. The row scrolls away; only
     the 72 px bar is sticky (pages keep their sticky offsets).
     Dizaynerlar, LOOM Lab and Yordam moved to the footer columns.
     The configurator keeps the one-row header its CSS (cfg-atelye.css)
     knows: no search, no pills, language and theme still there. */
  var isCfg = page === 'configurator';
  var HDR = [
    ['home', 'index.html', 'atl.nav.shop', 'Do‘kon'],
    ['catalog', 'catalog.html', 'atl.nav.catalog', 'Katalog'],
    ['market', 'market.html', 'atl.nav.market', 'Market']
  ];
  var hdrQ =
    '<form class="atl-hdr-q" role="search" action="' + (isSearch ? esc(location.pathname) : 'search.html') + '" method="get">' +
      '<label class="atl-inp">' + ic('search', 1) +
        '<span class="atl-sr">' + tx('atl.nav.search', 'Qidirish') + '</span>' +
        '<input type="search" name="q" enterkeyhint="search" autocomplete="off" value="' + esc(q0) + '"' +
        ' placeholder="' + esc(t('atl.hdr.qph', 'Futbolka, xudi yoki dizayn…')) + '" data-i18n-attr="placeholder:atl.hdr.qph"></label>' +
    '</form>';
  var hdr =
    '<header class="atl-hdr' + (isCfg ? '' : ' atl-hdr-s') + '">' +
      '<a class="atl-wm" href="index.html" ' + lbl('atl.nav.homeAria', 'LOOM bosh sahifa') + '>' + wm + '</a>' +
      '<nav ' + lbl('atl.nav.main', 'Asosiy') + '>' +
        HDR.map(function (h) {
          return '<a href="' + h[1] + '"' + cur(active === h[0]) + '>' + tx(h[2], h[3]) + '</a>';
        }).join('') +
      '</nav>' +
      (isCfg ? '' : hdrQ) +
      '<div class="atl-hdr-r">' +
        (isCfg ? '<div class="atl-hdr-pop" data-atl-pop="lang"></div>' + themeIb
          : '<a class="atl-ib" href="account.html#favourites" ' + lbl('atl.nav.favs', 'Sevimlilar') + '>' + ic('heart') + '</a>') +
        '<a class="atl-ib atl-hdr-cart" href="cart.html" data-atl-cart-link>' + ic('bag') +
          tx('atl.nav.cart', 'Savat') + '<span class="atl-bdg" data-atl-cart hidden>0</span></a>' +
        '<div class="atl-hdr-pop" data-atl-pop="me"></div>' +
        '<a class="atl-btn atl-btn-p" href="configurator.html">' + ic('plus', 1) + tx('atl.nav.tabCreate', 'Yaratish') + '</a>' +
      '</div>' +
    '</header>';
  /* lazy: the row is hidden on phones, so its pictures never load there.
     category pills: the garments on sale (tools/check-static-prices.mjs
     keeps that list honest on the catalog) and what is coming */
  var CATS = [
    ['tee', 'images/home/hero-tee-96-v1.webp', 'atl.cat.tee', 'Futbolka'],
    ['hoodie', 'images/garments/hoodie-front-96-v1.webp', 'atl.cat.hoodie', 'Xudi'],
    ['sweat', 'images/garments/sweatshirt-front-96-v1.webp', 'atl.cat.sweat', 'Svitshot']
  ];
  var catNow = page === 'catalog' ? (/[?&]type=([a-z]+)/.exec(location.search) || [])[1] : '';
  var cats = isCfg ? '' :
    '<nav class="atl-hdr-cats" ' + lbl('atl.hdr.catsAria', 'Kiyim turlari') + '>' +
      CATS.map(function (c) {
        return '<a href="catalog.html?type=' + c[0] + '"' + cur(catNow === c[0]) + '><span class="atl-hdr-cat-i"><img src="' + c[1] + '" alt="" width="36" height="36" loading="lazy" decoding="async"></span>' + tx(c[2], c[3]) + '</a>';
      }).join('') +
      '<span class="atl-hdr-cats-sep" aria-hidden="true"></span>' +
      '<span class="atl-hdr-soon"><b>' + tx('atl.cat.soon', 'Tez orada') + '</b>' + tx('atl.hdr.soonList', 'Polo, kepka, sport shim') + '</span>' +
    '</nav>';

  /* Floating cart + back to top (canvas `fab`), replacing the bottom
     tab bar. The badge keeps the old #cartCount id for cart.js. */
  var fab =
    '<div class="atl-fab" role="region" ' + lbl('atl.nav.cart', 'Savat') + '>' +
      '<button type="button" class="atl-fab-top" data-atl-top ' + lbl('atl.nav.toTop', 'Tepaga qaytish') + '>' + ic('up') + '</button>' +
      '<a class="atl-fab-cart" href="cart.html" data-atl-cart-link ' + lbl('atl.nav.cart', 'Savat') + '>' + ic('basket') +
        '<span class="atl-bdg" id="cartCount" data-atl-cart aria-hidden="true" hidden>0</span></a>' +
      '<span class="atl-sr" aria-live="polite" data-atl-cart-live></span>' +
    '</div>';

  var YEAR = new Date().getFullYear();
  function fcol(key, fb, links) {
    return '<div class="atl-foot-col"><h2>' + tx(key, fb) + '</h2>' + links.map(function (l) {
      return '<a href="' + l[0] + '">' + tx(l[1], l[2]) + '</a>';
    }).join('') + '</div>';
  }
  /* Desktop footer (canvas W101): brand + hours, Do‘kon / Yordam /
     Aloqa columns, base row with the landing pages, language and
     theme. Every link of the old footer and header is still here. */
  var footD =
    '<div class="atl-foot-d atl-only-d">' +
      '<div class="atl-foot-col atl-foot-brand">' +
        '<a class="atl-wm" href="index.html" ' + lbl('atl.nav.homeAria', 'LOOM bosh sahifa') + '>' + wm + '</a>' +
        '<p>' + tx('atl.home.lead', '') + '</p>' +
        '<p>' + tx('atl.foot.address', 'Toshkent, O‘zbekiston') + '<br>' +
          '<span data-atl-hours>' + esc(t('atl.workHours', 'Ish vaqti: {hours}').replace('{hours}', t('atl.hours', '9:00–21:00'))) + '</span></p>' +
      '</div>' +
      fcol('atl.nav.shop', 'Do‘kon', [['catalog.html', 'atl.nav.catalog', 'Katalog'], ['configurator.html', 'atl.nav.create', 'Dizayn yaratish'],
        ['market.html', 'atl.nav.market', 'Market'], ['designers.html', 'atl.nav.designers', 'Dizaynerlar'], ['lab.html', 'atl.nav.lab', 'LOOM Lab']]) +
      fcol('atl.nav.help', 'Yordam', [['help.html', 'atl.foot.faq', 'Savollar va javoblar'], ['order.html', 'atl.placed.track', 'Buyurtmani kuzatish'],
        ['privacy.html', 'atl.foot.legal', 'Maxfiylik va shartlar'], ['account.html#designer', 'atl.foot.becomeDesigner', 'Dizayner bo‘lish']]) +
      '<div class="atl-foot-col"><h2>' + tx('atl.foot.contactH', 'Aloqa') + '</h2>' +
        '<a href="https://t.me/looom_design_bot" rel="noopener">Telegram</a>' +
        '<a href="https://www.instagram.com/loom_uz" rel="noopener">Instagram</a></div>' +
      '<div class="atl-foot-base">' +
        '<span>© ' + YEAR + ' LOOM</span>' +
        '<span class="atl-foot-land">' +
          '<a href="futbolka-s-printom">' + tx('atl.land.tee.name', 'Футболка с принтом') + '</a>' +
          '<a href="hudi-s-printom">' + tx('atl.land.hoodie.name', 'Худи с принтом') + '</a>' +
          '<a href="svitshot-s-printom">' + tx('atl.land.sweat.name', 'Свитшот с принтом') + '</a>' +
          '<a href="merch-dlya-kompanii">' + tx('atl.land.merch.name', 'Мерч для компании') + '</a>' +
        '</span>' +
        '<label class="atl-foot-langl"><span>' + tx('atl.nav.language', 'Til') + ':</span>' + langSelect('atl-lang-footd') + '</label>' +
        themeIb +
      '</div>' +
    '</div>';

  var foot =
    '<footer class="atl-foot' + (body.getAttribute('data-no-footer') === 'phone' ? ' atl-only-d' : '') + '">' +
     '<div class="atl-foot-m atl-only-m">' +
      '<nav ' + lbl('atl.foot.aria', 'Pastki') + '>' +
        '<a href="help.html">' + tx('atl.nav.help', 'Yordam') + '</a>' +
        '<a href="privacy.html">' + tx('atl.foot.legal', 'Maxfiylik va shartlar') + '</a>' +
        '<a href="designers.html">' + tx('atl.foot.becomeDesigner', 'Dizayner bo‘lish') + '</a>' +
        '<a href="lab.html">' + tx('atl.nav.lab', 'LOOM Lab') + '</a>' +
        /* SEO landing pages (LOOM-329); same links as the static footer (LOOM-332) */
        '<a href="futbolka-s-printom">' + tx('atl.land.tee.name', 'Футболка с принтом') + '</a>' +
        '<a href="hudi-s-printom">' + tx('atl.land.hoodie.name', 'Худи с принтом') + '</a>' +
        '<a href="svitshot-s-printom">' + tx('atl.land.sweat.name', 'Свитшот с принтом') + '</a>' +
        '<a href="merch-dlya-kompanii">' + tx('atl.land.merch.name', 'Мерч для компании') + '</a>' +
        langSelect('atl-lang-foot') +
      '</nav>' +
      '<p class="atl-foot-meta">' + tx('atl.foot.address', 'Toshkent, O‘zbekiston') +
        ' · <a href="https://t.me/looom_design_bot" rel="noopener">' + tx('atl.foot.contact', 'Telegram: @looom_design_bot') + '</a>' +
        ' · © ' + YEAR + ' LOOM</p>' +
     '</div>' + footD +
    '</footer>';

  /* ── inject ──────────────────────────────────────────────────── */
  /* Indexable pages carry a static header and footer for crawlers that
     do not run JS (LOOM-328). The shell draws the real ones, so the
     static copies go first: exactly one header and one footer. */
  Array.prototype.forEach.call(body.querySelectorAll('[data-atl-static]'), function (el) {
    el.parentNode.removeChild(el);
  });
  var main = document.querySelector('main');
  if (main) {
    if (!main.id) main.id = 'main';
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
  }
  var top = document.createElement('div');
  top.innerHTML = skip + mbar + hdr + cats + side;
  var end = document.createElement('div');
  /* data-no-footer="phone": the footer shows on desktop only (404) */
  var noFoot = body.hasAttribute('data-no-footer') && body.getAttribute('data-no-footer') !== 'phone';
  var hasFab = !body.hasAttribute('data-no-nav') && page !== 'cart';
  end.innerHTML = (noFoot ? '' : foot) + (hasFab ? fab : '');
  if (main && main.id !== 'main') top.querySelector('.atl-skip').setAttribute('href', '#' + main.id);
  while (top.lastChild) body.insertBefore(top.lastChild, body.firstChild);
  while (end.firstChild) body.appendChild(end.firstChild);
  if (hasFab) body.classList.add('atl-has-bnav');
  /* the sub-page title shows only when <main> has no phone heading */
  var mtitle = body.querySelector('.atl-mtitle');
  if (mtitle && (page === 'product' || (main && main.querySelector('h1:not(.atl-only-d)')))) mtitle.classList.add('atl-sr');

  /* ── back: history first, data-back when the page was opened directly ── */
  function goBack() {
    var ref = document.referrer;
    if (history.length > 1 && ref && ref.indexOf(location.origin) === 0) history.back();
    else location.href = backHref;
  }
  var backLink = body.querySelector('[data-atl-back]');
  if (backLink) backLink.addEventListener('click', function (e) { e.preventDefault(); goBack(); });

  /* ── cart header actions (LOOM-403, canvas L501) ───────────────
     Ulashish shares the cart as text (the cart itself is per account);
     Savatni tozalash asks once in a toast, then removes every line.
     Both show only while the cart has items (cart.js fires loom:cart). */
  var cShare = body.querySelector('[data-atl-cart-share]');
  var cClear = body.querySelector('[data-atl-cart-clear]');
  function cartItems() { return (window.LOOM_CART && window.LOOM_CART.state.items) || []; }
  if (cShare && cClear) {
    var cartBtns = function () { cShare.hidden = cClear.hidden = !cartItems().length; };
    window.addEventListener('loom:cart', cartBtns);
    cShare.addEventListener('click', function () {
      var C = window.LOOM_CART;
      var text = t('atl.cart.shareText', 'Mening LOOM savatim') + ':\n' + cartItems().map(function (i) {
        var m = C.summarize(i.design_json).join(', ');
        return '— ' + C.productName(i) + (m ? ', ' + m : '') + ' × ' + i.quantity;
      }).join('\n');
      var url = location.origin + '/catalog.html';
      if (navigator.share) { navigator.share({ title: 'LOOM', text: text, url: url }).catch(function () {}); return; }
      if (navigator.clipboard) navigator.clipboard.writeText(text + '\n' + url).then(function () {
        if (window.LOOM_TOAST) window.LOOM_TOAST(t('atl.cart.shareCopied', 'Ro‘yxat nusxalandi'), 'success');
      }, function () {});
    });
    cClear.addEventListener('click', function () {
      var go = function () {
        var C = window.LOOM_CART;
        Promise.all(cartItems().map(function (i) { return C.remove(i.id); }));
      };
      if (!window.LOOM_TOAST) { go(); return; }
      window.LOOM_TOAST(t('atl.cart.clearAsk', 'Savatdagi barcha mahsulotlar o‘chiriladi'), 'info', 6000,
        { label: t('atl.cart.clearGo', 'Tozalash'), run: go });
    });
  }

  /* ── phone side menu ─────────────────────────────────────────── */
  var sideEl = body.querySelector('.atl-side');
  var menuBtn = body.querySelector('[data-atl-menu]');
  var sideTimer = 0;
  function sideOpen() {
    clearTimeout(sideTimer);
    sideEl.hidden = false;
    void sideEl.offsetWidth; /* reflow so the slide-in plays */
    sideEl.classList.add('is-open');
    root.classList.add('atl-side-open');
    menuBtn.setAttribute('aria-expanded', 'true');
    sideEl.querySelector('.atl-side-x').focus();
  }
  function sideClose(focusBtn) {
    if (sideEl.hidden) return;
    sideEl.classList.remove('is-open');
    root.classList.remove('atl-side-open');
    menuBtn.setAttribute('aria-expanded', 'false');
    sideTimer = setTimeout(function () { sideEl.hidden = true; }, 220);
    if (focusBtn) menuBtn.focus();
  }
  if (sideEl && menuBtn) {
    menuBtn.addEventListener('click', sideOpen);
    sideEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-atl-menu-close]')) sideClose(true);
      else if (e.target.closest('a')) sideClose(false);
    });
    sideEl.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); sideClose(true); return; }
      if (e.key !== 'Tab') return;
      /* keep focus inside the open menu */
      var f = [].filter.call(sideEl.querySelectorAll('a[href], button, select'), function (x) { return x.offsetParent; });
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    });
    /* desktop has no hamburger: a menu left open when the window widens closes */
    if (window.matchMedia) {
      var mq = matchMedia('(min-width: 900px)');
      var onMq = function () { if (mq.matches) sideClose(false); };
      if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
    }
    /* back/forward cache: never come back to an open menu */
    window.addEventListener('pagehide', function () { sideClose(false); });
  }

  /* ── scroll: header shadow, back to top (canvas skMore/lsMore) ──
     Back to top appears after a long scroll and hides near the end of
     the page, where the footer already gives a way on. */
  var mhd = body.querySelector('.atl-mhd');
  var topBtn = body.querySelector('[data-atl-top]');
  var topAt = page === 'home' ? 1200 : 900;
  var scrollQueued = false;
  function onScroll() {
    scrollQueued = false;
    var y = window.scrollY || window.pageYOffset || 0;
    if (mhd) mhd.classList.toggle('is-scrolled', y > 4);
    if (topBtn) {
      var left = document.documentElement.scrollHeight - y - window.innerHeight;
      topBtn.classList.toggle('is-on', y > topAt && left > 240);
    }
  }
  window.addEventListener('scroll', function () {
    if (scrollQueued) return;
    scrollQueued = true;
    (window.requestAnimationFrame || setTimeout)(onScroll);
  }, { passive: true });
  onScroll();
  if (topBtn) {
    topBtn.addEventListener('click', function () {
      var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
      window.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' });
      if (main) main.focus({ preventScroll: true });
    });
  }

  /* ── language ────────────────────────────────────────────────── */
  Array.prototype.forEach.call(body.querySelectorAll('.atl-lang'), function (sel) {
    sel.addEventListener('change', function () {
      if (window.LOOM_I18N) window.LOOM_I18N.setLang(sel.value);
    });
  });
  window.addEventListener('loom:langchange', function (e) {
    var l = e && e.detail && e.detail.lang;
    Array.prototype.forEach.call(body.querySelectorAll('.atl-lang'), function (sel) { if (l) sel.value = l; });
    paintTheme();
    paintLang();
    meNow();
    var hrs = body.querySelector('[data-atl-hours]');
    if (hrs) hrs.textContent = t('atl.workHours', 'Ish vaqti: {hours}').replace('{hours}', t('atl.hours', '9:00–21:00'));
    setCount(count);
  });

  /* ── theme: the button sets the opposite theme (boot.js handles
        [data-theme-set] clicks) ─────────────────────────────────── */
  var themeBtns = body.querySelectorAll('[data-atl-theme]');
  function paintTheme() {
    var dark = root.getAttribute('data-theme') === 'dark';
    Array.prototype.forEach.call(themeBtns, function (b) {
      b.setAttribute('data-theme-set', dark ? 'light' : 'dark');
      b.setAttribute('aria-label', t('atl.nav.theme', 'Mavzu') + ': ' + (dark ? t('atl.theme.light', 'Yorug‘') : t('atl.theme.dark', 'Qorong‘i')));
      b.innerHTML = ic(dark ? 'sun' : 'moon');
    });
  }
  paintTheme();
  window.addEventListener('loom:themechange', paintTheme);

  /* ── desktop header menus: language and profile ──────────────
     A button opens a small menu under it (role=menu). Esc, a click
     outside or picking an item closes it; focus returns to the button.
     Arrow keys move between items. The header is desktop only. */
  var openPop = null;
  function closePop(focusBtn) {
    if (!openPop) return;
    var p = openPop;
    openPop = null;
    var btn = p.querySelector('[aria-haspopup]');
    var menu = p.querySelector('[role="menu"]');
    if (menu) menu.hidden = true;
    if (btn) { btn.setAttribute('aria-expanded', 'false'); if (focusBtn) btn.focus(); }
  }
  function items(menu) { return [].slice.call(menu.querySelectorAll('[role^="menuitem"]')); }
  function openMenu(p, first) {
    closePop(false);
    var btn = p.querySelector('[aria-haspopup]');
    var menu = p.querySelector('[role="menu"]');
    menu.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    openPop = p;
    var list = items(menu);
    var sel = menu.querySelector('[aria-checked="true"]');
    var go = first === 'last' ? list[list.length - 1] : (sel || list[0]);
    if (go) go.focus();
  }
  function wirePop(p) {
    var btn = p.querySelector('[aria-haspopup]');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (openPop === p) closePop(false); else openMenu(p);
    });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(p); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); openMenu(p, 'last'); }
    });
    p.querySelector('[role="menu"]').addEventListener('keydown', function (e) {
      var list = items(this);
      var i = list.indexOf(document.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); closePop(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
      else if (e.key === 'Tab') closePop(false);
    });
  }
  document.addEventListener('click', function (e) {
    if (openPop && !openPop.contains(e.target)) closePop(false);
  });

  var langPop = body.querySelector('[data-atl-pop="lang"]');
  function paintLang() {
    if (!langPop) return;
    var I = window.LOOM_I18N;
    var langs = (I && I.LANGS) || ['uz', 'ru', 'en'];
    var now = I ? I.getLang() : 'uz';
    langPop.innerHTML =
      '<button type="button" class="atl-ib atl-hdr-btn" aria-haspopup="menu" aria-expanded="false" ' +
        'aria-label="' + esc(t('atl.nav.language', 'Til') + ': ' + now.toUpperCase() + ', ' + (LANG_NAMES[now] || now)) + '">' +
        ic('globe', 1) + '<span>' + esc(now.toUpperCase()) + '</span>' + ic('down', 1) + '</button>' +
      '<div class="atl-menu" role="menu" ' + lbl('atl.nav.language', 'Til') + ' hidden>' +
        langs.map(function (l) {
          return '<button type="button" role="menuitemradio" tabindex="-1" lang="' + l + '" data-lang="' + l + '" aria-checked="' + (l === now) + '">' +
            (l === now ? ic('check', 1) : '<span class="atl-menu-ic"></span>') + esc(LANG_NAMES[l] || l) + '</button>';
        }).join('') +
      '</div>';
    wirePop(langPop);
    langPop.querySelector('[role="menu"]').addEventListener('click', function (e) {
      var b = e.target.closest('[data-lang]');
      if (!b) return;
      closePop(true);
      if (window.LOOM_I18N) window.LOOM_I18N.setLang(b.getAttribute('data-lang'));
    });
  }

  var mePop = body.querySelector('[data-atl-pop="me"]');
  function initials(name) {
    return String(name || '').trim().split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase();
  }
  function fmtPhone(p) {
    var d = String(p || '').replace(/\D/g, '');
    return d.length === 12 && d.indexOf('998') === 0
      ? '+998 ' + d.slice(3, 5) + ' ' + d.slice(5, 8) + ' ' + d.slice(8, 10) + ' ' + d.slice(10) : (p || '');
  }
  var sideMe = body.querySelector('[data-atl-side-me]');
  function paintSideMe(user) {
    if (!sideMe) return;
    var name = user && (user.name || [user.first_name, user.last_name].filter(Boolean).join(' '));
    var ini = initials(name);
    sideMe.innerHTML =
      '<span class="atl-side-av" aria-hidden="true">' + (ini ? esc(ini) : ic('user', 1)) + '</span>' +
      '<span class="atl-side-who"><b>' + (user ? esc(name || t('atl.nav.profile', 'Profil')) : tx('atl.acc.signInBtn', 'Kirish')) + '</b>' +
        tx('atl.nav.profile', 'Profil') + '</span>' + ic('chev', 1);
  }
  function paintMe(user) {
    paintSideMe(user);
    if (!mePop) return;
    var wasOpen = openPop === mePop;
    if (wasOpen) closePop(false);
    if (!user) {
      /* account.html shows its own sign-in screen and knows a cookie
         session this tab has not cached yet. */
      mePop.innerHTML = '<a class="atl-ib atl-hdr-btn" href="' + profileHref + '"' + cur(active === 'account') + '>' +
        ic('user') + tx('atl.acc.signInBtn', 'Kirish') + '</a>';
      return;
    }
    var name = user.name || [user.first_name, user.last_name].filter(Boolean).join(' ');
    var ini = initials(name);
    var mi = function (href, icon, key, fb) {
      return '<a role="menuitem" tabindex="-1" href="' + href + '">' + ic(icon, 1) + tx(key, fb) + '</a>';
    };
    mePop.innerHTML =
      '<button type="button" class="atl-ib atl-hdr-btn" aria-haspopup="menu" aria-expanded="false">' +
        '<span class="atl-sr">' + tx('atl.nav.profile', 'Profil') + '</span><span class="atl-hdr-av" aria-hidden="true">' + (ini ? esc(ini) : ic('user', 1)) + '</span>' + ic('down', 1) + '</button>' +
      '<div class="atl-menu atl-menu-me" role="menu" ' + lbl('atl.nav.profile', 'Profil') + ' hidden>' +
        '<div class="atl-menu-who"><b>' + esc(name || t('atl.nav.profile', 'Profil')) + '</b>' +
          (user.phone ? '<span class="atl-num">' + esc(fmtPhone(user.phone)) + '</span>' : '') + '</div>' +
        '<hr>' +
        mi('order.html', 'box', 'atl.orders.title', 'Buyurtmalarim') +
        mi('account.html#profile', 'user', 'atl.acc.profile', 'Profil') +
        mi('account.html#addresses', 'pin', 'atl.acc.addresses', 'Manzillar') +
        '<hr>' +
        '<button type="button" role="menuitem" tabindex="-1" data-atl-logout>' + tx('atl.acc.logout', 'Chiqish') + '</button>' +
      '</div>';
    wirePop(mePop);
    mePop.querySelector('[data-atl-logout]').addEventListener('click', function () {
      flash('out');
      if (window.LOOM_AUTH) window.LOOM_AUTH.logout();
    });
  }
  function meNow() {
    var u = cachedUser();
    paintMe(u);
    /* a token without a cached /me (fresh tab): ask auth.js once */
    if (!u && token() && window.LOOM_AUTH && window.LOOM_AUTH.getCurrentUser) {
      window.LOOM_AUTH.getCurrentUser().then(function (x) { if (x) paintMe(x); }).catch(function () {});
    }
  }
  paintLang();
  meNow();
  /* account.js re-caches /me after saving a name: repaint on return */
  window.addEventListener('pageshow', function (e) { if (e.persisted) meNow(); });

  /* ── one-shot toast after a redirect (sign out, account deleted) ── */
  function flash(kind) {
    try { sessionStorage.setItem('loom_flash', kind); } catch (e) { /* private mode */ }
  }
  var FLASH = { out: ['atl.flash.out', 'Akkauntdan chiqdingiz'], deleted: ['atl.flash.deleted', 'Akkaunt o‘chirildi.'] };
  function showFlash() {
    var k = null;
    try { k = sessionStorage.getItem('loom_flash'); sessionStorage.removeItem('loom_flash'); } catch (e) { return; }
    if (!k || !FLASH[k]) return;
    var el = document.createElement('div');
    el.className = 'atl-toast';
    el.setAttribute('role', 'status');
    el.innerHTML = ic('check', 1) + '<span>' + esc(t(FLASH[k][0], FLASH[k][1])) + '</span>';
    body.appendChild(el);
    setTimeout(function () { el.remove(); }, 3200);
  }
  showFlash();

  /* ── cart count ──────────────────────────────────────────────── */
  var count = 0;
  function setCount(n) {
    count = Math.max(0, parseInt(n, 10) || 0);
    Array.prototype.forEach.call(body.querySelectorAll('[data-atl-cart]'), function (b) {
      if (b.textContent !== String(count)) b.textContent = String(count);
      b.hidden = count <= 0;
    });
    var label = count > 0 ? t('atl.nav.cartCount', 'Savat, {n} ta').replace('{n}', count) : t('atl.nav.cart', 'Savat');
    Array.prototype.forEach.call(body.querySelectorAll('[data-atl-cart-link]'), function (a) {
      /* the header link is named by its own text, "Savat" + the number */
      if (a.classList.contains('atl-fab-cart')) a.setAttribute('aria-label', label);
    });
    /* announce a change, not the first paint */
    var live = body.querySelector('[data-atl-cart-live]');
    if (live && countShown !== null && countShown !== count) live.textContent = label;
    countShown = count;
  }
  var countShown = null;
  var nb = document.getElementById('cartCount');
  if (nb && window.MutationObserver) {
    new MutationObserver(function () {
      var n = parseInt(nb.textContent, 10) || 0;
      if (n !== count) setCount(n);
    }).observe(nb, { childList: true, characterData: true, subtree: true });
  }
  function fetchCount() {
    if (window.LOOM_CART || !signedIn()) return;
    var h = token() ? { Authorization: 'Bearer ' + token() } : {};
    fetch(api() + '/api/cart', { headers: h, credentials: 'include' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || !Array.isArray(j.items)) return;
        setCount(j.items.reduce(function (s, i) { return s + (i.quantity || 1); }, 0));
      })
      .catch(function () { /* offline: no badge */ });
  }
  /* cart.js boots on DOMContentLoaded; decide after it had its chance */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fetchCount);
  else fetchCount();

  /* ── offline strip ───────────────────────────────────────────── */
  var off = null;
  function offline() {
    var gone = navigator.onLine === false;
    if (gone && !off && main) {
      off = document.createElement('p');
      off.className = 'atl-banner atl-offline';
      off.setAttribute('role', 'status');
      off.innerHTML = '<svg class="atl-ic atl-ic-s" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 9a15 15 0 0120 0M5 12.5a10 10 0 0114 0M8.5 16a5 5 0 017 0M12 19.5h.01M3 3l18 18"/></svg>' +
        '<span class="atl-banner-tx" data-i18n="atl.state.offline">' + esc(t('atl.state.offline', 'Internet yo‘q.')) + '</span>';
      /* desktop: a full-width strip under the header (mockup); phone: top of <main> */
      var hd = body.querySelector('.atl-hdr');
      if (hd && window.matchMedia && matchMedia('(min-width: 900px)').matches) hd.parentNode.insertBefore(off, hd.nextSibling);
      else main.insertBefore(off, main.firstChild);
    } else if (!gone && off) {
      off.remove();
      off = null;
    }
  }
  window.addEventListener('online', offline);
  window.addEventListener('offline', offline);
  offline();

  /* ── Telegram Mini App: MainButton + BackButton ──────────────── */
  var W = null;
  var queued = false;
  function syncMain() {
    queued = false;
    if (!W || !W.MainButton) return;
    var src = document.querySelector('[data-tma-main]');
    if (!src) {
      root.classList.remove('tma-main');
      W.MainButton.hide();
      return;
    }
    root.classList.add('tma-main');
    var off = src.disabled || src.getAttribute('aria-disabled') === 'true';
    W.MainButton.setParams({
      text: (src.textContent || '').replace(/\s+/g, ' ').trim(),
      color: '#d93529', text_color: '#ffffff',
      is_active: !off, is_visible: true
    });
  }
  function queueMain() {
    if (queued) return;
    queued = true;
    (window.requestAnimationFrame || setTimeout)(syncMain);
  }
  function tmaInit() {
    var T = window.Telegram && window.Telegram.WebApp;
    if (!T || W) return;
    W = T;
    if (W.MainButton) {
      W.MainButton.onClick(function () {
        var src = document.querySelector('[data-tma-main]');
        if (src && !src.disabled && src.getAttribute('aria-disabled') !== 'true') src.click();
      });
      if (window.MutationObserver) {
        new MutationObserver(queueMain).observe(body, {
          subtree: true, childList: true, characterData: true,
          attributes: true, attributeFilter: ['disabled', 'aria-disabled', 'data-tma-main', 'hidden']
        });
      }
      syncMain();
    }
    if (W.BackButton && page !== 'home') {
      W.BackButton.onClick(goBack);
      W.BackButton.show();
    }
  }
  if (isTma) {
    tmaInit();
    window.addEventListener('loom:tma-ready', tmaInit);
  }

  if (window.LOOM_I18N && window.LOOM_I18N.applyTo) {
    try { window.LOOM_I18N.applyTo(document); } catch (e) { /* strings stay Uzbek */ }
  }

  /* display guard only; the real fix is a name in the admin panel */
  function artName(title) {
    return /^(photo|img|image|dsc|screenshot)[\s_-]*\d/i.test(title || '') ? t('atl.art.noName', 'Nomsiz print') : (title || '');
  }

  window.LOOM_SHELL = { setCount: setCount, syncMain: queueMain, flash: flash, repaintMe: meNow, artName: artName };
})();
