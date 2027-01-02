'use strict'

function showError(msg) {
  document.getElementById('loading').style.display = 'none'
  const el = document.getElementById('error-msg')
  el.textContent = msg
  el.style.display = 'block'
}

// Shared escaper (ui.js): safe in text and in quoted attributes.
const escHtml = (s) => window.LOOM_UI.esc(s)

// Colours come from customer design data and land inside style attributes;
// anything that is not a plain colour value renders as transparent.
function safeColor(c) {
  const s = String(c == null ? '' : c).trim()
  return /^#[0-9a-f]{3,8}$|^[a-z]{3,20}$|^rgba?\([0-9.,%\s]+\)$/i.test(s) ? s : 'transparent'
}

// System notes the Worker writes into the status history as slugs.
const LOG_NOTE_LABELS = {
  payment_confirmed: 'Оплата подтверждена',
  cash_received: 'Курьер получил оплату',
  payment_timeout: 'Не оплачен вовремя — заказ отменён автоматически',
  payment_revived: 'Клиент прислал чек после срока — заказ снова на проверке',
}

// The two cloth colours on sale, in words; anything else stays a code.
function colorName(c) {
  const name = { '#FFFFFF': 'Белый', '#000000': 'Чёрный' }[String(c).toUpperCase()]
  return name ? `${name} (${c})` : c
}

function parseDesign(json) {
  try { return JSON.parse(json) } catch { return {} }
}

/**
 * Designer attribution card. One row per marketplace artwork on the order:
 * the file the print shop must use is the designer's, and finance owes them
 * the frozen share once the order is delivered.
 */
function renderDesignerSales(sales, orderStatus) {
  const { formatPrice } = window.LOOM
  const card = document.createElement('div')
  card.className = 'card'
  const total = sales.reduce((s, r) => s + r.designer_share, 0)
  const state = orderStatus === 'delivered'
    ? '<span class="badge badge-delivered">к выплате</span>'
    : orderStatus === 'cancelled'
      ? '<span class="badge badge-cancelled">не начисляется</span>'
      : '<span class="badge badge-confirmed">после доставки</span>'
  card.innerHTML = `<div class="card-head"><h3 class="card-title">Работы дизайнеров</h3>${state}</div>` +
    sales.map((r) => `
      <div style="display:flex;gap:0.85rem;align-items:center;padding:0.65rem 0;border-bottom:0.5px solid var(--hairline2);font-size:0.83rem">
        <div style="flex:1;min-width:0">
          <div style="font-weight:500;color:var(--text)">${escHtml(r.artwork_title)} <span class="muted">· маркетплейс #${r.artwork_id}</span></div>
          <div class="muted" style="margin-top:3px"><a href="artworks.html" style="color:inherit">${escHtml(r.designer_handle || r.designer_name || '#' + r.designer_user_id)}</a> · наценка ${escHtml(formatPrice(r.markup))} × ${r.quantity} · комиссия LOOM ${r.commission_pct}%</div>
        </div>
        <div style="font-family:var(--mono);font-size:0.82rem;white-space:nowrap">${escHtml(formatPrice(r.designer_share))}</div>
      </div>`).join('') +
    `<div style="display:flex;justify-content:space-between;padding-top:0.7rem;font-size:0.83rem"><span class="muted">Итого дизайнерам</span><span style="font-family:var(--mono)">${escHtml(formatPrice(total))}</span></div>`
  const anchor = document.getElementById('design-json-raw')?.closest('.card')
  if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(card, anchor)
  else document.getElementById('detail-content')?.appendChild(card)
}

function renderOrderItems(items, anchorCard) {
  const { formatPrice } = window.LOOM
  const card = document.createElement('div')
  card.className = 'card'
  card.innerHTML = `<div class="card-head"><h3 class="card-title">Позиции заказа (${items.length})</h3></div>` +
    items.map((it, i) => {
      const d = parseDesign(it.design_json)
      const color = d.shirtColor || '—'
      const size = d.size || '—'
      const text = summaryText(d, 'front')
      const font = summaryFonts(d, 'front')
      const logoName = summaryLogos(d, 'front') || summaryLogos(d, 'back')
      const meta = [
        `<span style="display:inline-block;width:11px;height:11px;border-radius:50%;background:${safeColor(color)};border:1px solid var(--input-border);vertical-align:middle;margin-right:5px"></span>${escHtml(colorName(color))}`,
        escHtml(size),
        text ? `«${escHtml(text)}»${font ? ' (' + escHtml(font) + ')' : ''}` : '',
        logoName ? 'лого: ' + escHtml(logoName) : '',
      ].filter(Boolean).join(' · ')
      return `<div style="display:flex;gap:0.85rem;padding:0.75rem 0;border-bottom:0.5px solid var(--hairline2)">
        <div class="oi-thumb" data-pic="${escHtml(it.frontMockupUrl || it.backMockupUrl || it.logoUrl || '')}" style="width:56px;height:56px;border-radius:6px;flex-shrink:0;background:var(--hover-bg);border:0.5px solid var(--hairline);display:flex;align-items:center;justify-content:center;color:var(--text-dim);font-size:0.7rem;overflow:hidden">${i + 1}</div>
        <div style="flex:1;min-width:0;font-size:0.83rem">
          <div style="font-weight:500;color:var(--text)">${escHtml(it.product_name || 'Футболка')}${it.quantity > 1 ? ' ×' + it.quantity : ''}</div>
          <div style="color:var(--text-muted);margin-top:3px;line-height:1.5">${meta}</div>
        </div>
        <div style="font-family:var(--mono);font-size:0.82rem;white-space:nowrap">${formatPrice(it.unit_price * (it.quantity || 1))}</div>
      </div>`
    }).join('')
  if (anchorCard && anchorCard.parentNode) anchorCard.parentNode.insertBefore(card, anchorCard)
  else document.getElementById('detail-content')?.appendChild(card)
  // The preview of the finished item; the customer's original file can be megabytes.
  card.querySelectorAll('.oi-thumb').forEach(async (el) => {
    const u = await loadMedia(el.dataset.pic)
    if (u) el.innerHTML = `<img src="${u}" style="width:100%;height:100%;object-fit:cover" alt="">`
  })
}

async function loadOrder(id) {
  const { apiFetch, statusBadge, formatPrice, formatDate, STATUS_LABELS } = window.LOOM

  document.getElementById('loading').style.display = 'block'
  document.getElementById('detail-content').style.display = 'none'
  const errEl = document.getElementById('error-msg')
  errEl.textContent = ''
  errEl.style.display = 'none'

  try {
    const res = await apiFetch(`/api/admin/orders/${id}`)
    if (res.status === 401) { window.location.href = window.LOOM.loginUrl(); return }
    if (res.status === 404) { showError('Заказ не найден'); return }
    if (!res.ok) { showError('Ошибка загрузки: сервер ответил ' + res.status); return }
    const o = await res.json()

    document.getElementById('loading').style.display = 'none'
    document.getElementById('detail-content').style.display = 'grid'
    document.title = `Заказ #${o.id} — LOOM Admin`

    // ── Left column ──────────────────────────────────────────────
    // The heading already renders the № sign.
    document.getElementById('order-id').textContent = String(o.id)
    document.getElementById('order-status-badge').innerHTML = statusBadge(o.status)
    // Who to call is needed before any decision below.
    document.getElementById('order-date').innerHTML =
      [formatDate(o.created_at), escHtml(o.customer_name || ''), o.customer_phone ? window.LOOM.phoneLink(o.customer_phone) : ''].filter(Boolean).join(' · ')

    document.getElementById('order-customer').textContent = o.customer_name
    document.getElementById('order-phone').innerHTML = window.LOOM.phoneLink(o.customer_phone)
    // Recipient + gift (LOOM-389). No recipient = the buyer receives it.
    if (o.recipient_name || o.recipient_phone) {
      document.getElementById('order-recipient').innerHTML =
        [escHtml(o.recipient_name || ''), o.recipient_phone ? window.LOOM.phoneLink(o.recipient_phone) : ''].filter(Boolean).join(' · ')
      document.getElementById('order-recipient-row').style.display = ''
    }
    if (o.is_gift) {
      document.getElementById('order-gift').textContent = o.gift_note ? `Да · «${o.gift_note}»` : 'Да'
      document.getElementById('order-gift-row').style.display = ''
    }
    document.getElementById('order-comment').textContent = o.comment || '—'
    document.getElementById('order-price').textContent = formatPrice(o.total_price)

    // ── Payment (migration 0011) ─────────────────────────────────
    const PAY_NAMES = { cod: 'При получении', p2p: 'Перевод на карту', payme: 'Payme', click: 'Click', uzum: 'Uzum' }
    const PAY_STATES = {
      unpaid: ['Не оплачен', 'var(--muted)'],
      pending: ['Ожидает оплаты', 'var(--warning)'],
      paid: ['Оплачен', 'var(--success)'],
      refunded: ['Возврат', 'var(--muted)'],
      failed: ['Ошибка оплаты', 'var(--danger)'],
    }
    // A card transfer is checked by a person, so its states read differently.
    if (o.payment_method === 'p2p') {
      PAY_STATES.pending = ['Чек на проверке', 'var(--warning)']
      PAY_STATES.failed = ['Чек отклонён', 'var(--danger)']
    }
    const pm = PAY_NAMES[o.payment_method] || o.payment_method || 'При получении'
    const ps = PAY_STATES[o.payment_status] || PAY_STATES.unpaid
    // Delivery is its own line; «Сумма» below already includes it.
    document.getElementById('order-delivery-row').style.display = o.delivery_fee ? '' : 'none'
    document.getElementById('order-delivery').textContent = o.delivery_fee ? formatPrice(o.delivery_fee) : ''
    document.getElementById('order-payment').innerHTML =
      `${escHtml(pm)} · <span style="color:${ps[1]};font-weight:500">${escHtml(ps[0])}</span>` +
      (o.payment_provider_ref ? ` <span style="color:var(--muted);font-family:var(--mono);font-size:0.75rem">${escHtml(o.payment_provider_ref)}</span>` : '')

    // ── Delivery: address + details + embedded map ───────────────
    document.getElementById('order-address').textContent = o.address || '—'
    let dLat = typeof o.address_lat === 'number' ? o.address_lat : null
    let dLng = typeof o.address_lng === 'number' ? o.address_lng : null
    // legacy orders: coordinates as "lat, lng" string
    if (dLat === null && o.coordinates && /^-?\d+\.?\d*\s*,\s*-?\d+\.?\d*$/.test(o.coordinates.trim())) {
      const parts = o.coordinates.split(',').map(s => parseFloat(s.trim()))
      if (isFinite(parts[0]) && isFinite(parts[1])) { dLat = parts[0]; dLng = parts[1] }
    }
    document.getElementById('order-coords').textContent =
      dLat !== null ? `${dLat.toFixed(6)}, ${dLng.toFixed(6)}` : (o.coordinates || '—')

    // details chips (подъезд / кв / этаж / домофон / заметка курьеру)
    try {
      const det = o.address_details ? JSON.parse(o.address_details) : null
      if (det && Object.keys(det).length) {
        const LBL = { entrance: 'подъезд', apartment: 'кв.', floor: 'этаж', intercom: 'домофон', note: '' }
        const parts = Object.keys(LBL)
          .filter(k => det[k])
          .map(k => (LBL[k] ? `${LBL[k]} ${det[k]}` : `«${det[k]}»`))
        if (parts.length) {
          document.getElementById('order-addr-details').textContent = parts.join(' · ')
          document.getElementById('order-details-row').style.display = ''
        }
      }
    } catch (e) { /* legacy/absent details */ }

    // embedded map + deep links (only when we truly have a point)
    if (dLat !== null && typeof L !== 'undefined') {
      const wrap = document.getElementById('order-map-wrap')
      wrap.style.display = ''
      const map = L.map('order-map', { center: [dLat, dLng], zoom: 16, scrollWheelZoom: false })
      // Same source as admin-map-picker.js; CARTO tiles now need a paid key.
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map)
      L.circleMarker([dLat, dLng], { radius: 9, color: '#fc5044', fillColor: '#fc5044', fillOpacity: 0.85, weight: 2 }).addTo(map)
      setTimeout(() => map.invalidateSize(), 80)
      document.getElementById('order-map-yandex').href =
        `https://yandex.uz/maps/?pt=${dLng},${dLat}&z=17&l=map`
      document.getElementById('order-map-google').href =
        `https://www.google.com/maps?q=${dLat},${dLng}`
      const copyBtn = document.getElementById('order-coords-copy')
      copyBtn.addEventListener('click', () => {
        navigator.clipboard.writeText(`${dLat}, ${dLng}`).then(() => {
          copyBtn.textContent = 'Скопировано ✓'
          setTimeout(() => { copyBtn.textContent = 'Скопировать координаты' }, 1600)
        })
      })
    }

    // Design summary
    const design = parseDesign(o.design_json)
    const color = design.shirtColor || '—'
    const size = design.size || '—'
    const frontText = summaryText(design, 'front') || '—'
    const backText = summaryText(design, 'back') || '—'
    const fontName = summaryFonts(design, 'front') || '—'
    const logoName = summaryLogos(design, 'front') || summaryLogos(design, 'back') || '—'

    document.getElementById('design-color').innerHTML =
      `<span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${safeColor(color)};border:1px solid var(--input-border);vertical-align:middle;margin-right:6px"></span>${escHtml(colorName(color))}`
    document.getElementById('design-size').textContent = size
    document.getElementById('design-front-text').textContent = frontText
    document.getElementById('design-back-text').textContent = backText
    document.getElementById('design-font').textContent = fontName
    document.getElementById('design-logo').textContent = logoName

    // Raw JSON
    document.getElementById('design-json-raw').textContent =
      JSON.stringify(design, null, 2)

    // Multi-item orders (cart checkout): show line items, hide single-design cards
    if (o.items && o.items.length) {
      const designCard = document.getElementById('design-color')?.closest('.card')
      const jsonCard = document.getElementById('design-json-raw')?.closest('.card')
      if (designCard) designCard.style.display = 'none'
      if (jsonCard) jsonCard.style.display = 'none'
      renderOrderItems(o.items, designCard || jsonCard)
    }

    // Marketplace artwork on this order → the designers LOOM owes a share to.
    if (o.designerSales && o.designerSales.length) renderDesignerSales(o.designerSales, o.status)

    // ── Production review: 3D model, print artwork, spec, approval ──
    renderProductionSheet(o)
    setupPayment(o)
    setupApproval(o)

    // Logo preview
    if (o.logoUrl && !(o.items && o.items.length)) {
      try {
        const imgRes = await apiFetch(o.logoUrl)
        if (imgRes.ok) {
          const blob = await imgRes.blob()
          const blobUrl = URL.createObjectURL(blob)
          const img = document.getElementById('logo-preview')
          img.src = blobUrl
          img.style.display = 'block'
        }
      } catch { /* logo not critical */ }
    }

    // ── Right column: status change ───────────────────────────────
    setupStatus(o)

    // ── Status log ────────────────────────────────────────────────
    const logEl = document.getElementById('status-log')
    if (!o.statusLog?.length) {
      logEl.innerHTML = '<div class="state">Изменений статуса ещё не было</div>'
    } else {
      logEl.innerHTML = o.statusLog.map(entry => `
        <div style="padding:var(--sp-3) 0;border-bottom:1px solid var(--hairline2)">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:var(--sp-3);flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:var(--sp-2)">
              <span class="muted" style="font-size:var(--fs-sm)">${entry.old_status ? escHtml(STATUS_LABELS[entry.old_status] || entry.old_status) + ' →' : ''}</span>
              ${statusBadge(entry.new_status)}
            </div>
            <span class="muted" style="font-size:var(--fs-sm);white-space:nowrap">${formatDate(entry.changed_at)}</span>
          </div>
          ${entry.note ? `<p style="margin:var(--sp-2) 0 0;font-size:var(--fs-base);color:var(--text-secondary)">${escHtml(LOG_NOTE_LABELS[entry.note] || entry.note)}</p>` : ''}
        </div>
      `).join('')
    }
  } catch (e) {
    document.getElementById('loading').style.display = 'none'
    showError('Ошибка загрузки: ' + e.message)
  }
}

window.LOOM_LAYOUT.onReady(() => {
  const id = new URLSearchParams(window.location.search).get('id')
  if (!id) { showError('ID не указан'); return }

  // The topbar shows the record you are on, not just the section.
  window.LOOM_LAYOUT.setTitle('Заказ №' + id)
  loadOrder(id)
})

// ════════════════════════════════════════════════════════════════════════════
// PRODUCTION SHEET — design proof / print review
// Mirrors the configurator's print geometry so what the admin sees == what prints.
// ════════════════════════════════════════════════════════════════════════════

const TEX_SIZE = 2048
// Legacy print rect: what design_json without a `v` field was measured against,
// and the reference the UI's px/% units are expressed in. Must not change —
// orders already in the database are stored in these coordinates.
const LEGACY_PRINT_AREA = { x: 560, y: 360, w: 928, h: 1120 }
const REF_RECT = { w: LEGACY_PRINT_AREA.w, h: LEGACY_PRINT_AREA.h }
const PHYS_CM = { w: 30, h: 40 }                        // real-world print area (A3 DTG platen)

/**
 * Normalise either design_json shape into one form: a print rect plus an ordered
 * element list in 0–1 rect coordinates.
 *
 * v2 (configurator.js _buildDesignJson) already stores normalised positions and
 * ships the per-view rect it measured off the garment mesh. Anything older is a
 * single text + single image in raw texture px against LEGACY_PRINT_AREA.
 */
function viewModel(d, view) {
  const vd = d && d[view]
  if (!vd) return { rect: { ...LEGACY_PRINT_AREA }, elements: [], platenCm: PHYS_CM }
  const platenCm = (d.v >= 2 && d.platenCm) ? d.platenCm : PHYS_CM

  if (d.v >= 2 && Array.isArray(vd.elements)) {
    return { rect: vd.printRect || { ...LEGACY_PRINT_AREA }, elements: vd.elements, platenCm }
  }

  const L = LEGACY_PRINT_AREA
  const norm = (o, fbX, fbY) => ({
    nx: ((o.x != null ? o.x : fbX) - L.x) / L.w,
    ny: ((o.y != null ? o.y : fbY) - L.y) / L.h,
    saved: o.x != null && o.y != null,
  })
  const els = []
  if (vd.image && vd.image.name) {
    els.push(Object.assign(
      { type: 'image', rotation: vd.image.rotation || 0, name: vd.image.name, scalePct: vd.image.scalePct },
      norm(vd.image, TEX_SIZE / 2, TEX_SIZE * 0.30),
    ))
  }
  if (vd.text && vd.text.content) {
    els.push(Object.assign(
      {
        type: 'text', rotation: vd.text.rotation || 0, content: vd.text.content,
        font: vd.text.font, size: vd.text.size, color: vd.text.color,
        bold: vd.text.bold, italic: vd.text.italic,
      },
      norm(vd.text, TEX_SIZE / 2, TEX_SIZE * 0.35),
    ))
  }
  return { rect: { ...L }, elements: els, platenCm }
}

// ── Plain-text summaries (order list rows, design card) ─────────────────────
// A side can carry several layers now, so these join them rather than reading a
// single slot. Both design_json shapes flow through viewModel first.
function summaryText(d, view) {
  return viewModel(d, view).elements
    .filter((e) => e.type === 'text' && e.content).map((e) => e.content).join(' · ')
}
function summaryFonts(d, view) {
  return [...new Set(viewModel(d, view).elements
    .filter((e) => e.type === 'text' && e.content).map((e) => e.font).filter(Boolean))].join(', ')
}
function summaryLogos(d, view) {
  return viewModel(d, view).elements
    .filter((e) => e.type === 'image').map((e) => e.name).filter(Boolean).join(' · ')
}

// Fetch an admin-protected media URL and return a blob URL (or null). One
// request per file: the item list and the print sheet show the same preview.
const mediaLoads = new Map()
function loadMedia(url) {
  if (!url) return Promise.resolve(null)
  if (!mediaLoads.has(url)) {
    mediaLoads.set(url, window.LOOM.apiFetch(url)
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null))
      .catch(() => null)) // media is non-critical
  }
  return mediaLoads.get(url)
}

// Print files weigh megabytes: load one when it is about to be seen.
function whenNear(el, fn) {
  new IntersectionObserver((entries, io) => {
    if (entries.some((e) => e.isIntersecting)) { io.disconnect(); fn() }
  }, { rootMargin: '200px' }).observe(el)
}

function proofUrlsOf(row) {
  return {
    logoUrl: row.logoUrl, backLogoUrl: row.backLogoUrl,
    frontPrintUrl: row.frontPrintUrl, backPrintUrl: row.backPrintUrl,
    frontMockupUrl: row.frontMockupUrl, backMockupUrl: row.backMockupUrl,
    modelUrl: row.modelUrl,
  }
}

// Active 3D viewers' render loops, cancelled before a re-render (e.g. after approve).
let _viewerStops = []
function stopAllViewers() {
  _viewerStops.forEach((fn) => { try { fn() } catch {} })
  _viewerStops = []
}

async function renderProductionSheet(o) {
  const host = document.getElementById('production-sheet')
  if (!host) return
  stopAllViewers() // tear down any viewers from a previous render (e.g. after approve)
  host.innerHTML = '<p style="color:var(--text-dim);font-size:0.8rem">Загрузка макета…</p>'

  const designs = (o.items && o.items.length)
    ? o.items.map((it, i) => ({
        design: parseDesign(it.design_json),
        urls: proofUrlsOf(it),
        title: `${it.product_name || 'Изделие'} #${i + 1}${it.quantity > 1 ? ' ×' + it.quantity : ''}`,
        idLabel: `${o.id}-${i + 1}`,
      }))
    : [{ design: parseDesign(o.design_json), urls: proofUrlsOf(o), title: '', idLabel: String(o.id) }]

  host.innerHTML = ''
  for (const d of designs) {
    host.appendChild(await buildDesignBlock(d.design, d.urls, { title: d.title, idLabel: d.idLabel }))
  }
}

async function buildDesignBlock(design, urls, opts) {
  const el = document.createElement('div')
  el.className = 'ps-design'
  if (opts.title) {
    const h = document.createElement('p'); h.className = 'ps-design-title'; h.textContent = opts.title
    el.appendChild(h)
  }

  // ── Interactive 3D model (centerpiece) ──────────────────────────────────
  if (urls.modelUrl) {
    el.appendChild(buildModelViewer(urls.modelUrl, opts.idLabel || 'model'))
  }

  const [fMock, bMock] = await Promise.all([loadMedia(urls.frontMockupUrl), loadMedia(urls.backMockupUrl)])

  const views = document.createElement('div'); views.className = 'ps-views'
  views.appendChild(await buildView('front', viewModel(design, 'front'), fMock, urls.frontPrintUrl, urls.logoUrl))
  views.appendChild(await buildView('back', viewModel(design, 'back'), bMock, urls.backPrintUrl, urls.backLogoUrl))
  el.appendChild(views)
  el.appendChild(buildSpecTable(design))
  return el
}

// Build the interactive 3D viewer card and kick off async model loading.
function buildModelViewer(modelUrl, idLabel) {
  const card = document.createElement('div'); card.className = 'ps-viewer-card'
  const head = document.createElement('div'); head.className = 'ps-viewer-head'
  head.innerHTML = `<p class="ps-viewer-title">3D-модель (как у клиента)</p>`
  const dl = document.createElement('a')
  dl.className = 'ps-dl'; dl.textContent = '⬇ Скачать .glb'; dl.href = '#'
  dl.style.opacity = '0.5'; dl.style.pointerEvents = 'none'
  head.appendChild(dl)
  card.appendChild(head)

  const box = document.createElement('div'); box.className = 'ps-viewer'
  box.innerHTML = `<div class="ps-viewer-loading">Загрузка 3D…</div><span class="ps-viewer-hint">тащите — повернуть · колесо — масштаб</span>`
  card.appendChild(box)

  mountModelViewer(box, modelUrl, dl, idLabel)
  return card
}

// Fetch the .glb (admin cookie), render it with OrbitControls, wire the download.
async function mountModelViewer(box, modelUrl, dlLink, idLabel) {
  // three.js (same version as the configurator): half a megabyte, so only for
  // orders that have a model. The two add-ons need the main file first.
  try {
    const { loadScript } = window.LOOM, cdn = 'https://cdn.jsdelivr.net/npm/three@0.128.0/'
    await loadScript(cdn + 'build/three.min.js', 'sha384-CI3ELBVUz9XQO+97x6nwMDPosPR5XvsxW2ua7N1Xeygeh1IxtgqtCkGfQY9WWdHu')
    await Promise.all([
      loadScript(cdn + 'examples/js/loaders/GLTFLoader.js', 'sha384-fljlqkjWlmSFjkESkQvm77heIZpoWmXEOzlCA7kOpGUH+95Zk0yGfQieWM2q136E'),
      loadScript(cdn + 'examples/js/controls/OrbitControls.js', 'sha384-wagZhIFgY4hD+7awjQjR4e2E294y6J2HSnd8eTNc15ZubTeQeVRZwhQJ+W6hnBsf'),
    ])
  } catch {
    box.querySelector('.ps-viewer-loading')?.replaceChildren(document.createTextNode('3D-просмотр недоступен'))
    return
  }
  let buf
  try {
    const r = await window.LOOM.apiFetch(modelUrl)
    if (!r.ok) throw new Error('fetch failed')
    buf = await r.arrayBuffer()
  } catch {
    box.querySelector('.ps-viewer-loading')?.replaceChildren(document.createTextNode('Не удалось загрузить модель'))
    return
  }

  // Wire the download from the bytes we already have.
  const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }))
  dlLink.href = blobUrl
  dlLink.download = `order-${idLabel}.glb`
  dlLink.style.opacity = ''
  dlLink.style.pointerEvents = ''

  const w = box.clientWidth || 400, h = box.clientHeight || 300
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(40, w / h, 0.01, 100)
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.setSize(w, h)
  if (THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding
  box.querySelector('.ps-viewer-loading')?.remove()
  box.insertBefore(renderer.domElement, box.firstChild)

  scene.add(new THREE.AmbientLight(0xffffff, 1.05))
  const key = new THREE.DirectionalLight(0xffffff, 1.5); key.position.set(2, 3, 4); scene.add(key)
  const fill = new THREE.DirectionalLight(0xffffff, 0.7); fill.position.set(-3, 1, -2); scene.add(fill)

  const controls = new THREE.OrbitControls(camera, renderer.domElement)
  controls.enableDamping = true; controls.dampingFactor = 0.08
  controls.enablePan = false

  try {
    new THREE.GLTFLoader().parse(buf, '', (gltf) => {
      scene.add(gltf.scene)
      fitCameraToObject(gltf.scene, camera, controls, renderer)
    }, () => {
      box.innerHTML = '<div class="ps-viewer-loading">Ошибка разбора модели</div>'
    })
  } catch {
    box.innerHTML = '<div class="ps-viewer-loading">Ошибка разбора модели</div>'
    return
  }

  let raf = 0, alive = true
  const tick = () => { if (!alive) return; raf = requestAnimationFrame(tick); controls.update(); renderer.render(scene, camera) }
  tick()

  const onResize = () => {
    const nw = box.clientWidth, nh = box.clientHeight
    if (!nw || !nh) return
    camera.aspect = nw / nh; camera.updateProjectionMatrix(); renderer.setSize(nw, nh)
  }
  window.addEventListener('resize', onResize)

  // Register teardown so a re-render (after approve) doesn't leak WebGL contexts.
  _viewerStops.push(() => {
    alive = false; cancelAnimationFrame(raf)
    window.removeEventListener('resize', onResize)
    controls.dispose(); renderer.dispose()
    try { renderer.forceContextLoss() } catch {}
    URL.revokeObjectURL(blobUrl)
  })
}

// Frame the loaded model: center it and pull the camera back to fit its bounds.
function fitCameraToObject(obj, camera, controls, renderer) {
  const box = new THREE.Box3().setFromObject(obj)
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const maxDim = Math.max(size.x, size.y, size.z) || 1
  const fov = camera.fov * (Math.PI / 180)
  let dist = (maxDim / 2) / Math.tan(fov / 2)
  dist *= 1.4 // padding
  controls.target.copy(center)
  camera.position.set(center.x, center.y + size.y * 0.05, center.z + dist)
  camera.near = dist / 100; camera.far = dist * 100; camera.updateProjectionMatrix()
  controls.update()
  if (renderer) renderer.render(obj.parent || obj, camera)
}

async function buildView(name, vm, mockUrl, printUrl, logoUrl) {
  const col = document.createElement('div')
  const label = name === 'front' ? 'Перёд' : 'Спина'
  const hasContent = !!(vm && vm.elements.length)
  col.innerHTML = `<p class="ps-view-h">${label}</p>`

  if (mockUrl) {
    col.insertAdjacentHTML('beforeend',
      `<figure class="ps-figure"><img class="ps-mockup" src="${mockUrl}" alt="Превью ${label}"><figcaption class="ps-figcap"><span>Превью</span></figcaption></figure>`)
  }

  const fig = document.createElement('figure'); fig.className = 'ps-figure'
  if (printUrl) {
    fig.innerHTML = `<div class="ps-print-wrap"><div class="ps-viewer-loading">Загрузка файла…</div></div>`
    const cap = document.createElement('figcaption'); cap.className = 'ps-figcap'
    cap.innerHTML = `<span>Печать · ${escHtml(vm.platenCm.w)} × ${escHtml(vm.platenCm.h)} см</span>`
    const dl = document.createElement('a')
    dl.className = 'ps-dl'; dl.download = `print-${name}.png`; dl.textContent = 'Скачать PNG'
    cap.appendChild(dl)
    fig.appendChild(cap)
    const wrap = fig.firstChild
    whenNear(wrap, async () => {
      const url = await loadMedia(printUrl)
      if (!url) { wrap.firstChild.textContent = 'Не удалось загрузить файл печати. Обновите страницу.'; dl.remove(); return }
      dl.href = url
      wrap.innerHTML = `<img src="${url}" alt="Печать ${label}">`
    })
  } else if (hasContent) {
    const wrap = document.createElement('div'); wrap.className = 'ps-print-wrap'
    const canvas = document.createElement('canvas'); wrap.appendChild(canvas)
    fig.appendChild(wrap)
    fig.insertAdjacentHTML('beforeend',
      `<figcaption class="ps-figcap"><span class="ps-recon-note">реконструкция (приблизительно)</span></figcaption>`)
    await drawReconstruction(canvas, vm, await loadMedia(logoUrl))
  } else {
    fig.innerHTML = `<div class="ps-empty">Нет дизайна на этой стороне</div>`
  }
  col.appendChild(fig)
  return col
}

// Re-draw the print artwork from design_json for orders that have no saved print
// master. Uses the SAME geometry as configurator.js drawElement/_renderPrintCanvas.
// In practice this is the legacy path: every v2 order ships a print master.
async function drawReconstruction(canvas, vm, logoUrl) {
  const r = vm.rect
  const scale = 0.55 // ~510×616 internal px (display-only)
  canvas.width = Math.round(r.w * scale)
  canvas.height = Math.round(r.h * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)

  // The configurator expresses font px and logo scale against REF_RECT, so a rect
  // of a different size scales them proportionally.
  const kW = r.w / REF_RECT.w, kH = r.h / REF_RECT.h
  let usedLogo = false

  for (const el of vm.elements) {
    const cx = el.nx * r.w, cy = el.ny * r.h

    if (el.type === 'image') {
      // Only the first logo has a resolvable URL here (logo_key / back_logo_key).
      if (usedLogo || !logoUrl) continue
      usedLogo = true
      await new Promise((resolve) => {
        const img = new Image()
        img.onload = () => {
          const natW = img.naturalWidth || img.width, natH = img.naturalHeight || img.height
          const factor = ((el.scalePct || 100) / 100) * (TEX_SIZE * 0.30 * kW) / Math.max(natW, natH)
          const dw = natW * factor, dh = natH * factor
          ctx.save(); ctx.translate(cx, cy); ctx.rotate(el.rotation || 0)
          ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh); ctx.restore()
          resolve()
        }
        img.onerror = resolve
        img.src = logoUrl
      })
      continue
    }

    if (!el.content) continue
    const size = (el.size || 160) * kH, font = el.font || 'Arial'
    // Pass the text: Latin and Cyrillic are separate font files on Google Fonts.
    try { await document.fonts.load(`${size}px "${font}"`, el.content) } catch { /* fallback face */ }
    ctx.save()
    const weight = el.bold ? 'bold' : 'normal'
    const style = el.italic ? 'italic' : 'normal'
    ctx.font = `${style} ${weight} ${size}px "${font}"`
    ctx.fillStyle = el.color || '#000'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.translate(cx, cy); ctx.rotate(el.rotation || 0)
    ctx.fillText(el.content, 0, 0)
    ctx.restore()
  }
}

function posStr(el, platenCm) {
  if (el.saved === false) return 'не сохранено (старый заказ)'
  const rot = el.rotation ? ` · ${Math.round((el.rotation * 180) / Math.PI)}°` : ''
  const cmX = (el.nx * platenCm.w).toFixed(1), cmY = (el.ny * platenCm.h).toFixed(1)
  return `${cmX}×${cmY} см · ${(el.nx * 100).toFixed(0)}%×${(el.ny * 100).toFixed(0)}%${rot}`
}

function buildSpecTable(d) {
  const wrap = document.createElement('div')
  const color = d.shirtColor || '—'
  const rows = [
    `<tr><td>Цвет</td><td colspan="2"><span class="ps-swatch" style="background:${safeColor(color)}"></span>${escHtml(colorName(color))}</td></tr>`,
    `<tr><td>Размер</td><td colspan="2">${escHtml(d.size || '—')}</td></tr>`,
  ]
  ;['front', 'back'].forEach((v) => {
    const vm = viewModel(d, v)
    if (!vm.elements.length) return
    const side = v === 'front' ? 'Перёд' : 'Спина'
    // Number the rows when a side carries several layers, so the print shop can
    // match each spec block to the right element.
    const many = vm.elements.length > 1
    vm.elements.forEach((el, i) => {
      const label = many ? `${side} · ${i + 1}` : side
      if (el.type === 'text') {
        const wstyle = [el.bold ? 'Bold' : '', el.italic ? 'Italic' : ''].filter(Boolean).join(' ') || 'Regular'
        rows.push(`<tr><td>${label} · текст</td><td colspan="2">«${escHtml(el.content)}»</td></tr>`)
        rows.push(`<tr><td></td><td>Шрифт</td><td>${escHtml(el.font || '—')} · ${wstyle} · ${escHtml(el.size || '—')}px</td></tr>`)
        rows.push(`<tr><td></td><td>Цвет</td><td><span class="ps-swatch" style="background:${safeColor(el.color || '#000')}"></span>${escHtml(el.color || '—')}</td></tr>`)
        rows.push(`<tr><td></td><td>Позиция</td><td class="mono">${escHtml(posStr(el, vm.platenCm))}</td></tr>`)
      } else {
        rows.push(`<tr><td>${label} · логотип</td><td colspan="2">${escHtml(el.name || '—')}</td></tr>`)
        if (el.artworkId) {
          // A marketplace file: print from the designer's original (design_json.key), not a customer upload.
          // The web writes artworkAuthor, the app writes author; old orders carry one or the other.
          rows.push(`<tr><td></td><td>Дизайнер</td><td>${escHtml(el.artworkAuthor || el.author || '—')} · маркетплейс #${escHtml(String(el.artworkId))}</td></tr>`)
        }
        rows.push(`<tr><td></td><td>Масштаб</td><td>${escHtml(el.scalePct ?? '—')}%</td></tr>`)
        rows.push(`<tr><td></td><td>Позиция</td><td class="mono">${escHtml(posStr(el, vm.platenCm))}</td></tr>`)
      }
    })
  })
  wrap.innerHTML = `<table class="ps-spec"><thead><tr><th>Параметр</th><th colspan="2">Значение</th></tr></thead><tbody>${rows.join('')}</tbody></table>`
  return wrap
}

// ── Payment check (card transfer, PRD-216) ──────────────────────────────────
// Staff compare the customer's receipt with the money on the card, then confirm
// or reject. The server changes a payment once however often a button is
// pressed; the buttons are still disabled while a request is on its way.
const PAY_REJECT_REASONS = { not_found: 'Платёж не найден', amount_mismatch: 'Сумма не совпадает' }

function setupPayment(o) {
  const card = document.getElementById('payment-card')
  const body = document.getElementById('payment-body')
  if (!card || !body) return
  card.style.display = o.payment_method === 'p2p' || o.payment_method === 'cod' ? '' : 'none'
  if (o.payment_method === 'cod') return setupCashPayment(o, body)
  if (o.payment_method !== 'p2p') return

  const { formatPrice, formatDate, apiJSON } = window.LOOM
  const pay = o.payment || {}
  const when = (ts) => (ts ? escHtml(formatDate(ts)) : '')
  const by = pay.checkedBy ? ` · ${escHtml(pay.checkedBy.email)}` : ''
  const sub = (text) => `<div class="muted" style="font-size:var(--fs-sm);margin-top:var(--sp-1)">${text}</div>`
  const waiting = o.payment_status === 'pending' && o.status === 'new'

  let state
  if (o.payment_status === 'paid') {
    state = `<span class="ps-approved">✓ Оплата подтверждена</span>` + sub(`${when(o.paid_at)}${by}`)
  } else if (o.payment_status === 'pending') {
    state = `<span class="ps-pending">● Чек на проверке</span>` + sub(`Чек отправлен ${when(o.receipt_at)}`)
  } else if (o.payment_status === 'failed') {
    state = `<span class="ps-pending">● Чек отклонён: ${escHtml((PAY_REJECT_REASONS[o.pay_reject_reason] || '').toLowerCase())}</span>` +
      sub(`${when(o.pay_checked_at)}${by}. Клиент может отправить новый чек до ${when(o.pay_deadline)}.`)
  } else if (o.status === 'cancelled') {
    state = `<span class="muted">Не оплачен, заказ отменён</span>` + sub('Если клиент пришлёт чек после срока, заказ вернётся на проверку.')
  } else {
    state = `<span class="muted">Клиент ещё не отправил чек</span>` + sub(`Срок оплаты: ${when(o.pay_deadline)}`)
  }

  body.innerHTML =
    `<div class="info-row"><span class="info-label">К получению</span><span class="info-value pay-sum">${escHtml(formatPrice(o.total_price))}</span></div>` +
    `<div style="margin-top:var(--sp-3)">${state}</div>` +
    (pay.receiptUrl
      ? (waiting ? '' : '<details class="pay-receipt-old"><summary>Показать чек</summary>') +
        `<a class="pay-receipt" id="pay-receipt" target="_blank" rel="noopener" aria-label="Открыть чек в новой вкладке"><div class="state">Загрузка чека…</div></a>` +
        (waiting ? '' : '</details>')
      : o.receipt_at
        ? sub('Чек удалён через 90 дней (срок хранения).')
        : '') +
    (waiting && pay.canCheck
      ? `<button type="button" id="pay-confirm" class="btn btn--primary btn--block">Деньги пришли — подтвердить оплату</button>` +
        `<div class="pay-reject"><div class="field">` +
        `<label class="field-label" for="pay-reason">Причина отказа</label>` +
        `<select id="pay-reason" class="select">` +
        Object.entries(PAY_REJECT_REASONS).map(([value, label]) => `<option value="${value}">${escHtml(label)}</option>`).join('') +
        `</select><span class="field-hint">Клиент получит причину в Telegram и сможет отправить новый чек.</span></div>` +
        `<button type="button" id="pay-reject" class="btn btn--danger btn--block">Отклонить чек</button></div>`
      : '') +
    (waiting && !pay.canCheck
      ? `<div class="notice" style="margin-top:var(--sp-3)"><span aria-hidden="true">🔒</span><span>Подтверждать оплату может только администратор с правом проверки заказов.</span></div>`
      : '')

  const link = document.getElementById('pay-receipt')
  if (link) {
    loadMedia(pay.receiptUrl).then((url) => {
      if (!url) { link.innerHTML = '<div class="state state--error">Не удалось загрузить чек. Обновите страницу.</div>'; return }
      link.href = url
      link.innerHTML = '<img alt="Чек об оплате, отправленный клиентом" />'
      link.firstChild.src = url
    })
  }

  const confirmBtn = document.getElementById('pay-confirm')
  const rejectBtn = document.getElementById('pay-reject')
  if (!confirmBtn || !rejectBtn) return
  const send = async (payload, question) => {
    // Disabled before the question, so a double click opens one dialog.
    confirmBtn.disabled = rejectBtn.disabled = true
    if (!(await window.LOOM_UI.confirmDialog(question))) { confirmBtn.disabled = rejectBtn.disabled = false; return }
    try {
      await apiJSON(`/api/admin/orders/${o.id}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      location.reload()
    } catch (e) {
      window.LOOM_UI.toast(window.LOOM_UI.apiErrorMessage(e), 'error')
      // 409: someone else answered meanwhile, so show the order as it is now
      // (after a moment, so the toast can be read). Anything else: try again.
      if (e && e.status === 409) setTimeout(() => location.reload(), 1500)
      else confirmBtn.disabled = rejectBtn.disabled = false
    }
  }
  confirmBtn.onclick = () => send({ action: 'confirm' }, {
    title: `Подтвердить оплату ${formatPrice(o.total_price)}?`,
    body: `Заказ №${o.id} станет «Подтверждён», клиент получит сообщение. Отменить подтверждение нельзя.`,
    confirmLabel: 'Подтвердить оплату',
  })
  rejectBtn.onclick = () => {
    const reason = document.getElementById('pay-reason').value
    return send({ action: 'reject', reason }, {
      title: 'Отклонить чек?',
      body: `Причина: ${PAY_REJECT_REASONS[reason].toLowerCase()}. Клиент получит сообщение и 30 минут на новый чек.`,
      confirmLabel: 'Отклонить чек',
      danger: true,
    })
  }
}

// ── Pay on arrival (LOOM-389) ───────────────────────────────────────────────
// Staff call the customer and set «Подтверждён» before printing (the server
// refuses production otherwise). The courier takes the money; staff record it
// here once the order is shipped or delivered.
function setupCashPayment(o, body) {
  const { formatPrice, formatDate, apiJSON } = window.LOOM
  document.getElementById('payment-title').textContent = 'Оплата при получении'
  document.getElementById('payment-sub').textContent =
    'Позвоните клиенту и переведите заказ в «Подтверждён» до печати. Деньги берёт курьер при доставке.'
  const pay = o.payment || {}
  const sub = (text) => `<div class="muted" style="font-size:var(--fs-sm);margin-top:var(--sp-1)">${text}</div>`
  const canMark = o.payment_status !== 'paid' && (o.status === 'shipped' || o.status === 'delivered')
  const state = o.payment_status === 'paid'
    ? `<span class="ps-approved">✓ Курьер получил оплату</span>` +
      sub(`${o.paid_at ? escHtml(formatDate(o.paid_at)) : ''}${pay.checkedBy ? ' · ' + escHtml(pay.checkedBy.email) : ''}`)
    : o.status === 'new'
      ? `<span class="ps-pending">● Ждёт звонка и подтверждения</span>`
      : `<span class="muted">Не оплачен — оплата при получении</span>`
  body.innerHTML =
    `<div class="info-row"><span class="info-label">Курьер берёт</span><span class="info-value pay-sum">${escHtml(formatPrice(o.total_price))}</span></div>` +
    `<div style="margin-top:var(--sp-3)">${state}</div>` +
    (canMark && pay.canCheck
      ? `<button type="button" id="pay-cash" class="btn btn--primary btn--block" style="margin-top:var(--sp-3)">Курьер получил оплату</button>`
      : '') +
    (canMark && !pay.canCheck
      ? `<div class="notice" style="margin-top:var(--sp-3)"><span aria-hidden="true">🔒</span><span>Отметить оплату может только администратор с правом проверки заказов.</span></div>`
      : '')
  const btn = document.getElementById('pay-cash')
  if (!btn) return
  btn.onclick = async () => {
    btn.disabled = true
    const yes = await window.LOOM_UI.confirmDialog({
      title: `Курьер получил ${formatPrice(o.total_price)}?`,
      body: `Заказ №${o.id} будет отмечен как оплаченный. Отменить отметку нельзя.`,
      confirmLabel: 'Да, оплачено',
    })
    if (!yes) { btn.disabled = false; return }
    try {
      await apiJSON(`/api/admin/orders/${o.id}/payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cash_received' }),
      })
      location.reload()
    } catch (e) {
      window.LOOM_UI.toast(window.LOOM_UI.apiErrorMessage(e), 'error')
      if (e && e.status === 409) setTimeout(() => location.reload(), 1500)
      else btn.disabled = false
    }
  }
}

// ── Order status ────────────────────────────────────────────────────────────
// One button for the usual next status; the full list stays one tap away. When
// the next status is blocked, the card says what has to happen first. The
// server checks the same rules again.
function setupStatus(o) {
  const nextBtn = document.getElementById('btn-next-status')
  const saveBtn = document.getElementById('btn-update-status')
  if (!nextBtn || !saveBtn) return // no orders.status: layout.js removed the card
  const { apiJSON, STATUS_LABELS } = window.LOOM
  const { toast, confirmDialog, apiErrorMessage } = window.LOOM_UI
  const select = document.getElementById('status-select')
  const noteEl = document.getElementById('status-note')
  select.value = o.status

  const unpaid = o.payment_method === 'p2p' && o.payment_status !== 'paid'
  let next = { new: 'confirmed', confirmed: 'producing', producing: 'shipped', shipped: 'delivered' }[o.status]
  let hint = ''
  if (next && unpaid) {
    hint = o.payment_status === 'pending'
      ? 'Сначала проверьте чек в блоке «Оплата переводом». После подтверждения оплаты статус сменится сам.'
      : 'Ждём оплату от клиента. Пока делать ничего не нужно.'
  } else if (next && next !== 'confirmed' && !o.proof_approved_at) {
    hint = 'Сначала проверьте макет и нажмите «Макет проверен».'
  } else if (next === 'confirmed') {
    hint = 'Позвоните клиенту. Если заказ в силе — подтвердите его.'
  }
  const blocked = !!hint && next !== 'confirmed' || (next === 'confirmed' && unpaid)
  const hintEl = document.getElementById('next-hint')
  hintEl.hidden = !hint
  hintEl.textContent = hint
  nextBtn.hidden = !next || blocked
  if (next) nextBtn.textContent = `Перевести в «${STATUS_LABELS[next]}»`
  if (!next) document.getElementById('other-status').open = true

  const change = async (status) => {
    const note = noteEl.value.trim()
    if (status === o.status) {
      toast(note ? 'Выберите новый статус: заметка сохраняется только вместе с ним.' : 'Статус не изменён', note ? 'warning' : 'info')
      return
    }
    nextBtn.disabled = saveBtn.disabled = true
    const cancel = status === 'cancelled'
    const yes = await confirmDialog({
      title: cancel ? `Отменить заказ №${o.id}?` : `Перевести заказ №${o.id} в «${STATUS_LABELS[status]}»?`,
      body: (o.user_id ? 'Клиент получит сообщение' + (note ? ` с заметкой «${note}»` : '') + '.' : 'У клиента нет аккаунта: сообщение не уйдёт, сообщите ему сами.') +
        (cancel && o.payment_status === 'paid' ? ' Заказ уже оплачен: деньги нужно вернуть вручную.' : ''),
      cancelLabel: cancel ? 'Не отменять' : 'Назад',
      confirmLabel: cancel ? 'Отменить заказ' : 'Перевести',
      danger: cancel,
    })
    if (yes) {
      try {
        await apiJSON(`/api/admin/orders/${o.id}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status, note: note || undefined }),
        })
        // A fresh page: re-running loadOrder() stacks listeners, cards and the map.
        location.reload()
        return
      } catch (e) {
        toast(apiErrorMessage(e), 'error')
      }
    }
    nextBtn.disabled = saveBtn.disabled = false
  }
  nextBtn.onclick = () => change(next)
  saveBtn.onclick = () => change(select.value)
}

// ── Approval (production gate) ──────────────────────────────────────────────
function setupApproval(o) {
  const stateEl = document.getElementById('approval-state')
  // Removed from the DOM for admins without orders.approve — see layout.js.
  const btn = document.getElementById('btn-approve')
  if (!stateEl) return

  if (o.proof_approved_at) {
    const by = o.approvedBy ? ` · ${escHtml(o.approvedBy.email)}` : ''
    stateEl.innerHTML = `<span class="ps-approved">✓ Макет подтверждён</span>` +
      `<div class="muted" style="font-size:var(--fs-sm);margin-top:var(--sp-1)">${escHtml(window.LOOM.formatDate(o.proof_approved_at))}${by}</div>`
    // Undoing is not the next step: outline, not red.
    if (btn) { btn.textContent = 'Снять подтверждение'; btn.dataset.approve = 'false'; btn.classList.remove('btn--primary') }
  } else {
    stateEl.innerHTML = `<span class="ps-pending">● Ожидает подтверждения</span>`
    if (btn) { btn.textContent = 'Макет проверен'; btn.dataset.approve = 'true' }
  }

  if (!btn) return
  btn.disabled = false
  btn.onclick = async () => {
    btn.disabled = true
    const wantApprove = btn.dataset.approve === 'true'
    if (!wantApprove && !(await window.LOOM_UI.confirmDialog({
      title: 'Снять подтверждение макета?',
      body: `Заказ №${o.id} нельзя будет передать в производство, пока макет не проверят снова.`,
      confirmLabel: 'Снять подтверждение',
      danger: true,
    }))) { btn.disabled = false; return }
    try {
      await window.LOOM.apiJSON(`/api/admin/orders/${o.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved: wantApprove }),
      })
      location.reload()
    } catch (e) {
      window.LOOM_UI.toast(window.LOOM_UI.apiErrorMessage(e), 'error')
      btn.disabled = false
    }
  }
}
