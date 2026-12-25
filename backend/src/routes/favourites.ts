import { Hono } from 'hono'
import { requireAuth } from '../middleware/requireAuth'
import { getUserById } from '../db/queries'
import { isGuest } from './guest-auth'
import { isRateLimited, TOO_MANY } from '../lib/rateLimit'
import { artworkThumbUrl } from '../lib/r2'
import type { UserEnv } from '../types'

// Favourites on the account (LOOM-388, migration 0034).
//
//   GET    /api/me/favourites               → { items: [...] } newest first
//   PUT    /api/me/favourites/:type/:id     → add; adding twice is a no-op
//   DELETE /api/me/favourites/:type/:id     → remove; removing twice is a no-op
//
// :type is product (a garment) or artwork (an approved designer print). The
// client sends only the type and the id; the row is checked here. Guest
// accounts (LOOM-363) get 401 login_required: their favourites would not
// survive the merge into the verified account, so the site asks them to sign in.

const MAX_FAVOURITES = 200

const router = new Hono<UserEnv>()
router.use('*', requireAuth)
router.use('*', async (c, next) => {
  if (isGuest(await getUserById(c.env.DB, c.get('userId')))) {
    return c.json({ error: 'Sign in to save favourites', code: 'login_required' }, 401)
  }
  await next()
})

function fileUrl(requestUrl: string, folder: 'models' | 'artwork', key: string | null): string | null {
  if (!key) return null
  const { protocol, host } = new URL(requestUrl)
  return `${protocol}//${host}/api/files/${folder}/${key}`
}

type Row = {
  item_type: 'product' | 'artwork'
  item_id: number
  created_at: number
  slug: string | null
  name_ru: string | null
  name_uz: string | null
  name_en: string | null
  price: number | null
  thumbnail_key: string | null
  title: string | null
  markup: number | null
  image_key: string | null
}

router.get('/', async (c) => {
  // Items that are gone, off sale or not approved are left out, not deleted:
  // they come back if the product is switched on again.
  const { results } = await c.env.DB.prepare(
    `SELECT f.item_type, f.item_id, f.created_at,
            p.slug, p.name_ru, p.name_uz, p.name_en, p.price, p.thumbnail_key,
            a.title, a.markup, a.image_key
     FROM favourites f
     LEFT JOIN products p ON f.item_type = 'product' AND p.id = f.item_id AND p.active = 1
     LEFT JOIN artworks a ON f.item_type = 'artwork' AND a.id = f.item_id AND a.status = 'approved'
     WHERE f.user_id = ? AND (p.id IS NOT NULL OR a.id IS NOT NULL)
     ORDER BY f.created_at DESC
     LIMIT ?`,
  ).bind(c.get('userId'), MAX_FAVOURITES).all<Row>()

  const url = c.req.url
  return c.json({
    items: results.map((r) =>
      r.item_type === 'product'
        ? { type: 'product', id: r.item_id, slug: r.slug, name_ru: r.name_ru, name_uz: r.name_uz, name_en: r.name_en,
            price: r.price, thumbnail_url: fileUrl(url, 'models', r.thumbnail_key), created_at: r.created_at }
        : { type: 'artwork', id: r.item_id, title: r.title, markup: r.markup,
            image_url: fileUrl(url, 'artwork', r.image_key),
            thumb_url: r.image_key ? artworkThumbUrl(url, r.image_key) : null, image_key: r.image_key, created_at: r.created_at },
    ),
  })
})

/** The :type/:id pair, or null when either part is not valid. */
function target(type: string, id: string): { type: 'product' | 'artwork'; id: number } | null {
  if (type !== 'product' && type !== 'artwork') return null
  const n = Number(id)
  return Number.isSafeInteger(n) && n > 0 ? { type, id: n } : null
}

const BAD = { error: 'Unknown item', code: 'invalid_item' }

router.put('/:type/:id', async (c) => {
  const userId = c.get('userId')
  const t = target(c.req.param('type'), c.req.param('id'))
  if (!t) return c.json(BAD, 400)
  if (await isRateLimited(c.env.RATE_LIMIT, `fav:user:${userId}`, 60, 60)) return c.json(TOO_MANY, 429)

  const exists = await c.env.DB.prepare(
    t.type === 'product'
      ? 'SELECT 1 AS ok FROM products WHERE id = ? AND active = 1'
      : "SELECT 1 AS ok FROM artworks WHERE id = ? AND status = 'approved'",
  ).bind(t.id).first()
  if (!exists) return c.json(BAD, 404)

  // Cap check and insert in one statement, so parallel adds cannot pass 200.
  const db = c.env.DB
  const ins = await db.prepare(
    `INSERT OR IGNORE INTO favourites (user_id, item_type, item_id, created_at)
     SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM favourites WHERE user_id = ?) < ?`,
  ).bind(userId, t.type, t.id, Date.now(), userId, MAX_FAVOURITES).run()
  if (!ins.meta.changes) {
    const already = await db.prepare('SELECT 1 FROM favourites WHERE user_id = ? AND item_type = ? AND item_id = ?')
      .bind(userId, t.type, t.id).first()
    if (!already) return c.json({ error: 'Favourites list is full', code: 'favourites_full' }, 409)
  }
  return c.json({ ok: true, type: t.type, id: t.id, favourite: true })
})

router.delete('/:type/:id', async (c) => {
  const userId = c.get('userId')
  const t = target(c.req.param('type'), c.req.param('id'))
  if (!t) return c.json(BAD, 400)
  if (await isRateLimited(c.env.RATE_LIMIT, `fav:user:${userId}`, 60, 60)) return c.json(TOO_MANY, 429)
  await c.env.DB.prepare('DELETE FROM favourites WHERE user_id = ? AND item_type = ? AND item_id = ?')
    .bind(userId, t.type, t.id).run()
  return c.json({ ok: true, type: t.type, id: t.id, favourite: false })
})

export default router
