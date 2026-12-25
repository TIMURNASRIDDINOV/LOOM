import { Hono } from 'hono'
import { trackPageVisit, isArtworkKey } from '../db/queries'
import { serveObject, LEGACY_AVATAR_KEY } from '../lib/r2'
import { IG_MEDIA_KEY } from '../lib/instagram'
import type { BaseEnv } from '../types'

const files = new Hono<BaseEnv>()

// ─── GET /api/files/models/:key  (public, long-cached) ───────────────────────

files.get('/models/:key{.+}', async (c) => {
  const key = c.req.param('key')
  // Product meshes and thumbnails only; avatars have their own route.
  if (key.startsWith('avatars/')) return c.json({ error: 'Not found' }, 404)
  const object = await c.env.LOOM_MODELS.get(key)
  if (!object) return c.json({ error: 'Not found' }, 404)
  return serveObject(object, key, 'public, max-age=31536000, immutable')
})

// ─── GET /api/files/artwork/:key  (public, long-cached) ──────────────────────
// Designer artwork lives in loom-uploads alongside order logos and print
// files. Only keys that an artwork row points at are served here; anything
// else in the bucket is 404. Pending/rejected submissions stay reachable so
// the designer and the moderation queue can preview them.

files.get('/artwork/:key{.+}', async (c) => {
  const key = c.req.param('key')
  if (!(await isArtworkKey(c.env.DB, key, true))) return c.json({ error: 'Not found' }, 404)
  const object = await c.env.LOOM_UPLOADS.get(key)
  if (!object) return c.json({ error: 'Not found' }, 404)
  return serveObject(object, key, 'public, max-age=31536000, immutable')
})

// ─── GET /api/files/thumb/:key  (public, long-cached) ────────────────────────
// Small WebP of a designer artwork for cards; `key` is the artwork's own key.
// Made once from the original and kept in the bucket under thumbs/, so Images
// runs once per artwork. The original is never changed: the configurator,
// orders and print files keep using /api/files/artwork/. A new size or quality
// needs a new folder here and in artworkThumbUrl (lib/r2.ts), because browsers
// keep these URLs for a year.

files.get('/thumb/v1/:key{.+}', async (c) => {
  const key = c.req.param('key')
  if (!(await isArtworkKey(c.env.DB, key, true))) return c.json({ error: 'Not found' }, 404)
  const thumbKey = `thumbs/v1/${key}.webp`
  const cache = 'public, max-age=31536000, immutable'
  const saved = await c.env.LOOM_UPLOADS.get(thumbKey)
  if (saved) return serveObject(saved, thumbKey, cache)

  const original = await c.env.LOOM_UPLOADS.get(key)
  if (!original) return c.json({ error: 'Not found' }, 404)
  try {
    const result = await c.env.IMAGES
      .input(original.body)
      .transform({ width: 400, height: 534, fit: 'scale-down' })
      .output({ format: 'image/webp', quality: 75 })
    const bytes = await result.response().arrayBuffer()
    await c.env.LOOM_UPLOADS.put(thumbKey, bytes, { httpMetadata: { contentType: 'image/webp' } })
    const made = await c.env.LOOM_UPLOADS.get(thumbKey)
    if (!made) throw new Error('thumbnail was not stored')
    return serveObject(made, thumbKey, cache)
  } catch (err) {
    // Images is down, over quota or not bound (staging): the card still gets
    // its print, and nothing caches the detour.
    console.error(`[files/thumb] ${key}:`, err instanceof Error ? err.message : String(err))
    c.header('cache-control', 'no-store')
    return c.redirect(`/api/files/artwork/${key}`, 302)
  }
})

// ─── GET /api/files/instagram/:name  (public, long-cached) ───────────────────
// Images uploaded for Instagram posts (LOOM-269). Meta fetches them from this
// URL at publish time, so they are public by design; keys are random UUIDs
// and only the instagram/<uuid>.jpg shape is served.

files.get('/instagram/:name', async (c) => {
  const key = `instagram/${c.req.param('name')}`
  if (!IG_MEDIA_KEY.test(key)) return c.json({ error: 'Not found' }, 404)
  const object = await c.env.LOOM_UPLOADS.get(key)
  if (!object) return c.json({ error: 'Not found' }, 404)
  return serveObject(object, key, 'public, max-age=31536000, immutable')
})

// ─── GET /api/files/avatars/:key  (public, short-cached) ─────────────────────

files.get('/avatars/:key{.+}', async (c) => {
  // `key` is the full stored key (avatars/…). Keys derived from the user id
  // are not served; current avatar keys carry a random part.
  const key = c.req.param('key')
  if (!key.startsWith('avatars/') || LEGACY_AVATAR_KEY.test(key)) return c.json({ error: 'Not found' }, 404)
  const object = await c.env.LOOM_MODELS.get(key)
  if (!object) return c.json({ error: 'Not found' }, 404)
  return serveObject(object, key, 'public, max-age=86400')
})

// ─── POST /api/track  (public — visitor analytics) ───────────────────────────

files.post('/track', async (c) => {
  let body: unknown
  try { body = await c.req.json() } catch { return c.json({ ok: true }) }

  const { session_id, page, device_type, os, browser, referrer, event } = body as Record<string, unknown>
  if (!session_id || typeof session_id !== 'string') return c.json({ ok: true })

  // Allow-list, not free text: this endpoint is public and unauthenticated, so
  // an arbitrary string would let anyone write whatever they liked into the
  // analytics table. Unknown values are dropped and the row lands as a pageview.
  const EVENTS = [
    'cfg_open',        // configurator reached
    'cfg_design_add',  // first text or image placed
    'cfg_style',       // colour or size touched
    'cfg_preview_3d',  // flipped to the 3D preview
    'cfg_checkout_submit',
    'cfg_lab_teaser',
    'cfg_mockup_miss',  // mockup renderer timeout diagnostic
    'cfg_cart',        // added to cart
    'cfg_order',       // place-order click (server writes order_placed)
    'login_start',     // LOOM-362: sign-in modal opened
    'login_code_sent', // Telegram code sent
    'login_fallback_bot', // no code possible, bot round-trip shown
    'login_done',      // signed in from the modal
  ]
  const evt = typeof event === 'string' && EVENTS.includes(event) ? event : null
  const DEVICES = ['mobile', 'tablet', 'desktop', 'app'] // assets/track.js and mobile/src/api/track.ts

  // Fire-and-forget — don't await so we don't add latency
  ;(c as unknown as { executionCtx?: { waitUntil: (p: Promise<unknown>) => void } }).executionCtx?.waitUntil(
    trackPageVisit(c.env.DB, {
      session_id: String(session_id).slice(0, 64),
      page: typeof page === 'string' ? page.slice(0, 200) : '/',
      device_type: typeof device_type === 'string' && DEVICES.includes(device_type) ? device_type : null,
      os: typeof os === 'string' ? os.slice(0, 32) : null,
      browser: typeof browser === 'string' ? browser.slice(0, 32) : null,
      referrer: typeof referrer === 'string' ? referrer.slice(0, 500) : null,
      event: evt,
    }).catch(() => {}),
  )

  return c.json({ ok: true })
})

export default files
