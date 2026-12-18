// All D1 queries via prepared statements — no string concatenation

import type { Product, User, Admin, Order, OrderStatusLog, AuthSession, NotificationSent } from './schema'

// ─── safeQuery helper ─────────────────────────────────────────────────────────
// Wraps every D1 call so errors are logged with context before re-throwing.

async function safeQuery<T>(label: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[DB Error] ${label}:`, msg)
    throw new Error(`Database error in ${label}`)
  }
}

// ─── Products ────────────────────────────────────────────────────────────────

export async function getActiveProducts(db: D1Database): Promise<Product[]> {
  return safeQuery('getActiveProducts', async () => {
    const { results } = await db
      .prepare('SELECT * FROM products WHERE active = 1 ORDER BY display_order ASC, id ASC')
      .all<Product>()
    return results
  })
}

export async function getProductById(db: D1Database, id: number): Promise<Product | null> {
  return safeQuery('getProductById', () =>
    db.prepare('SELECT * FROM products WHERE id = ?').bind(id).first<Product>(),
  )
}

// ─── Users ───────────────────────────────────────────────────────────────────

export async function getUserByEmail(db: D1Database, email: string): Promise<User | null> {
  return safeQuery('getUserByEmail', () =>
    db.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<User>(),
  )
}

export async function getUserById(db: D1Database, id: number): Promise<User | null> {
  return safeQuery('getUserById', () =>
    db.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<User>(),
  )
}

export async function createUser(
  db: D1Database,
  params: { email: string; password_hash: string; name: string | null; phone: string | null },
): Promise<number> {
  return safeQuery('createUser', async () => {
    const result = await db
      .prepare(
        'INSERT INTO users (email, password_hash, name, phone, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(params.email, params.password_hash, params.name, params.phone, Date.now())
      .run()
    return Number(result.meta.last_row_id)
  })
}

// ─── Admins ──────────────────────────────────────────────────────────────────

export async function getAdminByEmail(db: D1Database, email: string): Promise<Admin | null> {
  return safeQuery('getAdminByEmail', () =>
    db.prepare('SELECT * FROM admins WHERE email = ?').bind(email).first<Admin>(),
  )
}

export async function getAdminById(db: D1Database, id: number): Promise<Admin | null> {
  return safeQuery('getAdminById', () =>
    db.prepare('SELECT * FROM admins WHERE id = ?').bind(id).first<Admin>(),
  )
}

export async function countAdmins(db: D1Database): Promise<number> {
  return safeQuery('countAdmins', async () => {
    const row = await db.prepare('SELECT COUNT(*) as c FROM admins').first<{ c: number }>()
    return row?.c ?? 0
  })
}

export async function createAdmin(
  db: D1Database,
  params: { email: string; password_hash: string; role?: string },
): Promise<number> {
  return safeQuery('createAdmin', async () => {
    const result = await db
      .prepare('INSERT INTO admins (email, password_hash, created_at, role) VALUES (?, ?, ?, ?)')
      .bind(params.email, params.password_hash, Date.now(), params.role ?? 'staff')
      .run()
    return Number(result.meta.last_row_id)
  })
}

// Disabled admins (migration 0033) are left out. SELECT * so this keeps
// working before 0033 adds the column.
export async function listAdmins(db: D1Database): Promise<Array<{ id: number; email: string; role: string; created_at: number }>> {
  return safeQuery('listAdmins', async () => {
    const res = await db.prepare('SELECT * FROM admins ORDER BY created_at ASC').all<Admin>()
    return (res.results ?? [])
      .filter((a) => !a.disabled_at)
      .map((a) => ({ id: a.id, email: a.email, role: a.role ?? 'staff', created_at: a.created_at }))
  })
}

export async function updateAdminRole(db: D1Database, id: number, role: string): Promise<void> {
  return safeQuery('updateAdminRole', async () => {
    await db.prepare('UPDATE admins SET role = ? WHERE id = ?').bind(role, id).run()
  })
}

/**
 * Remove an admin. An admin with history (status changes, approvals, reviews,
 * Instagram posts, payment checks, messages…) is disabled instead, so that
 * history keeps its author: 'disabled'. 'needs_migration' when that is needed
 * but migration 0033 (admins.disabled_at) is not applied yet.
 */
export async function deleteAdmin(db: D1Database, id: number): Promise<'deleted' | 'disabled' | 'needs_migration'> {
  // Columns without a foreign key: DELETE would succeed and lose the author.
  const soft = await db
    .prepare(
      `SELECT EXISTS(SELECT 1 FROM orders WHERE pay_checked_by = ?1)
           OR EXISTS(SELECT 1 FROM notifications_sent WHERE sent_by_admin_id = ?1) AS used`,
    )
    .bind(id)
    .first<{ used: number }>()
  if (!soft?.used) {
    try {
      await db.prepare('DELETE FROM admins WHERE id = ?').bind(id).run()
      return 'deleted'
    } catch (err) {
      if (!String(err).includes('FOREIGN KEY')) throw err
    }
  }
  try {
    await db
      .prepare('UPDATE admins SET disabled_at = ?, tokens_valid_after = ? WHERE id = ?')
      .bind(Date.now(), nowSec(), id)
      .run()
    return 'disabled'
  } catch (err) {
    if (String(err).includes('no such column')) return 'needs_migration'
    throw err
  }
}

/** Give a disabled admin's row back to a re-added account. */
export async function reenableAdmin(db: D1Database, id: number, passwordHash: string, role: string): Promise<void> {
  return safeQuery('reenableAdmin', async () => {
    await db.batch([
      db.prepare('UPDATE admins SET disabled_at = NULL, password_hash = ?, role = ?, tokens_valid_after = ? WHERE id = ?')
        .bind(passwordHash, role, nowSec(), id),
      db.prepare('DELETE FROM admin_permissions WHERE admin_id = ?').bind(id),
    ])
  })
}

export async function countAdminsByRole(db: D1Database, role: string): Promise<number> {
  return safeQuery('countAdminsByRole', async () => {
    const r = await db.prepare('SELECT COUNT(*) as c FROM admins WHERE role = ?').bind(role).first<{ c: number }>()
    return r?.c ?? 0
  }) as Promise<number>
}

// ─── Admin capability overrides (migration 0015) ─────────────────────────────
// Deviations from the role preset, keyed by capability. See lib/permissions.ts
// for how these combine with the preset into an effective capability set.

export async function listAdminPermissions(
  db: D1Database,
  adminId: number,
): Promise<Record<string, boolean>> {
  return safeQuery('listAdminPermissions', async () => {
    const res = await db
      .prepare('SELECT capability, granted FROM admin_permissions WHERE admin_id = ?')
      .bind(adminId)
      .all<{ capability: string; granted: number }>()
    const out: Record<string, boolean> = {}
    for (const row of res.results ?? []) out[row.capability] = row.granted === 1
    return out
  })
}

// One query for the whole team, so the roster does not fan out into N reads.
export async function listAllAdminPermissions(
  db: D1Database,
): Promise<Record<number, Record<string, boolean>>> {
  return safeQuery('listAllAdminPermissions', async () => {
    const res = await db
      .prepare('SELECT admin_id, capability, granted FROM admin_permissions')
      .all<{ admin_id: number; capability: string; granted: number }>()
    const out: Record<number, Record<string, boolean>> = {}
    for (const row of res.results ?? []) {
      ;(out[row.admin_id] ??= {})[row.capability] = row.granted === 1
    }
    return out
  })
}

export async function setAdminPermission(
  db: D1Database,
  params: { adminId: number; capability: string; granted: boolean; updatedBy: number },
): Promise<void> {
  return safeQuery('setAdminPermission', async () => {
    await db
      .prepare(
        `INSERT INTO admin_permissions (admin_id, capability, granted, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(admin_id, capability)
         DO UPDATE SET granted = excluded.granted, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      )
      .bind(params.adminId, params.capability, params.granted ? 1 : 0, Date.now(), params.updatedBy)
      .run()
  })
}

// Drop the override so the capability falls back to the role preset.
export async function clearAdminPermission(
  db: D1Database,
  adminId: number,
  capability: string,
): Promise<void> {
  return safeQuery('clearAdminPermission', async () => {
    await db
      .prepare('DELETE FROM admin_permissions WHERE admin_id = ? AND capability = ?')
      .bind(adminId, capability)
      .run()
  })
}

// Role changes rebase the admin onto a new preset; stale overrides from the old
// role would silently follow them across, so they are dropped.
export async function clearAllAdminPermissions(db: D1Database, adminId: number): Promise<void> {
  return safeQuery('clearAllAdminPermissions', async () => {
    await db.prepare('DELETE FROM admin_permissions WHERE admin_id = ?').bind(adminId).run()
  })
}

export async function updateUserProfile(
  db: D1Database,
  id: number,
  params: { name?: string | null; phone?: string | null; email?: string | null; first_name?: string | null; last_name?: string | null; location_preset?: string | null; notify_orders?: number; notify_promo?: number },
): Promise<void> {
  return safeQuery('updateUserProfile', async () => {
    const sets: string[] = []
    const vals: (string | number | null)[] = []
    if ('name' in params) { sets.push('name = ?'); vals.push(params.name ?? null) }
    if ('email' in params) { sets.push('email = ?'); vals.push(params.email ?? null) }
    if ('phone' in params) { sets.push('phone = ?'); vals.push(params.phone ?? null) }
    if ('first_name' in params) { sets.push('first_name = ?'); vals.push(params.first_name ?? null) }
    if ('last_name' in params) { sets.push('last_name = ?'); vals.push(params.last_name ?? null) }
    if ('location_preset' in params) { sets.push('location_preset = ?'); vals.push(params.location_preset ?? null) }
    // 0019: the notification switches finally write somewhere the sender reads.
    if ('notify_orders' in params) { sets.push('notify_orders = ?'); vals.push(params.notify_orders ? 1 : 0) }
    if ('notify_promo' in params) { sets.push('notify_promo = ?'); vals.push(params.notify_promo ? 1 : 0) }
    if (!sets.length) return
    vals.push(id)
    await db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run()
  })
}

export async function updateUserPassword(
  db: D1Database,
  id: number,
  passwordHash: string,
): Promise<void> {
  // A new password signs out every existing session.
  return safeQuery('updateUserPassword', async () => {
    await db
      .prepare('UPDATE users SET password_hash = ?, tokens_valid_after = ? WHERE id = ?')
      .bind(passwordHash, nowSec(), id)
      .run()
  })
}

const nowSec = () => Math.floor(Date.now() / 1000)

/** Reject every token issued to this user before now (logout, sign-out-everywhere). */
export async function revokeUserTokens(db: D1Database, id: number): Promise<void> {
  return safeQuery('revokeUserTokens', async () => {
    await db.prepare('UPDATE users SET tokens_valid_after = ? WHERE id = ?').bind(nowSec(), id).run()
  })
}

export async function revokeAdminTokens(db: D1Database, id: number): Promise<void> {
  return safeQuery('revokeAdminTokens', async () => {
    await db.prepare('UPDATE admins SET tokens_valid_after = ? WHERE id = ?').bind(nowSec(), id).run()
  })
}

// ─── Upload ownership (migration 0021) ──────────────────────────────────────

export async function recordUpload(db: D1Database, key: string, userId: number): Promise<void> {
  return safeQuery('recordUpload', async () => {
    await db
      .prepare('INSERT INTO uploads (key, user_id, created_at) VALUES (?, ?, ?)')
      .bind(key, userId, Date.now())
      .run()
  })
}

export async function isOwnUpload(db: D1Database, key: string, userId: number): Promise<boolean> {
  return safeQuery('isOwnUpload', async () => {
    const row = await db
      .prepare('SELECT 1 AS ok FROM uploads WHERE key = ? AND user_id = ?')
      .bind(key, userId)
      .first<{ ok: number }>()
    return !!row
  })
}

/** Is `key` the file of an artwork row (approved only, unless anyStatus)? */
export async function isArtworkKey(db: D1Database, key: string, anyStatus = false): Promise<boolean> {
  return safeQuery('isArtworkKey', async () => {
    const row = await db
      .prepare(
        `SELECT 1 AS ok FROM artworks WHERE image_key = ?${anyStatus ? '' : " AND status = 'approved'"} LIMIT 1`,
      )
      .bind(key)
      .first<{ ok: number }>()
    return !!row
  })
}

/**
 * The first key in `keys` the user may NOT attach to their cart or order, or
 * null when all are fine. Allowed: files the user uploaded, and approved
 * marketplace artwork (a buyer prints the designer's file).
 */
export async function firstForeignKey(
  db: D1Database,
  userId: number,
  keys: (string | null | undefined)[],
): Promise<string | null> {
  for (const key of keys) {
    if (!key) continue
    if (await isOwnUpload(db, key, userId)) continue
    if (await isArtworkKey(db, key)) continue
    return key
  }
  return null
}


export async function getUserOrderStats(
  db: D1Database,
  userId: number,
): Promise<{ order_count: number; total_spent: number }> {
  const row = await db
    .prepare(
      "SELECT COUNT(*) as order_count, COALESCE(SUM(total_price),0) as total_spent FROM orders WHERE user_id = ? AND status != 'cancelled'",
    )
    .bind(userId)
    .first<{ order_count: number; total_spent: number }>()
  return row ?? { order_count: 0, total_spent: 0 }
}



export async function updateAdminPassword(
  db: D1Database,
  email: string,
  passwordHash: string,
): Promise<void> {
  return safeQuery('updateAdminPassword', async () => {
    await db
      .prepare('UPDATE admins SET password_hash = ? WHERE email = ?')
      .bind(passwordHash, email)
      .run()
  })
}

// ─── Orders ──────────────────────────────────────────────────────────────────

export async function createOrder(
  db: D1Database,
  params: {
    user_id: number | null
    product_id: number | null
    customer_name: string
    customer_phone: string
    address: string | null
    coordinates: string | null
    comment: string | null
    design_json: string
    logo_key: string | null
    total_price: number
    // Migration 0009 — optional production proofs / print artwork
    front_print_key?: string | null
    back_print_key?: string | null
    front_mockup_key?: string | null
    back_mockup_key?: string | null
    back_logo_key?: string | null
    // Migration 0010 — interactive 3D review model
    model_key?: string | null
    // Migration 0011 — payment + structured address
    payment_method?: string | null
    address_lat?: number | null
    address_lng?: number | null
    address_details?: string | null
  },
): Promise<number> {
  return safeQuery('createOrder', async () => {
    const now = Date.now()
    const result = await db
      .prepare(
        `INSERT INTO orders
           (user_id, product_id, customer_name, customer_phone, address, coordinates,
            comment, design_json, logo_key, total_price, status, created_at, updated_at,
            front_print_key, back_print_key, front_mockup_key, back_mockup_key, back_logo_key, model_key,
            payment_method, address_lat, address_lng, address_details)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        params.user_id,
        params.product_id,
        params.customer_name,
        params.customer_phone,
        params.address,
        params.coordinates,
        params.comment,
        params.design_json,
        params.logo_key,
        params.total_price,
        now,
        now,
        params.front_print_key ?? null,
        params.back_print_key ?? null,
        params.front_mockup_key ?? null,
        params.back_mockup_key ?? null,
        params.back_logo_key ?? null,
        params.model_key ?? null,
        params.payment_method ?? 'cod',
        params.address_lat ?? null,
        params.address_lng ?? null,
        params.address_details ?? null,
      )
      .run()
    return Number(result.meta.last_row_id)
  })
}

// Migration 0011 — flip payment state independently of fulfillment status.
// Called by payment-provider webhooks (see routes/payments.ts).
export async function setOrderPaymentStatus(
  db: D1Database,
  orderId: number,
  status: 'unpaid' | 'pending' | 'paid' | 'refunded' | 'failed',
  providerRef?: string | null,
): Promise<void> {
  return safeQuery('setOrderPaymentStatus', async () => {
    await db
      .prepare(
        `UPDATE orders SET payment_status = ?, payment_provider_ref = COALESCE(?, payment_provider_ref),
           paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END, updated_at = ? WHERE id = ?`,
      )
      .bind(status, providerRef ?? null, status, Date.now(), Date.now(), orderId)
      .run()
  })
}

// Mark an order's design proof as approved/cleared for production (migration 0009).
export async function setOrderProofApproval(
  db: D1Database,
  id: number,
  adminId: number | null,
): Promise<void> {
  return safeQuery('setOrderProofApproval', async () => {
    await db
      .prepare('UPDATE orders SET proof_approved_at = ?, proof_approved_by = ?, updated_at = ? WHERE id = ?')
      .bind(adminId == null ? null : Date.now(), adminId, Date.now(), id)
      .run()
  })
}

export async function getOrderById(db: D1Database, id: number): Promise<Order | null> {
  return safeQuery('getOrderById', () =>
    db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Order>(),
  )
}

export async function getOrdersByUserId(
  db: D1Database,
  userId: number,
  page = 1,
  limit = 20,
): Promise<{ orders: Order[]; total: number }> {
  return safeQuery('getOrdersByUserId', async () => {
    const offset = (page - 1) * limit
    const countRow = await db
      .prepare('SELECT COUNT(*) as c FROM orders WHERE user_id = ?')
      .bind(userId)
      .first<{ c: number }>()
    const total = countRow?.c ?? 0
    const { results } = await db
      .prepare(
        'SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
      )
      .bind(userId, limit, offset)
      .all<Order>()
    return { orders: results, total }
  })
}

export interface AdminOrderRow extends Order {
  product_name_ru: string | null
  product_slug: string | null
}

export interface AdminOrdersFilter {
  status?: string
  page: number
  limit: number
  q?: string
}

/** The digits of a search term, when it has at least 3 of them (a phone search). */
function phoneDigits(q: string): string | null {
  const d = q.replace(/\D/g, '')
  return d.length >= 3 ? d : null
}

/** SQL for a phone column with spaces, dashes, brackets and '+' removed. */
const digitsOnlySql = (col: string) =>
  `REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '')`

export async function getAdminOrders(
  db: D1Database,
  filter: AdminOrdersFilter,
): Promise<{ orders: AdminOrderRow[]; total: number }> {
  return safeQuery('getAdminOrders', async () => {
    const offset = (filter.page - 1) * filter.limit
    const conditions: string[] = []
    const params: (string | number | null)[] = []

    if (filter.status) {
      conditions.push('o.status = ?')
      params.push(filter.status)
    }
    if (filter.q) {
      const digits = phoneDigits(filter.q)
      conditions.push(`(o.customer_name LIKE ? OR o.customer_phone LIKE ?${digits ? ` OR ${digitsOnlySql('o.customer_phone')} LIKE ?` : ''})`)
      params.push(`%${filter.q}%`, `%${filter.q}%`, ...(digits ? [`%${digits}%`] : []))
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

    const countRow = await db
      .prepare(`SELECT COUNT(*) as c FROM orders o ${where}`)
      .bind(...params)
      .first<{ c: number }>()

    const total = countRow?.c ?? 0

    const { results } = await db
      .prepare(
        `SELECT o.*, p.name_ru as product_name_ru, p.slug as product_slug
         FROM orders o
         LEFT JOIN products p ON o.product_id = p.id
         ${where}
         ORDER BY o.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, filter.limit, offset)
      .all<AdminOrderRow>()

    return { orders: results, total }
  })
}

export async function getOrderStatusLog(
  db: D1Database,
  orderId: number,
): Promise<OrderStatusLog[]> {
  return safeQuery('getOrderStatusLog', async () => {
    const { results } = await db
      .prepare('SELECT * FROM order_status_log WHERE order_id = ? ORDER BY changed_at ASC')
      .bind(orderId)
      .all<OrderStatusLog>()
    return results
  })
}

export async function updateOrderStatus(
  db: D1Database,
  id: number,
  status: string,
): Promise<void> {
  return safeQuery('updateOrderStatus', async () => {
    await db
      .prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .bind(status, Date.now(), id)
      .run()
  })
}

// ─── Products (admin) ─────────────────────────────────────────────────────────

export async function getProductBySlug(db: D1Database, slug: string): Promise<Product | null> {
  return safeQuery('getProductBySlug', () =>
    db.prepare('SELECT * FROM products WHERE slug = ?').bind(slug).first<Product>(),
  )
}

export interface AdminProductsFilter {
  active?: string
  q?: string
  page: number
  limit: number
}

export async function getAdminProducts(
  db: D1Database,
  filter: AdminProductsFilter,
): Promise<{ products: Product[]; total: number }> {
  return safeQuery('getAdminProducts', async () => {
    const conditions: string[] = []
    const params: (string | number | null)[] = []

    if (filter.active !== undefined && filter.active !== '') {
      conditions.push('active = ?')
      params.push(parseInt(filter.active, 10))
    }
    if (filter.q) {
      conditions.push('(name_ru LIKE ? OR slug LIKE ?)')
      params.push(`%${filter.q}%`, `%${filter.q}%`)
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const offset = (filter.page - 1) * filter.limit

    const countRow = await db
      .prepare(`SELECT COUNT(*) as c FROM products ${where}`)
      .bind(...params)
      .first<{ c: number }>()
    const total = countRow?.c ?? 0

    const { results } = await db
      .prepare(
        `SELECT * FROM products ${where} ORDER BY display_order ASC, id ASC LIMIT ? OFFSET ?`,
      )
      .bind(...params, filter.limit, offset)
      .all<Product>()

    return { products: results, total }
  })
}

const ALLOWED_PRODUCT_COLUMNS = new Set([
  'slug', 'name_ru', 'name_en', 'name_uz', 'description_ru', 'description_uz', 'description_en',
  'price', 'glb_key', 'thumbnail_key', 'base_colors', 'product_type', 'active', 'display_order',
  'sizes_json', 'colors_json', 'print_area_json', 'flat_art_json',
])

type ProductWritable = {
  slug: string; name_ru: string; name_en: string | null; name_uz: string | null
  description_ru: string | null; description_uz: string | null; description_en: string | null
  price: number; glb_key: string | null; thumbnail_key: string | null
  base_colors: string | null; product_type: string; active: number; display_order: number
  // Config columns: left out of an INSERT when undefined so the column
  // DEFAULT (today's hardcoded config, migration 0022) applies.
  sizes_json: string; colors_json: string; print_area_json: string; flat_art_json: string
}

type ProductCreate = Omit<ProductWritable,
  'description_uz' | 'description_en' | 'sizes_json' | 'colors_json' | 'print_area_json' | 'flat_art_json'>
  & Partial<ProductWritable>

/** Allowed columns with a defined value, in a stable order. */
function productColumns(params: Partial<ProductWritable>): [string[], (string | number | null)[]] {
  const cols: string[] = []
  const vals: (string | number | null)[] = []
  for (const [k, v] of Object.entries(params)) {
    if (!ALLOWED_PRODUCT_COLUMNS.has(k) || v === undefined) continue
    cols.push(k)
    vals.push(v as string | number | null)
  }
  return [cols, vals]
}

export async function createProduct(db: D1Database, params: ProductCreate): Promise<number> {
  return safeQuery('createProduct', async () => {
    const now = Date.now()
    const [cols, vals] = productColumns(params)
    cols.push('created_at', 'updated_at')
    vals.push(now, now)
    const result = await db
      .prepare(`INSERT INTO products (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .bind(...vals)
      .run()
    return Number(result.meta.last_row_id)
  })
}

export async function updateProduct(
  db: D1Database,
  id: number,
  params: Partial<ProductWritable>,
): Promise<void> {
  return safeQuery('updateProduct', async () => {
    const [cols, vals] = productColumns(params)
    if (!cols.length) return
    const sets = cols.map((k) => `${k} = ?`)
    sets.push('updated_at = ?')
    vals.push(Date.now(), id)
    await db
      .prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals)
      .run()
  })
}

export async function softDeleteProduct(db: D1Database, id: number): Promise<void> {
  return safeQuery('softDeleteProduct', async () => {
    await db
      .prepare('UPDATE products SET active = 0, updated_at = ? WHERE id = ?')
      .bind(Date.now(), id)
      .run()
  })
}

// Number of orders that reference this product — used to decide whether a
// product can be permanently deleted or must be archived (soft-deleted) to
// keep order history intact.
// Counts every row with a foreign key to the product: orders (first line),
// order_items and cart_items.
export async function countOrdersForProduct(db: D1Database, id: number): Promise<number> {
  return safeQuery('countOrdersForProduct', async () => {
    const row = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM orders WHERE product_id = ?1)
              + (SELECT COUNT(*) FROM order_items WHERE product_id = ?1)
              + (SELECT COUNT(*) FROM cart_items WHERE product_id = ?1) as c`,
      )
      .bind(id)
      .first<{ c: number }>()
    return row?.c ?? 0
  })
}

// Permanently remove a product row. Only call when no orders reference it.
export async function hardDeleteProduct(db: D1Database, id: number): Promise<void> {
  return safeQuery('hardDeleteProduct', async () => {
    await db.prepare('DELETE FROM products WHERE id = ?').bind(id).run()
  })
}

// ─── Stats ────────────────────────────────────────────────────────────────────

export interface AdminStats {
  ordersByStatus: Record<string, number>
  revenueLast30Days: number
  ordersLast7Days: number
  topProducts: Array<{ product_id: number; name_ru: string | null; count: number }>
  ordersPerDay: Array<{ day: string; count: number }>
  recentOrders: Array<{ id: number; customer_name: string; status: string; total_price: number; created_at: number }>
  // Split of ordersByStatus.new (LOOM-353): staff can act now vs card transfer not received yet.
  newToProcess: number
  newAwaitingPayment: number
}

// The shop runs on Tashkent time (UTC+5, no DST): dashboard days start at its midnight.
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000
// A p2p order counts as money only once staff confirmed the transfer; a cod
// order only once staff confirmed it by phone (status leaves 'new').
const PAID_ORDER = "status != 'cancelled' AND (payment_method != 'p2p' OR payment_status = 'paid') AND NOT (payment_method = 'cod' AND status = 'new')"
const AWAITING_PAYMENT = "payment_method = 'p2p' AND payment_status IN ('unpaid', 'failed')"
// Customer accounts: users.role can be set to an admin role from the admin users page; those are not counted.
const CUSTOMER = "status != 'deleted' AND role NOT IN ('admin', 'super_admin', 'owner')"

export async function getAdminStats(db: D1Database): Promise<AdminStats> {
  return safeQuery('getAdminStats', async () => {
    const now = Date.now()
    const day30ago = now - 30 * 24 * 60 * 60 * 1000
    const day7ago = now - 7 * 24 * 60 * 60 * 1000

    const [statusRows, revenueRow, ordersWeekRow, topRows, dailyRows, recentRows, awaitingRow] =
      await Promise.all([
        db
          .prepare('SELECT status, COUNT(*) as count FROM orders GROUP BY status')
          .all<{ status: string; count: number }>(),
        db
          .prepare(
            `SELECT SUM(total_price) as total FROM orders WHERE ${PAID_ORDER} AND created_at >= ?`,
          )
          .bind(day30ago)
          .first<{ total: number | null }>(),
        db
          .prepare('SELECT COUNT(*) as count FROM orders WHERE created_at >= ?')
          .bind(day7ago)
          .first<{ count: number }>(),
        db
          .prepare(
            // Orders from before order_items (migration 0007) have no lines: they
            // count once through orders.product_id (orders has no quantity column).
            `SELECT l.product_id, p.name_ru, SUM(l.qty) as count
             FROM (
               SELECT oi.product_id, oi.quantity as qty
               FROM order_items oi JOIN orders o ON o.id = oi.order_id
               WHERE o.status != 'cancelled'
               UNION ALL
               SELECT o.product_id, 1 FROM orders o
               WHERE o.status != 'cancelled'
                 AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id)
             ) l LEFT JOIN products p ON l.product_id = p.id
             WHERE l.product_id IS NOT NULL
             GROUP BY l.product_id ORDER BY count DESC LIMIT 3`,
          )
          .all<{ product_id: number; name_ru: string | null; count: number }>(),
        db
          .prepare(
            `SELECT strftime('%Y-%m-%d', (created_at + ?) / 1000, 'unixepoch') as day,
                    COUNT(*) as count
             FROM orders WHERE created_at >= ?
             GROUP BY day ORDER BY day ASC`,
          )
          .bind(TASHKENT_OFFSET_MS, day30ago)
          .all<{ day: string; count: number }>(),
        db
          .prepare(
            `SELECT id, customer_name, status, total_price, created_at
             FROM orders ORDER BY created_at DESC LIMIT 5`,
          )
          .all<{ id: number; customer_name: string; status: string; total_price: number; created_at: number }>(),
        db
          .prepare(`SELECT COUNT(*) as count FROM orders WHERE status = 'new' AND ${AWAITING_PAYMENT}`)
          .first<{ count: number }>(),
      ])

    const ordersByStatus: Record<string, number> = {}
    for (const row of statusRows.results) ordersByStatus[row.status] = row.count

    return {
      ordersByStatus,
      revenueLast30Days: revenueRow?.total ?? 0,
      ordersLast7Days: ordersWeekRow?.count ?? 0,
      topProducts: topRows.results,
      ordersPerDay: dailyRows.results,
      recentOrders: recentRows.results,
      newToProcess: (ordersByStatus['new'] ?? 0) - (awaitingRow?.count ?? 0),
      newAwaitingPayment: awaitingRow?.count ?? 0,
    }
  })
}

// ─── Phone/Telegram Auth ──────────────────────────────────────────────────────

export async function createAuthSession(
  db: D1Database,
  params: { id: string; phone: string; expires_at: number; purpose?: string },
): Promise<void> {
  return safeQuery('createAuthSession', async () => {
    await db
      .prepare(
        'INSERT INTO auth_sessions (id, phone, status, created_at, expires_at, purpose) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .bind(params.id, params.phone, 'pending', Date.now(), params.expires_at, params.purpose ?? 'login')
      .run()
  })
}

// Mark a reset session consumed so a recovery token cannot be replayed.
export async function markAuthSessionUsed(db: D1Database, id: string): Promise<void> {
  return safeQuery('markAuthSessionUsed', async () => {
    await db.prepare("UPDATE auth_sessions SET status = 'used' WHERE id = ?").bind(id).run()
  })
}

export async function getAuthSession(db: D1Database, id: string): Promise<AuthSession | null> {
  return safeQuery('getAuthSession', () =>
    db.prepare('SELECT * FROM auth_sessions WHERE id = ?').bind(id).first<AuthSession>(),
  )
}

export async function getActiveAuthSessionByPhone(
  db: D1Database,
  phone: string,
): Promise<AuthSession | null> {
  return safeQuery('getActiveAuthSessionByPhone', () =>
    db
      .prepare(
        "SELECT * FROM auth_sessions WHERE phone = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
      )
      .bind(phone, Date.now())
      .first<AuthSession>(),
  )
}

// Binds a session to a Telegram user, but ONLY while it is still unbound.
// Returns false when the session already belongs to some Telegram user.
//
// The guard is a security control, not an optimisation: Mini App sessions are
// bound at creation from HMAC-validated initData, and a rebind would let a
// forwarded `t.me/<bot>?start=<session_id>` deep link move someone else's
// session onto the victim who tapped it — whose contact would then verify it.
export async function setAuthSessionTelegramUser(
  db: D1Database,
  id: string,
  telegramUserId: number,
): Promise<boolean> {
  return safeQuery('setAuthSessionTelegramUser', async () => {
    const res = await db
      .prepare('UPDATE auth_sessions SET telegram_user_id = ? WHERE id = ? AND telegram_user_id IS NULL')
      .bind(telegramUserId, id)
      .run()
    return (res.meta.changes ?? 0) > 0
  })
}

export async function getPendingAuthSessionByTelegramUser(
  db: D1Database,
  telegramUserId: number,
): Promise<AuthSession | null> {
  return safeQuery('getPendingAuthSessionByTelegramUser', () =>
    db
      .prepare(
        "SELECT * FROM auth_sessions WHERE telegram_user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
      )
      .bind(telegramUserId, Date.now())
      .first<AuthSession>(),
  )
}

// All live pending sessions for a Telegram user, newest first. The contact
// webhook needs the whole set, not just the newest: a Mini App session is
// created on page load and would otherwise shadow the website login session
// the user deliberately started and is actively waiting on.
export async function getPendingAuthSessionsByTelegramUser(
  db: D1Database,
  telegramUserId: number,
): Promise<AuthSession[]> {
  return safeQuery('getPendingAuthSessionsByTelegramUser', async () => {
    const res = await db
      .prepare(
        "SELECT * FROM auth_sessions WHERE telegram_user_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 10",
      )
      .bind(telegramUserId, Date.now())
      .all<AuthSession>()
    return res.results ?? []
  })
}

// Live pending Mini App session for a Telegram user, so repeat page loads
// reuse one row instead of inserting an orphan per navigation.
export async function getPendingWebappSessionByTelegramUser(
  db: D1Database,
  telegramUserId: number,
): Promise<AuthSession | null> {
  return safeQuery('getPendingWebappSessionByTelegramUser', () =>
    db
      .prepare(
        "SELECT * FROM auth_sessions WHERE telegram_user_id = ? AND purpose = 'webapp' AND status = 'pending' AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
      )
      .bind(telegramUserId, Date.now())
      .first<AuthSession>(),
  )
}

export async function markAuthSessionVerified(
  db: D1Database,
  id: string,
  userId: number,
  jwt: string | null,
): Promise<void> {
  return safeQuery('markAuthSessionVerified', async () => {
    await db
      .prepare("UPDATE auth_sessions SET status = 'verified', user_id = ?, jwt = ? WHERE id = ?")
      .bind(userId, jwt, id)
      .run()
  })
}

export async function markAuthSessionFailed(db: D1Database, id: string): Promise<void> {
  return safeQuery('markAuthSessionFailed', async () => {
    await db
      .prepare("UPDATE auth_sessions SET status = 'failed' WHERE id = ?")
      .bind(id)
      .run()
  })
}

export async function expireOldAuthSessions(db: D1Database): Promise<void> {
  return safeQuery('expireOldAuthSessions', async () => {
    await db
      .prepare("UPDATE auth_sessions SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?")
      .bind(Date.now())
      .run()
  })
}

// ─── Phone users (extends existing users table) ───────────────────────────────

export async function getUserByPhone(db: D1Database, phone: string): Promise<User | null> {
  return safeQuery('getUserByPhone', () =>
    db.prepare('SELECT * FROM users WHERE phone = ?').bind(phone).first<User>(),
  )
}

export async function getUserByTelegramId(
  db: D1Database,
  telegramUserId: number,
): Promise<User | null> {
  return safeQuery('getUserByTelegramId', () =>
    db
      .prepare('SELECT * FROM users WHERE telegram_user_id = ?')
      .bind(telegramUserId)
      .first<User>(),
  )
}

export async function upsertPhoneUser(
  db: D1Database,
  params: {
    phone: string
    telegram_user_id: number
    telegram_username: string | null
    first_name: string | null
    last_name: string | null
  },
): Promise<number> {
  return safeQuery('upsertPhoneUser', async () => {
    const now = Date.now()
    // Try to find existing user by phone
    const existing = await db
      .prepare('SELECT id FROM users WHERE phone = ?')
      .bind(params.phone)
      .first<{ id: number }>()

    if (existing) {
      // Update telegram info and last login
      await db
        .prepare(
          `UPDATE users SET telegram_user_id = ?, telegram_username = ?,
           first_name = COALESCE(first_name, ?), last_name = COALESCE(last_name, ?),
           last_login_at = ? WHERE id = ?`,
        )
        .bind(
          params.telegram_user_id,
          params.telegram_username,
          params.first_name,
          params.last_name,
          now,
          existing.id,
        )
        .run()
      return existing.id
    }

    // Create new phone user (email and password_hash are required in existing schema)
    // Use a synthetic email that is guaranteed unique
    const syntheticEmail = `tg${params.telegram_user_id}@telegram.loom`
    const result = await db
      .prepare(
        `INSERT INTO users (email, password_hash, phone, telegram_user_id, telegram_username,
         first_name, last_name, role, status, created_at, last_login_at)
         VALUES (?, 'telegram_auth', ?, ?, ?, ?, ?, 'user', 'active', ?, ?)`,
      )
      .bind(
        syntheticEmail,
        params.phone,
        params.telegram_user_id,
        params.telegram_username,
        params.first_name,
        params.last_name,
        now,
        now,
      )
      .run()
    return Number(result.meta.last_row_id)
  })
}

// Code sign-in (LOOM-362): Telegram Gateway proved the buyer owns this number,
// but no Telegram user id comes with it, so the account is keyed by phone only.
export async function upsertPhoneOnlyUser(db: D1Database, phone: string): Promise<number> {
  return safeQuery('upsertPhoneOnlyUser', async () => {
    const now = Date.now()
    const existing = await db.prepare('SELECT id FROM users WHERE phone = ?').bind(phone).first<{ id: number }>()
    let id: number
    if (existing) {
      await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now, existing.id).run()
      id = existing.id
    } else {
      const result = await db
        .prepare(
          `INSERT INTO users (email, password_hash, phone, role, status, created_at, last_login_at)
           VALUES (?, 'telegram_auth', ?, 'user', 'active', ?, ?)`,
        )
        .bind(`p${phone.replace(/\D/g, '')}@phone.loom`, phone, now, now)
        .run()
      id = Number(result.meta.last_row_id)
    }
    // The proof that this number was verified, since telegram_user_id stays empty.
    await db
      .prepare(`INSERT OR IGNORE INTO user_identities (user_id, provider, provider_user_id, created_at) VALUES (?, 'tg_code', ?, ?)`)
      .bind(id, phone, now)
      .run()
    return id
  })
}

/** Phone verified: through the bot (telegram_user_id) or a Telegram Gateway code (LOOM-362). */
export async function isPhoneVerified(db: D1Database, user: { id: number; telegram_user_id?: number | null }): Promise<boolean> {
  if (user.telegram_user_id) return true
  const row = await db
    .prepare(`SELECT 1 AS ok FROM user_identities WHERE user_id = ? AND provider = 'tg_code'`)
    .bind(user.id)
    .first<{ ok: number }>()
  return !!row
}

// Mini App onboarding upsert. Unlike upsertPhoneUser this REFUSES to take over
// an account that already belongs to a different Telegram user.
//
// users.phone is writable through PATCH /api/auth/profile without verification,
// so matching on phone alone would let anyone squat a phone string and collect
// the account of whoever later shares that number with the bot. Returns
// { conflict: true } instead, and the caller keeps the visitor logged out.
export async function upsertTelegramWebappUser(
  db: D1Database,
  params: {
    phone: string
    telegram_user_id: number
    telegram_username: string | null
    first_name: string | null
    last_name: string | null
  },
): Promise<{ userId: number | null; conflict: boolean }> {
  return safeQuery('upsertTelegramWebappUser', async () => {
    const now = Date.now()

    // Already linked to this Telegram identity — the trustworthy key.
    const linked = await db
      .prepare('SELECT id FROM users WHERE telegram_user_id = ?')
      .bind(params.telegram_user_id)
      .first<{ id: number }>()
    if (linked) {
      await db
        .prepare('UPDATE users SET last_login_at = ?, telegram_username = ? WHERE id = ?')
        .bind(now, params.telegram_username, linked.id)
        .run()
      return { userId: linked.id, conflict: false }
    }

    const byPhone = await db
      .prepare('SELECT id, telegram_user_id FROM users WHERE phone = ?')
      .bind(params.phone)
      .first<{ id: number; telegram_user_id: number | null }>()

    if (byPhone) {
      // Someone else's Telegram already owns this account.
      if (byPhone.telegram_user_id !== null) return { userId: null, conflict: true }

      await db
        .prepare(
          `UPDATE users SET telegram_user_id = ?, telegram_username = ?,
           first_name = COALESCE(first_name, ?), last_name = COALESCE(last_name, ?),
           last_login_at = ? WHERE id = ? AND telegram_user_id IS NULL`,
        )
        .bind(
          params.telegram_user_id,
          params.telegram_username,
          params.first_name,
          params.last_name,
          now,
          byPhone.id,
        )
        .run()
      return { userId: byPhone.id, conflict: false }
    }

    const syntheticEmail = `tg${params.telegram_user_id}@telegram.loom`
    const result = await db
      .prepare(
        `INSERT INTO users (email, password_hash, phone, telegram_user_id, telegram_username,
         first_name, last_name, role, status, created_at, last_login_at)
         VALUES (?, 'telegram_auth', ?, ?, ?, ?, ?, 'user', 'active', ?, ?)`,
      )
      .bind(
        syntheticEmail,
        params.phone,
        params.telegram_user_id,
        params.telegram_username,
        params.first_name,
        params.last_name,
        now,
        now,
      )
      .run()
    return { userId: Number(result.meta.last_row_id), conflict: false }
  })
}

export async function updateUserLastLogin(db: D1Database, userId: number): Promise<void> {
  return safeQuery('updateUserLastLogin', async () => {
    await db
      .prepare('UPDATE users SET last_login_at = ? WHERE id = ?')
      .bind(Date.now(), userId)
      .run()
  })
}

// ─── Activity log ─────────────────────────────────────────────────────────────

export async function insertUserActivity(
  db: D1Database,
  params: { user_id: number; action: string; metadata?: Record<string, unknown> },
): Promise<void> {
  return safeQuery('insertUserActivity', async () => {
    await db
      .prepare('INSERT INTO user_activity_log (user_id, action, metadata, created_at) VALUES (?, ?, ?, ?)')
      .bind(
        params.user_id,
        params.action,
        params.metadata ? JSON.stringify(params.metadata) : null,
        Date.now(),
      )
      .run()
  })
}

export async function getUserActivity(
  db: D1Database,
  userId: number,
  page = 1,
  limit = 25,
  since?: string,
): Promise<{ items: Array<{ id: number; action: string; metadata: string | null; created_at: number }>; total: number }> {
  return safeQuery('getUserActivity', async () => {
    const offset = (page - 1) * limit
    const now = Date.now()
    const sinceMs: Record<string, number> = {
      day:   now - 1 * 24 * 60 * 60 * 1000,
      week:  now - 7 * 24 * 60 * 60 * 1000,
      month: now - 30 * 24 * 60 * 60 * 1000,
      year:  now - 365 * 24 * 60 * 60 * 1000,
    }
    const sinceTs = since && sinceMs[since] ? sinceMs[since] : null

    const baseWhere = sinceTs
      ? 'WHERE user_id = ? AND created_at >= ?'
      : 'WHERE user_id = ?'
    const baseParams: (number)[] = sinceTs ? [userId, sinceTs] : [userId]

    const countRow = await db
      .prepare(`SELECT COUNT(*) as c FROM user_activity_log ${baseWhere}`)
      .bind(...baseParams)
      .first<{ c: number }>()
    const total = countRow?.c ?? 0
    const { results } = await db
      .prepare(
        `SELECT id, action, metadata, created_at FROM user_activity_log ${baseWhere} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...baseParams, limit, offset)
      .all<{ id: number; action: string; metadata: string | null; created_at: number }>()
    return { items: results, total }
  })
}

// ─── Admin: Users management ─────────────────────────────────────────────────

export interface AdminUsersFilter {
  q?: string
  role?: string
  status?: string
  page: number
  limit: number
}

export interface AdminUserRow {
  id: number
  phone: string | null
  email: string | null
  name: string | null
  first_name: string | null
  last_name: string | null
  avatar_key: string | null
  telegram_username: string | null
  telegram_user_id: number | null
  role: string
  status: string
  location_preset: string | null
  created_at: number
  last_login_at: number | null
  orders_count: number
  total_spent: number
  // 0019 — only selected by getAdminUserById (the notification sender needs
  // them); the list query leaves them undefined.
  notify_orders?: number | null
  notify_promo?: number | null
}

/** Orders (alias `o`) that count toward a customer's totals: not cancelled, and
 *  card-transfer orders only once the money is confirmed. */
const COUNTED_ORDER = "o.status != 'cancelled' AND (o.payment_method != 'p2p' OR o.payment_status = 'paid')"

export async function getAdminUsers(
  db: D1Database,
  filter: AdminUsersFilter,
): Promise<{ users: AdminUserRow[]; total: number }> {
  return safeQuery('getAdminUsers', async () => {
    const offset = (filter.page - 1) * filter.limit
    const conditions: string[] = []
    const params: (string | number | null)[] = []

    if (filter.q) {
      const digits = phoneDigits(filter.q)
      conditions.push(`(u.phone LIKE ? OR u.email LIKE ? OR u.name LIKE ? OR u.telegram_username LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ?${digits ? ` OR ${digitsOnlySql('u.phone')} LIKE ?` : ''})`)
      params.push(`%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`, `%${filter.q}%`, ...(digits ? [`%${digits}%`] : []))
    }
    if (filter.role) {
      conditions.push('u.role = ?')
      params.push(filter.role)
    }
    if (filter.status) {
      conditions.push('u.status = ?')
      params.push(filter.status)
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''

    const countRow = await db
      .prepare(`SELECT COUNT(*) as c FROM users u ${where}`)
      .bind(...params)
      .first<{ c: number }>()
    const total = countRow?.c ?? 0

    const { results } = await db
      .prepare(
        `SELECT u.id, u.phone, u.email, u.name, u.first_name, u.last_name, u.avatar_key,
                u.telegram_username, u.telegram_user_id, u.role, u.status,
                u.created_at, u.last_login_at,
                COUNT(o.id) as orders_count,
                COALESCE(SUM(o.total_price), 0) as total_spent
         FROM users u
         LEFT JOIN orders o ON o.user_id = u.id AND ${COUNTED_ORDER}
         ${where}
         GROUP BY u.id
         ORDER BY u.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, filter.limit, offset)
      .all<AdminUserRow>()

    return { users: results, total }
  })
}

export async function getAdminUserById(db: D1Database, id: number): Promise<AdminUserRow | null> {
  return safeQuery('getAdminUserById', () =>
    db
      .prepare(
        `SELECT u.id, u.phone, u.email, u.name, u.first_name, u.last_name, u.avatar_key,
                u.telegram_username, u.telegram_user_id, u.role, u.status,
                u.location_preset, u.created_at, u.last_login_at,
                u.notify_orders, u.notify_promo,
                COUNT(o.id) as orders_count,
                COALESCE(SUM(o.total_price), 0) as total_spent
         FROM users u
         LEFT JOIN orders o ON o.user_id = u.id AND ${COUNTED_ORDER}
         WHERE u.id = ?
         GROUP BY u.id`,
      )
      .bind(id)
      .first<AdminUserRow>(),
  )
}

export async function updateUserRoleAndStatus(
  db: D1Database,
  id: number,
  params: { role?: string; status?: string },
): Promise<void> {
  return safeQuery('updateUserRoleAndStatus', async () => {
    const sets: string[] = []
    const vals: (string | number)[] = []
    if (params.role !== undefined) { sets.push('role = ?'); vals.push(params.role) }
    if (params.status !== undefined) { sets.push('status = ?'); vals.push(params.status) }
    if (!sets.length) return
    vals.push(id)
    await db
      .prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...vals)
      .run()
  })
}

// ─── Admin: Notifications ─────────────────────────────────────────────────────

export async function insertNotification(
  db: D1Database,
  params: {
    user_id: number
    message: string
    button_label: string | null
    button_url: string | null
    telegram_message_id: number | null
    sent_by_admin_id: number | null   // null = sent by the system (payment sweep)
    status: string
    error_detail: string | null
  },
): Promise<number> {
  return safeQuery('insertNotification', async () => {
    const result = await db
      .prepare(
        `INSERT INTO notifications_sent
           (user_id, message, button_label, button_url, telegram_message_id,
            sent_at, sent_by_admin_id, status, error_detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        params.user_id,
        params.message,
        params.button_label,
        params.button_url,
        params.telegram_message_id,
        Date.now(),
        params.sent_by_admin_id,
        params.status,
        params.error_detail,
      )
      .run()
    return Number(result.meta.last_row_id)
  })
}

export async function getNotifications(
  db: D1Database,
  page = 1,
  limit = 25,
): Promise<{ items: NotificationSent[]; total: number }> {
  return safeQuery('getNotifications', async () => {
    const offset = (page - 1) * limit
    const countRow = await db
      .prepare('SELECT COUNT(*) as c FROM notifications_sent')
      .first<{ c: number }>()
    const total = countRow?.c ?? 0
    const { results } = await db
      .prepare('SELECT * FROM notifications_sent ORDER BY sent_at DESC LIMIT ? OFFSET ?')
      .bind(limit, offset)
      .all<NotificationSent>()
    return { items: results, total }
  })
}

export async function getUserNotifications(
  db: D1Database,
  userId: number,
  page = 1,
  limit = 25,
): Promise<{ items: NotificationSent[]; total: number }> {
  return safeQuery('getUserNotifications', async () => {
    const offset = (page - 1) * limit
    const countRow = await db
      .prepare('SELECT COUNT(*) as c FROM notifications_sent WHERE user_id = ?')
      .bind(userId)
      .first<{ c: number }>()
    const total = countRow?.c ?? 0
    const { results } = await db
      .prepare('SELECT * FROM notifications_sent WHERE user_id = ? ORDER BY sent_at DESC LIMIT ? OFFSET ?')
      .bind(userId, limit, offset)
      .all<NotificationSent>()
    return { items: results, total }
  })
}

// ─── Admin Stats (extended) ───────────────────────────────────────────────────

export interface AdminStatsExtended extends AdminStats {
  totalUsers: number
  newUsersLast7Days: number
  newUsersLast30Days: number
}

export async function getAdminStatsExtended(db: D1Database): Promise<AdminStatsExtended> {
  return safeQuery('getAdminStatsExtended', async () => {
    const base = await getAdminStats(db)
    const now = Date.now()
    const day7ago = now - 7 * 24 * 60 * 60 * 1000
    const day30ago = now - 30 * 24 * 60 * 60 * 1000

    const [totalRow, week7Row, month30Row] = await Promise.all([
      db
        .prepare(`SELECT COUNT(*) as c FROM users WHERE ${CUSTOMER}`)
        .first<{ c: number }>(),
      db
        .prepare(`SELECT COUNT(*) as c FROM users WHERE ${CUSTOMER} AND created_at >= ?`)
        .bind(day7ago)
        .first<{ c: number }>(),
      db
        .prepare(`SELECT COUNT(*) as c FROM users WHERE ${CUSTOMER} AND created_at >= ?`)
        .bind(day30ago)
        .first<{ c: number }>(),
    ])

    return {
      ...base,
      totalUsers: totalRow?.c ?? 0,
      newUsersLast7Days: week7Row?.c ?? 0,
      newUsersLast30Days: month30Row?.c ?? 0,
    }
  })
}

// ─── Role management ──────────────────────────────────────────────────────────

export async function getUserRole(db: D1Database, id: number): Promise<string | null> {
  return safeQuery('getUserRole', async () => {
    const row = await db
      .prepare('SELECT role FROM users WHERE id = ?')
      .bind(id)
      .first<{ role: string }>()
    return row?.role ?? null
  })
}

export async function setUserRole(db: D1Database, id: number, role: string): Promise<void> {
  return safeQuery('setUserRole', async () => {
    await db
      .prepare('UPDATE users SET role = ? WHERE id = ?')
      .bind(role, id)
      .run()
  })
}

export async function getUsersWithRole(db: D1Database, role: string): Promise<User[]> {
  return safeQuery('getUsersWithRole', async () => {
    const { results } = await db
      .prepare('SELECT * FROM users WHERE role = ?')
      .bind(role)
      .all<User>()
    return results
  })
}

export async function updateUserAvatar(db: D1Database, id: number, avatarKey: string | null): Promise<void> {
  return safeQuery('updateUserAvatar', async () => {
    await db
      .prepare('UPDATE users SET avatar_key = ? WHERE id = ?')
      .bind(avatarKey, id)
      .run()
  })
}

export async function updateUserDisplayName(db: D1Database, id: number, firstName: string): Promise<void> {
  return safeQuery('updateUserDisplayName', async () => {
    await db
      .prepare('UPDATE users SET first_name = ? WHERE id = ?')
      .bind(firstName, id)
      .run()
  })
}

export async function insertOrderStatusLog(
  db: D1Database,
  params: {
    order_id: number
    old_status: string | null
    new_status: string
    changed_by: number | null
    note: string | null
  },
): Promise<void> {
  return safeQuery('insertOrderStatusLog', async () => {
    await db
      .prepare(
        `INSERT INTO order_status_log (order_id, old_status, new_status, changed_by, changed_at, note)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        params.order_id,
        params.old_status,
        params.new_status,
        params.changed_by,
        Date.now(),
        params.note,
      )
      .run()
  })
}

// ─── Visitor Analytics ───────────────────────────────────────────────────────

export async function trackPageVisit(
  db: D1Database,
  params: {
    session_id: string
    page: string
    device_type: string | null
    os: string | null
    browser: string | null
    referrer: string | null
    /** NULL for a plain pageview; a funnel step name otherwise. */
    event?: string | null
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO page_visits (session_id, page, device_type, os, browser, referrer, event, visited_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.session_id,
      params.page,
      params.device_type,
      params.os,
      params.browser,
      params.referrer,
      params.event ?? null,
      Date.now(),
    )
    .run()
}

export interface VisitorStats {
  today: number
  week: number
  month: number
  year: number
  allTime: number
  byDevice: Array<{ device_type: string; count: number }>
  byBrowser: Array<{ browser: string; count: number }>
  byOs: Array<{ os: string; count: number }>
  dailyLast30: Array<{ day: string; count: number }>
}

export async function getVisitorStats(db: D1Database): Promise<VisitorStats> {
  const now = Date.now()
  const dayStart = now - ((now + TASHKENT_OFFSET_MS) % 86400000)
  const weekAgo  = now - 7 * 86400000
  const monthAgo = now - 30 * 86400000
  const yearAgo  = now - 365 * 86400000

  const [todayRow, weekRow, monthRow, yearRow, allRow, deviceRows, browserRows, osRows, dailyRows] =
    await Promise.all([
      db.prepare('SELECT COUNT(DISTINCT session_id) as c FROM page_visits WHERE visited_at >= ?').bind(dayStart).first<{ c: number }>(),
      db.prepare('SELECT COUNT(DISTINCT session_id) as c FROM page_visits WHERE visited_at >= ?').bind(weekAgo).first<{ c: number }>(),
      db.prepare('SELECT COUNT(DISTINCT session_id) as c FROM page_visits WHERE visited_at >= ?').bind(monthAgo).first<{ c: number }>(),
      db.prepare('SELECT COUNT(DISTINCT session_id) as c FROM page_visits WHERE visited_at >= ?').bind(yearAgo).first<{ c: number }>(),
      db.prepare('SELECT COUNT(DISTINCT session_id) as c FROM page_visits').first<{ c: number }>(),
      // Shares count visitors (sessions), not pageviews; funnel-event rows are not visits.
      db.prepare("SELECT COALESCE(device_type,'unknown') as device_type, COUNT(DISTINCT session_id) as count FROM page_visits WHERE event IS NULL GROUP BY device_type ORDER BY count DESC").all<{ device_type: string; count: number }>(),
      db.prepare("SELECT COALESCE(browser,'other') as browser, COUNT(DISTINCT session_id) as count FROM page_visits WHERE event IS NULL GROUP BY browser ORDER BY count DESC").all<{ browser: string; count: number }>(),
      db.prepare("SELECT COALESCE(os,'other') as os, COUNT(DISTINCT session_id) as count FROM page_visits WHERE event IS NULL GROUP BY os ORDER BY count DESC").all<{ os: string; count: number }>(),
      db.prepare(
        `SELECT strftime('%Y-%m-%d', (visited_at + ?) / 1000, 'unixepoch') as day, COUNT(DISTINCT session_id) as count
         FROM page_visits WHERE visited_at >= ?
         GROUP BY day ORDER BY day ASC`,
      ).bind(TASHKENT_OFFSET_MS, monthAgo).all<{ day: string; count: number }>(),
    ])

  return {
    today: todayRow?.c ?? 0,
    week: weekRow?.c ?? 0,
    month: monthRow?.c ?? 0,
    year: yearRow?.c ?? 0,
    allTime: allRow?.c ?? 0,
    byDevice: deviceRows.results,
    byBrowser: browserRows.results,
    byOs: osRows.results,
    dailyLast30: dailyRows.results,
  }
}

// ================================================================
// CART + ORDER ITEMS (Phase 2 — account cart, multi-item orders)
// ================================================================

export interface CartItem {
  id: number
  user_id: number
  product_id: number | null
  product_name: string | null
  product_name_ru: string | null
  product_name_uz: string | null
  product_name_en: string | null
  design_json: string
  logo_key: string | null
  unit_price: number
  quantity: number
  created_at: number
  updated_at: number
  // Migration 0009 — production proofs / print artwork captured at add-to-cart time
  front_print_key: string | null
  back_print_key: string | null
  front_mockup_key: string | null
  back_mockup_key: string | null
  back_logo_key: string | null
  // Migration 0010 — interactive 3D review model (.glb)
  model_key: string | null
}

// Shared shape of the optional proof/print keys carried on cart_items / order_items / orders.
export interface ProofKeys {
  front_print_key?: string | null
  back_print_key?: string | null
  front_mockup_key?: string | null
  back_mockup_key?: string | null
  back_logo_key?: string | null
  model_key?: string | null
}

export async function getCartItems(db: D1Database, userId: number): Promise<CartItem[]> {
  return safeQuery('getCartItems', async () => {
    const { results } = await db
      .prepare(`SELECT ci.*, p.name_ru AS product_name, p.name_ru AS product_name_ru,
          p.name_uz AS product_name_uz, p.name_en AS product_name_en
        FROM cart_items ci LEFT JOIN products p ON p.id = ci.product_id
        WHERE ci.user_id = ? ORDER BY ci.created_at ASC`)
      .bind(userId)
      .all<CartItem>()
    return results
  })
}

export async function getCartItemById(db: D1Database, id: number): Promise<CartItem | null> {
  return safeQuery('getCartItemById', () =>
    db.prepare(`SELECT ci.*, p.name_ru AS product_name, p.name_ru AS product_name_ru,
        p.name_uz AS product_name_uz, p.name_en AS product_name_en
      FROM cart_items ci LEFT JOIN products p ON p.id = ci.product_id WHERE ci.id = ?`).bind(id).first<CartItem>(),
  )
}

export async function addCartItem(
  db: D1Database,
  p: { user_id: number; product_id: number | null; design_json: string; logo_key: string | null; unit_price: number; quantity: number } & ProofKeys,
): Promise<number> {
  return safeQuery('addCartItem', async () => {
    const now = Date.now()
    const res = await db
      .prepare(
        `INSERT INTO cart_items
           (user_id, product_id, design_json, logo_key, unit_price, quantity, created_at, updated_at,
            front_print_key, back_print_key, front_mockup_key, back_mockup_key, back_logo_key, model_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.user_id, p.product_id, p.design_json, p.logo_key, p.unit_price, p.quantity, now, now,
        p.front_print_key ?? null, p.back_print_key ?? null,
        p.front_mockup_key ?? null, p.back_mockup_key ?? null, p.back_logo_key ?? null, p.model_key ?? null,
      )
      .run()
    return Number(res.meta.last_row_id)
  })
}

export async function updateCartItemQty(db: D1Database, id: number, quantity: number): Promise<void> {
  return safeQuery('updateCartItemQty', async () => {
    await db
      .prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE id = ?')
      .bind(quantity, Date.now(), id)
      .run()
  })
}

export async function deleteCartItem(db: D1Database, id: number): Promise<void> {
  return safeQuery('deleteCartItem', async () => {
    await db.prepare('DELETE FROM cart_items WHERE id = ?').bind(id).run()
  })
}

export async function clearCart(db: D1Database, userId: number): Promise<void> {
  return safeQuery('clearCart', async () => {
    await db.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(userId).run()
  })
}

export async function createOrderItem(
  db: D1Database,
  p: { order_id: number; product_id: number | null; product_name: string | null; design_json: string; logo_key: string | null; unit_price: number; quantity: number } & ProofKeys,
): Promise<number> {
  return safeQuery('createOrderItem', async () => {
    const res = await db
      .prepare(
        `INSERT INTO order_items
           (order_id, product_id, product_name, design_json, logo_key, unit_price, quantity, created_at,
            front_print_key, back_print_key, front_mockup_key, back_mockup_key, back_logo_key, model_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.order_id, p.product_id, p.product_name, p.design_json, p.logo_key, p.unit_price, p.quantity, Date.now(),
        p.front_print_key ?? null, p.back_print_key ?? null,
        p.front_mockup_key ?? null, p.back_mockup_key ?? null, p.back_logo_key ?? null, p.model_key ?? null,
      )
      .run()
    return Number(res.meta.last_row_id)
  })
}

export async function getOrderItemsByOrderId(db: D1Database, orderId: number): Promise<Record<string, unknown>[]> {
  return safeQuery('getOrderItemsByOrderId', async () => {
    const { results } = await db
      .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC')
      .bind(orderId)
      .all()
    return results
  })
}

// ─── AI usage ledger (migration 0013, multi-provider in 0014) ────────────────

// Records one dispatched generation. Called for failed generations too — a call
// that errors upstream (Workers AI or Google) can still have been billed, so
// leaving it out of the ledger is exactly how a run drifts past budget unnoticed.
export async function insertAiUsage(
  db: D1Database,
  p: {
    model: string
    est_neurons: number
    run_id: string
    prompt: string
    provider?: string       // defaults to 'workers-ai' (migration 0014 default)
    est_cost_usd?: number   // dollars; 0 for Workers AI
  },
): Promise<void> {
  return safeQuery('insertAiUsage', async () => {
    await db
      .prepare(
        `INSERT INTO ai_usage (model, est_neurons, run_id, prompt, created_at, provider, est_cost_usd)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.model,
        p.est_neurons,
        p.run_id,
        p.prompt.slice(0, 2000),
        Date.now(),
        p.provider ?? 'workers-ai',
        p.est_cost_usd ?? 0,
      )
      .run()
  })
}

// Estimated neurons spent since `since` (epoch ms). Google rows carry 0 neurons,
// so this sum is Workers AI spend regardless of provider filtering.
export async function sumAiNeuronsSince(db: D1Database, since: number): Promise<number> {
  return safeQuery('sumAiNeuronsSince', async () => {
    const row = await db
      .prepare('SELECT COALESCE(SUM(est_neurons), 0) AS total FROM ai_usage WHERE created_at >= ?')
      .bind(since)
      .first<{ total: number }>()
    return Number(row?.total ?? 0)
  })
}

// Estimated USD spent on paid (Google) generations since `since` (epoch ms).
// This is real money, so it gates its own daily cap in the budget middleware.
export async function sumAiUsdSince(db: D1Database, since: number): Promise<number> {
  return safeQuery('sumAiUsdSince', async () => {
    const row = await db
      .prepare(
        `SELECT COALESCE(SUM(est_cost_usd), 0) AS total
           FROM ai_usage
          WHERE created_at >= ? AND provider = 'google'`,
      )
      .bind(since)
      .first<{ total: number }>()
    return Number(row?.total ?? 0)
  })
}

// Recent runs, newest first — powers the admin page's run history.
export async function listAiRuns(
  db: D1Database,
  limit = 20,
): Promise<Array<{ run_id: string; prompt: string; images: number; est_neurons: number; est_cost_usd: number; created_at: number }>> {
  return safeQuery('listAiRuns', async () => {
    const { results } = await db
      .prepare(
        `SELECT run_id,
                MIN(prompt)         AS prompt,
                COUNT(*)            AS images,
                SUM(est_neurons)    AS est_neurons,
                SUM(est_cost_usd)   AS est_cost_usd,
                MAX(created_at)     AS created_at
           FROM ai_usage
          GROUP BY run_id
          ORDER BY created_at DESC
          LIMIT ?`,
      )
      .bind(limit)
      .all<{ run_id: string; prompt: string; images: number; est_neurons: number; est_cost_usd: number; created_at: number }>()
    return results
  })
}

// ─── Federated identities (migration 0017) ───────────────────────────────────

export async function getUserByIdentity(
  db: D1Database,
  provider: string,
  providerUserId: string,
): Promise<User | null> {
  return safeQuery('getUserByIdentity', async () => {
    return await db
      .prepare(
        `SELECT u.* FROM users u
         JOIN user_identities i ON i.user_id = u.id
         WHERE i.provider = ? AND i.provider_user_id = ?`,
      )
      .bind(provider, providerUserId)
      .first<User>()
  })
}

export async function linkIdentity(
  db: D1Database,
  params: {
    user_id: number
    provider: string
    provider_user_id: string
    email: string | null
    avatar_url: string | null
  },
): Promise<void> {
  return safeQuery('linkIdentity', async () => {
    // OR IGNORE: the unique index on (provider, provider_user_id) makes a
    // repeat sign-in a no-op rather than an error.
    await db
      .prepare(
        `INSERT OR IGNORE INTO user_identities
           (user_id, provider, provider_user_id, email, avatar_url, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        params.user_id,
        params.provider,
        params.provider_user_id,
        params.email,
        params.avatar_url,
        Date.now(),
      )
      .run()
  })
}

/**
 * Create a user that arrived through a social provider. They have no password,
 * so `password_hash` carries a sentinel the password verifier can never match —
 * the same shape the Telegram flow uses.
 */
export async function createOAuthUser(
  db: D1Database,
  params: {
    provider: string
    provider_user_id: string
    email: string | null
    name: string | null
  },
): Promise<number> {
  return safeQuery('createOAuthUser', async () => {
    const now = Date.now()
    // A provider that withholds the email still needs a unique, non-null one.
    const email = params.email ?? `${params.provider}_${params.provider_user_id}@oauth.loom`
    const result = await db
      .prepare(
        `INSERT INTO users (email, password_hash, name, role, status, created_at, last_login_at)
         VALUES (?, ?, ?, 'user', 'active', ?, ?)`,
      )
      .bind(email.toLowerCase(), `oauth_${params.provider}`, params.name, now, now)
      .run()
    return Number(result.meta.last_row_id)
  })
}

export async function listUserIdentities(
  db: D1Database,
  userId: number,
): Promise<{ provider: string; email: string | null; created_at: number }[]> {
  return safeQuery('listUserIdentities', async () => {
    const { results } = await db
      .prepare(
        'SELECT provider, email, created_at FROM user_identities WHERE user_id = ? ORDER BY created_at',
      )
      .bind(userId)
      .all<{ provider: string; email: string | null; created_at: number }>()
    return results
  })
}

// ─── Designers + artwork (migration 0017) ────────────────────────────────────

export interface Artwork {
  id: number
  user_id: number
  title: string
  tags: string | null
  category_id: number | null
  image_key: string
  width: number | null
  height: number | null
  markup: number
  price_updated_at: number
  status: 'pending' | 'approved' | 'rejected'
  reject_note: string | null
  reviewed_by: number | null
  reviewed_at: number | null
  created_at: number
  updated_at: number
}

/** Artwork as the marketplace shows it — joined to its designer's handle. */
export interface ArtworkWithAuthor extends Artwork {
  author_handle: string | null
  author_name: string | null
}

export async function becomeDesigner(
  db: D1Database,
  userId: number,
  handle: string,
  bio: string | null,
): Promise<void> {
  return safeQuery('becomeDesigner', async () => {
    await db
      .prepare('UPDATE users SET is_designer = 1, designer_handle = ?, designer_bio = ? WHERE id = ?')
      .bind(handle, bio, userId)
      .run()
  })
}

export async function getDesignerByHandle(db: D1Database, handle: string): Promise<User | null> {
  return safeQuery('getDesignerByHandle', async () => {
    return await db
      .prepare('SELECT * FROM users WHERE designer_handle = ?')
      .bind(handle)
      .first<User>()
  })
}

/**
 * The public designer directory: everyone with at least one approved artwork.
 *
 * Designers with nothing approved are deliberately excluded — a directory of
 * empty profiles is worth less than an honest empty state, and the market's
 * open call already recruits. Ordered by what they have actually sold, so the
 * page leads with people whose work moves.
 */
export interface PublicDesignerRow {
  id: number
  handle: string
  name: string | null
  bio: string | null
  avatar_key: string | null
  created_at: number
  works: number
  units_sold: number
  cover_key: string | null
}

export async function getPublicDesigners(
  db: D1Database,
  page = 1,
  limit = 40,
): Promise<{ items: PublicDesignerRow[]; total: number }> {
  return safeQuery('getPublicDesigners', async () => {
    const offset = (page - 1) * limit
    const { results } = await db
      .prepare(
        `SELECT u.id                AS id,
                u.designer_handle   AS handle,
                u.name              AS name,
                u.designer_bio      AS bio,
                u.avatar_key        AS avatar_key,
                u.created_at        AS created_at,
                COUNT(DISTINCT a.id) AS works,
                COALESCE(SUM(CASE WHEN o.id IS NOT NULL AND o.status != 'cancelled'
                                  THEN s.quantity ELSE 0 END), 0) AS units_sold,
                (SELECT a2.image_key FROM artworks a2
                  WHERE a2.user_id = u.id AND a2.status = 'approved'
                  ORDER BY a2.created_at DESC LIMIT 1) AS cover_key
           FROM users u
           JOIN artworks a       ON a.user_id = u.id AND a.status = 'approved'
           LEFT JOIN artwork_sales s ON s.artwork_id = a.id
           LEFT JOIN orders o        ON o.id = s.order_id
          WHERE u.is_designer = 1 AND u.status = 'active'
                AND u.designer_handle IS NOT NULL
          GROUP BY u.id
          ORDER BY units_sold DESC, works DESC, u.created_at ASC
          LIMIT ? OFFSET ?`,
      )
      .bind(limit, offset)
      .all<PublicDesignerRow>()
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS c FROM (
           SELECT u.id FROM users u
             JOIN artworks a ON a.user_id = u.id AND a.status = 'approved'
            WHERE u.is_designer = 1 AND u.status = 'active'
                  AND u.designer_handle IS NOT NULL
            GROUP BY u.id
         )`,
      )
      .first<{ c: number }>()
    return { items: results, total: row?.c ?? 0 }
  })
}

export async function createArtwork(
  db: D1Database,
  params: {
    user_id: number
    title: string
    tags: string | null
    image_key: string
    width: number | null
    height: number | null
    markup: number
    category_id: number
  },
): Promise<number> {
  return safeQuery('createArtwork', async () => {
    const now = Date.now()
    const result = await db
      .prepare(
        `INSERT INTO artworks (user_id, title, tags, image_key, width, height, markup, status, created_at, updated_at, category_id)
         SELECT ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, id FROM artwork_categories WHERE id = ? AND active = 1`,
      )
      .bind(
        params.user_id,
        params.title,
        params.tags,
        params.image_key,
        params.width,
        params.height,
        params.markup,
        now,
        now,
        params.category_id,
      )
      .run()
    return result.meta.changes ? Number(result.meta.last_row_id) : 0
  })
}

/** The public marketplace: approved artwork only, newest first. */
export async function getApprovedArtworks(
  db: D1Database,
  page = 1,
  limit = 40,
  categoryId: number | null = null,
): Promise<{ items: ArtworkWithAuthor[]; total: number }> {
  return safeQuery('getApprovedArtworks', async () => {
    const offset = (page - 1) * limit
    const { results } = await db
      .prepare(
        `SELECT a.*, u.designer_handle AS author_handle, u.name AS author_name
         FROM artworks a JOIN users u ON u.id = a.user_id
         WHERE a.status = 'approved' AND (? IS NULL OR a.category_id = ?)
         ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(categoryId, categoryId, limit, offset)
      .all<ArtworkWithAuthor>()
    const row = await db
      .prepare("SELECT COUNT(*) AS c FROM artworks WHERE status = 'approved' AND (? IS NULL OR category_id = ?)")
      .bind(categoryId, categoryId)
      .first<{ c: number }>()
    return { items: results, total: row?.c ?? 0 }
  })
}

/** A designer's own submissions, in every state. */
export async function getArtworksByUser(db: D1Database, userId: number): Promise<Artwork[]> {
  return safeQuery('getArtworksByUser', async () => {
    const { results } = await db
      .prepare('SELECT * FROM artworks WHERE user_id = ? ORDER BY created_at DESC')
      .bind(userId)
      .all<Artwork>()
    return results
  })
}

export async function getArtworkById(db: D1Database, id: number): Promise<Artwork | null> {
  return safeQuery('getArtworkById', async () => {
    return await db.prepare('SELECT * FROM artworks WHERE id = ?').bind(id).first<Artwork>()
  })
}

/** Admin moderation queue. */
export async function getArtworksForReview(
  db: D1Database,
  status: string | null,
  page = 1,
  limit = 30,
): Promise<{ items: ArtworkWithAuthor[]; total: number }> {
  return safeQuery('getArtworksForReview', async () => {
    const offset = (page - 1) * limit
    const where = status ? 'WHERE a.status = ?' : ''
    const binds: unknown[] = status ? [status, limit, offset] : [limit, offset]
    const { results } = await db
      .prepare(
        `SELECT a.*, u.designer_handle AS author_handle, u.name AS author_name
         FROM artworks a JOIN users u ON u.id = a.user_id
         ${where}
         ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds)
      .all<ArtworkWithAuthor>()
    const countRow = status
      ? await db.prepare('SELECT COUNT(*) AS c FROM artworks WHERE status = ?').bind(status).first<{ c: number }>()
      : await db.prepare('SELECT COUNT(*) AS c FROM artworks').first<{ c: number }>()
    return { items: results, total: countRow?.c ?? 0 }
  })
}

export async function reviewArtwork(
  db: D1Database,
  id: number,
  status: 'approved' | 'rejected',
  adminId: number,
  note: string | null,
): Promise<void> {
  return safeQuery('reviewArtwork', async () => {
    const now = Date.now()
    await db
      .prepare(
        'UPDATE artworks SET status = ?, reject_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?',
      )
      .bind(status, note, adminId, now, now, id)
      .run()
  })
}

/** How many units of each artwork have sold, keyed by artwork id. */
export async function getArtworkSalesCounts(
  db: D1Database,
  artworkIds: number[],
): Promise<Record<number, number>> {
  if (!artworkIds.length) return {}
  return safeQuery('getArtworkSalesCounts', async () => {
    const placeholders = artworkIds.map(() => '?').join(',')
    const { results } = await db
      .prepare(
        `SELECT s.artwork_id, COALESCE(SUM(s.quantity), 0) AS sold
         FROM artwork_sales s JOIN orders o ON o.id = s.order_id
         WHERE s.artwork_id IN (${placeholders}) AND o.status != 'cancelled'
         GROUP BY s.artwork_id`,
      )
      .bind(...artworkIds)
      .all<{ artwork_id: number; sold: number }>()
    const out: Record<number, number> = {}
    for (const r of results) out[r.artwork_id] = r.sold
    return out
  })
}

/** Approved artwork by one designer — their public portfolio. */
export async function getApprovedArtworksByUser(db: D1Database, userId: number): Promise<Artwork[]> {
  return safeQuery('getApprovedArtworksByUser', async () => {
    const { results } = await db
      .prepare("SELECT * FROM artworks WHERE user_id = ? AND status = 'approved' ORDER BY created_at DESC")
      .bind(userId)
      .all<Artwork>()
    return results
  })
}

// ─── Artwork sales (migration 0018) ──────────────────────────────────────────

export async function recordArtworkSale(
  db: D1Database,
  p: {
    order_id: number
    order_item_id: number | null
    artwork_id: number
    designer_user_id: number
    quantity: number
    markup: number
    commission_pct: number
  },
): Promise<void> {
  return safeQuery('recordArtworkSale', async () => {
    const share = Math.round((p.markup * p.quantity * (100 - p.commission_pct)) / 100)
    await db
      .prepare(
        `INSERT INTO artwork_sales
           (order_id, order_item_id, artwork_id, designer_user_id, quantity, markup, commission_pct, designer_share, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        p.order_id,
        p.order_item_id,
        p.artwork_id,
        p.designer_user_id,
        p.quantity,
        p.markup,
        p.commission_pct,
        share,
        Date.now(),
      )
      .run()
  })
}

export interface DesignerStats {
  works_total: number
  works_approved: number
  works_pending: number
  works_rejected: number
  units_sold: number
  /** UZS the designer has earned across non-cancelled orders. */
  earned: number
  /** UZS from orders already delivered — the part that can be paid out. */
  earned_settled: number
}

export async function getDesignerStats(db: D1Database, userId: number): Promise<DesignerStats> {
  return safeQuery('getDesignerStats', async () => {
    const works = await db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(status = 'approved') AS approved,
                SUM(status = 'pending')  AS pending,
                SUM(status = 'rejected') AS rejected
         FROM artworks WHERE user_id = ?`,
      )
      .bind(userId)
      .first<{ total: number; approved: number | null; pending: number | null; rejected: number | null }>()
    const sales = await db
      .prepare(
        `SELECT COALESCE(SUM(s.quantity), 0) AS units,
                COALESCE(SUM(s.designer_share), 0) AS earned,
                COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN s.designer_share ELSE 0 END), 0) AS settled
         FROM artwork_sales s JOIN orders o ON o.id = s.order_id
         WHERE s.designer_user_id = ? AND o.status != 'cancelled'`,
      )
      .bind(userId)
      .first<{ units: number; earned: number; settled: number }>()
    return {
      works_total: works?.total ?? 0,
      works_approved: works?.approved ?? 0,
      works_pending: works?.pending ?? 0,
      works_rejected: works?.rejected ?? 0,
      units_sold: sales?.units ?? 0,
      earned: sales?.earned ?? 0,
      earned_settled: sales?.settled ?? 0,
    }
  })
}

export interface DesignerSaleRow {
  id: number
  order_id: number
  artwork_id: number
  artwork_title: string
  quantity: number
  designer_share: number
  order_status: string
  created_at: number
}

export async function getDesignerSales(db: D1Database, userId: number, limit = 50): Promise<DesignerSaleRow[]> {
  return safeQuery('getDesignerSales', async () => {
    const { results } = await db
      .prepare(
        `SELECT s.id, s.order_id, s.artwork_id, a.title AS artwork_title, s.quantity, s.designer_share,
                o.status AS order_status, s.created_at
         FROM artwork_sales s
         JOIN artworks a ON a.id = s.artwork_id
         JOIN orders o ON o.id = s.order_id
         WHERE s.designer_user_id = ?
         ORDER BY s.created_at DESC LIMIT ?`,
      )
      .bind(userId, limit)
      .all<DesignerSaleRow>()
    return results
  })
}

/** Marketplace artwork used on one order, with who gets paid for it. */
export interface OrderDesignerSale {
  id: number
  order_item_id: number | null
  artwork_id: number
  artwork_title: string
  designer_user_id: number
  designer_handle: string | null
  designer_name: string | null
  quantity: number
  markup: number
  commission_pct: number
  designer_share: number
}

export async function getArtworkSalesByOrder(db: D1Database, orderId: number): Promise<OrderDesignerSale[]> {
  return safeQuery('getArtworkSalesByOrder', async () => {
    const { results } = await db
      .prepare(
        `SELECT s.id, s.order_item_id, s.artwork_id, a.title AS artwork_title,
                s.designer_user_id, u.designer_handle, u.name AS designer_name,
                s.quantity, s.markup, s.commission_pct, s.designer_share
         FROM artwork_sales s
         JOIN artworks a ON a.id = s.artwork_id
         JOIN users u ON u.id = s.designer_user_id
         WHERE s.order_id = ?
         ORDER BY s.id`,
      )
      .bind(orderId)
      .all<OrderDesignerSale>()
    return results
  })
}

/** One row per designer: what they have earned and what is payable now. */
export interface DesignerPayoutRow {
  user_id: number
  designer_handle: string | null
  name: string | null
  phone: string | null
  telegram_username: string | null
  /** active | banned | deleted — a blocked designer can still be owed money. */
  status: string
  works_approved: number
  units_sold: number
  /** UZS across all non-cancelled orders. */
  earned: number
  /** UZS on delivered orders — the amount LOOM owes today. */
  payable: number
  /** UZS on orders still in progress. */
  pending: number
  last_sale_at: number | null
}

export async function getDesignerPayouts(db: D1Database): Promise<DesignerPayoutRow[]> {
  return safeQuery('getDesignerPayouts', async () => {
    const { results } = await db
      .prepare(
        `SELECT u.id AS user_id, u.designer_handle, u.name, u.phone, u.telegram_username, u.status,
                (SELECT COUNT(*) FROM artworks a WHERE a.user_id = u.id AND a.status = 'approved') AS works_approved,
                COALESCE(SUM(CASE WHEN o.status != 'cancelled' THEN s.quantity ELSE 0 END), 0) AS units_sold,
                COALESCE(SUM(CASE WHEN o.status != 'cancelled' THEN s.designer_share ELSE 0 END), 0) AS earned,
                COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN s.designer_share ELSE 0 END), 0) AS payable,
                COALESCE(SUM(CASE WHEN o.status NOT IN ('delivered', 'cancelled') THEN s.designer_share ELSE 0 END), 0) AS pending,
                MAX(CASE WHEN o.status != 'cancelled' THEN s.created_at END) AS last_sale_at
         FROM users u
         LEFT JOIN artwork_sales s ON s.designer_user_id = u.id
         LEFT JOIN orders o ON o.id = s.order_id
         WHERE u.is_designer = 1 OR s.id IS NOT NULL
         GROUP BY u.id
         ORDER BY payable DESC, earned DESC, u.designer_handle`,
      )
      .all<DesignerPayoutRow>()
    return results
  })
}

/**
 * Account deletion (App Store / Play policy: an app that lets people create an
 * account must let them delete it). Orders are commercial records and stay, so
 * the row is anonymised rather than removed: every personal field is blanked,
 * the login paths are severed, and the id keeps its foreign keys intact.
 */
export async function anonymizeUser(db: D1Database, userId: number): Promise<void> {
  return safeQuery('anonymizeUser', async () => {
    const stamp = `deleted_${userId}_${Date.now()}@deleted.loom`
    await db.batch([
      db.prepare('DELETE FROM user_identities WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').bind(userId),
      db.prepare('DELETE FROM favourites WHERE user_id = ?').bind(userId),
      db.prepare("UPDATE artworks SET status = 'rejected', reject_note = 'Аккаунт удалён', updated_at = ? WHERE user_id = ? AND status != 'rejected'").bind(Date.now(), userId),
      db
        .prepare(
          `UPDATE users SET email = ?, password_hash = 'deleted', name = NULL, phone = NULL,
             avatar_key = NULL, location_preset = NULL, telegram_user_id = NULL, telegram_username = NULL,
             first_name = NULL, last_name = NULL, status = 'deleted', delete_requested_at = NULL,
             is_designer = 0, designer_handle = NULL, designer_bio = NULL, tokens_valid_after = ?
           WHERE id = ?`,
        )
        .bind(stamp, nowSec(), userId),
    ])
  })
}

/**
 * How long after a payment timeout the order still holds back account
 * deletion: the customer may have paid and can still send the receipt, which
 * needs the account. Counted from the order's last pay_deadline.
 */
export const LATE_RECEIPT_MS = 24 * 60 * 60 * 1000

/**
 * SQL: orders (alias `o`) that hold back account deletion. Either still on the
 * way to the customer, or cancelled by the payment timeout less than
 * LATE_RECEIPT_MS ago (same test as TIMED_OUT_SQL in lib/prepay.ts).
 */
const openOrderSql = (o: string) => `(${o}.status NOT IN ('delivered','cancelled') OR
  (${o}.status = 'cancelled' AND ${o}.payment_method = 'p2p' AND ${o}.payment_status IN ('unpaid','failed')
   AND ${o}.pay_deadline > ${Date.now() - LATE_RECEIPT_MS}
   AND (SELECT note FROM order_status_log WHERE order_id = ${o}.id ORDER BY id DESC LIMIT 1) = 'payment_timeout'))`

export async function hasOpenOrders(db: D1Database, userId: number): Promise<boolean> {
  return safeQuery('hasOpenOrders', async () =>
    !!(await db.prepare(`SELECT 1 AS x FROM orders o WHERE o.user_id = ? AND ${openOrderSql('o')} LIMIT 1`).bind(userId).first()))
}

/** Set (now) or clear (null) the scheduled deletion (migration 0030). */
export async function setDeleteRequested(db: D1Database, userId: number, at: number | null): Promise<void> {
  return safeQuery('setDeleteRequested', async () => {
    await db.prepare('UPDATE users SET delete_requested_at = ? WHERE id = ?').bind(at, userId).run()
  })
}

/**
 * Run every scheduled deletion that is due: the user asked, and no order holds
 * it back any more. With a userId only that user is looked at (right after one
 * of their orders closes); without, up to 20 users (the minute sweep). A
 * deletion that fails keeps its delete_requested_at, so the next sweep takes
 * it again. Never throws; returns how many accounts were wiped.
 */
export async function finishScheduledDeletions(db: D1Database, userId: number | null = null): Promise<number> {
  let done = 0
  try {
    // ponytail: no index on delete_requested_at, the users table is scanned
    // once a minute. Add a partial index when it has tens of thousands of rows.
    const { results } = await db.prepare(
      `SELECT u.id FROM users u WHERE u.delete_requested_at IS NOT NULL AND u.status != 'deleted'
         AND (?1 IS NULL OR u.id = ?1)
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = u.id AND ${openOrderSql('o')})
       LIMIT 20`,
    ).bind(userId).all<{ id: number }>()
    for (const u of results) {
      try { await anonymizeUser(db, u.id); done++ } catch (err) {
        console.error(`[deletion] scheduled deletion of user ${u.id} failed, the next sweep retries:`, err)
      }
    }
  } catch (err) {
    console.error('[deletion] scheduled deletion lookup failed:', err)
  }
  return done
}

/** Stamp a successful sign-in. Used by the OAuth flow (migration 0017). */
export async function touchUserLogin(db: D1Database, userId: number): Promise<void> {
  return safeQuery('touchUserLogin', async () => {
    await db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(Date.now(), userId).run()
  })
}

// LOOM-241: shared taxonomy, retaining inactive assignments for existing work.
export interface ArtworkCategory {
  id: number
  name_ru: string
  name_uz: string
  name_en: string
  active: number
}

export async function getArtworkCategories(db: D1Database, admin = false): Promise<ArtworkCategory[]> {
  return safeQuery('getArtworkCategories', async () => {
    const { results } = await db.prepare(`SELECT c.* FROM artwork_categories c
      ${admin ? '' : "WHERE c.active = 1 OR EXISTS (SELECT 1 FROM artworks a WHERE a.category_id = c.id AND a.status = 'approved')"}
      ORDER BY c.id`).all<ArtworkCategory>()
    return results
  })
}

export async function getArtworkCategory(db: D1Database, id: number): Promise<ArtworkCategory | null> {
  return safeQuery('getArtworkCategory', () =>
    db.prepare('SELECT * FROM artwork_categories WHERE id = ?').bind(id).first<ArtworkCategory>())
}

export async function saveArtworkCategory(db: D1Database, id: number | null, value: Omit<ArtworkCategory, 'id' | 'active'> & { active?: number }) {
  return safeQuery('saveArtworkCategory', async () => {
    const params = [value.name_ru, value.name_uz, value.name_en]
    const result = id === null
      ? await db.prepare('INSERT INTO artwork_categories (name_ru, name_uz, name_en, active) VALUES (?, ?, ?, ?)').bind(...params, value.active ?? 1).run()
      : await db.prepare('UPDATE artwork_categories SET name_ru = ?, name_uz = ?, name_en = ?, active = COALESCE(?, active) WHERE id = ?').bind(...params, value.active ?? null, id).run()
    return id ?? Number(result.meta.last_row_id)
  })
}

export async function updateArtworkDetails(db: D1Database, id: number, value: {
  title: string; tags: string | null; markup: number; category_id: number
}): Promise<boolean> {
  return safeQuery('updateArtworkDetails', async () => {
    // Preserve the current inactive assignment, but do not allow a new one.
    const now = Date.now()
    const result = await db.prepare(`UPDATE artworks SET price_updated_at = CASE WHEN markup != ? THEN ? ELSE price_updated_at END,
      title = ?, tags = ?, markup = ?, category_id = ?, updated_at = ?
      WHERE id = ? AND EXISTS (SELECT 1 FROM artwork_categories c WHERE c.id = ? AND (c.active = 1 OR artworks.category_id = c.id))`)
      .bind(value.markup, now, value.title, value.tags, value.markup, value.category_id, now, id, value.category_id).run()
    return result.meta.changes > 0
  })
}

// ─── Instagram posts (migration 0024, PRD-213) ───────────────────────────────
// Rules (caption limits, which status may move where) live in lib/instagram.ts.
// Every write carries its expected status in the WHERE clause, so an admin
// edit and the publishing cron claiming the same row cannot both win.

export interface IgPost {
  id: number
  caption_uz: string
  caption_ru: string
  caption_en: string
  langs: string
  media_key: string | null
  media_url: string | null
  publish_at: string | null
  status: string
  source: string
  attempts: number
  error: string | null
  ig_container_id: string | null
  ig_media_id: string | null
  permalink: string | null
  created_by: number | null
  approved_by: number | null
  approved_at: string | null
  published_at: string | null
  created_at: string
  updated_at: string
}

export type IgPostContent = Pick<IgPost, 'caption_uz' | 'caption_ru' | 'caption_en' | 'langs' | 'media_key' | 'media_url' | 'publish_at'>

export async function listIgPosts(db: D1Database, status: string | null): Promise<IgPost[]> {
  return safeQuery('listIgPosts', async () => {
    // ponytail: newest 200, no paging; add page/limit when the list outgrows it.
    const where = status ? 'WHERE status = ?' : ''
    const stmt = db.prepare(`SELECT * FROM ig_posts ${where} ORDER BY COALESCE(publish_at, created_at) DESC, id DESC LIMIT 200`)
    return (await (status ? stmt.bind(status) : stmt).all<IgPost>()).results
  })
}

export async function getIgPost(db: D1Database, id: number): Promise<IgPost | null> {
  return safeQuery('getIgPost', () => db.prepare('SELECT * FROM ig_posts WHERE id = ?').bind(id).first<IgPost>())
}

export async function insertIgPost(db: D1Database, value: IgPostContent, adminId: number, now: string): Promise<number> {
  return safeQuery('insertIgPost', async () => {
    const result = await db.prepare(`INSERT INTO ig_posts
      (caption_uz, caption_ru, caption_en, langs, media_key, media_url, publish_at, status, source, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 'manual', ?, ?, ?)`)
      .bind(value.caption_uz, value.caption_ru, value.caption_en, value.langs, value.media_key, value.media_url, value.publish_at, adminId, now, now)
      .run()
    return Number(result.meta.last_row_id)
  })
}

/** Save new content. `changed` sends an approved post back to draft (R-1). False when the status moved meanwhile. */
export async function updateIgPostContent(
  db: D1Database, id: number, value: IgPostContent, changed: boolean, editable: readonly string[], now: string,
): Promise<boolean> {
  return safeQuery('updateIgPostContent', async () => {
    const back = changed ? "status = 'approved'" : '0'
    const result = await db.prepare(`UPDATE ig_posts SET
      caption_uz = ?, caption_ru = ?, caption_en = ?, langs = ?, media_key = ?, media_url = ?, publish_at = ?,
      approved_by = CASE WHEN ${back} THEN NULL ELSE approved_by END,
      approved_at = CASE WHEN ${back} THEN NULL ELSE approved_at END,
      status = CASE WHEN ${back} THEN 'draft' ELSE status END,
      updated_at = ?
      WHERE id = ? AND status IN (${editable.map(() => '?').join(', ')})`)
      .bind(value.caption_uz, value.caption_ru, value.caption_en, value.langs, value.media_key, value.media_url, value.publish_at, now, id, ...editable)
      .run()
    return result.meta.changes > 0
  })
}

/**
 * Move a post between statuses. Approval records who and when; any other move
 * clears it. Back to draft also resets the publishing attempt state.
 * `updatedAt`, when given, must still match: the content that was checked is
 * the content that gets approved.
 */
export async function moveIgPost(
  db: D1Database, id: number, from: readonly string[], to: string, adminId: number, now: string, updatedAt?: string,
): Promise<boolean> {
  return safeQuery('moveIgPost', async () => {
    const approved = to === 'approved'
    const reset = to === 'draft' ? ', attempts = 0, error = NULL, ig_container_id = NULL' : ''
    const result = await db.prepare(`UPDATE ig_posts SET status = ?, approved_by = ?, approved_at = ?, updated_at = ?${reset}
      WHERE id = ? AND status IN (${from.map(() => '?').join(', ')})${updatedAt ? ' AND updated_at = ?' : ''}`)
      .bind(to, approved ? adminId : null, approved ? now : null, now, id, ...from, ...(updatedAt ? [updatedAt] : []))
      .run()
    return result.meta.changes > 0
  })
}

export async function getIgSetting(db: D1Database, key: string): Promise<{ value: string; updated_by: number | null; updated_at: string } | null> {
  return safeQuery('getIgSetting', () =>
    db.prepare('SELECT value, updated_by, updated_at FROM ig_settings WHERE key = ?').bind(key).first())
}

export async function setIgSetting(db: D1Database, key: string, value: string, adminId: number, now: string): Promise<void> {
  return safeQuery('setIgSetting', async () => {
    await db.prepare(`INSERT INTO ig_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .bind(key, value, adminId, now).run()
  })
}

// ─── Instagram publishing cron (LOOM-271) ────────────────────────────────────

/**
 * Posts the cron may take: approved and due, or left in publishing by a run
 * that stopped before `staleBefore` (a container still processing, or a crash).
 */
export async function listDueIgPosts(db: D1Database, now: string, staleBefore: string, limit: number): Promise<IgPost[]> {
  return safeQuery('listDueIgPosts', async () => (await db.prepare(`SELECT * FROM ig_posts
    WHERE approved_by IS NOT NULL
      AND ((status = 'approved' AND publish_at <= ?) OR (status = 'publishing' AND updated_at < ?))
    ORDER BY publish_at, id LIMIT ?`).bind(now, staleBefore, limit).all<IgPost>()).results)
}

/** Take a post for this run. False when another run or an admin edit got there first. */
export async function claimIgPost(db: D1Database, post: Pick<IgPost, 'id' | 'status' | 'updated_at'>, now: string): Promise<boolean> {
  return safeQuery('claimIgPost', async () => (await db.prepare(`UPDATE ig_posts SET status = 'publishing', updated_at = ?
    WHERE id = ? AND status = ? AND updated_at = ? AND approved_by IS NOT NULL`)
    .bind(now, post.id, post.status, post.updated_at).run()).meta.changes > 0)
}

export type IgPublishFields = Partial<Pick<IgPost, 'status' | 'attempts' | 'error' | 'ig_container_id' | 'ig_media_id' | 'permalink' | 'published_at'>>

/** Write the cron's result on a post it holds (status publishing). False when it no longer holds it. */
export async function settleIgPost(db: D1Database, id: number, fields: IgPublishFields, now: string): Promise<boolean> {
  return safeQuery('settleIgPost', async () => {
    // Column names come from the IgPublishFields keys only, never from input.
    const keys = Object.keys(fields) as (keyof IgPublishFields)[]
    const result = await db.prepare(`UPDATE ig_posts SET ${keys.map((k) => `${k} = ?, `).join('')}updated_at = ?
      WHERE id = ? AND status = 'publishing'`).bind(...keys.map((k) => fields[k] ?? null), now, id).run()
    return result.meta.changes > 0
  })
}

/** Switch the kill switch on from the cron. True only for the call that switched it. */
export async function pauseIgPublishing(db: D1Database, now: string): Promise<boolean> {
  return safeQuery('pauseIgPublishing', async () => (await db.prepare(`UPDATE ig_settings SET value = '1', updated_by = NULL, updated_at = ?
    WHERE key = 'publish_paused' AND value = '0'`).bind(now).run()).meta.changes > 0)
}

// ─── Instagram insights (LOOM-273, migration 0026) ───────────────────────────

export interface IgInsight {
  scope: 'account' | 'media'
  ig_media_id: string | null
  metric: string
  period: string
  end_time: string | null
  value: number
}

/** Media ids of posts this system published since `since` (ISO). */
export async function listPublishedIgMediaIds(db: D1Database, since: string): Promise<string[]> {
  return safeQuery('listPublishedIgMediaIds', async () => (await db.prepare(`SELECT ig_media_id FROM ig_posts
    WHERE status = 'published' AND ig_media_id IS NOT NULL AND published_at >= ?
    ORDER BY published_at DESC`).bind(since).all<{ ig_media_id: string }>()).results.map((r) => r.ig_media_id))
}

/** Insert or refresh rows on the unique key, so a second pull adds no duplicates. */
export async function upsertIgInsights(db: D1Database, rows: IgInsight[], fetchedAt: string): Promise<void> {
  if (!rows.length) return
  return safeQuery('upsertIgInsights', async () => {
    const stmt = db.prepare(`INSERT INTO ig_insights (scope, ig_media_id, metric, period, end_time, value, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (scope, COALESCE(ig_media_id, ''), metric, period, COALESCE(end_time, ''))
      DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at`)
    await db.batch(rows.map((r) => stmt.bind(r.scope, r.ig_media_id, r.metric, r.period, r.end_time, r.value, fetchedAt)))
  })
}

export interface IgPostInsightRow {
  id: number
  ig_media_id: string
  permalink: string | null
  published_at: string
  metric: string | null
  value: number | null
  fetched_at: string | null
}

/** Published posts since `since` with their summed media metrics (one row per post and metric). */
export async function listIgPostInsights(db: D1Database, since: string): Promise<IgPostInsightRow[]> {
  return safeQuery('listIgPostInsights', async () => (await db.prepare(`SELECT p.id, p.ig_media_id, p.permalink, p.published_at,
      i.metric, SUM(i.value) AS value, MAX(i.fetched_at) AS fetched_at
    FROM ig_posts p
    LEFT JOIN ig_insights i ON i.scope = 'media' AND i.ig_media_id = p.ig_media_id
    WHERE p.status = 'published' AND p.ig_media_id IS NOT NULL AND p.published_at >= ?
    GROUP BY p.id, i.metric
    ORDER BY p.published_at DESC, p.id DESC`).bind(since).all<IgPostInsightRow>()).results)
}

// ─── Instagram ads (migration 0027, LOOM-276) ────────────────────────────────

export interface IgAd {
  id: number
  ig_post_id: number
  campaign_id: string | null
  adset_id: string | null
  ad_id: string | null
  budget_usd_cents: number
  budget_type: string
  start_at: string
  end_at: string
  status_seen: string | null
  created_by: number | null
  created_at: string
  error: string | null
}

export type IgAdFields = Partial<Pick<IgAd, 'campaign_id' | 'adset_id' | 'ad_id' | 'status_seen' | 'error'>>

export async function listIgAds(db: D1Database): Promise<IgAd[]> {
  // ponytail: newest 50, no paging; at about one ad a week that is a year.
  return safeQuery('listIgAds', async () => (await db.prepare('SELECT * FROM ig_ads ORDER BY id DESC LIMIT 50').all<IgAd>()).results)
}

export async function getIgAd(db: D1Database, id: number): Promise<IgAd | null> {
  return safeQuery('getIgAd', () => db.prepare('SELECT * FROM ig_ads WHERE id = ?').bind(id).first<IgAd>())
}

export async function insertIgAd(
  db: D1Database, value: Pick<IgAd, 'ig_post_id' | 'budget_usd_cents' | 'start_at' | 'end_at'>, adminId: number, now: string,
): Promise<number> {
  return safeQuery('insertIgAd', async () => Number((await db.prepare(`INSERT INTO ig_ads
    (ig_post_id, budget_usd_cents, budget_type, start_at, end_at, created_by, created_at) VALUES (?, ?, 'lifetime', ?, ?, ?, ?)`)
    .bind(value.ig_post_id, value.budget_usd_cents, value.start_at, value.end_at, adminId, now).run()).meta.last_row_id))
}

export async function updateIgAd(db: D1Database, id: number, fields: IgAdFields): Promise<void> {
  return safeQuery('updateIgAd', async () => {
    // Column names come from the IgAdFields keys only, never from input.
    const keys = Object.keys(fields) as (keyof IgAdFields)[]
    if (!keys.length) return
    await db.prepare(`UPDATE ig_ads SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .bind(...keys.map((k) => fields[k] ?? null), id).run()
  })
}

/** Budgets that can still be spent: ads with an ad set (the budget lives there) that have not ended. */
export async function committedIgAdCents(db: D1Database, now: string): Promise<number> {
  return safeQuery('committedIgAdCents', async () => Number((await db.prepare(
    'SELECT COALESCE(SUM(budget_usd_cents), 0) AS cents FROM ig_ads WHERE adset_id IS NOT NULL AND end_at > ?',
  ).bind(now).first<{ cents: number }>())?.cents ?? 0))
}
