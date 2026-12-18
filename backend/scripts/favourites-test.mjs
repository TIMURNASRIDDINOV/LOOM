// Favourites on the account (LOOM-388, routes/favourites.ts) on a local D1/KV.
// Run: node backend/scripts/favourites-test.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHmac } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
const { build } = require('esbuild')
const { Miniflare } = require('miniflare')
const scratch = await mkdtemp(join(tmpdir(), 'loom-fav-'))
await build({ entryPoints: [join(root, 'src/index.ts')], outfile: join(scratch, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022' })

const secret = 'local-fav-test-only'
const jwt = (id) => {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  const raw = `${enc({ alg: 'HS256' })}.${enc({ sub: String(id), role: 'user', iat: now, exp: now + 3600 })}`
  return `${raw}.${createHmac('sha256', secret).update(raw).digest('base64url')}`
}
const mf = new Miniflare({ modules: true, modulesRoot: scratch, scriptPath: join(scratch, 'worker.mjs'), compatibilityDate: '2024-09-23', cf: false,
  d1Databases: ['DB'], r2Buckets: ['LOOM_UPLOADS', 'LOOM_MODELS'], kvNamespaces: ['RATE_LIMIT'],
  bindings: { JWT_SECRET: secret, ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: '', BOT_USERNAME: '' } })

let checks = 0
async function call(path, { method = 'GET', token, status = 200 } = {}) {
  const h = { 'CF-Connecting-IP': '10.0.0.3' }
  if (token) h.Cookie = `user_token=${token}`
  const res = await mf.dispatchFetch(`http://localhost${path}`, { method, headers: h })
  const data = await res.json().catch(() => ({}))
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`)
  checks++
  return data
}

try {
  const db = await mf.getD1Database('DB')
  for (const file of (await readdir(join(root, 'migrations'))).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = (await readFile(join(root, 'migrations', file), 'utf8')).replace(/--[^\n]*/g, '')
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await db.prepare(statement).run()
  }
  const now = Date.now()
  const user = async (email, hash) => {
    await db.prepare("INSERT INTO users (email, password_hash, role, status, created_at) VALUES (?, ?, 'user', 'active', ?)").bind(email, hash, now).run()
    return jwt((await db.prepare('SELECT id FROM users WHERE email = ?').bind(email).first()).id)
  }
  const me = await user('fav@x.uz', 'x')
  const other = await user('other@x.uz', 'x')
  const guest = await user('guest-1@guest.loom', 'guest')
  await db.prepare("INSERT INTO products (slug, name_ru, price, active, created_at, updated_at) VALUES ('fav-tee', 'Футболка', 220000, 1, ?, ?)").bind(now, now).run()
  const product = (await db.prepare("SELECT id FROM products WHERE slug = 'fav-tee'").first()).id
  const art = async (title, status) => {
    await db.prepare('INSERT INTO artworks (user_id, title, image_key, status, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)').bind(title, `artwork/${title}.png`, status, now, now).run()
    return (await db.prepare('SELECT id FROM artworks WHERE title = ?').bind(title).first()).id
  }
  const pending = await art('pending', 'pending')
  const approved = await art('approved', 'approved')

  // 1. Signed out and guest accounts are refused.
  await call('/api/me/favourites', { status: 401 })
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', status: 401 })
  assert.equal((await call('/api/me/favourites', { token: guest, status: 401 })).code, 'login_required')

  // 2. Add is idempotent: two PUTs, one row.
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: me })
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: me })
  const list = (await call('/api/me/favourites', { token: me })).items
  assert.equal(list.length, 1)
  assert.equal(list[0].type, 'product')
  assert.equal(list[0].id, product)
  assert.ok(list[0].slug)

  // An approved print can be saved too; it comes back with its picture.
  await call(`/api/me/favourites/artwork/${approved}`, { method: 'PUT', token: me })
  const arts = (await call('/api/me/favourites', { token: me })).items.filter((i) => i.type === 'artwork')
  assert.equal(arts.length, 1)
  assert.match(arts[0].image_url, /\/api\/files\/artwork\/artwork\/approved\.png$/)
  await call(`/api/me/favourites/artwork/${approved}`, { method: 'DELETE', token: me })

  // 3. Lists are per account.
  assert.equal((await call('/api/me/favourites', { token: other })).items.length, 0)

  // 4. Bad ids are rejected: unknown type, not a number, missing row, unapproved artwork.
  await call(`/api/me/favourites/order/${product}`, { method: 'PUT', token: me, status: 400 })
  await call('/api/me/favourites/product/abc', { method: 'PUT', token: me, status: 400 })
  await call('/api/me/favourites/product/0', { method: 'PUT', token: me, status: 400 })
  await call('/api/me/favourites/product/999999', { method: 'PUT', token: me, status: 404 })
  await call(`/api/me/favourites/artwork/${pending}`, { method: 'PUT', token: me, status: 404 })

  // 5. Remove is idempotent too.
  await call(`/api/me/favourites/product/${product}`, { method: 'DELETE', token: me })
  await call(`/api/me/favourites/product/${product}`, { method: 'DELETE', token: me })
  assert.equal((await call('/api/me/favourites', { token: me })).items.length, 0)

  // 6. A product switched off disappears from the list but keeps its row.
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: me })
  await db.prepare('UPDATE products SET active = 0 WHERE id = ?').bind(product).run()
  assert.equal((await call('/api/me/favourites', { token: me })).items.length, 0)
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM favourites').first()).n, 1)
  await db.prepare('UPDATE products SET active = 1 WHERE id = ?').bind(product).run()

  // 7. The cap holds at 200: the 200th add works, the 201st is refused, and
  //    adding an item already in a full list still succeeds.
  const full = await user('full@x.uz', 'x')
  const fullId = (await db.prepare("SELECT id FROM users WHERE email = 'full@x.uz'").first()).id
  await db.batch(Array.from({ length: 199 }, (_, i) =>
    db.prepare("INSERT INTO favourites (user_id, item_type, item_id, created_at) VALUES (?, 'artwork', ?, ?)").bind(fullId, 100000 + i, now)))
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: full })
  assert.equal((await call(`/api/me/favourites/artwork/${approved}`, { method: 'PUT', token: full, status: 409 })).code, 'favourites_full')
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: full })
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM favourites WHERE user_id = ?').bind(fullId).first()).n, 200)

  // 8. Deleting the account clears its favourites.
  await call(`/api/me/favourites/product/${product}`, { method: 'PUT', token: other })
  const otherId = (await db.prepare("SELECT id FROM users WHERE email = 'other@x.uz'").first()).id
  assert.equal((await call('/api/auth/account', { method: 'DELETE', token: other })).scheduled, false)
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM favourites WHERE user_id = ?').bind(otherId).first()).n, 0)

  console.log(`favourites: ${checks} route checks passed`)
} finally {
  await mf.dispose()
  await rm(scratch, { recursive: true, force: true })
}
