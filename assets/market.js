/* ================================================================
   LOOM — designer market, Atelye skin (PRD-216, LOOM-323). Styles:
   assets/atelye.css + the small inline block of each page.

   Drives three pages from one file, because they share the print card:
     market.html    → GET /api/artworks (+ /api/artwork-categories)
     designers.html → GET /api/designers (the directory)
     designer.html  → GET /api/designers/:handle (one designer's prints)

   A print opens its own page, /design/<id> (design.html, assets/design.js).
================================================================ */
'use strict'
;(function () {
  function T(key, fb) {
    try {
      const s = window.LOOM_I18N && window.LOOM_I18N.t(key)
      return s && s !== key ? s : fb
    } catch (e) { return fb }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  function money(n) {
    if (window.LOOM_I18N) return window.LOOM_I18N.formatPrice(n)
    return Number(n || 0).toLocaleString('ru-RU') + ' so‘m'
  }
  function plural(n, key, fb) {
    try {
      const w = window.LOOM_I18N && window.LOOM_I18N.plural(n, key)
      if (w) return w
    } catch (e) { /* i18n not ready */ }
    return fb
  }
  function lang() {
    try { return window.LOOM_I18N ? window.LOOM_I18N.getLang() : 'uz' } catch (e) { return 'uz' }
  }
  function $(id) { return document.getElementById(id) }
  function handleOf(s) { return String(s || '').replace(/^@/, '') }

  const API = () => (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'

  // The phone top bar title is static Uzbek from data-title; keep it in the
  // page language.
  function setBarTitle(text) {
    const h = document.querySelector('.atl-mbar-sub h1')
    if (h && text) h.textContent = text
  }

  // ── Shared blocks ─────────────────────────────────────────────────────────

  // A print is sold on the oversize tee, so a card shows it there: the tee
  // photo with the print on the chest, composed here so any new print gets
  // it. Chest box on the 1200 px tee (456x504 at 372, 222); the same
  // markup is in assets/home.js, assets/search.js and products-catalog.js.
  function teeArt(src) {
    return '<span class="atl-cv atl-gtile" style="padding:4%"><span style="position:relative;display:block;width:100%;aspect-ratio:1;isolation:isolate">' +
      '<img src="images/home/hero-tee-640-v1.webp" width="640" height="640" alt="" loading="lazy" decoding="async" style="position:absolute;inset:0">' +
      '<img src="' + esc(src) + '" alt="" loading="lazy" decoding="async" style="position:absolute;left:31%;top:18.5%;width:38%;height:42%;object-position:50% 0;mix-blend-mode:multiply"></span></span>'
  }

  // Card price = the tee + the designer's markup (what the configurator
  // charges). Fetched once; without it the card shows the markup alone.
  let teePrice = 0, teeReady = null
  function loadTee() {
    return teeReady || (teeReady = fetch(API() + '/api/products')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        const t = ((j && j.products) || []).filter((p) => p.slug === 'tshirt-regular')[0]
        teePrice = t ? Number(t.price) || 0 : 0
      })
      .catch(() => {}))
  }

  function printCard(a, withAuthor) {
    const h = handleOf(a.author)
    const author = withAuthor && h
      ? '<a class="atl-sm atl-mk-by" href="designer.html?handle=' + encodeURIComponent(h) + '">@' + esc(h) + '</a>'
      : ''
    const name = window.LOOM_SHELL ? window.LOOM_SHELL.artName(a.title) : a.title
    // name, designer, price: the order of every other card on the site
    const pr = teePrice ? '<span class="atl-pc-pr">' + esc(money(teePrice + Number(a.markup || 0))) + '</span>'
      : a.markup ? '<span class="atl-pc-pr">+ ' + esc(money(a.markup)) + '</span>' : ''
    const card = '<div class="atl-pc">' +
      '<a class="atl-mk-try" href="/design/' + esc(a.id) + '">' +
        teeArt(a.thumb_url || a.image_url) +
        '<span class="atl-pc-nm">' + esc(name) + '</span>' + (author ? '' : pr) +
      '</a>' + (author ? author + pr : '') +
    '</div>'
    return window.LOOM_FAV ? window.LOOM_FAV.wrap(card, 'artwork', a.id, name) : card
  }

  function skeletons(n) {
    return new Array(n).fill(
      '<div class="atl-pc"><span class="atl-skel atl-gtile"></span><span class="atl-skel atl-mk-skl"></span></div>'
    ).join('')
  }

  function errorBlock(onRetry) {
    const box = document.createElement('div')
    box.className = 'atl-empty'
    box.setAttribute('role', 'alert')
    box.innerHTML = '<h2 class="atl-t2">' + esc(T('atl.state.errT', 'Nimadir noto‘g‘ri ketdi')) + '</h2>' +
      '<p class="atl-lead">' + esc(T('atl.state.errL', 'Sahifani yuklab bo‘lmadi. Internetni tekshirib, yangilang.')) + '</p>' +
      '<button type="button" class="atl-btn atl-btn-g">' + esc(T('atl.reload', 'Yangilash')) + '</button>'
    box.querySelector('button').addEventListener('click', onRetry || (() => location.reload()))
    return box
  }

  // ── market.html ───────────────────────────────────────────────────────────

  function initMarket() {
    const grid = $('mk-grid'), more = $('mk-more'), cats = $('mk-cats')
    const empty = $('mk-empty'), err = $('mk-err')
    let page = 1, request = 0, shown = []
    let category = (/[?&]cat=(\d+)/.exec(location.search) || [])[1] || ''
    loadTee()

    function artworks(p, cat) {
      return fetch(API() + '/api/artworks?page=' + p + (cat ? '&category_id=' + encodeURIComponent(cat) : ''))
        .then((res) => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json() })
    }
    // The first unfiltered page is asked for once: the grid shows it, and it
    // tells which categories have prints. A failure is not kept.
    let first = null
    function firstPage() {
      return first || (first = artworks(1, '').catch((e) => { first = null; throw e }))
    }
    function pick(id) {
      category = id
      cats.querySelectorAll('[data-cat]').forEach((c) =>
        c.setAttribute('aria-pressed', String(c.getAttribute('data-cat') === category)))
      // Back from a print returns to the same category
      try { history.replaceState(null, '', location.pathname + (category ? '?cat=' + category : '')) } catch (e) { /* file:// */ }
      load(1, false)
    }

    function chip(id, label) {
      return '<button type="button" class="atl-chip" data-cat="' + esc(id) + '" aria-pressed="' +
        (String(id) === category) + '">' + esc(label) + '</button>'
    }

    async function loadCategories() {
      try {
        const res = await fetch(API() + '/api/artwork-categories')
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const all = await firstPage().catch(() => null)
        // empty categories stay out, when the first page holds every print
        const used = all && (all.items || []).length >= (all.total || 0)
          ? new Set(all.items.map((a) => String(a.category_id))) : null
        const items = ((await res.json()).items || []).filter((c) => c.active !== false && c.active !== 0 &&
          (!used || used.has(String(c.id)) || String(c.id) === category))
        if (category && !items.some((c) => String(c.id) === category)) pick('')
        cats.innerHTML = items.length
          ? chip('', T('atl.cat.all', 'Hammasi')) +
            items.map((c) => chip(c.id, c['name_' + lang()] || c.name_uz || c.name_ru)).join('')
          : ''
        cats.hidden = !items.length
      } catch (e) {
        // The filter is secondary: say so once, offer a retry, keep the grid.
        cats.innerHTML = '<span class="atl-sm atl-mk-cerr" role="alert">' +
          esc(T('cat.failed', 'Kategoriyalarni yuklab bo‘lmadi.')) + '</span>' +
          '<button type="button" class="atl-chip" data-cat-retry>' + esc(T('cat.retry', 'Qayta urinish')) + '</button>'
        cats.hidden = false
      }
    }

    async function load(p, append) {
      const version = ++request
      more.disabled = true
      err.textContent = ''
      if (!append) {
        more.hidden = true
        empty.hidden = true
        grid.hidden = false
        grid.setAttribute('aria-busy', 'true')
        grid.innerHTML = skeletons(8)
      }
      try {
        const data = await (p === 1 && !category ? firstPage() : artworks(p, category))
        await loadTee()
        if (version !== request) return
        const items = data.items || [], total = data.total || 0
        const html = items.map((a) => printCard(a, true)).join('')
        shown = append ? shown.concat(items) : items
        grid.removeAttribute('aria-busy')
        if (append) grid.insertAdjacentHTML('beforeend', html)
        else if (html) grid.innerHTML = html
        else if (category) {
          grid.innerHTML = '<p class="atl-lead atl-mk-none">' +
            esc(T('cat.empty', 'Bu kategoriyada hali dizaynlar yo‘q.')) + '</p>' +
            '<button type="button" class="atl-btn atl-btn-g atl-mk-all" data-cat-all>' + esc(T('atl.cat.readyAll', 'Barcha dizaynlar')) + '</button>'
        } else {
          // An empty market is the moment to recruit, not to apologise.
          grid.innerHTML = ''
          grid.hidden = true
          empty.hidden = false
          cats.hidden = true
        }
        page = p
        more.hidden = grid.querySelectorAll('.atl-mk-try').length >= total
      } catch (e) {
        if (version !== request) return
        grid.removeAttribute('aria-busy')
        if (append) {
          // Keep the page number so a retry never skips an unreceived page.
          err.textContent = T('mk.moreFailed', 'Yuklab bo‘lmadi. Qayta urinib ko‘ring.')
        } else {
          shown = []
          grid.innerHTML = ''
          grid.appendChild(errorBlock(() => load(1, false)))
        }
      } finally {
        if (version === request) more.disabled = false
      }
    }

    cats.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('button')
      if (!b) return
      if (b.hasAttribute('data-cat-retry')) { loadCategories(); return }
      pick(b.getAttribute('data-cat') || '')
    })
    grid.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('[data-cat-all]')) pick('')
    })
    more.addEventListener('click', () => load(page + 1, true))
    loadCategories()
    load(1, false)
    setBarTitle(T('atl.nav.market', 'Market'))
    window.addEventListener('loom:langchange', () => {
      setBarTitle(T('atl.nav.market', 'Market'))
      loadCategories()
      // prices and currency in the new language; an empty or failed grid asks again
      if (shown.length && grid.querySelector('.atl-mk-try')) grid.innerHTML = shown.map((a) => printCard(a, true)).join('')
      else load(1, false)
    })
  }

  // ── designers.html — the public directory ─────────────────────────────────

  function initials(d) {
    const src = String(d.name || handleOf(d.handle) || '?').trim()
    const parts = src.split(/[\s._-]+/).filter(Boolean)
    return ((parts[0] || '?').charAt(0) + (parts[1] ? parts[1].charAt(0) : '')).toUpperCase()
  }
  function avatar(d) {
    return '<span class="atl-avatar atl-dsg-av" aria-hidden="true">' +
      (d.avatar_url ? '<img src="' + esc(d.avatar_url) + '" alt="">' : esc(initials(d))) + '</span>'
  }
  function worksLabel(n) {
    return n + ' ' + plural(n, 'plural.works', 'ta ish')
  }

  function designerRow(d) {
    const h = handleOf(d.handle)
    return '<a class="atl-row" href="designer.html?handle=' + encodeURIComponent(h) + '">' +
      avatar(d) +
      '<span class="atl-row-tx"><b>@' + esc(h) + '</b><i>' + esc(worksLabel(d.works || 0)) + '</i></span>' +
      '<svg class="atl-ic atl-ic-s" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>' +
    '</a>'
  }

  function initDirectory() {
    const list = $('dsg-list'), more = $('dsg-more'), err = $('dsg-err')
    let page = 1

    async function load(p, append) {
      more.disabled = true
      err.textContent = ''
      if (!append) {
        more.hidden = true
        list.hidden = false
        list.setAttribute('aria-busy', 'true')
        list.innerHTML = new Array(3).fill(
          '<div class="atl-row"><span class="atl-skel atl-avatar atl-dsg-av"></span><span class="atl-skel atl-mk-skl"></span></div>'
        ).join('')
      }
      try {
        const res = await fetch(API() + '/api/designers?page=' + p)
        if (!res.ok) throw new Error('HTTP ' + res.status)
        const data = await res.json()
        const items = data.items || [], total = data.total || items.length
        const html = items.map(designerRow).join('')
        list.removeAttribute('aria-busy')
        if (append) list.insertAdjacentHTML('beforeend', html)
        else list.innerHTML = html
        // Nobody approved yet: the "become a designer" panel below says it all.
        list.hidden = !list.children.length
        page = p
        more.hidden = list.querySelectorAll('a.atl-row').length >= total
      } catch (e) {
        list.removeAttribute('aria-busy')
        if (append) err.textContent = T('mk.moreFailed', 'Yuklab bo‘lmadi. Qayta urinib ko‘ring.')
        else {
          // A failed fetch is not an empty directory.
          list.innerHTML = ''
          list.appendChild(errorBlock(() => load(1, false)))
        }
      } finally {
        more.disabled = false
      }
    }

    more.addEventListener('click', () => load(page + 1, true))
    load(1, false)
    setBarTitle(T('atl.nav.designers', 'Dizaynerlar'))
    window.addEventListener('loom:langchange', () => {
      setBarTitle(T('atl.nav.designers', 'Dizaynerlar'))
      load(1, false)
    })
  }

  // ── designer.html ─────────────────────────────────────────────────────────

  function initDesigner() {
    const grid = $('dz-grid'), head = $('dz-head'), missing = $('dz-missing')
    const raw = handleOf(new URLSearchParams(window.location.search).get('handle') || '')
    let d = null
    loadTee()

    function notFound() {
      head.hidden = true
      grid.hidden = true
      missing.hidden = false
      setBarTitle(T('mk.notFound', 'Dizayner topilmadi'))
      document.title = 'LOOM — ' + T('mk.notFound', 'Dizayner topilmadi')
    }

    function render() {
      const h = handleOf(d.handle)
      const works = d.works || []
      setBarTitle('@' + h)
      document.title = 'LOOM — @' + h
      $('dz-av').innerHTML = d.avatar_url ? '<img src="' + esc(d.avatar_url) + '" alt="">' : esc(initials(d))
      $('dz-handle').textContent = '@' + h
      const meta = [d.name, worksLabel(works.length)]
      if (d.units_sold) meta.push(d.units_sold + ' ' + T('dir.sold', 'sotilgan'))
      $('dz-meta').textContent = meta.filter(Boolean).join(' · ')
      const bio = $('dz-bio')
      bio.textContent = d.bio || ''
      bio.hidden = !d.bio
      grid.removeAttribute('aria-busy')
      grid.innerHTML = works.length
        ? works.map((a) => printCard(a, false)).join('')
        : '<p class="atl-lead atl-mk-none">' +
          esc(T('dz.noPublicWorks', 'Bu dizaynerda hali tasdiqlangan ishlar yo‘q.')) + '</p>'
    }

    async function load() {
      if (!raw) return notFound()
      grid.hidden = false
      grid.setAttribute('aria-busy', 'true')
      grid.innerHTML = skeletons(4)
      try {
        const res = await fetch(API() + '/api/designers/' + encodeURIComponent(raw))
        if (res.status === 404) return notFound()
        if (!res.ok) throw new Error('HTTP ' + res.status)
        d = await res.json()
        await loadTee()
        render()
      } catch (e) {
        head.hidden = true
        grid.removeAttribute('aria-busy')
        grid.innerHTML = ''
        grid.appendChild(errorBlock(() => { head.hidden = false; load() }))
      }
    }

    load()
    window.addEventListener('loom:langchange', () => { if (d) render() })
  }

  function init() {
    if ($('dsg-list')) initDirectory()
    else if ($('mk-grid')) initMarket()
    else if ($('dz-grid')) initDesigner()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
