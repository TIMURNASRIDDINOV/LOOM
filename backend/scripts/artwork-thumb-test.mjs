// Card thumbnails of designer artwork (LOOM-407, routes/files.ts) on a local
// D1/R2 with Miniflare's own Images. Run: node backend/scripts/artwork-thumb-test.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
const { build } = require('esbuild')
const { Miniflare } = require('miniflare')
const scratch = await mkdtemp(join(tmpdir(), 'loom-thumb-'))
await build({ entryPoints: [join(root, 'src/index.ts')], outfile: join(scratch, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022' })
const worker = (extra) => new Miniflare({ modules: true, modulesRoot: scratch, scriptPath: join(scratch, 'worker.mjs'), compatibilityDate: '2024-09-23', cf: false,
  d1Databases: ['DB'], r2Buckets: ['LOOM_UPLOADS', 'LOOM_MODELS'], kvNamespaces: ['RATE_LIMIT'],
  bindings: { JWT_SECRET: 'local-thumb-test-only', ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: '', BOT_USERNAME: '' }, ...extra })

const KEY = 'logos/art.png'
const original = await readFile(join(root, '../images/home/hero-print-suzani-v1.png'))

async function seed(mf) {
  const db = await mf.getD1Database('DB')
  for (const file of (await readdir(join(root, 'migrations'))).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = (await readFile(join(root, 'migrations', file), 'utf8')).replace(/--[^\n]*/g, '')
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await db.prepare(statement).run()
  }
  await db.prepare("INSERT INTO users (id,email,password_hash,created_at) VALUES (1,'d@test.invalid','x',1)").run()
  await db.prepare("INSERT INTO artworks (user_id,title,image_key,markup,status,created_at,updated_at) VALUES (1,'Art',?,0,'approved',1,1)").bind(KEY).run()
  const bucket = await mf.getR2Bucket('LOOM_UPLOADS')
  await bucket.put(KEY, original)
  await bucket.put('logos/private.png', original)
  return bucket
}
const get = (mf, path) => mf.dispatchFetch(`http://localhost${path}`, { redirect: 'manual' })
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0

const on = worker({ images: { binding: 'IMAGES' } }), off = worker({})
try {
  const bucket = await seed(on)
  const [art] = (await (await get(on, '/api/artworks')).json()).items
  assert.equal(art.image_url, `http://localhost/api/files/artwork/${KEY}`)
  assert.equal(art.thumb_url, `http://localhost/api/files/thumb/v1/${KEY}`)

  const path = new URL(art.thumb_url).pathname
  const first = await get(on, path)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/webp')
  assert.match(first.headers.get('cache-control'), /immutable/)
  const small = await first.arrayBuffer()
  assert.equal(Buffer.from(small).toString('latin1', 8, 12), 'WEBP')
  // the fixture is opaque, so this is a plain lossy WebP: width at byte 26
  assert.equal(Buffer.from(small).readUInt16LE(26) & 0x3fff, 400, '800 px original scaled to 400')
  assert.ok(small.byteLength < 100_000)

  // The second request is served from the bucket, not made again.
  await bucket.put(`thumbs/v1/${KEY}.webp`, 'stored')
  assert.equal(await (await get(on, path)).text(), 'stored')

  // The original stays byte for byte the same.
  assert.ok(same(await (await get(on, `/api/files/artwork/${KEY}`)).arrayBuffer(), original))

  // Only artwork keys: customer uploads in the same bucket are not served.
  assert.equal((await get(on, '/api/files/thumb/v1/logos/private.png')).status, 404)
  assert.equal((await get(on, '/api/files/thumb/v1/thumbs/v1/logos/art.png.webp')).status, 404)

  // No Images: the card is sent to the original and nothing is stored.
  const offBucket = await seed(off)
  const detour = await get(off, path)
  assert.equal(detour.status, 302)
  assert.equal(detour.headers.get('location'), `/api/files/artwork/${KEY}`)
  assert.equal(detour.headers.get('cache-control'), 'no-store')
  assert.equal(await offBucket.head(`thumbs/v1/${KEY}.webp`), null)
  console.log('artwork-thumb-test: ok')
} finally {
  await Promise.all([on.dispose(), off.dispose()])
  await rm(scratch, { recursive: true, force: true })
}
