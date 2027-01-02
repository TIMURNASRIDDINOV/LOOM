/* ================================================================
   LOOM — order page (PRD-216, LOOM-323 phase 10). Markup: order.html,
   styles: atelye.css + the page's inline <style>.

   order.html            the customer's orders, unpaid first
   order.html?id=N       one order. While it still has to be paid it IS
                         the payment screen: 30-minute timer (server
                         clock), amount + card with copy buttons, the
                         receipt screenshot (required, local preview),
                         "To'ladim". Then: receipt sent / payment check,
                         rejected (with the reason and a fresh window),
                         expired (a late receipt revives the order) and
                         the status steps. Old cash-on-delivery orders
                         keep their old wording.

   Telegram links here as https://loomdesign.uz/order?id=N (reminder,
   expiry, confirm, reject messages). In the Mini App the page's main
   button ([data-tma-main]) becomes Telegram's MainButton (shell.js).

   API (backend/API.md, "Prepayment by card transfer"):
     GET  /api/me/orders            {orders}
     GET  /api/me/orders/:id        {order, items, status_log, now, can_revive, card}
     POST /api/me/orders/:id/receipt  multipart `file`
     POST /api/me/orders/:id/paid
================================================================ */
'use strict'
;(function () {
  const main = document.getElementById('main')
  if (!main) return

  const BOT = 'https://t.me/looom_design_bot'
  const MAX_BYTES = 10 * 1024 * 1024
  const TYPES = ['image/png', 'image/jpeg', 'image/webp']
  const LOW_MS = 5 * 60 * 1000
  const orderId = (location.search.match(/[?&]id=(\d+)/) || [])[1] || null

  /* ── helpers ─────────────────────────────────────────────────── */
  const I = () => window.LOOM_I18N
  const lang = () => (I() ? I().getLang() : 'uz')
  /** A string, or `fallback` while the key is not in i18n.js yet. */
  function T(key, fallback) {
    const s = I() ? I().t(key) : null
    return s && s !== key ? s : (fallback == null ? key : fallback)
  }
  function fill(str, vars) {
    return Object.keys(vars).reduce((s, k) => s.split('{' + k + '}').join(vars[k]), str)
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  const som = (n) => (I() ? I().formatPrice(n) : Number(n || 0).toLocaleString('ru-RU') + ' so‘m')
  const num = (id) => '#' + id
  // Browsers have no reliable Uzbek Latin dates ("M11 15"), so Uzbek is spelled out: "14-noyabr, 10:42".
  const UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentabr', 'oktabr', 'noyabr', 'dekabr']
  function when(ms, withTime) {
    if (!ms) return ''
    const d = new Date(Number(ms))
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
    if (lang() === 'uz') return d.getDate() + '-' + UZ_MONTHS[d.getMonth()] + (withTime ? ', ' + hm : '')
    const day = d.toLocaleDateString(lang() === 'ru' ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'long' })
    return withTime ? day + ', ' + hm : day
  }
  function kb(bytes) {
    return bytes >= 1024 * 1024 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'
  }

  const P = {
    clock: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 7v5l3 2',
    copy: 'M9 9h10v11H9zM5 15V4h10',
    upload: 'M12 16V4M7 9l5-5 5 5M5 20h14',
    trash: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13',
    check: 'M5 12l5 5 9-11',
    alert: 'M12 3l10 18H2zM12 10v4M12 17h.01',
    pin: 'M12 21s7-6.2 7-11.5a7 7 0 10-14 0C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 100-5 2.5 2.5 0 000 5z',
    cash: 'M3 7h18v10H3zM12 15a3 3 0 100-6 3 3 0 000 6z',
    tg: 'M21 4L3 11l6 2 2 6 3-4 5 4z',
    chev: 'M9 5l7 7-7 7',
    receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
    bag: 'M5 8h14l-1 12H6zM9 8V7a3 3 0 016 0v1',
    gift: 'M4 9h16v4H4zM6 13h12v8H6zM12 9v12M12 9c-2-4-6-3-5-1s5 1 5 1zm0 0c2-4 6-3 5-1s-5 1-5 1'
  }
  const ic = (n, s) => '<svg class="atl-ic' + (s ? ' atl-ic-s' : '') + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + P[n] + '"/></svg>'

  /* ── API ─────────────────────────────────────────────────────── */
  const API = () => (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'
  function headers() {
    const tok = window.LOOM_AUTH && window.LOOM_AUTH.getToken()
    return tok ? { Authorization: 'Bearer ' + tok } : {}
  }
  async function call(method, path, body) {
    const res = await fetch(API() + path, { method, headers: headers(), credentials: 'include', body })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) { toLogin(); throw Object.assign(new Error('auth'), { status: 401 }) }
    if (!res.ok) throw Object.assign(new Error(data.error || 'HTTP ' + res.status), { status: res.status, code: data.code })
    return data
  }
  function toLogin() {
    location.replace('login.html?next=' + encodeURIComponent('order.html' + location.search))
  }

  /* Garment previews: the mockup PNGs the configurator uploaded. They are
     private to their uploader, so they come through an authorised fetch. */
  const thumbCache = {}
  function loadThumbs() {
    main.querySelectorAll('img[data-key]').forEach((img) => {
      // desktop-only panels: no fetch while a phone hides them
      if (img.closest('.atl-only-d') && getComputedStyle(img.closest('.atl-only-d')).display === 'none') return
      const key = img.getAttribute('data-key')
      const set = (url) => { img.src = url; img.hidden = false }
      if (thumbCache[key]) return set(thumbCache[key])
      fetch(API() + '/api/uploads/' + key.split('/').map(encodeURIComponent).join('/'), { headers: headers(), credentials: 'include' })
        .then((r) => (r.ok ? r.blob() : null))
        .then((b) => { if (b) set(thumbCache[key] = URL.createObjectURL(b)) })
        .catch(() => {})
    })
    // a garment without a print: its photo in the chosen colour
    main.querySelectorAll('img[data-line]').forEach((img) => {
      const C = window.LOOM_CART
      if (C && C.plainInto) C.plainInto(img, S.data.items[img.getAttribute('data-line')])
    })
  }
  const thumb = (key, i) => '<span class="atl-thumb atl-cv">' +
    (key ? '<img data-key="' + esc(key) + '" alt="" hidden>' : ic('bag') + (i == null ? '' : '<img data-line="' + i + '" alt="" hidden>')) + '</span>'

  const meta = (it) => {
    const C = window.LOOM_CART
    const bits = C && C.summarize ? C.summarize(it.design_json) : []
    return bits.concat(fill(T('atl.pcs'), { n: it.quantity || 1 })).join(' · ')
  }

  /** An order line stores the Russian name only; the product list has all three. */
  function itemName(it) {
    const p = S.names[it.product_id]
    return (p && lang() !== 'ru' && I() && I().productName ? I().productName(p) : it.product_name) || '—'
  }
  async function loadNames() {
    const C = window.LOOM_CART
    if (lang() === 'ru' || !C || !C.products) return
    ;(await C.products()).forEach((p) => { S.names[p.id] = p })
  }
  const itemRow = (it, i) => '<div class="atl-row">' + thumb(it.front_mockup_key || it.back_mockup_key, i) +
    '<span class="atl-row-tx"><b>' + esc(itemName(it)) + '</b><i>' + esc(meta(it)) + '</i></span>' +
    '<span class="atl-row-v atl-num">' + esc(som((it.unit_price || 0) * (it.quantity || 1))) + '</span></div>'

  /* ── order state ─────────────────────────────────────────────── */
  const isP2p = (o) => o.payment_method === 'p2p'
  const owes = (o) => isP2p(o) && o.status === 'new' && (o.payment_status === 'unpaid' || o.payment_status === 'failed')

  // Old cash-on-delivery orders keep the wording they were placed with.
  const COD_STATUS = {
    uz: { new: 'Yangi', confirmed: 'Tasdiqlangan', producing: 'Ishlab chiqarilmoqda', shipped: 'Jo‘natilgan', delivered: 'Yetkazilgan', cancelled: 'Bekor qilingan' },
    ru: { new: 'Новый', confirmed: 'Подтверждён', producing: 'Производство', shipped: 'Отправлен', delivered: 'Доставлен', cancelled: 'Отменён' },
    en: { new: 'New', confirmed: 'Confirmed', producing: 'In production', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' }
  }
  const codLabel = (s) => (COD_STATUS[lang()] || COD_STATUS.uz)[s] || s

  /** [i18n key or cod label, pill tone] */
  function pill(o) {
    if (!isP2p(o)) {
      const tone = o.status === 'delivered' ? ' atl-pill-ok' : o.status === 'cancelled' ? ' atl-pill-no' : ''
      return '<span class="atl-pill' + tone + '">' + esc(codLabel(o.status)) + '</span>'
    }
    let k = 'production'
    if (o.status === 'cancelled') k = 'cancelled'
    else if (o.status === 'delivered') k = 'delivered'
    else if (o.status === 'shipped') k = 'shipped'
    else if (o.status === 'producing') k = 'production'
    else if (o.payment_status === 'paid') k = 'paid'
    else if (o.payment_status === 'pending') k = 'review'
    else if (o.payment_status === 'failed') k = 'rejected'
    else k = 'awaiting'
    const tone = { awaiting: ' atl-pill-no', rejected: ' atl-pill-no', cancelled: ' atl-pill-no', delivered: ' atl-pill-ok' }[k] || ''
    return '<span class="atl-pill' + tone + '">' + esc(T('atl.st.' + k)) + '</span>'
  }

  /* ── page state ──────────────────────────────────────────────── */
  const S = {
    list: null,        // GET /api/me/orders
    data: null,        // GET /api/me/orders/:id
    offset: 0,         // server clock minus device clock
    view: null,        // 'pay' | 'expired' | 'placed' | 'detail'
    shown: null,       // the view on screen (scroll to top when it changes)
    revive: false,     // pay screen opened from "expired"
    file: null,        // {url, name, size, raw} local preview of the receipt
    guest: false,      // no Telegram connected: never promise a message there
    names: {},         // product id → product, for names in uz / en
    upload: 'none',    // none | busy | done | error
    uploadErr: '',
    paying: false,
    timer: 0,
    poll: 0
  }
  const now = () => Date.now() + S.offset

  function setTitle(text) {
    const h = document.querySelector('.atl-mbar h1')
    if (h) h.textContent = text
    document.title = text + ' — LOOM'
  }
  function toast(text, err) {
    if (window.LOOM_TOAST) window.LOOM_TOAST(text, err ? 'error' : 'success', err ? 6000 : 2600)
  }
  function stateBlock(o) {
    return '<div class="atl-empty atl-center">' +
      (o.pic ? '<img class="atl-empty-pic" src="' + o.pic + '" alt="" width="180" height="170" decoding="async">'
        : '<span class="atl-cv">' + ic(o.icon || 'alert') + '</span>') +
      '<h1 class="atl-t2">' + esc(o.title) + '</h1>' +
      '<p class="atl-lead">' + esc(o.lead) + '</p>' +
      '<div class="atl-btns" style="width:100%;max-width:420px">' + o.btns + '</div></div>'
  }
  function done() {
    main.removeAttribute('aria-busy')
    loadThumbs()
    if (window.LOOM_SHELL) window.LOOM_SHELL.syncMain()
  }
  function fail(e) {
    if (e && e.status === 401) return
    main.classList.remove('atl-ord-hasbar')
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false
    main.innerHTML = stateBlock({
      title: T('atl.state.errT', 'Nimadir noto‘g‘ri ketdi'),
      lead: offline ? T('atl.state.offline') : T('atl.state.errL'),
      btns: '<button type="button" class="atl-btn atl-btn-g" data-act="reload">' + esc(T('atl.reload', 'Yangilash')) + '</button>'
    })
    done()
  }

  /* ════ Orders list ════════════════════════════════════════════ */
  async function loadList() {
    try { S.list = (await call('GET', '/api/me/orders')).orders || [] } catch (e) { return fail(e) }
    renderList()
  }
  function renderList() {
    const orders = S.list
    setTitle(T('atl.orders.title', 'Buyurtmalarim'))
    if (!orders.length) {
      main.innerHTML = stateBlock({
        pic: 'images/empty/orders.webp',
        title: T('atl.orders.empty'),
        lead: T('atl.orders.emptyLead'),
        btns: '<a class="atl-btn atl-btn-p" href="catalog.html">' + esc(T('atl.cart.toCatalog', 'Katalogga o‘tish')) + '</a>' +
          '<a class="atl-btn" href="configurator.html">' + esc(T('atl.nav.create', 'Dizayn yaratish')) + '</a>'
      })
      return done()
    }
    // Unpaid first (they open the payment screen), then the newest.
    const rank = (o) => (owes(o) ? 0 : 1)
    const sorted = orders.slice().sort((a, b) => rank(a) - rank(b) || b.created_at - a.created_at)
    const active = sorted.filter((o) => o.status !== 'delivered' && o.status !== 'cancelled')
    const closed = sorted.filter((o) => o.status === 'delivered' || o.status === 'cancelled')
    const t0 = Date.now()
    const row = (o) => {
      let sub = when(o.created_at)
      if (owes(o) && o.pay_deadline) {
        const min = Math.max(1, Math.ceil((o.pay_deadline - t0) / 60000))
        sub = fill(T('atl.orders.payWithin'), { min })
      }
      return '<div class="atl-row atl-ord-r">' + thumb(o.front_mockup_key) +
        '<span class="atl-row-tx" style="gap:4px"><a class="atl-ord-a" href="order.html?id=' + o.id + '"><b>' + esc(num(o.id) + ' · ' + sub) + '</b></a><span>' + pill(o) + '</span>' +
          (stage(o) >= 0 && stage(o) < 5 && !owes(o) ? bar(stage(o)) : '') + '</span>' +
        '<span class="atl-row-v atl-num">' + esc(som(o.total_price)) + '</span>' + rowAct(o, o === active[0]) + ic('chev', 's') + '</div>'
    }
    const grp = (key, list) => list.length
      ? '<section class="atl-grp"><h2>' + esc(T(key)) + '</h2><div class="atl-lst">' + list.map(row).join('') + '</div></section>' : ''
    main.innerHTML = '<h1 class="atl-t1 atl-only-d">' + esc(T('atl.orders.title')) + '</h1>' +
      grp('atl.orders.active', active) + grp('atl.orders.done', closed)
    done()
  }

  /* Desktop list action (canvas W110): track an open order, order a
     delivered one again. The first open order gets the red button. */
  function rowAct(o, first) {
    if (o.status === 'delivered') return '<button type="button" class="atl-btn atl-only-d" data-act="reorder" data-id="' + o.id + '">' + esc(T('atl.reorder.btn')) + '</button>'
    if (o.status === 'cancelled') return ''
    return '<a class="atl-btn atl-only-d' + (first ? ' atl-btn-p' : '') + '" href="order.html?id=' + o.id + '">' + esc(T(owes(o) ? 'atl.co.toPay' : 'atl.orders.trackBtn')) + '</a>'
  }
  async function reorder(el, id) {
    if (!window.LOOM_CART || !window.LOOM_CART.reorder) return
    el.setAttribute('aria-disabled', 'true'); el.setAttribute('aria-busy', 'true')
    try { await window.LOOM_CART.reorder(id) } catch (e) { toast(T('atl.reorder.none'), true) }
    el.removeAttribute('aria-disabled'); el.removeAttribute('aria-busy')
  }

  /* ════ One order ══════════════════════════════════════════════ */
  async function loadOrder(keepView) {
    let data
    try { [data] = await Promise.all([call('GET', '/api/me/orders/' + orderId), loadNames()]) } catch (e) {
      if (e && e.status === 404) return notFound()
      return fail(e)
    }
    S.data = data
    S.offset = (data.now || Date.now()) - Date.now()
    const o = data.order
    if (!keepView || !S.view) {
      if (owes(o)) S.view = 'pay'
      else if (data.can_revive) S.view = S.revive ? 'pay' : 'expired'
      // Pay on arrival, straight from checkout (LOOM-390): say what happens next once.
      else if (!S.view && !isP2p(o) && o.status === 'new' && /[?&]placed=1\b/.test(location.search)) {
        S.view = 'placed'
        try { history.replaceState(null, '', location.pathname + '?id=' + encodeURIComponent(orderId)) } catch (e) { /* old browser */ }
      } else S.view = 'detail'
    }
    // A stored receipt counts as uploaded (the server never sends it back).
    if (o.receipt && S.upload === 'none') S.upload = 'done'
    // Staff rejected it meanwhile: the old screenshot is gone, a new one is needed.
    else if (!o.receipt && S.upload === 'done') { S.upload = 'none'; S.file = null }
    render()
  }
  function notFound() {
    main.classList.remove('atl-ord-hasbar')
    main.innerHTML = stateBlock({
      title: T('atl.od.notFoundT', 'Buyurtma topilmadi'),
      lead: T('atl.od.notFoundL', 'Bunday buyurtma yo‘q yoki u boshqa akkauntga tegishli. Buyurtmalaringiz ro‘yxatini oching.'),
      btns: '<a class="atl-btn atl-btn-g" href="order.html">' + esc(T('atl.orders.title', 'Buyurtmalarim')) + '</a>'
    })
    setTitle(T('atl.orders.title', 'Buyurtmalarim'))
    done()
  }

  function render() {
    clearInterval(S.timer); clearTimeout(S.poll)
    const o = S.data.order
    main.classList.toggle('atl-ord-hasbar', S.view === 'pay')
    if (S.shown && S.shown !== S.view) window.scrollTo(0, 0)
    S.shown = S.view
    if (S.view === 'pay') renderPay(o)
    else if (S.view === 'expired') renderExpired(o)
    else if (S.view === 'placed') renderPlaced(o)
    else renderDetail(o)
    done()
  }

  /* ── payment screen ──────────────────────────────────────────── */
  function cardBank(n) {
    if (/^8600|^5614/.test(n)) return 'Uzcard'
    if (/^9860/.test(n)) return 'Humo'
    return ''
  }
  function timerHtml(o) {
    if (S.revive || !o.pay_deadline) return ''
    return '<div data-timer></div>'
  }
  function paintTimer() {
    const box = main.querySelector('[data-timer]')
    const o = S.data && S.data.order
    if (!box || !o) return
    const left = o.pay_deadline - now()
    if (left <= 0) {
      clearInterval(S.timer)
      S.view = null
      return loadOrder()   // the server cancels it on read; the page shows "expired"
    }
    const m = Math.floor(left / 60000), s = Math.floor(left / 1000) % 60
    const time = m + ':' + String(s).padStart(2, '0')
    const line = esc(T('atl.pay.timer')).replace(esc('{time}'), '<b class="atl-num">' + time + '</b>')
    const low = left <= LOW_MS
    const html = low
      ? '<div class="atl-banner" role="status">' + ic('clock', 's') + '<span class="atl-banner-tx"><span>' + line + '</span><span>' + esc(T('atl.pay.reminder') + (S.guest ? '' : ' ' + T('atl.pay.reminderTg'))) + '</span></span></div>'
      : '<p class="atl-banner atl-banner-info">' + ic('clock', 's') + '<span class="atl-banner-tx"><span>' + line + '</span></span></p>'
    // Desktop only: how much of the 30-minute window is left, as a bar.
    const pct = Math.max(0, Math.min(1, left / (30 * 60000))).toFixed(4)
    const bar = '<span class="atl-ord-tbar atl-only-d' + (low ? ' is-low' : '') + '" aria-hidden="true"><i style="transform:scaleX(' + pct + ')"></i></span>'
    // Rebuild only when the tone changes; otherwise swap the digits (screen readers stay calm).
    if (box.getAttribute('data-low') !== String(low)) { box.innerHTML = html + bar; box.setAttribute('data-low', String(low)) }
    else {
      const b = box.querySelector('b'); if (b) b.textContent = time
      const i = box.querySelector('.atl-ord-tbar i'); if (i) i.style.transform = 'scaleX(' + pct + ')'
    }
  }

  function rejectBanner(o) {
    if (o.payment_status !== 'failed') return ''
    const msg = o.pay_reject_reason === 'amount_mismatch' ? T('atl.od.rejectMismatch') : T('atl.od.rejectNotFound')
    return '<div class="atl-banner" role="alert">' + ic('alert', 's') + '<span class="atl-banner-tx"><span>' + esc(msg) + '</span>' +
      '<span class="atl-btns"><a class="atl-btn" href="' + BOT + '" target="_blank" rel="noopener">' + esc(T('atl.od.writeSupport')) + '</a></span></span></div>'
  }

  function renderPay(o) {
    const card = S.data.card
    // Part of the money is with us already and the API does not say how much:
    // nothing here may invite the customer to send the full amount again.
    const mismatch = o.payment_status === 'failed' && o.pay_reject_reason === 'amount_mismatch'
    const total = o.total_price
    const delivery = o.delivery_fee || 0
    setTitle(fill(T('atl.pay.title'), { order: num(o.id) }))

    let cardBox
    if (card && card.number) {
      const digits = String(card.number).replace(/\D/g, '')
      const grouped = digits.replace(/(\d{4})(?=\d)/g, '$1 ')
      const bank = cardBank(digits)
      cardBox = '<section class="atl-card"><span class="atl-sm">' + esc(T('atl.pay.card') + (bank ? ' · ' + bank : '')) + '</span>' +
        '<div class="atl-ord-copy"><b class="atl-ord-cardno">' + esc(grouped) + '</b>' +
        '<button type="button" class="atl-btn" data-copy="' + esc(digits) + '">' + ic('copy', 's') + '<span>' + esc(T('atl.copy')) + '</span></button></div>' +
        (card.holder ? '<span class="atl-sm">' + esc(fill(T('atl.pay.holder'), { holder: card.holder })) + '</span>' : '') + '</section>'
    } else {
      cardBox = '<p class="atl-banner" role="alert">' + ic('alert', 's') + '<span class="atl-banner-tx">' + esc(T('atl.co.p2pOff')) + '</span></p>'
    }

    const left = '<div class="atl-ord-col">' + rejectBanner(o) + timerHtml(o) +
      '<section class="atl-card"><span class="atl-sm">' + esc(T(mismatch ? 'atl.pay.orderTotal' : 'atl.pay.amount')) + '</span>' +
        '<div class="atl-ord-copy"><b class="atl-ord-amt">' + esc(som(total)) + '</b>' +
        (mismatch ? '' : '<button type="button" class="atl-btn" data-copy="' + total + '">' + ic('copy', 's') + '<span>' + esc(T('atl.copy')) + '</span></button>') + '</div>' +
        (delivery ? '<span class="atl-sm">' + esc(fill(T(mismatch ? 'atl.pay.amountParts' : 'atl.pay.amountNote'), { items: som(total - delivery), delivery: som(delivery) })) + '</span>' : '') +
      '</section>' + cardBox + '</div>'
    const how = '<ol class="atl-ol atl-ord-how">' +
        '<li><b>1</b><span><b>' + esc(T('atl.pay.s1')) + '</b><i>' + esc(T('atl.pay.s1Sub')) + '</i></span></li>' +
        '<li><b>2</b><span><b>' + esc(T('atl.pay.s2')) + '</b><i>' + esc(mismatch ? T('atl.pay.s2Diff') : fill(T('atl.pay.s2Sub'), { amount: som(total) })) + '</i></span></li>' +
        '<li><b>3</b><span><b>' + esc(T('atl.pay.s3')) + '</b><i>' + esc(T('atl.pay.s3Sub')) + '</i></span></li>' +
      '</ol>'

    const has = S.upload === 'done'
    let rc
    if (S.upload === 'none') {
      rc = '<button type="button" class="atl-ord-drop" data-act="pick">' + ic('upload') + '<b>' + esc(T('atl.pay.upload')) + '</b>' +
        '<span class="atl-sm">' + esc(T('atl.pay.uploadHint')) + '</span></button>'
    } else {
      const f = S.file
      const pic = f ? '<img class="atl-ord-prev" src="' + esc(f.url) + '" alt="">' : '<span class="atl-thumb atl-cv">' + ic('receipt') + '</span>'
      const sub = S.upload === 'busy' ? T('atl.sending') : S.upload === 'error' ? kb(f.size) : f ? fill(T('atl.pay.uploaded'), { size: kb(f.size) }) : ''
      rc = '<div class="atl-row atl-panel">' + pic + '<span class="atl-row-tx"><b>' + esc(f ? f.name : T('atl.pay.receiptOk')) + '</b>' +
        (sub ? '<i>' + (S.upload === 'busy' ? '<span class="atl-spin" aria-hidden="true"></span> ' : '') + esc(sub) + '</i>' : '') + '</span>' +
        (S.upload === 'done' ? '<button type="button" class="atl-ib" data-act="remove" aria-label="' + esc(T('atl.pay.removeReceipt')) + '">' + ic('trash', 's') + '</button>' : '') + '</div>'
    }
    if (S.upload === 'error') {
      rc += '<div class="atl-btns"><button type="button" class="atl-btn atl-btn-g" data-act="resend">' + esc(T('atl.co.retry', 'Qayta urinish')) + '</button>' +
        '<button type="button" class="atl-btn" data-act="pick">' + esc(T('atl.pay.otherFile', 'Boshqa fayl')) + '</button></div>'
    }
    const err = S.uploadErr ? '<p class="atl-ferr" role="alert">' + ic('alert', 's') + '<span>' + esc(S.uploadErr) + '</span></p>' : ''
    // Until the receipt is there the main button picks it, instead of staying grey.
    const pickNow = S.upload === 'none' && !!card
    const off = !pickNow && (!has || S.paying || !card)
    const btn = '<button type="button" class="atl-btn atl-btn-p atl-btn-w" data-act="' + (pickNow ? 'pick' : 'paid') + '" data-tma-main' +
      (off ? ' aria-disabled="true"' : '') + (S.paying ? ' aria-busy="true"' : '') + '>' +
      (S.paying ? '<span class="atl-spin" aria-hidden="true"></span>' : '') + '<span>' + esc(pickNow ? T('atl.pay.uploadShort', 'Chekni yuklash') : T('atl.pay.paid')) + '</span></button>'
    const right = '<section class="atl-card atl-stick"><h2 class="atl-t3">' + esc(T('atl.pay.receipt')) + '</h2>' +
      '<input class="atl-ord-file" id="rcpt" type="file" accept="image/png,image/jpeg,image/webp" tabindex="-1" aria-hidden="true">' +
      rc + err +
      '<div class="atl-ord-bar"><span class="atl-ord-bar-pr atl-only-m">' + (mismatch ? '' : '<b>' + esc(som(total)) + '</b>') +
        '<span class="atl-sm' + (has ? '' : ' atl-warn') + '">' + esc(has ? T('atl.pay.receiptOk') : T('atl.pay.receiptNeeded')) + '</span></span>' + btn + '</div>' +
      (has ? '' : '<p class="atl-hint">' + esc(T('atl.pay.needReceipt')) + '</p>') +
      '<p class="atl-sm"><a class="atl-lnk" href="' + BOT + '" target="_blank" rel="noopener">' + esc(T('atl.questions')) + '</a></p></section>'

    main.innerHTML = '<h1 class="atl-t1 atl-only-d">' + esc(fill(T('atl.pay.title'), { order: num(o.id) })) + '</h1>' +
      '<div class="atl-two atl-ord-pay">' + left + right + how + paySide(o) + '</div>'
    const drop = main.querySelector('.atl-ord-drop')
    if (drop) {
      // A file dragged from the desktop goes through the same checks as a picked one.
      const over = (on) => (e) => { e.preventDefault(); drop.classList.toggle('is-over', on) }
      drop.addEventListener('dragenter', over(true))
      drop.addEventListener('dragover', over(true))
      drop.addEventListener('dragleave', over(false))
      drop.addEventListener('drop', (e) => { over(false)(e); onFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) })
    }
    if (timerHtml(o)) { paintTimer(); S.timer = setInterval(paintTimer, 1000) }
  }

  /* What is being paid for, and what happens after To'ladim. */
  function paySide(o) {
    const items = S.data.items || []
    const delivery = o.delivery_fee || 0
    const itemsSum = items.reduce((s, it) => s + (it.unit_price || 0) * (it.quantity || 1), 0)
    const list = items.map(itemRow).join('')
    return '<aside class="atl-ord-side">' +
      '<section class="atl-card"><h2 class="atl-t3">' + esc(T('atl.co.summary', 'Sizning buyurtmangiz')) + '</h2>' +
        (list ? '<div class="atl-lst">' + list + '</div>' : '') +
        '<div class="atl-price-lines">' +
          (delivery ? '<div><span>' + esc(T('atl.sum.items')) + '</span><span>' + esc(som(itemsSum || o.total_price - delivery)) + '</span></div>' +
            '<div><span>' + esc(T('atl.sum.delivery')) + '</span><span>' + esc(som(delivery)) + '</span></div>' : '') +
          '<div class="atl-price-tot"><span>' + esc(T('atl.sum.total')) + '</span><span>' + esc(som(o.total_price)) + '</span></div></div></section>' +
      '<section class="atl-card"><h2 class="atl-t3">' + esc(T('atl.pay.nextT', 'Keyin nima bo‘ladi')) + '</h2>' +
        '<p class="atl-sm">' + esc(fill(T(S.guest ? 'atl.pay.nextLGuest' : 'atl.pay.nextL'), { hours: T('atl.hours', '9:00–21:00') })) + '</p></section>' +
      '</aside>'
  }

  function pick() {
    const inp = document.getElementById('rcpt')
    if (!inp) return
    // Telegram's MainButton is not a tap on the page, so the browser may keep
    // the file picker shut: bring the upload button into view as well.
    const drop = main.querySelector('.atl-ord-drop')
    if (drop && navigator.userActivation && !navigator.userActivation.isActive) { drop.scrollIntoView({ block: 'center' }); drop.focus({ preventScroll: true }) }
    inp.value = ''   // the same file again still counts as a choice
    inp.click()
  }
  /** Every render replaces the page: put keyboard focus on the next step. */
  function focusOn(sel) {
    const el = main.querySelector(sel)
    if (el) el.focus({ preventScroll: true })
  }
  function fileError(text) {
    S.uploadErr = text
    if (S.upload === 'error') { S.upload = 'none'; S.file = null }
    render()
    focusOn('.atl-ord-drop')
  }

  async function onFile(file) {
    S.uploadErr = ''
    if (!file) return
    if (TYPES.indexOf(file.type) === -1) return fileError(T('atl.pay.errType'))
    if (file.size > MAX_BYTES) return fileError(T('atl.pay.errSize'))
    if (S.file) URL.revokeObjectURL(S.file.url)
    S.file = { url: URL.createObjectURL(file), name: file.name || 'receipt', size: file.size, raw: file }
    return send()
  }
  async function send() {
    const file = S.file.raw
    S.upload = 'busy'
    S.uploadErr = ''
    render()
    const form = new FormData()
    form.append('file', file, file.name || 'receipt')
    try {
      await call('POST', '/api/me/orders/' + orderId + '/receipt', form)
      S.upload = 'done'
      render()
      focusOn('[data-act="paid"]')
    } catch (e) {
      if (e.code === 'receipt_invalid' || e.code === 'receipt_too_large') { S.upload = 'error'; return fileError(T(e.code === 'receipt_invalid' ? 'atl.pay.errType' : 'atl.pay.errSize')) }
      S.upload = 'error'
      S.uploadErr = e.code === 'rate_limited' ? T('atl.pay.errRate', 'Juda ko‘p urinish. Bir necha daqiqadan keyin qayta urinib ko‘ring.')
        : T('atl.pay.errUpload')
      if (e.code === 'order_not_payable') { S.view = null; return loadOrder() }
      render()
      focusOn('[data-act="resend"]')
    }
  }

  async function onPaid() {
    if (S.paying || S.upload !== 'done') return
    S.paying = true
    render()
    try {
      await call('POST', '/api/me/orders/' + orderId + '/paid')
      S.paying = false
      S.revive = false
      S.view = 'placed'
      await loadOrder(true)
    } catch (e) {
      S.paying = false
      if (e.code === 'receipt_required') { S.upload = 'none'; S.file = null; S.uploadErr = T('atl.pay.needReceipt'); return render() }
      if (e.code === 'order_not_payable') { S.view = null; return loadOrder() }
      render()
      if (e.status !== 401) toast(e.code === 'rate_limited' ? T('atl.pay.errRate', 'Juda ko‘p urinish. Bir necha daqiqadan keyin qayta urinib ko‘ring.') : T('atl.co.noServer'), true)
    }
  }

  async function copy(text) {
    let ok = false
    try { await navigator.clipboard.writeText(text); ok = true } catch (e) {
      const ta = document.createElement('textarea')
      ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0'
      document.body.appendChild(ta); ta.select()
      try { ok = document.execCommand('copy') } catch (e2) { ok = false }
      ta.remove()
    }
    if (ok) toast(T('atl.copied'))
  }

  /* ── expired (cancelled by the timeout; a late receipt revives) ── */
  function renderExpired(o) {
    setTitle(T('atl.co.payment', 'To‘lov'))
    main.innerHTML = '<div class="atl-wrap-narrow">' + stateBlock({
      icon: 'clock',
      title: T('atl.pay.expiredT'),
      lead: fill(T('atl.pay.expiredL'), { order: num(o.id) }),
      btns: '<button type="button" class="atl-btn atl-btn-g" data-act="revive" data-tma-main>' + esc(T('atl.pay.sendReceipt')) + '</button>' +
        '<button type="button" class="atl-btn" data-act="reorder" data-id="' + o.id + '">' + esc(T('atl.pay.reorder')) + '</button>'
    }) + '</div>'
  }

  /* ── steps ───────────────────────────────────────────────────── */
  function logAt(status) {
    const log = S.data.status_log || []
    for (let i = log.length - 1; i >= 0; i--) if (log[i].new_status === status) return log[i].changed_at
    return null
  }
  /* cur = index of the step the order is in; cur === list.length = all done
     (the last step is then the current one for screen readers). */
  function steps(list, cur) {
    const last = list.length - 1
    return '<ol class="atl-steps">' + list.map((s, j) => {
      const cls = j < cur ? 'atl-done' : j === cur ? 'atl-cur' : ''
      const dot = j < cur ? ic('check', 's') : j === cur ? '' : String(j + 1)
      const now = j === cur || (cur > last && j === last)
      return '<li' + (cls ? ' class="' + cls + '"' : '') + (now ? ' aria-current="step"' : '') + '><span class="atl-steps-dot">' + dot + '</span><span><b>' + esc(s[0]) + '</b>' +
        (s[1] ? '<i>' + esc(s[1]) + '</i>' : '') + '</span></li>'
    }).join('') + '</ol>'
  }

  /* ── tracking (LOOM-383): five steps from the statuses the API has ──
     received → paid / confirmed → printing → shipped → delivered.
     0-based index of the current step; 5 = delivered (all done);
     -1 = cancelled (no timeline). */
  function stage(o) {
    if (o.status === 'cancelled') return -1
    if (o.status === 'delivered') return 5
    if (o.status === 'shipped') return 3
    if (o.status === 'producing' || o.status === 'confirmed' || (isP2p(o) && o.payment_status === 'paid')) return 2
    return 1
  }
  /** Five thin segments: done ink, current red. Used in the list and the detail card. */
  function bar(cur) {
    let h = ''
    for (let j = 0; j < 5; j++) h += '<i' + (j < cur ? ' class="is-done"' : j === cur ? ' class="is-cur"' : '') + '></i>'
    return '<span class="atl-trk-bar" aria-hidden="true">' + h + '</span>'
  }
  function track(o) {
    const cur = stage(o)
    const p2p = isP2p(o)
    const at = (ms) => when(ms, true)
    const list = [
      [T('atl.trk.s1'), at(o.created_at)],
      [p2p ? (cur > 1 ? T('atl.st.paid') : T('atl.placed.checking')) : T('atl.trk.s2cod'),
        cur > 1 ? at(p2p ? (o.paid_at || logAt('confirmed')) : logAt('confirmed'))
          : p2p && o.payment_status === 'pending' ? T('atl.od.checkingSub') : !p2p ? T('atl.trk.s2codWait') : ''],
      [T('atl.trk.s3'), cur > 2 ? at(logAt('producing')) : cur === 2 ? T(o.status === 'producing' ? 'atl.trk.s3Now' : 'atl.trk.s3Wait') : ''],
      [T('atl.trk.s4'), cur > 3 ? at(logAt('shipped')) : cur === 3 ? T('atl.od.shippedSub') : ''],
      [T('atl.st.delivered'), cur > 4 ? at(logAt('delivered')) : '']
    ]
    return '<section class="atl-card atl-trk" aria-labelledby="trk-h"><div class="atl-trk-hd"><h2 class="atl-t3" id="trk-h">' +
      esc(T('atl.trk.title')) + '</h2><span class="atl-sm atl-num">' + esc(fill(T('atl.trk.step'), { n: Math.min(cur + 1, 5), total: 5 })) + '</span></div>' +
      bar(cur) + steps(list, cur) + '</section>'
  }

  /* ── receipt sent: what happens next ─────────────────────────── */
  function renderPlaced(o) {
    setTitle(T('atl.placed.title'))
    const cod = !isP2p(o) // pay on arrival: no payment check, the courier takes the money
    const lead = esc(T(cod ? 'atl.placed.codLeadHtml' : S.guest ? 'atl.placed.leadGuestHtml' : 'atl.placed.leadHtml')).replace(/&lt;b&gt;/g, '<b class="atl-num">').replace(/&lt;\/b&gt;/g, '</b>')
    main.innerHTML = '<div class="atl-wrap-narrow atl-ord-col">' +
      '<span class="atl-ord-ring atl-cv">' + ic(cod ? 'check' : 'clock') + '</span>' +
      '<h1 class="atl-t1">' + esc(T(cod ? 'atl.placed.codH1' : 'atl.placed.h1')) + '</h1>' +
      '<p class="atl-lead">' + fill(lead, { order: esc(num(o.id)), amount: esc(som(o.total_price)) }) + '</p>' +
      track(o) +
      '<div class="atl-btns"><button type="button" class="atl-btn atl-btn-p" data-act="track" data-tma-main>' + esc(T('atl.placed.track')) + '</button>' +
      '<a class="atl-btn" href="catalog.html">' + esc(T('atl.placed.backCatalog')) + '</a></div></div>'
  }

  /* ── order detail ────────────────────────────────────────────── */
  function renderDetail(o) {
    setTitle(num(o.id))
    const p2p = isP2p(o)
    const items = S.data.items || []
    const stepHtml = o.status === 'cancelled'
      ? '<p class="atl-banner" role="status">' + ic('alert', 's') + '<span class="atl-banner-tx"><span>' +
          esc(T('atl.trk.cancelled')) + (logAt('cancelled') ? ' · ' + esc(when(logAt('cancelled'), true)) : '') + '</span></span></p>'
      : track(o)

    const paySub = p2p
      ? som(o.total_price) + ' · ' + (o.payment_status === 'paid' ? T('atl.od.payPaid') : o.payment_status === 'failed' ? T('atl.od.payNotFound') : T('atl.od.payChecking'))
      : som(o.total_price) + ' · ' + (o.payment_status === 'paid' ? T('atl.od.payPaid') : T('atl.od.codPay') + ', ' + T('co.codHint').toLowerCase())
    const row = (icon, b, i, href) => (href ? '<a class="atl-row" href="' + href + '" target="_blank" rel="noopener">' : '<div class="atl-row">') +
      '<span class="atl-row-ico">' + ic(icon, 's') + '</span><span class="atl-row-tx"><b>' + esc(b) + '</b>' + (i ? '<i>' + esc(i) + '</i>' : '') + '</span>' +
      (href ? ic('chev', 's') + '</a>' : '</div>')
    const rows = '<div class="atl-lst">' +
      (o.address ? row('pin', o.address, [o.recipient_name || o.customer_name, o.recipient_phone || o.customer_phone, o.comment].filter(Boolean).join(' · ')) : '') +
      (o.is_gift ? row('gift', T('atl.od.gift'), o.gift_note || '') : '') +
      row('cash', p2p ? T('atl.co.p2p') : T('atl.co.cod'), paySub) +
      row('tg', T('atl.od.question'), 'Telegram: @looom_design_bot', BOT) + '</div>'
    const beforeProduction = o.status === 'new' || o.status === 'confirmed'
    const cancelBtn = beforeProduction ? '<a class="atl-btn atl-btn-w" href="' + BOT + '" target="_blank" rel="noopener">' + esc(T('atl.od.cancelWrite')) + '</a>'
      : o.status === 'delivered' ? '<button type="button" class="atl-btn atl-btn-p atl-btn-w" data-act="reorder" data-id="' + o.id + '">' + esc(T('atl.reorder.btn')) + '</button>' : ''

    const itemsSum = items.reduce((s, it) => s + (it.unit_price || 0) * (it.quantity || 1), 0)
    const delivery = o.delivery_fee || 0
    const list = items.map(itemRow).join('')
    const sum = '<div class="atl-price-lines">' +
      (delivery ? '<div><span>' + esc(T('atl.sum.items')) + '</span><span>' + esc(som(itemsSum || o.total_price - delivery)) + '</span></div>' +
        '<div><span>' + esc(T('atl.sum.delivery')) + '</span><span>' + esc(som(delivery)) + '</span></div>' : '') +
      '<div class="atl-price-tot"><span>' + esc(T('atl.sum.total')) + '</span><span>' + esc(som(o.total_price)) + '</span></div></div>'

    main.innerHTML = '<div class="atl-two atl-ord-det"><div class="atl-ord-col">' +
      '<div class="atl-ord-col atl-ord-head" style="gap:6px"><h1 class="atl-t1 atl-only-d">' + esc(fill(T('atl.od.h1'), { order: num(o.id) })) + '</h1><span>' + pill(o) + '</span>' +
      '<span class="atl-sm">' + esc(when(o.created_at, true)) + '</span></div>' +
      stepHtml + rows + cancelBtn + '</div>' +
      '<section class="atl-card atl-stick">' + (list ? '<div class="atl-lst">' + list + '</div>' : '') + sum + '</section></div>'

    // While staff check the receipt, look again every 30 s (the answer also comes in Telegram).
    if (p2p && o.payment_status === 'pending' && o.status === 'new') {
      const again = () => { if (document.hidden) S.poll = setTimeout(again, 30000); else loadOrder() }
      S.poll = setTimeout(again, 30000)
    }
  }

  /* ── events ──────────────────────────────────────────────────── */
  main.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act],[data-copy]')
    if (!el || !main.contains(el)) return
    if (el.hasAttribute('data-copy')) return copy(el.getAttribute('data-copy'))
    if (el.getAttribute('aria-disabled') === 'true') return
    const act = el.getAttribute('data-act')
    if (act === 'reload') location.reload()
    else if (act === 'paid') onPaid()
    else if (act === 'remove') { if (S.file) URL.revokeObjectURL(S.file.url); S.file = null; S.upload = 'none'; S.uploadErr = ''; render(); focusOn('.atl-ord-drop') }
    else if (act === 'pick') pick()
    else if (act === 'resend') send()
    else if (act === 'revive') { S.revive = true; S.view = 'pay'; render() }
    else if (act === 'track') { S.view = 'detail'; render() }
    else if (act === 'reorder') reorder(el, el.getAttribute('data-id'))
  })
  main.addEventListener('change', (e) => {
    if (e.target && e.target.id === 'rcpt') onFile(e.target.files && e.target.files[0])
  })
  window.addEventListener('loom:langchange', () => {
    if (orderId && S.data) loadNames().then(render)
    else if (!orderId && S.list) renderList()
  })
  // Back from the banking app: the timer may have run out meanwhile.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.view === 'pay') paintTimer()
  })

  /* ── guest checkout (LOOM-363): confirm the number after ordering ── */
  function guestBanner() {
    const main = document.getElementById('main')
    if (!main) return
    const T = (k, f) => { try { const s = window.LOOM_I18N.t(k); return s && s !== k ? s : f } catch (e) { return f } }
    const box = document.createElement('div')
    box.className = 'atl-banner atl-banner-info'
    box.setAttribute('role', 'status')
    const next = encodeURIComponent('order.html' + location.search)
    box.innerHTML = '<span class="atl-banner-tx"><span></span>' +
      '<a class="atl-btn atl-btn-g" style="align-self:flex-start" href="login.html?next=' + next + '"></a></span>'
    box.querySelector('span span').textContent = T('og.text', 'Buyurtmangiz qabul qilindi. Holati haqida Telegramda xabar olish uchun raqamingizni tasdiqlang: botda START ni bosing.')
    box.querySelector('a').textContent = T('atl.co.verifyBtn', 'Telegram orqali tasdiqlash')
    // Outside #main: every render replaces main.innerHTML and would wipe it.
    const wrap = document.createElement('div')
    wrap.className = 'atl-wrap atl-shop'
    wrap.style.paddingBottom = '0'
    wrap.appendChild(box)
    main.before(wrap)
  }

  /* ── boot ────────────────────────────────────────────────────── */
  async function boot() {
    const A = window.LOOM_AUTH
    const user = A ? await A.getCurrentUser().catch(() => null) : null
    if (!user) return toLogin()
    S.guest = !!user.is_guest
    if (S.guest) guestBanner()
    if (orderId) loadOrder()
    else loadList()
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
