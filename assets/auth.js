'use strict'
;(function () {
  const TOKEN_KEY = 'loom_auth_token'
  const USER_KEY  = 'loom_user'

  // ── Token storage ──────────────────────────────────────────────────────────
  function getToken()    { return localStorage.getItem(TOKEN_KEY) }
  function setToken(t)   { localStorage.setItem(TOKEN_KEY, t) }
  function clearToken()  { localStorage.removeItem(TOKEN_KEY); sessionStorage.removeItem(USER_KEY) }

  // ── User profile (cached in sessionStorage for the tab lifetime) ───────────
  async function getCurrentUser(forceRefresh) {
    if (!forceRefresh) {
      const cached = sessionStorage.getItem(USER_KEY)
      if (cached) { try { return JSON.parse(cached) } catch {} }
    }

    const token = getToken()
    const API = window.LOOM_CONFIG?.API_BASE ?? 'https://api.loomdesign.uz'

    // Try Bearer token (email auth)
    if (token) {
      try {
        const res = await fetch(API + '/api/auth/me', {
          headers: { Authorization: 'Bearer ' + token },
        })
        if (res.ok) {
          const user = await res.json()
          sessionStorage.setItem(USER_KEY, JSON.stringify(user))
          return user
        }
        if (res.status === 401 || res.status === 403) clearToken() // a server error is not a sign-out
      } catch { /* fall through to cookie auth */ }
    }

    // Try cookie-based auth (phone/Telegram auth)
    try {
      const res = await fetch(API + '/api/auth/me', { credentials: 'include' })
      if (res.ok) {
        const user = await res.json()
        sessionStorage.setItem(USER_KEY, JSON.stringify(user))
        return user
      }
    } catch {}

    return null
  }

  // Guest checkout (LOOM-363): a buyer with no account gets a new, empty guest
  // account, so they can add to cart and order before confirming a number.
  // null = the API has no guest route yet (Worker not deployed): callers fall
  // back to the sign-in flow.
  async function ensureSession() {
    const user = await getCurrentUser()
    if (user) return user
    try {
      const res = await fetch((window.LOOM_CONFIG?.API_BASE ?? 'https://api.loomdesign.uz') + '/api/auth/guest', {
        method: 'POST', credentials: 'include',
      })
      if (!res.ok) return null
    } catch { return null }
    sessionStorage.removeItem(USER_KEY)
    return getCurrentUser(true)
  }

  async function logout() {
    const token = getToken()
    clearToken()
    // Inside the Telegram Mini App tma.js would log the visitor straight back
    // in on the post-logout reload. Respect the logout for this app session;
    // reopening the Mini App signs them in again (they ARE their Telegram user).
    try {
      if (document.documentElement.classList.contains('tma')) {
        sessionStorage.setItem('loom_tma_logout', '1')
      }
    } catch (e) {}
    // Clear phone-auth cookie too
    try {
      await fetch((window.LOOM_CONFIG?.API_BASE ?? 'https://api.loomdesign.uz') + '/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        // Lets the server revoke an email-login (Bearer) session too.
        headers: token ? { Authorization: 'Bearer ' + token } : {},
      })
    } catch {}
    window.location.href = 'index.html'
  }

  // ── Nav renderer ──────────────────────────────────────────────────────────
  function esc(s) {
    if (!s) return ''
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
  }

  // Translation helper with fallback when i18n.js is not loaded
  function L(key, fallback) {
    try { return (window.LOOM_I18N ? window.LOOM_I18N.t(key) : fallback) || fallback }
    catch (e) { return fallback }
  }

  // Telegram-created accounts have no profile name — only first_name from
  // Telegram and a synthetic tg<id>@telegram.loom email, so fall back in
  // that order rather than showing the ugly email prefix.
  function displayNameOf(user) {
    if (user.name) return user.name.split(' ')[0]
    if (user.first_name) return user.first_name
    return user.email ? user.email.split('@')[0] : '—'
  }

  // Mobile menu row — on phones the nav slot is hidden, so this is the
  // ONLY visible login state (and the only way to log out) on mobile
  function renderMobileAuth(user) {
    const slot = document.querySelector('.mobile-auth-slot')
    if (!slot) return

    if (!user) {
      slot.innerHTML = `
        <a href="login.html" class="mobile-auth-login">
          <span>${esc(L('nav.login', 'Войти'))}</span>
          <span aria-hidden="true">→</span>
        </a>`
      return
    }

    const displayName = displayNameOf(user)
    const initials = displayName.slice(0, 2).toUpperCase()
    const avatarHtml = user.avatar_url
      ? `<img class="auth-nav-avatar" src="${esc(user.avatar_url)}" alt="" />`
      : `<span class="auth-nav-initials" aria-hidden="true">${esc(initials)}</span>`

    slot.innerHTML = `
      <div class="mobile-auth-user">
        <a href="account.html">${avatarHtml}<span>${esc(displayName)}</span></a>
        <button class="mobile-auth-logout" type="button">${esc(L('nav.logout', 'Выйти'))}</button>
      </div>`
    slot.querySelector('.mobile-auth-logout').addEventListener('click', logout)
  }

  async function renderAuthNav() {
    const slots = document.querySelectorAll('.auth-nav-slot')
    const user = await getCurrentUser()

    renderMobileAuth(user)
    if (!slots.length) return

    slots.forEach(slot => {
      if (!user) {
        slot.innerHTML = `<a href="login.html" class="auth-nav-link">${esc(L('nav.login', 'Войти'))}</a>`
        return
      }

      const displayName = displayNameOf(user)
      const initials = displayName.slice(0, 2).toUpperCase()
      const avatarHtml = user.avatar_url
        ? `<img class="auth-nav-avatar" src="${esc(user.avatar_url)}" alt="${esc(displayName)}" />`
        : `<span class="auth-nav-initials" aria-hidden="true">${esc(initials)}</span>`

      slot.innerHTML = `
        <div class="auth-dropdown">
          <button class="auth-dropdown-btn" aria-haspopup="true" aria-expanded="false">
            ${avatarHtml}
            <span class="auth-dropdown-name">${esc(displayName)}</span>
            <svg class="auth-dropdown-caret" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
              <path d="M2 3.5l3 3 3-3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </button>
          <div class="auth-dropdown-menu" role="menu">
            <a href="account.html" class="auth-dropdown-item" role="menuitem">${esc(L('nav.account', 'Личный кабинет'))}</a>
            <a href="account.html#settings" class="auth-dropdown-item" role="menuitem">${esc(L('nav.settings', 'Настройки'))}</a>
            <button class="auth-dropdown-item auth-dropdown-logout" role="menuitem">${esc(L('nav.logout', 'Выйти'))}</button>
          </div>
        </div>
      `
      const btn  = slot.querySelector('.auth-dropdown-btn')
      const menu = slot.querySelector('.auth-dropdown-menu')

      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        const open = menu.classList.toggle('open')
        btn.setAttribute('aria-expanded', String(open))
      })

      // Close on outside click
      document.addEventListener('click', () => {
        menu.classList.remove('open')
        btn.setAttribute('aria-expanded', 'false')
      })

      slot.querySelector('.auth-dropdown-logout').addEventListener('click', logout)
    })
  }

  // Re-render the auth nav when the language changes
  window.addEventListener('loom:langchange', () => { renderAuthNav() })

  window.LOOM_AUTH = { getToken, setToken, clearToken, getCurrentUser, ensureSession, logout, renderAuthNav }
})()
