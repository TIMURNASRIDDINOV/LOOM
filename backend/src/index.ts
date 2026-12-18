import { Hono } from 'hono'
import { cors } from 'hono/cors'
import publicRoutes from './routes/public'
import authRoutes from './routes/auth'
import telegramAuthRoutes, { webhookRouter } from './routes/telegram-auth'
import codeAuthRoutes from './routes/code-auth'
import guestAuthRoutes from './routes/guest-auth'
import adminRoutes, { setupRouter } from './routes/admin'
import adminProductsRoutes from './routes/admin-products'
import adminUsersRoutes from './routes/admin-users'
import adminAiRoutes from './routes/admin-ai'
import adminArtworkRoutes from './routes/admin-artworks'
import adminInstagramRoutes from './routes/admin-instagram'
import aiCutoutRoutes from './routes/ai-cutout'
import cartRoutes from './routes/cart'
import favouritesRoutes from './routes/favourites'
import paymentsRoutes from './routes/payments'
import filesRoutes from './routes/files'
import userProfile from './routes/user-profile'
import oauthRoutes from './routes/oauth'
import designerRoutes from './routes/designers'
import { sitePublic, siteAdmin } from './routes/site'
import { IG_DRAFTER_CRON, draftWeeklyPosts } from './lib/instagram-drafter'
import { publishDuePosts } from './lib/instagram-publish'
import { pullInsights } from './lib/instagram-insights'
import { CLARITY_CRON, pullClarity } from './lib/clarity'
import { sweepPayments } from './lib/prepay'
import type { BaseEnv, Bindings } from './types'

const PROD_ORIGINS = [
  'https://loomdesign.uz',
  'https://www.loomdesign.uz',
  'https://admin.loomdesign.uz',
]

const DEV_ORIGINS = [
  'http://localhost:8787',
  'http://localhost:3000',
]

const app = new Hono<BaseEnv>()

// ─── CORS ─────────────────────────────────────────────────────────────────────

app.use('*', (c, next) => {
  // Public, immutable files (3D models, marketplace artwork) are plain static
  // assets: any origin may read them, credentials never apply. This is what
  // lets the mobile app's WebView, which has no loomdesign.uz origin of its
  // own, fetch a garment mesh and composite designer artwork onto it.
  if (c.req.method === 'GET' && /^\/api\/files\/(models|artwork)\//.test(new URL(c.req.url).pathname)) {
    return cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'], maxAge: 86400 })(c, next)
  }

  const allowed =
    c.env.ENVIRONMENT === 'production' ? PROD_ORIGINS : [...PROD_ORIGINS, ...DEV_ORIGINS]
  return cors({
    origin: (origin) => (allowed.includes(origin) ? origin : PROD_ORIGINS[0]),
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    credentials: true,
    maxAge: 86400,
  })(c, next)
})

// ─── Routes ───────────────────────────────────────────────────────────────────

app.route('/api/cart', cartRoutes)            // GET/POST/PATCH/DELETE /api/cart, POST /api/cart/checkout
app.route('/api/me/favourites', favouritesRoutes) // GET, PUT/DELETE /:type/:id (LOOM-388)
app.route('/api/payments', paymentsRoutes)    // POST /api/payments/{payme,click,uzum}/webhook
app.route('/api', publicRoutes)               // GET /api/products, uploads and order history
app.route('/api/auth', authRoutes)            // POST /api/auth/register, /login, GET /api/auth/me, PATCH /profile etc.
app.route('/api/admin', adminRoutes)          // /api/admin/* (orders, auth, media, analytics)
app.route('/api/admin', setupRouter)          // POST /api/admin/setup (no auth required)
app.route('/api/admin', adminProductsRoutes)  // /api/admin/products/*, /api/admin/stats
app.route('/api/admin', adminUsersRoutes)     // /api/admin/users/*, /api/admin/notifications
app.route('/api/admin', adminAiRoutes)        // /api/admin/ai/{models,budget,runs,generate}
app.route('/api/admin', adminArtworkRoutes)   // /api/admin/artworks, /api/admin/artworks/:id/review
app.route('/api/admin', adminInstagramRoutes) // /api/admin/instagram/{posts,media,settings,insights}
app.route('/api/admin', siteAdmin)            // /api/admin/site/hero (GET/PUT/DELETE)
app.route('/api/ai', aiCutoutRoutes)          // GET /api/ai/cutout/* (admin-only)
app.route('/api/files', filesRoutes)          // GET /api/files/models/:key, POST /api/files/track
app.route('/api/site', sitePublic)            // GET /api/site/hero
app.route('/api/auth', userProfile)
app.route('/api/auth', oauthRoutes)         // GET /api/auth/oauth/providers, POST /api/auth/oauth/:provider
app.route('/api', designerRoutes)             // GET /api/artworks, /api/designers/:handle, /api/designer/{apply,artworks,stats}
app.route('/api/auth', guestAuthRoutes)         // POST /api/auth/guest (LOOM-363 guest checkout)
app.route('/api/auth', codeAuthRoutes)          // POST /api/auth/code/{send,check} (Telegram Gateway)
app.route('/api/auth', telegramAuthRoutes)     // POST /api/auth/telegram/{start,status}, /api/auth/logout
app.route('/api/telegram', webhookRouter)      // POST /api/telegram/webhook

// ─── Admin subdomain redirect ─────────────────────────────────────────────────

app.all('*', (c, next) => {
  const host = new URL(c.req.url).hostname
  if (host === 'admin.loomdesign.uz') {
    const url = new URL(c.req.url)
    const path = url.pathname === '/' ? '/admin/' : `/admin${url.pathname}`
    return c.redirect(`https://loomdesign.uz${path}${url.search}`, 301)
  }
  return next()
})

// ─── Health check ─────────────────────────────────────────────────────────────

app.get('/', (c) =>
  c.json({ service: 'LOOM Backend', version: '0.3.0', status: 'ok' }),
)

// ─── 404 / Error ──────────────────────────────────────────────────────────────

app.notFound((c) => c.json({ error: 'Not found' }, 404))

app.onError((err, c) => {
  console.error('Unhandled error:', err.message, err.stack)
  return c.json({ error: 'Internal server error' }, 500)
})

// ─── Cron (wrangler.toml [triggers]) ──────────────────────────────────────────
// Dispatch on the exact cron string; any other cron does nothing.
// * * * * *:   every minute the payment sweep (PRD-216: reminder, timeout cancel);
//              on minutes 0, 5, 10 ... also publish due approved Instagram posts (LOOM-271).
// 0 3 * * 1:   weekly Instagram insights pull, Monday 08:00 Tashkent (LOOM-273).
// 0 1 * * 1:   weekly AI batch of Instagram drafts, Monday 06:00 Tashkent (LOOM-272, IG_DRAFTER_CRON).
// 0 2 * * *:   daily Clarity snapshots, 07:00 Tashkent (LOOM-286, CLARITY_CRON).
const MINUTE_CRON = '* * * * *'
const INSIGHTS_CRON = '0 3 * * 1'

async function scheduled(event: ScheduledController, env: Bindings, ctx: ExecutionContext) {
  if (event.cron === MINUTE_CRON) {
    ctx.waitUntil(sweepPayments(env))
    // One trigger does both jobs: Workers Free allows 5 cron triggers.
    if (new Date(event.scheduledTime).getUTCMinutes() % 5 === 0) ctx.waitUntil(publishDuePosts(env))
  }
  else if (event.cron === INSIGHTS_CRON) ctx.waitUntil(pullInsights(env))
  else if (event.cron === IG_DRAFTER_CRON) ctx.waitUntil(draftWeeklyPosts(env))
  else if (event.cron === CLARITY_CRON) ctx.waitUntil(pullClarity(env))
}

export default { fetch: app.fetch, scheduled }
