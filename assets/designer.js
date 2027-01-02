/* ================================================================
   LOOM — Designer studio (account.html → "Дизайнер" tab)

   The backend has carried the whole designer marketplace since 0017/0018
   (apply, upload, moderation, sales attribution), but only the mobile app
   ever offered it. This is the web half:

     not a designer  → the pitch + POST /api/designer/apply
     a designer      → GET /api/designer/stats + /artworks, and uploads via
                       POST /api/uploads → POST /api/designer/artworks

   Runs before account.js and owns only #tab-designer, so nothing here can
   break the rest of the cabinet: every entry point starts by looking for its
   own nodes and returns if they are absent.
================================================================ */
'use strict'
;(function () {
  const MIN_LONG_EDGE = 1500 // the server enforces this too — see designers.ts

  function T(key, fb) {
    try { return (window.LOOM_I18N ? window.LOOM_I18N.t(key) : fb) || fb } catch (e) { return fb }
  }
  function lang() {
    try { return window.LOOM_I18N ? window.LOOM_I18N.getLang() : 'ru' } catch (e) { return 'ru' }
  }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  }
  function money(n) {
    if (window.LOOM_I18N) return window.LOOM_I18N.formatPrice(n)
    return Number(n || 0).toLocaleString('ru-RU') + ' сум'
  }
  function $(id) { return document.getElementById(id) }

  const STATUS = {
    ru: { pending: 'На проверке', approved: 'Одобрено', rejected: 'Отклонено' },
    uz: { pending: 'Tekshiruvda', approved: 'Tasdiqlangan', rejected: 'Rad etilgan' },
    en: { pending: 'In review', approved: 'Approved', rejected: 'Rejected' },
  }
  const STATUS_TONE = { approved: ' atl-pill-ok', rejected: ' atl-pill-no' }

  let API = ''
  let user = null
  let pending = null // { key, width, height, name }
  let keepPct = null // LOOM's share of the markup, from /stats
  let tee = 0        // tee price, for the live "you earn" line

  // ── Fetch helpers ─────────────────────────────────────────────────────────
  // Both auth styles are live on this site: Bearer for email accounts, cookie
  // for phone/Telegram. Send whichever exists — same shape account.js uses.
  function authHeaders(extra) {
    const h = Object.assign({}, extra || {})
    const token = window.LOOM_AUTH && window.LOOM_AUTH.getToken()
    if (token) h['Authorization'] = 'Bearer ' + token
    return h
  }

  async function api(path, opts) {
    const o = Object.assign({ credentials: 'include' }, opts || {})
    o.headers = authHeaders(o.headers)
    const res = await fetch(API + path, o)
    let data = null
    try { data = await res.json() } catch (e) { /* 204 or non-JSON */ }
    if (!res.ok) {
      const err = new Error('HTTP ' + res.status)
      err.status = res.status
      err.code = data && data.code
      throw err
    }
    return data
  }

  // The server's own text is Russian or English only, so it is never shown:
  // known codes have a translated message, everything else gets a neutral one.
  function errText(e) {
    if (e.code && /^artwork_(title|markup|tags|category)$/.test(e.code)) return T(e.code, '')
    if (e.code === 'invalid_file_key') return T('dz.badFile', 'Этот файл не подошёл. Загрузите PNG, JPG или WebP.')
    if (e.status === 429) return T('dz.tooMany', 'Слишком много попыток. Попробуйте чуть позже.')
    if (navigator.onLine === false) return T('atl.login.errNet', 'Нет интернета. Проверьте подключение и попробуйте снова.')
    return T('atl.state.errT', 'Что-то пошло не так') + '. ' + T('atl.acc.failLead', 'Проверьте интернет и попробуйте ещё раз.')
  }

  // The message sits at its own field; the first wrong field gets the focus.
  function fieldErr(id, text) {
    const err = $(id + '-err')
    const el = $(id === 'dz-file' ? 'dz-drop' : id)
    err.hidden = !text
    err.textContent = text || ''
    if (id === 'dz-file') el.toggleAttribute('data-err', !!text)
    else if (text) el.setAttribute('aria-invalid', 'true')
    else el.removeAttribute('aria-invalid')
    if (text) el.focus()
  }

  function flash(okId, errId, okText, errText) {
    const ok = $(okId), err = $(errId)
    if (ok) ok.textContent = okText || ''
    if (err) err.textContent = errText || ''
    if (okText && ok) setTimeout(() => { if (ok.textContent === okText) ok.textContent = '' }, 4000)
  }

  // ── Which half of the tab to show ─────────────────────────────────────────

  function showState(isDesigner) {
    const intro = $('dz-intro')
    if (intro) intro.style.display = isDesigner ? 'none' : ''
    ;['dz-studio', 'dz-upload-card', 'dz-works-card'].forEach((id) => {
      const n = $(id)
      if (n) n.style.display = isDesigner ? '' : 'none'
    })
  }

  // Editing uses the application form without the "become a designer" pitch.
  function setEditing(on) {
    const label = (id, key) => { $(id).setAttribute('data-i18n', key); $(id).textContent = T(key, '') }
    $('dz-intro').style.display = on ? '' : 'none'
    $('dz-studio').style.display = on ? 'none' : ''
    $('dz-pitch').hidden = on
    $('dz-edit-cancel').hidden = !on
    label('dz-intro-h', on ? 'atl.acc.editTitle' : 'dz.becomeTitle')
    label('dz-apply-btn', on ? 'dz.saveProfile' : 'dz.apply')
    fieldErr('dz-handle', '')
    $('dz-apply-err').textContent = ''
    $(on ? 'dz-handle' : 'dz-edit-btn').focus()
  }

  function renderIdentity() {
    const handle = user && user.designer_handle
    const view = $('dz-handle-view')
    if (view) view.textContent = handle || '—'
    const bio = $('dz-bio-view')
    if (bio) bio.textContent = (user && user.designer_bio) || ''
    const link = $('dz-public-link')
    if (link && handle) link.href = 'designer.html?handle=' + encodeURIComponent(handle.replace(/^@/, ''))
    // Editing a profile is the same call as applying, so the form doubles as
    // the editor — prefilled, with a different button label.
    const h = $('dz-handle'), b = $('dz-bio')
    if (h && handle) h.value = handle.replace(/^@/, '')
    if (b) b.value = (user && user.designer_bio) || ''
  }

  // ── Stats ─────────────────────────────────────────────────────────────────

  async function loadStats() {
    try {
      const s = await api('/api/designer/stats')
      const set = (id, v) => { const n = $(id); if (n) n.textContent = v }
      set('dz-stat-works', String(s.works_approved || 0) + ' / ' + String(s.works_total || 0))
      set('dz-stat-sold', String(s.units_sold || 0))
      set('dz-stat-earned', money(s.earned || 0))
      keepPct = s.commission_pct != null ? s.commission_pct : 30
      paintEarn()
      const note = $('dz-commission-note')
      if (note) {
        note.textContent = T('dz.commission', 'С каждой продажи LOOM удерживает {pct}% вашей наценки, остальное — ваше.')
          .replace('{pct}', String(keepPct))
      }
    } catch (e) {
      if (e.code !== 'not_designer') console.warn('[LOOM] designer stats:', e.message)
    }
  }

  // What the typed markup means: the shop price and the designer's part of it
  // (rounded as in the backend's sales ledger).
  function paintEarn() {
    const out = $('dz-earn'), raw = $('dz-markup').value, m = Number(raw)
    const ok = raw && Number.isInteger(m) && m >= 0 && m <= 200000 && tee && keepPct != null
    out.textContent = ok
      ? T('dz.earn', 'Цена футболки с принтом: {price}. Вам с каждой продажи: {you}.')
        .replace('{price}', money(tee + m)).replace('{you}', money(Math.round((m * (100 - keepPct)) / 100)))
      : ''
  }

  // ── Submissions ───────────────────────────────────────────────────────────

  function badge(status) {
    const label = (STATUS[lang()] || STATUS.ru)[status] || status
    return '<span class="atl-pill' + (STATUS_TONE[status] || '') + '">' + esc(label) + '</span>'
  }

  async function loadWorks() {
    const box = $('dz-works')
    if (!box) return
    try {
      const data = await api('/api/designer/artworks')
      // A rejected work needs the designer, so it comes first.
      const items = (data.items || []).slice().sort((a, b) => (b.status === 'rejected') - (a.status === 'rejected'))
      if (!items.length) {
        box.innerHTML = '<p class="empty-state">' +
          esc(T('dz.noWorks', 'Вы пока ничего не загрузили. Начните с формы выше.')) + '</p>'
        $('dz-upload-card').open = true
        return
      }
      box.innerHTML = items.map((a) => {
        const sold = a.sold
          ? '<p class="dz-work-meta">' + esc(T('dz.soldTimes', 'Продано: ')) + a.sold + '</p>'
          : ''
        const note = a.status === 'rejected' && a.reject_note
          ? '<p class="dz-work-note">' + esc(a.reject_note) + '</p>'
          : ''
        return '<div class="dz-work">' +
          '<img class="dz-work-thumb" src="' + esc(a.thumb_url || a.image_url) + '" alt="" width="64" height="64" loading="lazy" />' +
          '<div class="dz-work-body">' +
            '<p class="dz-work-title">' + esc(a.title) + ' ' + badge(a.status) + '</p>' +
            '<p class="dz-work-meta">' +
              esc(T('dz.markupShort', 'Наценка')) + ': ' + esc(money(a.markup)) +
              (a.tags ? ' · ' + esc(a.tags) : '') +
            '</p>' + sold + note +
          '</div></div>'
      }).join('')
    } catch (e) {
      if (e.code === 'not_designer') return
      box.innerHTML = '<p class="empty-state" role="alert">' + esc(T('dz.worksErr', 'Не удалось загрузить ваши работы.')) + '</p>' +
        '<button type="button" class="atl-btn" style="margin-top:12px">' + esc(T('atl.co.retry', 'Попробовать снова')) + '</button>'
      box.querySelector('button').addEventListener('click', () => {
        box.innerHTML = '<p class="empty-state" tabindex="-1">' + esc(T('atl.loading', 'Загрузка')) + '</p>'
        box.firstChild.focus()
        loadStats()
        loadWorks()
      })
    }
  }

  // ── Apply / edit profile ──────────────────────────────────────────────────

  function bindApply() {
    const btn = $('dz-apply-btn')
    if (!btn) return
    btn.addEventListener('click', async () => {
      const raw = ($('dz-handle').value || '').trim().replace(/^@/, '')
      if (!/^[a-zA-Z0-9_.]{3,24}$/.test(raw)) {
        fieldErr('dz-handle', T('dz.handleBad', 'Ник: 3–24 символа, латиница, цифры, точка или подчёркивание.'))
        return
      }
      const editing = !!user.is_designer
      btn.disabled = true
      fieldErr('dz-handle', '')
      $('dz-apply-err').textContent = ''
      try {
        const bio = ($('dz-bio').value || '').trim()
        const out = await api('/api/designer/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ handle: raw, bio: bio }),
        })
        user.is_designer = 1
        user.designer_handle = out.designer_handle
        user.designer_bio = out.designer_bio
        // The nav and other tabs read this cached copy; a stale one would keep
        // showing the pitch after a successful application.
        try { sessionStorage.setItem('loom_user', JSON.stringify(user)) } catch (e) {}
        showState(true)
        renderIdentity()
        window.dispatchEvent(new CustomEvent('loom:designer', { detail: user }))
        setEditing(false)
        if (window.LOOM_TOAST) window.LOOM_TOAST(editing ? T('atl.saved', 'Сохранено!') : T('dz.applied', 'Готово! Теперь вы дизайнер LOOM.'), 'success')
        loadStats()
        loadWorks()
      } catch (e) {
        if (e.status === 409) fieldErr('dz-handle', T('dz.handleTaken', 'Этот ник уже занят. Выберите другой.'))
        else $('dz-apply-err').textContent = errText(e)
      } finally {
        btn.disabled = false
      }
    })

    $('dz-edit-btn').addEventListener('click', () => setEditing(true))
    $('dz-edit-cancel').addEventListener('click', () => { renderIdentity(); setEditing(false) })
    $('dz-handle').addEventListener('input', () => fieldErr('dz-handle', ''))
  }

  async function loadCategories() {
    const select = $('dz-category')
    if (!select) return
    const error = $('dz-category-error'), retry = $('dz-category-retry')
    try {
      const data = await api('/api/artwork-categories')
      const chosen = select.value
      select.innerHTML = '<option value="">' + esc(T('cat.choose', 'Выберите категорию для дизайна')) + '</option>' +
        data.items.filter((cat) => cat.active).map((cat) => '<option value="' + cat.id + '">' + esc(cat['name_' + lang()] || cat.name_ru) + '</option>').join('')
      select.value = chosen
      if (select.value !== chosen) select.value = ''
      error.hidden = true
      retry.hidden = true
    } catch (err) {
      error.textContent = T('cat.failed', 'Не удалось загрузить категории. Попробуйте снова.')
      error.hidden = false
      retry.hidden = false
    }
  }

  // ── Upload ────────────────────────────────────────────────────────────────

  function readImageSize(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => { resolve({ width: img.naturalWidth, height: img.naturalHeight, url: url }) }
      img.onerror = () => { URL.revokeObjectURL(url); resolve(null) }
      img.src = url
    })
  }

  async function acceptFile(file) {
    if (!file) return
    const info = $('dz-file-info')
    const drop = $('dz-drop')
    flash('dz-submit-msg', 'dz-submit-err', '', '')
    fieldErr('dz-file', '')
    if (file.size > 15 * 1024 * 1024) { fieldErr('dz-file', T('dz.tooBig', 'Файл должен быть не больше 15 МБ.')); return }

    const dims = await readImageSize(file)
    if (!dims) {
      fieldErr('dz-file', T('dz.notImage', 'Это не похоже на картинку.'))
      return
    }
    const long = Math.max(dims.width, dims.height)
    // Refuse here rather than after the upload: the server rejects it anyway,
    // and a wasted upload on a phone connection is a bad way to find out.
    if (long < MIN_LONG_EDGE) {
      fieldErr('dz-file',
        T('dz.tooSmall', 'Минимум {n} px по длинной стороне — у вас {w}×{h}.')
          .replace('{n}', MIN_LONG_EDGE).replace('{w}', dims.width).replace('{h}', dims.height))
      URL.revokeObjectURL(dims.url)
      return
    }

    const prev = $('dz-preview')
    if (prev) prev.src = dims.url
    if (drop) drop.classList.add('has-file')
    if (info) {
      info.textContent = file.name + ' · ' + dims.width + '×' + dims.height + ' · ' +
        Math.round(file.size / 1024) + ' KB'
    }
    pending = { file: file, width: dims.width, height: dims.height, name: file.name, key: null }
  }

  function bindUpload() {
    const drop = $('dz-drop')
    const input = $('dz-file')
    if (!drop || !input) return

    drop.addEventListener('click', () => input.click())
    drop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click() }
    })
    input.addEventListener('change', (e) => acceptFile(e.target.files && e.target.files[0]))
    ;['dragenter', 'dragover'].forEach((ev) =>
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('is-over') }))
    ;['dragleave', 'drop'].forEach((ev) =>
      drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('is-over') }))
    drop.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]
      if (f) acceptFile(f)
    })

    $('dz-markup').addEventListener('input', paintEarn)
    ;['dz-title', 'dz-markup', 'dz-category'].forEach((id) => $(id).addEventListener('input', () => fieldErr(id, '')))

    const submit = $('dz-submit-btn')
    if (!submit) return
    submit.addEventListener('click', async () => {
      const title = ($('dz-title').value || '').trim()
      if (!pending) {
        fieldErr('dz-file', T('dz.needFile', 'Сначала выберите файл.'))
        return
      }
      if (!title || title.length > 80) {
        fieldErr('dz-title', T('artwork_title', 'Название должно содержать от 1 до 80 символов.'))
        return
      }
      const categoryId = Number($('dz-category').value)
      if (!categoryId) { fieldErr('dz-category', T('artwork_category', 'Выберите действующую категорию.')); return }
      const markup = Number($('dz-markup').value)
      if (!$('dz-markup').value || !Number.isInteger(markup) || markup < 0 || markup > 200000) {
        fieldErr('dz-markup', T('artwork_markup', 'Наценка — целое число от 0 до 200 000 сум.')); return
      }
      submit.disabled = true
      const original = submit.textContent
      submit.textContent = T('dz.uploading', 'Загружаем…')
      flash('dz-submit-msg', 'dz-submit-err', '', '')
      try {
        // Two calls on purpose: the blob goes to R2 through the shared upload
        // endpoint, and only the resulting key is attached to the artwork row.
        if (!pending.key) {
          const fd = new FormData()
          fd.append('file', pending.file)
          const up = await fetch(API + '/api/uploads', {
            method: 'POST', body: fd, credentials: 'include', headers: authHeaders(),
          })
          // 400 here is always about the file itself (type or content)
          if (!up.ok) throw Object.assign(new Error('HTTP ' + up.status), { status: up.status, code: up.status === 400 ? 'invalid_file_key' : '' })
          const upData = await up.json()
          pending.key = upData.key
        }
        await api('/api/designer/artworks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: title,
            tags: ($('dz-tags').value || '').trim() || null,
            image_key: pending.key,
            width: pending.width,
            height: pending.height,
            markup: markup,
            category_id: categoryId,
          }),
        })
        flash('dz-submit-msg', 'dz-submit-err',
          T('dz.submitted', 'Отправлено на проверку. Обычно это занимает не больше дня.'), '')
        resetUploadForm()
        loadWorks()
        loadStats()
      } catch (e) {
        const at = { artwork_title: 'dz-title', artwork_markup: 'dz-markup', artwork_category: 'dz-category', invalid_file_key: 'dz-file' }[e.code]
        if (at) fieldErr(at, errText(e))
        else flash('dz-submit-msg', 'dz-submit-err', '', errText(e))
        if (e.code === 'artwork_category') loadCategories()
      } finally {
        submit.disabled = false
        submit.textContent = original
      }
    })
  }

  function resetUploadForm() {
    pending = null
    const drop = $('dz-drop')
    if (drop) drop.classList.remove('has-file')
    const prev = $('dz-preview')
    if (prev) prev.removeAttribute('src')
    const category = $('dz-category'); if (category) category.value = ''
    ;['dz-title', 'dz-tags'].forEach((id) => { const n = $(id); if (n) n.value = '' })
    const m = $('dz-markup'); if (m) m.value = '0'
    paintEarn()
    const info = $('dz-file-info'); if (info) info.textContent = ''
    const file = $('dz-file'); if (file) file.value = ''
  }

  // ── Init ──────────────────────────────────────────────────────────────────

  async function init() {
    if (!$('tab-designer')) return
    API = (window.LOOM_CONFIG && window.LOOM_CONFIG.API_BASE) || 'https://api.loomdesign.uz'

    bindApply()
    bindUpload()
    loadCategories()
    const retry = $('dz-category-retry'); if (retry) retry.addEventListener('click', loadCategories)

    // account.js does the redirect-to-login; here a missing user just means
    // there is nothing to render yet.
    try { user = await window.LOOM_AUTH.getCurrentUser() } catch (e) { user = null }
    if (!user) return

    const isDesigner = !!user.is_designer
    showState(isDesigner)
    if (isDesigner) {
      renderIdentity()
      loadStats()
      loadWorks()
    }

    if (window.LOOM_FAV) window.LOOM_FAV.tee().then((n) => { tee = n; paintEarn() })

    window.addEventListener('loom:langchange', () => {
      loadCategories()
      if (user && user.is_designer) { loadStats(); loadWorks() }
    })
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init)
  } else {
    init()
  }
})()
