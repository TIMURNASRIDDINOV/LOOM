// Run: node backend/scripts/pay-on-arrival-test.mjs
// LOOM-389 pay on arrival ('cod') next to card prepay ('p2p'): real Worker
// routes on an ephemeral local D1 / R2 / KV. Telegram is stubbed.
// Never connects to remote bindings.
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
const { Miniflare, Response } = require('miniflare')
const scratch = await mkdtemp(join(tmpdir(), 'loom-cod-'))
const secret = 'local-cod-test-only'
const STAFF_CHAT = '-100778'
function token(id, role = 'user') {
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const raw = `${encode({ alg: 'HS256' })}.${encode({ sub: String(id), role, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 })}`
  return `${raw}.${createHmac('sha256', secret).update(raw).digest('base64url')}`
}
await build({ entryPoints: [join(root, 'src/index.ts')], outfile: join(scratch, 'worker.mjs'), bundle: true, format: 'esm', platform: 'browser', target: 'es2022' })

const telegram = []
const options = (cod) => ({ modules: true, modulesRoot: scratch, scriptPath: join(scratch, 'worker.mjs'),
  compatibilityDate: '2024-09-23', cf: false, d1Databases: ['DB'], r2Buckets: ['LOOM_UPLOADS', 'LOOM_MODELS'], kvNamespaces: ['RATE_LIMIT'],
  bindings: { JWT_SECRET: secret, ENVIRONMENT: 'test', TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_CHAT_ID: STAFF_CHAT, BOT_USERNAME: '',
    P2P_CARD_NUMBER: '8600 0000 0000 0000', P2P_CARD_HOLDER: 'TEST HOLDER', ...(cod ? { COD_ENABLED: 'true' } : {}) },
  outboundService: async (request) => {
    telegram.push(await request.json().catch(() => ({})))
    return Response.json({ ok: true, result: { message_id: telegram.length } })
  } })
const mf = new Miniflare(options(true))

let checks = 0
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++ }
const user = (id) => ({ Authorization: `Bearer ${token(id)}` })
const admin = (id) => ({ Cookie: `admin_token=${token(id, 'admin')}` })
async function call(method, path, { status = 200, headers = {}, body } = {}) {
  const init = { method, headers: { ...headers } }
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers['Content-Type'] = 'application/json' }
  const res = await mf.dispatchFetch(`http://localhost${path}`, init)
  const data = await res.json().catch(() => null)
  assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`)
  checks++
  return data
}
async function until(probe, message) {
  for (let i = 0; i < 100; i++) { if (await probe()) return; await new Promise((r) => setTimeout(r, 10)) }
  assert.fail(message)
}

try {
  const db = await mf.getD1Database('DB')
  for (const file of (await readdir(join(root, 'migrations'))).filter((n) => n.endsWith('.sql')).sort()) {
    const sql = (await readFile(join(root, 'migrations', file), 'utf8')).replace(/--[^\n]*/g, '')
    for (const statement of sql.split(';').map((s) => s.trim()).filter(Boolean)) await db.prepare(statement).run()
  }
  await db.prepare("INSERT INTO users (id,email,password_hash,created_at,telegram_user_id) VALUES (1,'buyer@loom.test','unused',1,111),(2,'other@loom.test','unused',1,222)").run()
  await db.prepare('DELETE FROM admins').run()
  await db.prepare("INSERT INTO admins (id,email,password_hash,role,created_at) VALUES (1,'owner@loom.test','unused','owner',1),(2,'staff@loom.test','unused','staff',1)").run()
  await db.prepare("INSERT INTO admin_permissions (admin_id,capability,granted,updated_at) VALUES (2,'orders.approve',0,1),(2,'orders.status',1,1),(2,'orders.view',1,1)").run()
  await db.prepare("INSERT INTO products (id,slug,name_ru,price,active,created_at,updated_at) VALUES (1001,'cod-test','QA',100000,1,1,1)").run()
  const row = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first()
  const orderCount = async () => (await db.prepare('SELECT COUNT(*) AS n FROM orders').first()).n
  const design = JSON.stringify({ size: 'M', shirtColor: '#FFFFFF' })
  const buyer = { customerName: 'QA Buyer', customerPhone: '+998900000000', sessionId: 'web-cod' }
  const addToBag = (uid = 1) => call('POST', '/api/cart', { status: 201, headers: user(uid), body: { productId: 1001, designJson: design } })

  eq((await call('GET', '/api/payments/methods')).cod, true, 'pay on arrival is offered')

  // ── Unknown methods are still refused before any order is written ──
  await addToBag()
  for (const paymentMethod of ['cash', 'COD', '', undefined, null, ['cod']]) {
    eq((await call('POST', '/api/cart/checkout', { status: 400, headers: { ...user(1), 'Idempotency-Key': `bad-method-${checks}` },
      body: { ...buyer, paymentMethod } })).code, 'payment_method_unavailable')
  }
  eq(await orderCount(), 0)

  // ── COD checkout: server prices win, no pay window, recipient + gift stored ──
  const key = { ...user(1), 'Idempotency-Key': 'cod-first-0001' }
  const body = { ...buyer, paymentMethod: 'cod', totalPrice: 1, total: 1, deliveryFee: 0, payDeadline: 9e15, unitPrice: 1,
    recipientName: '  Gift Receiver  ', recipientPhone: '+998911111111', isGift: true, giftNote: 'Happy birthday' }
  const placed = await call('POST', '/api/cart/checkout', { status: 201, headers: key, body })
  eq([placed.paymentMethod, placed.totalPrice, placed.deliveryFee, placed.payDeadline, placed.paymentUrl], ['cod', 130000, 30000, null, null])
  eq((await call('POST', '/api/cart/checkout', { headers: key, body })).id, placed.id, 'idempotent retry returns the same order')
  eq((await call('POST', '/api/cart/checkout', { headers: key, body: { ...body, paymentMethod: 'p2p' } })).paymentMethod, 'cod', 'a retry cannot switch the method')
  eq(await orderCount(), 1)
  const id = placed.id
  let o = await row(id)
  eq([o.total_price, o.delivery_fee, o.payment_method, o.payment_status, o.status, o.pay_deadline],
    [130000, 30000, 'cod', 'unpaid', 'new', null])
  eq([o.recipient_name, o.recipient_phone, o.is_gift, o.gift_note], ['Gift Receiver', '+998911111111', 1, 'Happy birthday'])
  await until(() => telegram.some((m) => String(m.text).includes(`#${id}`)), 'staff got the order')
  const staffMsg = String(telegram.find((m) => String(m.text).includes(`#${id}`)).text)
  eq([staffMsg.includes('при получении'), staffMsg.includes('Gift Receiver'), staffMsg.includes('Happy birthday')], [true, true, true])

  // ── The customer has nothing to pay online: no card, no receipt, no "paid" ──
  const view = await call('GET', `/api/me/orders/${id}`, { headers: user(1) })
  eq([view.card, view.order.payment_method, view.order.is_gift], [null, 'cod', 1])
  eq((await call('POST', `/api/me/orders/${id}/paid`, { status: 409, headers: user(1) })).code, 'order_not_payable')
  // The payment timeout never cancels it.
  await db.prepare('UPDATE orders SET created_at = 1 WHERE id = ?').bind(id).run()
  await call('GET', '/api/me/orders', { headers: user(1) })
  eq((await row(id)).status, 'new', 'no 30-minute window')

  // ── Staff confirm before printing ──
  await db.prepare('UPDATE orders SET proof_approved_at = 1 WHERE id = ?').bind(id).run()
  const status = (s, code) => call('PATCH', `/api/admin/orders/${id}/status`, { status: code ? 409 : 200, headers: admin(1), body: { status: s } })
  eq((await status('producing', true)).code, 'order_not_confirmed')
  eq((await status('shipped', true)).code, 'order_not_confirmed')
  await status('confirmed')
  await status('producing')

  // ── Cash received: only once it is out, only for cod, only with orders.approve ──
  const pay = (pid, opts = {}) => call('POST', `/api/admin/orders/${pid}/payment`, { headers: admin(1), body: { action: 'cash_received' }, ...opts })
  eq((await pay(id, { status: 409 })).code, 'cash_not_allowed', 'not yet shipped')
  await status('shipped')
  await pay(id, { status: 403, headers: admin(2) })
  eq(await pay(id), { ok: true, payment_status: 'paid', status: 'shipped' })
  eq((await pay(id)).already, true, 'repeat changes nothing')
  o = await row(id)
  eq([o.payment_status, o.pay_checked_by, typeof o.paid_at], ['paid', 1, 'number'])
  const logs = async (lid) => (await db.prepare("SELECT old_status, new_status, changed_by, note FROM order_status_log WHERE order_id = ? AND note = 'cash_received'").bind(lid).all()).results
  eq(await logs(id), [{ old_status: 'shipped', new_status: 'shipped', changed_by: 1, note: 'cash_received' }], 'one log row, none for the repeat')

  // ── A refunded order never turns back into paid ──
  await db.prepare("UPDATE orders SET payment_status = 'refunded' WHERE id = ?").bind(id).run()
  eq((await pay(id, { status: 409 })).code, 'cash_not_allowed', 'refunded stays refunded')
  eq([(await row(id)).payment_status, (await logs(id)).length], ['refunded', 1])
  await db.prepare("UPDATE orders SET payment_status = 'paid' WHERE id = ?").bind(id).run()

  // ── A recipient phone that is not a phone number is refused (user 2: the checkout rate limit is per user) ──
  await addToBag()
  for (const recipientPhone of ['abc', '12', '+998 90 <b>', '1'.repeat(25)]) {
    eq((await call('POST', '/api/cart/checkout', { status: 400, headers: { ...user(2), 'Idempotency-Key': `bad-rec-${checks}` },
      body: { ...buyer, paymentMethod: 'cod', recipientName: 'R', recipientPhone } })).code, 'recipient_phone_invalid')
  }
  eq(await orderCount(), 1)

  // ── An unconfirmed cod order is not revenue; a confirmed one is ──
  const revenue = async () => (await call('GET', '/api/admin/stats', { headers: admin(1) })).revenueLast30Days
  const fresh = await call('POST', '/api/cart/checkout', { status: 201, headers: { ...user(1), 'Idempotency-Key': 'cod-second-01' },
    body: { ...buyer, paymentMethod: 'cod' } })
  await db.prepare('UPDATE orders SET created_at = ? WHERE id = ?').bind(Date.now(), id).run() // back inside the 30 days
  const before = await revenue()
  eq(before, 130000, 'only the confirmed cod order counts')
  await call('PATCH', `/api/admin/orders/${fresh.id}/status`, { headers: admin(1), body: { status: 'confirmed' } })
  eq(await revenue(), before + 130000)

  // ── Card prepay is unchanged: window, gate, and no cash_received ──
  await addToBag()
  const card = await call('POST', '/api/cart/checkout', { status: 201, headers: { ...user(1), 'Idempotency-Key': 'card-0001' },
    body: { ...buyer, paymentMethod: 'p2p', recipientName: '', isGift: 'yes', giftNote: 'ignored' } })
  eq([card.paymentMethod, card.totalPrice, typeof card.payDeadline], ['p2p', 130000, 'number'])
  o = await row(card.id)
  eq([o.recipient_name, o.recipient_phone, o.is_gift, o.gift_note], [null, null, 0, null], 'blank recipient = buyer; gift only on true')
  await db.prepare("UPDATE orders SET status = 'shipped' WHERE id = ?").bind(card.id).run()
  eq((await pay(card.id, { status: 409 })).code, 'cash_not_allowed')
  eq((await row(card.id)).payment_status, 'unpaid')
  await call('POST', `/api/admin/orders/${card.id}/payment`, { status: 400, headers: admin(1), body: { action: 'mark_paid' } })

  // ── COD_ENABLED unset: no new cod orders; existing ones still go through ──
  await mf.setOptions(options(false))
  const off = await mf.getD1Database('DB')
  eq((await off.prepare('SELECT COUNT(*) AS n FROM orders').first()).n, 3, 'orders survive the restart')
  eq((await call('GET', '/api/payments/methods')).cod, false, 'flag off')
  eq((await call('POST', '/api/cart/checkout', { status: 400, headers: { ...user(2), 'Idempotency-Key': 'cod-off-0001' },
    body: { ...buyer, paymentMethod: 'cod' } })).code, 'payment_method_unavailable')
  eq((await off.prepare('SELECT COUNT(*) AS n FROM orders').first()).n, 3, 'no order written')
  await off.prepare('UPDATE orders SET proof_approved_at = 1 WHERE id = ?').bind(fresh.id).run()
  for (const s of ['producing', 'shipped']) await call('PATCH', `/api/admin/orders/${fresh.id}/status`, { headers: admin(1), body: { status: s } })
  eq(await pay(fresh.id), { ok: true, payment_status: 'paid', status: 'shipped' }, 'cash_received works with the flag off')

  console.log(`PASS: ${checks} pay-on-arrival checks`)
} finally {
  await mf.dispose()
  await rm(scratch, { recursive: true, force: true })
}
