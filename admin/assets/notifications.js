'use strict'

;(function () {
  const { apiJSON, formatDate, formatPhone } = window.LOOM
  const { esc, toast, confirmDialog, apiErrorMessage } = window.LOOM_UI

  const PAGE_SIZE = 25
  let currentPage = 1
  let canSearch = false // users.view
  let picked = null     // { id, label }
  let searchSeq = 0, searchTimer = 0

  const el = (id) => document.getElementById(id)

  function stateRow(html, kind) {
    return '<tr><td colspan="5"><div class="state' + (kind ? ' state--' + kind : '') + '">' + html + '</div></td></tr>'
  }

  function renderHistory(items, total) {
    const tbody = el('notif-tbody')
    if (!items.length) {
      tbody.innerHTML = stateRow('<p class="state-title">Отправок пока не было</p>' +
        '<p class="state-sub">Здесь появится каждое сообщение, отправленное клиенту.</p>')
      updatePagination(0)
      return
    }
    tbody.innerHTML = items.map((n) =>
      '<tr>' +
        '<td class="num muted" data-a="none">' + n.id + '</td>' +
        '<td data-a="name"><a href="user-detail.html?id=' + n.user_id + '" class="link">Клиент №' + n.user_id + '</a></td>' +
        '<td class="msg-cell" data-a="what" title="' + esc(n.message) + '">' + esc(n.message) + '</td>' +
        '<td data-a="st">' + (n.status === 'sent'
          ? '<span class="badge badge-delivered">Отправлено</span>'
          : n.status === 'no_telegram'
            // Saved to the customer's site notifications; Telegram was not linked.
            ? '<span class="badge">В кабинете</span>'
            : '<span class="badge badge-danger">Не отправлено</span>') + '</td>' +
        '<td class="muted" data-a="when">' + formatDate(n.sent_at) + '</td>' +
      '</tr>').join('')
    updatePagination(total)
  }

  function updatePagination(total) {
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
    el('page-info').textContent = 'Страница ' + currentPage + ' из ' + totalPages + ' · всего ' + total
    el('btn-prev').disabled = currentPage <= 1
    el('btn-next').disabled = currentPage >= totalPages
  }

  async function loadHistory() {
    const params = new URLSearchParams({ page: String(currentPage), limit: String(PAGE_SIZE) })
    try {
      const data = await apiJSON('/api/admin/notifications?' + params)
      renderHistory(data.items || [], data.total || 0)
    } catch (err) {
      el('notif-tbody').innerHTML = stateRow(esc(apiErrorMessage(err)), 'error')
    }
  }

  const labelOf = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.name ||
    (u.phone ? formatPhone(u.phone) : '') || 'Клиент №' + u.id

  // Search by name or phone; a short number may also be the client's own number.
  async function findUsers(q) {
    const seq = ++searchSeq
    const list = el('n-user-list')
    if (q.length < 2 && !/^\d+$/.test(q)) { list.innerHTML = ''; return }
    try {
      const [found, byId] = await Promise.all([
        apiJSON('/api/admin/users?limit=6&q=' + encodeURIComponent(q), { quiet: true }),
        /^\d{1,6}$/.test(q) ? apiJSON('/api/admin/users/' + Number(q), { quiet: true }).catch(() => null) : null,
      ])
      if (seq !== searchSeq) return
      const users = (found.users || []).filter((u) => !byId || u.id !== byId.id).slice(0, 6)
      if (byId && byId.id) users.unshift(byId)
      list.innerHTML = users.length
        ? users.map((u) => '<button type="button" class="btn" data-id="' + u.id + '" data-label="' + esc(labelOf(u)) + '"><span>' + esc(labelOf(u)) + '</span>' +
            '<span class="muted">' + esc(u.phone ? formatPhone(u.phone) : '№' + u.id) + (u.telegram_user_id ? '' : ' · без Telegram') + '</span></button>').join('')
        : '<p class="field-hint">Никого не нашли. Проверьте имя или телефон.</p>'
    } catch (err) {
      if (seq === searchSeq) list.innerHTML = '<p class="field-error">' + esc(apiErrorMessage(err)) + '</p>'
    }
  }

  async function send() {
    const typed = el('n-user').value.trim()
    // Without users.view there is no search: the number is all there is.
    const to = picked || (!canSearch && /^\d+$/.test(typed) ? { id: Number(typed), label: 'Клиент №' + typed } : null)
    const message = el('n-message').value.trim()
    const btnLabel = el('n-btn-label').value.trim()
    const btnUrl = el('n-btn-url').value.trim()
    const btn = el('btn-send')

    if (!to) { toast(canSearch ? 'Выберите клиента из списка' : 'Укажите номер клиента', 'error'); el('n-user').focus(); return }
    if (!message) { toast('Введите текст сообщения', 'error'); el('n-message').focus(); return }

    const ok = await confirmDialog({
      title: 'Отправить сообщение?',
      body: to.label + ' получит: «' + (message.length > 200 ? message.slice(0, 200) + '…' : message) + '». Отозвать сообщение нельзя.',
      confirmLabel: 'Отправить',
    })
    if (!ok) return

    btn.disabled = true
    try {
      const body = { user_id: to.id, message }
      if (btnLabel && btnUrl) { body.button_label = btnLabel; body.button_url = btnUrl }
      await apiJSON('/api/admin/notifications', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      toast('Сообщение отправлено', 'success')
      el('n-message').value = ''
      el('n-btn-label').value = ''
      el('n-btn-url').value = ''
      currentPage = 1
      loadHistory()
    } catch (err) {
      toast(apiErrorMessage(err), 'error')
      // A failed send is still recorded: show it in the history.
      loadHistory()
    } finally {
      btn.disabled = false
    }
  }

  window.LOOM_LAYOUT.onReady((me, caps) => {
    canSearch = caps.has('users.view')
    el('btn-prev').addEventListener('click', () => { if (currentPage > 1) { currentPage--; loadHistory() } })
    el('btn-next').addEventListener('click', () => { currentPage++; loadHistory() })
    // The compose card is removed entirely when the admin lacks the capability.
    const sendBtn = el('btn-send')
    if (sendBtn) {
      sendBtn.addEventListener('click', send)
      if (!canSearch) el('n-user').placeholder = 'Номер клиента'
      el('n-user').addEventListener('input', (e) => {
        picked = null
        clearTimeout(searchTimer)
        if (canSearch) searchTimer = setTimeout(() => findUsers(e.target.value.trim()), 300)
      })
      el('n-user-list').addEventListener('click', (e) => {
        const b = e.target.closest('[data-id]')
        if (!b) return
        picked = { id: Number(b.dataset.id), label: b.dataset.label }
        el('n-user').value = picked.label
        el('n-user-list').innerHTML = '<p class="field-hint">Выбран клиент №' + picked.id + '.</p>'
        el('n-message').focus()
      })
    }

    loadHistory()
  })
})()
