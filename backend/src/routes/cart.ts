import { Hono, type Context } from 'hono'
import { requireAuth } from '../middleware/requireAuth'
import { isGuest } from './guest-auth'
import {
  getCartItems,
  getCartItemById,
  addCartItem,
  updateCartItemQty,
  deleteCartItem,
  clearCart,
  getProductById,
  getUserById,
  getArtworkById,
  firstForeignKey,
  isPhoneVerified,
} from '../db/queries'
import { serveObject } from '../lib/r2'
import { checkVariant } from '../lib/variant'
import { cartSnapshot, priceDesign, DELIVERY_FEE_UZS, PAY_WINDOW_MS } from '../lib/pricing'
import { isRateLimited, TOO_MANY } from '../lib/rateLimit'
import { sendOrderNotification } from '../lib/telegram'
import { isValidMethod, providerConfigured, createPaymentUrl, type PaymentEnvVars } from '../lib/payments'
import { DESIGNER_COMMISSION_PCT } from './designers'
import type { UserEnv } from '../types'
import { findCheckout, checkoutItems, writeCheckout, type CheckoutOrder } from '../lib/order-writer'

// Account-bound cart + multi-item checkout. All routes require a logged-in user.
const router = new Hono<UserEnv>()
router.use('*', requireAuth)

async function checkoutResponse(c: Context<UserEnv>, order: CheckoutOrder, status: 200 | 201) {
  const paymentMethod = isValidMethod(order.payment_method) ? order.payment_method : 'cod'
  const items = await checkoutItems(c.env.DB, order.id)
  const paymentUrl = createPaymentUrl(paymentMethod, { id: order.id, totalPrice: order.total_price }, c.env as unknown as PaymentEnvVars)
  // totalPrice is what the customer pays: items + deliveryFee. The card itself
  // is served only by GET /api/me/orders/:id.
  return c.json({ id: order.id, status: order.status, itemCount: items.length, paymentMethod,
    paymentUrl, totalPrice: order.total_price, deliveryFee: order.delivery_fee,
    payDeadline: order.pay_deadline, items }, status)
}

/**
 * Every marketplace element of a design_json v2 document, with the markup the
 * buyer was shown when it was added (null from clients that did not record it).
 */
function artworkPricesIn(designJson: string): { id: number; price: number | null }[] {
  let d: Record<string, unknown>
  try {
    d = JSON.parse(designJson) as Record<string, unknown>
  } catch {
    return []
  }
  const out: { id: number; price: number | null }[] = []
  for (const view of ['front', 'back']) {
    const v = d[view] as { elements?: { artworkId?: unknown; artworkPrice?: unknown }[] } | undefined
    for (const el of v?.elements ?? []) {
      const id = typeof el.artworkId === 'number' ? el.artworkId : parseInt(String(el.artworkId ?? ''), 10)
      const price = typeof el.artworkPrice === 'number' && Number.isFinite(el.artworkPrice) ? el.artworkPrice : null
      if (Number.isInteger(id) && id > 0) out.push({ id, price })
    }
  }
  return out
}

// GET /api/cart — current user's cart
router.get('/', async (c) => {
  return c.json(await cartSnapshot(c.env.DB, c.get('userId')))
})

// POST /api/cart — add a design to the cart
router.post('/', async (c) => {
  let b: Record<string, unknown>
  try { b = (await c.req.json()) as Record<string, unknown> } catch { return c.json({ error: 'Invalid JSON' }, 400) }

  if (typeof b.designJson !== 'string' || !b.designJson.trim()) {
    return c.json({ error: 'designJson is required' }, 400)
  }

  const productId = typeof b.productId === 'number' ? b.productId : null

  // Proofs are captured while the design is live (here); copied to order_items at checkout.
  const keyField = (v: unknown) => (typeof v === 'string' ? v : null)
  const keys = {
    logo_key: keyField(b.logoKey),
    front_print_key: keyField(b.frontPrintKey),
    back_print_key: keyField(b.backPrintKey),
    front_mockup_key: keyField(b.frontMockupKey),
    back_mockup_key: keyField(b.backMockupKey),
    back_logo_key: keyField(b.backLogoKey),
    model_key: keyField(b.modelKey),
  }
  const variant = await checkVariant(c.env.DB, productId, b.designJson, keys)
  if ('code' in variant) return c.json(variant, 409)
  const price = await priceDesign(c.env.DB, productId, variant.designJson)
  if (!price?.available) return c.json({ error: 'This product is unavailable', code: 'product_unavailable' }, 409)
  const quantity = Math.max(1, Math.min(99, parseInt(String(b.quantity ?? 1), 10) || 1))

  // Only files this user uploaded, or approved marketplace artwork.
  if (await firstForeignKey(c.env.DB, c.get('userId'), Object.values(keys))) {
    return c.json({ error: 'Unknown file reference', code: 'invalid_file_key' }, 400)
  }

  const addedItemId = await addCartItem(c.env.DB, {
    user_id: c.get('userId'),
    product_id: price.productId,
    design_json: variant.designJson,
    unit_price: price.unitPrice,
    quantity,
    ...keys,
  })

  return c.json({ ...await cartSnapshot(c.env.DB, c.get('userId')), addedItemId }, 201)
})

// GET /api/cart/:id — one item (edit-from-cart rehydration)
router.get('/:id{[0-9]+}', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const item = await getCartItemById(c.env.DB, id)
  if (!item || item.user_id !== c.get('userId')) return c.json({ error: 'Not found' }, 404)
  // The slug lets edit-from-cart reopen the same product, even a disabled one.
  const p = item.product_id ? await getProductById(c.env.DB, item.product_id) : null
  const price = await priceDesign(c.env.DB, item.product_id, item.design_json)
  return c.json({ ...item, unit_price: price?.unitPrice ?? 0, unavailable: !price?.available, product_slug: p?.slug ?? null })
})

// GET /api/cart/:id/file/:field — stream the caller's OWN cart-item asset
// (mockup thumbnails in the bag, logo pixels for edit-from-cart rehydration).
// Ownership-checked: the key is read from the caller's row, never from the URL.
const CART_FILE_FIELDS: Record<string, 'front_mockup_key' | 'back_mockup_key' | 'logo_key' | 'back_logo_key'> = {
  'front-mockup': 'front_mockup_key',
  'back-mockup': 'back_mockup_key',
  'logo': 'logo_key',
  'back-logo': 'back_logo_key',
}
router.get('/:id{[0-9]+}/file/:field', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  const field = CART_FILE_FIELDS[c.req.param('field')]
  if (!field) return c.json({ error: 'Unknown field' }, 400)
  const item = await getCartItemById(c.env.DB, id)
  if (!item || item.user_id !== c.get('userId')) return c.json({ error: 'Not found' }, 404)
  const key = item[field]
  if (!key) return c.json({ error: 'No file' }, 404)
  const object = await c.env.LOOM_UPLOADS.get(key)
  if (!object) return c.json({ error: 'Not found' }, 404)
  return serveObject(object, key, 'private, max-age=3600')
})

// PATCH /api/cart/:id — change quantity
router.patch('/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const item = await getCartItemById(c.env.DB, id)
  if (!item || item.user_id !== c.get('userId')) return c.json({ error: 'Not found' }, 404)

  let b: Record<string, unknown>
  try { b = (await c.req.json()) as Record<string, unknown> } catch { return c.json({ error: 'Invalid JSON' }, 400) }
  const quantity = Math.max(1, Math.min(99, parseInt(String(b.quantity ?? 1), 10) || 1))
  await updateCartItemQty(c.env.DB, id, quantity)

  return c.json(await cartSnapshot(c.env.DB, c.get('userId')))
})

// DELETE /api/cart/:id — remove one item
router.delete('/:id', async (c) => {
  const id = parseInt(c.req.param('id'), 10)
  if (Number.isNaN(id)) return c.json({ error: 'Invalid id' }, 400)
  const item = await getCartItemById(c.env.DB, id)
  if (!item || item.user_id !== c.get('userId')) return c.json({ error: 'Not found' }, 404)
  await deleteCartItem(c.env.DB, id)
  return c.json(await cartSnapshot(c.env.DB, c.get('userId')))
})

// DELETE /api/cart — clear the whole cart
router.delete('/', async (c) => {
  await clearCart(c.env.DB, c.get('userId'))
  return c.json({ items: [], total: 0, delivery: 0, payable: 0 })
})

// POST /api/cart/checkout — turn the cart into ONE multi-item order
router.post('/checkout', async (c) => {
  const key = c.req.header('Idempotency-Key') || ''
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(key)) {
    return c.json({ error: 'A valid Idempotency-Key is required', code: 'idempotency_key_required' }, 400)
  }
  const previous = await findCheckout(c.env.DB, c.get('userId'), key)
  if (previous) return checkoutResponse(c, previous, 200)

  if (await isRateLimited(c.env.RATE_LIMIT, `checkout:user:${c.get('userId')}`, 10, 10 * 60)) {
    return c.json(TOO_MANY, 429)
  }
  let b: Record<string, unknown>
  try { b = (await c.req.json()) as Record<string, unknown> } catch { return c.json({ error: 'Invalid JSON' }, 400) }

  // Card prepay ('p2p') or pay on arrival ('cod', LOOM-389); the customer
  // chooses. Nothing falls back to a default: a missing, unknown or
  // unconfigured method is refused before any order is written.
  const paymentMethod = b.paymentMethod
  if (!isValidMethod(paymentMethod) || !providerConfigured(paymentMethod, c.env as unknown as PaymentEnvVars)) {
    return c.json(
      { error: "Bu to'lov usuli hozir mavjud emas. Sahifani yangilang. / Этот способ оплаты сейчас недоступен. Обновите страницу.",
        code: 'payment_method_unavailable' },
      400,
    )
  }

  if (typeof b.customerName !== 'string' || !b.customerName.trim()) {
    return c.json({ error: 'customerName is required' }, 400)
  }
  if (typeof b.customerPhone !== 'string' || !b.customerPhone.trim()) {
    return c.json({ error: 'customerPhone is required' }, 400)
  }
  if (typeof b.recipientPhone === 'string' && b.recipientPhone.trim() && !/^\+?[\d\s()-]{7,20}$/.test(b.recipientPhone.trim())) {
    return c.json({ error: 'recipientPhone is not a phone number', code: 'recipient_phone_invalid' }, 400)
  }

  const sessionId = typeof b.sessionId === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(b.sessionId) ? b.sessionId : null
  if (!sessionId) return c.json({ error: 'A valid sessionId is required', code: 'session_id_required' }, 400)
  const userId = c.get('userId')
  const user = await getUserById(c.env.DB, userId)
  if (user?.status === 'banned') return c.json({ error: 'Your account has been blocked' }, 403)
  // Require a Telegram-verified phone number before an order can be placed.
  // Guests (LOOM-363) order first and confirm later; staff see the order flagged.
  const guest = isGuest(user)
  if (!user || (!guest && !(await isPhoneVerified(c.env.DB, user)))) {
    return c.json({ error: 'Подтвердите номер телефона через Telegram, чтобы оформить заказ.', code: 'phone_not_verified' }, 403)
  }

  const items = await getCartItems(c.env.DB, userId)
  if (!items.length) {
    const existing = await findCheckout(c.env.DB, userId, key)
    if (existing) return checkoutResponse(c, existing, 200)
    return c.json({ error: 'Cart is empty', code: 'cart_empty' }, 400)
  }

  for (const it of items) {
    // A cart freezes its displayed unit price. Refuse stale artwork pricing
    // before writing any order so its designer share cannot use a newer price.
    // The markup recorded on the element is what the unit price was built
    // from; older clients record none, so the row's age decides for them.
    for (const { id: artworkId, price } of artworkPricesIn(it.design_json)) {
      const art = await getArtworkById(c.env.DB, artworkId)
      if (!art) continue
      if (price === null ? art.price_updated_at > it.created_at : price !== art.markup) {
        return c.json({
          error: 'Цена дизайна изменилась. Удалите эту вещь из корзины и добавьте её заново, чтобы увидеть новую цену.',
          code: 'artwork_price_changed',
          itemId: it.id,
          artworkId: art.id,
          // Title and markup are public only once the artwork is approved.
          ...(art.status === 'approved' ? { artworkTitle: art.title, currentPrice: art.markup } : {}),
        }, 409)
      }
    }
  }
  const snapshot = await cartSnapshot(c.env.DB, userId)
  if (!snapshot.items.length) {
    const existing = await findCheckout(c.env.DB, userId, key)
    if (existing) return checkoutResponse(c, existing, 200)
    return c.json({ error: 'The cart changed. Review it and try again.', code: 'cart_changed' }, 409)
  }
  items.splice(0, items.length, ...snapshot.items)
  for (const it of items) {
    const variant = await checkVariant(c.env.DB, it.product_id ?? null, it.design_json, it)
    if ('code' in variant) return c.json({ ...variant, itemId: it.id }, 409)
    it.design_json = variant.designJson // the order item records the colour as sold (LOOM-220)
  }
  if (snapshot.priceChanged) return c.json({ ...snapshot, code: 'price_changed', error: 'Prices updated. Review the new total before ordering.' }, 409)
  const total = snapshot.total
  // Free text is size-capped: it is stored and shown to staff.
  const customerName = (b.customerName as string).trim().slice(0, 120)
  const customerPhone = (b.customerPhone as string).trim().slice(0, 32)
  const address = typeof b.address === 'string' ? b.address.trim().slice(0, 500) : null
  const comment = typeof b.comment === 'string' ? b.comment.trim().slice(0, 1000) : null
  // Recipient (LOOM-389): empty means the buyer receives it. Gift note only on a gift.
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
  const recipientName = text(b.recipientName, 120)
  const recipientPhone = text(b.recipientPhone, 32)
  const isGift = b.isGift === true
  const giftNote = isGift ? text(b.giftNote, 300) : null

  // Structured coordinates (migration 0011). `coordinates` stays mirrored for
  // backward compat with older admin builds.
  const lat = typeof b.addressLat === 'number' && isFinite(b.addressLat) ? b.addressLat : null
  const lng = typeof b.addressLng === 'number' && isFinite(b.addressLng) ? b.addressLng : null
  const coordinates =
    lat != null && lng != null
      ? `${lat.toFixed(6)}, ${lng.toFixed(6)}`
      : typeof b.coordinates === 'string' ? b.coordinates.trim() : null
  // {entrance, apartment, floor, intercom, note} — free-form, size-capped
  let addressDetails: string | null = null
  if (b.addressDetails && typeof b.addressDetails === 'object') {
    const s = JSON.stringify(b.addressDetails)
    if (s.length <= 1000) addressDetails = s
  }

  const written = await writeCheckout(c.env.DB, { userId, key, sessionId, platform: b.platform === 'app' ? 'app' : 'web', items, total,
    deliveryFee: DELIVERY_FEE_UZS,
    // Pay on arrival has no pay window: the timeout sweep (lib/prepay.ts) only touches 'p2p'.
    payDeadline: paymentMethod === 'cod' ? null : Date.now() + PAY_WINDOW_MS,
    customerName, customerPhone, address, coordinates, comment, paymentMethod,
    lat, lng, addressDetails, commission: DESIGNER_COMMISSION_PCT,
    recipientName, recipientPhone, isGift, giftNote })
  if (!written.order) {
    return c.json({ ...await cartSnapshot(c.env.DB, userId), code: 'cart_changed', error: 'The cart changed. Review it and try again.' }, 409)
  }
  const orderId = written.order.id

  // Telegram notification (non-blocking)
  if (written.created && c.env.TELEGRAM_BOT_TOKEN && c.env.TELEGRAM_CHAT_ID) {
    const totalQty = items.reduce((s, i) => s + i.quantity, 0)
    c.executionCtx.waitUntil(
      sendOrderNotification(c.env.TELEGRAM_BOT_TOKEN, c.env.TELEGRAM_CHAT_ID, {
        id: orderId,
        customerName,
        customerPhone,
        address,
        coordinates,
        comment,
        totalPrice: written.order.total_price,
        designJson: `Корзина: ${items.length} позиц., ${totalQty} шт.`,
        productName: `Заказ из корзины (${items.length})`,
        unverified: guest,
        paymentMethod,
        recipientName,
        recipientPhone,
        isGift,
        giftNote,
      }),
    )
  }

  return checkoutResponse(c, written.order, written.created ? 201 : 200)
})

export default router
