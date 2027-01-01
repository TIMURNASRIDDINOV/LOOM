// The /design/<id> page's order (assets/design.js): its size and place maths
// against configurator.js, and its cart payload through the real routes on a
// local D1/R2/KV. Also the share picture (routes/files.ts) with a stubbed
// Images. Run: node backend/scripts/design-page-test.mjs
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const site = join(root, '..')

// ── 1. maths: the page's copy against the configurator's own source ─────────
const window = {}
new Function('window', 'document', await readFile(join(site, 'assets/design.js'), 'utf8'))(window, { getElementById: () => null })
const page = window.LOOM_DESIGN
const src = await readFile(join(site, 'configurator.js'), 'utf8')
const take = (re) => { const m = src.match(re); assert.ok(m, `configurator.js no longer has ${re}`); return m[0] }
const cfg = new Function(`
  const designState = { activeView: 'front' }, TEX_SIZE = ${take(/TEX_SIZE = \d+/).split('= ')[1]};
  let PLATEN_W_FRAC, PLATEN_TOP_FRAC;
  ${take(/const LEGACY_PRINT_AREA = [^;]*;/)}
  ${take(/const REF_RECT = .*;/)} ${take(/const PLATEN_CM = .*;/)}
  ${take(/const DEFAULT_PRINT_RECTS = [\s\S]*?\n};/)}
  ${take(/const PRINT_RECTS = .*;/)}
  ${take(/function printRect\(view\) {[\s\S]*?\n}/)}
  ${take(/const SEED_W_FRAC = .*;/)}
  ${take(/function applyPrintArea\(pa\) {[\s\S]*?\n}/)}
  ${take(/const FIRST_IMAGE_FILL = .*;/)}
  ${take(/function firstImageScale\(img\) {[\s\S]*?\n}/)}
  return { applyPrintArea, firstImageScale, PRINT_RECTS, TEX_SIZE, REF_RECT }`)()
const teeBox = take(/"tshirt-regular": {\s*front: {[^\n]*hero-tee-v1\.webp[^\n]*/).match(/x: ([\d.]+), y: ([\d.]+), w: ([\d.]+)/).slice(1).map(Number)
assert.deepEqual(teeBox, [0.308, 0.165, 0.39], 'the print box on the tee picture moved: update BOX in assets/design.js and the share route')

const AREA = { platen_cm: { w: 30, h: 40 }, width_frac: 0.85, top_frac: 0.2 } // the live tee
cfg.applyPrintArea(AREA)
const R = page.rects(AREA)
for (const v of ['front', 'back']) for (const k of ['x', 'y', 'w', 'h']) assert.ok(Math.abs(R[v][k] - cfg.PRINT_RECTS[v][k]) < 1e-6, `${v}.${k}`)
for (const [w, h] of [[1275, 1500], [1707, 537], [1536, 1024], [3307, 4459], [300, 3000], [3000, 300], [1000, 1000]]) {
  const p = page.place(w, h, R.front)
  assert.equal(p.scalePct, cfg.firstImageScale({ naturalWidth: w, naturalHeight: h }), `${w}x${h}`)
  assert.ok(p.ny - p.ih / 2 > 0 && p.ny + p.ih / 2 <= 1 && p.iw <= 1, `${w}x${h} stays inside the print area`)
}

// white tee only: a JPG (its box shows on black) or a listed black signature
for (const [id, image_key, want] of [[3, 'logos/a.jpg', true], [99, 'logos/a.JPEG', true], [15, 'logos/a.png', true], [16, 'logos/a.png', false], [28, 'logos/a.png', false]])
  assert.equal(page.whiteOnly({ id, image_key }), want, `whiteOnly ${id}`)

// ── 2. cart: the page's payload through the real Worker ─────────────────────
const require = createRequire(join(root, 'package.json'))
const { build } = require('esbuild')
const { Miniflare, Response: Res } = require('miniflare')
const scratch = await mkdtemp(join(tmpdir(), 'loom-design-'))
// Images is stubbed: it returns the calls it got, so the placing is checked here
// and the picture itself is not.
await writeFile(join(scratch, 'entry.ts'), `
  import app from ${JSON.stringify(join(root, 'src/index.ts'))}
  const IMAGES = {
    info: async () => ({ format: 'image/png', width: 1275, height: 1500 }),
    input: () => { const calls: any[] = []; const t: any = { calls,
      transform: (o: any) => (calls.push(o), t), draw: (i: any, o: any) => (calls.push({ ...i.calls[0], ...o }), t),
      output: async (o: any) => ({ response: () => new Response(JSON.stringify([...calls, o])) }) }; return t },
  }
  export default { fetch: (r: Request, env: any, ctx: any) => (app as any).fetch(r, { ...env, IMAGES: env.NO_IMAGES ? undefined : IMAGES }, ctx) }`)
await build({ entryPoints: [join(scratch, 'entry.ts')], outfile: join(scratch, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022', nodePaths: [join(root, 'node_modules')] })
const mf = new Miniflare({ modules: true, modulesRoot: scratch, scriptPath: join(scratch, 'worker.mjs'), compatibilityDate: '2024-09-23', cf: false,
  d1Databases: ['DB'], r2Buckets: ['LOOM_UPLOADS', 'LOOM_MODELS'], kvNamespaces: ['RATE_LIMIT'],
  outboundService: () => new Res('tee'),
  bindings: { JWT_SECRET: 'local-design-test-only', ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: '', BOT_USERNAME: '' } })
const call = (path, init) => mf.dispatchFetch(`http://localhost${path}`, { redirect: 'manual', ...init })

try {
  const db = await mf.getD1Database('DB')
  for (const file of (await readdir(join(root, 'migrations'))).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = (await readFile(join(root, 'migrations', file), 'utf8')).replace(/--[^\n]*/g, '')
    for (const statement of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run()
  }
  const bucket = await mf.getR2Bucket('LOOM_UPLOADS')
  await db.prepare("DELETE FROM products WHERE slug='tshirt-regular'").run()
  await db.prepare("INSERT INTO products (id,slug,name_ru,price,sizes_json,colors_json,print_area_json,active,created_at,updated_at) VALUES (900,'tshirt-regular','Футболка',220000,?,?,?,1,1,1)")
    .bind('["S","M"]', '[{"hex":"#FFFFFF","name_ru":"Белый","available":true},{"hex":"#000000","name_ru":"Чёрный","available":true}]', JSON.stringify(AREA)).run()
  await db.prepare("INSERT INTO users (id,email,password_hash,created_at) VALUES (900,'d@test.invalid','x',1)").run()
  for (const [id, status] of [[15, 'approved'], [16, 'pending']]) {
    await db.prepare("INSERT INTO artworks (id,user_id,title,image_key,markup,status,created_at,updated_at) VALUES (?,900,'KHABIB',?,1000,?,1,1)").bind(id, `logos/a${id}.png`, status).run()
    await bucket.put(`logos/a${id}.png`, 'art')
  }

  const guest = await call('/api/auth/guest', { method: 'POST' })
  const cookie = guest.headers.get('set-cookie').match(/user_token=[^;]+/)[0]
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
  const form = new (require('miniflare').FormData)()
  form.append('file', new File([png], 'front-print.png', { type: 'image/png' }))
  const up = await call('/api/uploads', { method: 'POST', headers: { cookie }, body: form })
  assert.equal(up.status, 201)
  const { key: printKey } = await up.json()

  const art = (await (await call('/api/artworks')).json()).items[0]
  const add = (a) => call('/api/cart', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({
    productId: 900, designJson: page.designJson(a, { w: 1275, h: 1500 }, '#000000', 'M', AREA), logoKey: a.image_key, backLogoKey: null,
    frontPrintKey: printKey, backPrintKey: null, frontMockupKey: null, backMockupKey: null, modelKey: null, unitPrice: 1, quantity: 1 }) })
  assert.ok((await add(art)).ok)
  const row = await db.prepare('SELECT * FROM cart_items').first()
  assert.equal(row.unit_price, 221000, 'the server prices it: tee + markup, whatever the page sent')
  assert.equal(row.front_print_key, printKey)
  assert.equal(row.logo_key, art.image_key)
  assert.equal(row.design_json, page.designJson(art, { w: 1275, h: 1500 }, '#000000', 'M', AREA), 'stored as sent: the page finds its own line by it')
  const el = JSON.parse(row.design_json).front.elements[0]
  assert.equal(el.artworkId, 15)
  assert.equal(el.key, null)
  // the configurator re-opens the line through its logo file
  const logo = await call(`/api/cart/${row.id}/file/logo`, { headers: { cookie } })
  assert.equal(await logo.text(), 'art')
  assert.ok(!(await add({ ...art, id: 16, image_key: 'logos/a16.png' })).ok, 'a print that is not approved is refused')

  // ── 3. share picture ──────────────────────────────────────────────────────
  const share = await call('/api/files/share/v1/logos/a15.png')
  assert.equal(share.headers.get('content-type'), 'image/jpeg')
  const [draw, out] = JSON.parse(await share.text())
  const p = page.place(1275, 1500, R.front)
  assert.ok(Math.abs(draw.width - 1200 * 0.39 * p.iw) < 3 && draw.top === 222, 'same size and place as on the page')
  assert.ok(Math.abs(draw.left + draw.width / 2 - 1200 * 0.503) < 1)
  assert.equal(out.format, 'image/jpeg')
  assert.ok(await bucket.head('share/v1/logos/a15.png.jpg'))
  assert.equal((await call('/api/files/share/v1/logos/a16.png')).status, 404, 'not approved')
  assert.equal((await call(`/api/files/share/v1/${printKey}`)).status, 404, 'a customer file')
  console.log('design-page-test: ok')
} finally {
  await mf.dispose()
  await rm(scratch, { recursive: true, force: true })
}
