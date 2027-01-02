'use strict'

;(function () {
  const { apiJSON, statusBadge, formatPrice, formatDate, formatPhone, nextStep, nextStepHtml, rowOpens } = window.LOOM
  const { esc, apiErrorMessage } = window.LOOM_UI

  const LIMIT = 50
  let currentPage = 1
  let debounceTimer = null
  let loadSeq = 0 // only the newest request may paint the table

  const el = (id) => document.getElementById(id)

  function stateRow(html, kind) {
    return '<tr><td colspan="8"><div class="state' + (kind ? ' state--' + kind : '') + '">' + html + '</div></td></tr>'
  }

  async function loadOrders() {
    const status = el('filter-status').value
    const q = el('filter-q').value.trim()

    const params = new URLSearchParams({ page: currentPage, limit: LIMIT })
    if (status) params.set('status', status)
    if (q) params.set('q', q)

    const tbody = el('orders-tbody')
    tbody.innerHTML = stateRow('Загрузка…')
    const seq = ++loadSeq

    try {
      // The list API searches names and phones; customers write with the order
      // number, so that one order is read by its number and put first.
      const num = /^[№#]?\s*(\d{1,7})$/.exec(q)
      const [list, byNumber] = await Promise.all([
        apiJSON('/api/admin/orders?' + params),
        num ? apiJSON('/api/admin/orders/' + Number(num[1]), { quiet: true }).catch(() => null) : null,
      ])
      if (seq !== loadSeq) return
      const { page, limit } = list
      let { orders, total } = list
      if (byNumber && page === 1 && (!status || byNumber.status === status) && !orders.some((o) => o.id === byNumber.id)) {
        orders = [byNumber, ...orders]
        total++
      }
      // «Новый» mixes orders staff must answer with ones still waiting for the
      // customer's money: the first kind goes on top.
      if (status === 'new') orders = orders.filter((o) => nextStep(o).todo).concat(orders.filter((o) => !nextStep(o).todo))

      const totalPages = Math.ceil(total / limit) || 1
      el('page-info').textContent = 'Страница ' + page + ' из ' + totalPages + ' · всего ' + total
      el('btn-prev').disabled = page <= 1
      el('btn-next').disabled = page >= totalPages

      if (!orders.length) {
        // An empty result from a filter is a different situation from an empty
        // shop, and the way out of each is different.
        tbody.innerHTML = (status || q)
          ? stateRow('<p class="state-title">Ничего не найдено</p>' +
              '<p class="state-sub">Под выбранный фильтр не попал ни один заказ.</p>' +
              '<div class="state-actions"><button type="button" class="btn btn--sm" id="btn-clear-filters">Сбросить фильтры</button></div>')
          : stateRow('<p class="state-title">Заказов пока нет</p>' +
              '<p class="state-sub">Как только клиент оформит заказ, он появится здесь.</p>')
        const clear = el('btn-clear-filters')
        if (clear) clear.addEventListener('click', () => {
          el('filter-status').value = ''
          el('filter-q').value = ''
          currentPage = 1
          loadOrders()
        })
        return
      }

      tbody.innerHTML = orders.map((o) =>
        '<tr class="is-clickable" data-id="' + o.id + '">' +
          '<td class="num" data-a="none">' + o.id + '</td>' +
          '<td data-a="name"><a class="row-link" href="order.html?id=' + o.id + '"><span class="phone-only">№' + o.id + ' · </span>' + esc(o.customer_name) + '</a></td>' +
          '<td class="num" data-a="none">' + esc(formatPhone(o.customer_phone)) + '</td>' +
          '<td data-a="what">' + esc(o.product_name_ru || o.items?.[0]?.product_name || '—') + '</td>' +
          '<td class="num right" data-a="sum">' + formatPrice(o.total_price) + '</td>' +
          '<td data-a="st">' + statusBadge(o.status) + nextStepHtml(o) + '</td>' +
          '<td class="muted" data-a="when">' + formatDate(o.created_at) + '</td>' +
          '<td class="dim" data-a="none" aria-hidden="true">→</td>' +
        '</tr>').join('')
      rowOpens(tbody, 'tr[data-id]', (row) => 'order.html?id=' + row.dataset.id)
    } catch (err) {
      if (seq !== loadSeq) return
      if (err.status === 401) { window.location.href = window.LOOM.loginUrl(); return }
      tbody.innerHTML = stateRow(esc(apiErrorMessage(err)), 'error')
    }
  }

  window.LOOM_LAYOUT.onReady(() => {
    // The dashboard links here with a status pre-selected ("12 ждут обработки"
    // → the 12), so the filter has to honour ?status=.
    const wanted = new URLSearchParams(location.search).get('status')
    if (wanted && el('filter-status').querySelector('option[value="' + wanted + '"]')) {
      el('filter-status').value = wanted
    }

    el('filter-status').addEventListener('change', () => { currentPage = 1; loadOrders() })
    el('filter-q').addEventListener('input', () => {
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => { currentPage = 1; loadOrders() }, 300)
    })
    el('btn-refresh').addEventListener('click', loadOrders)
    el('btn-prev').addEventListener('click', () => { if (currentPage > 1) { currentPage--; loadOrders() } })
    el('btn-next').addEventListener('click', () => { currentPage++; loadOrders() })

    loadOrders()
  })
})()
