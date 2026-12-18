// TypeScript types mirroring the D1 schema

export const ORDER_STATUSES = [
  'new',
  'confirmed',
  'producing',
  'shipped',
  'delivered',
  'cancelled',
] as const

export type OrderStatus = (typeof ORDER_STATUSES)[number]

export interface Product {
  id: number
  slug: string
  name_ru: string
  name_en: string | null
  // Added in migration 0020. Nullable: the customer site falls back to
  // name_ru, so an untranslated product still renders.
  name_uz: string | null
  description_ru: string | null
  // Added in migration 0022 (LOOM-165). Nullable, fall back to description_ru.
  description_uz: string | null
  description_en: string | null
  price: number
  glb_key: string | null
  thumbnail_key: string | null
  base_colors: string | null  // JSON: ["#FFFFFF","#1F2937"]
  product_type: string        // 'custom' (configurator) | 'ready' (buy as-is) | 'blank' (configurator, colour + size, no print)
  active: number
  display_order: number
  created_at: number
  updated_at: number
  // Added in migration 0022 (LOOM-165): configurator config as JSON text.
  // Shapes are validated in routes/admin-products.ts (parseProductConfig).
  sizes_json: string | null       // ["XS","S","M"]
  colors_json: string | null      // [{hex,name_uz,name_ru,name_en,available}]
  print_area_json: string | null  // {platen_cm:{w,h},width_frac,top_frac}
  flat_art_json: string | null    // {front:{src,src_small,print?:{x,y,w}},back:{same}}
}

export interface User {
  id: number
  email: string
  password_hash: string
  name: string | null
  phone: string | null
  avatar_key: string | null
  location_preset: string | null  // JSON: {address, lat, lng}
  created_at: number
  // Added in migration 0003
  telegram_user_id: number | null
  telegram_username: string | null
  first_name: string | null
  last_name: string | null
  role: string
  status: string
  last_login_at: number | null
  // Added in migration 0017 — designer opt-in for the artwork marketplace
  is_designer: number
  designer_handle: string | null
  designer_bio: string | null
  // Added in migration 0019 — the notification switches in the cabinet.
  // Nullable in TS because a row read before the migration ran has neither.
  notify_orders: number | null
  notify_promo: number | null
  // Added in migration 0021 — tokens with iat before this (unix s) are rejected.
  tokens_valid_after?: number | null
  // Added in migration 0030 — deletion asked for while an order was still open.
  delete_requested_at?: number | null
}

/** A social sign-in linked to a user. Added in migration 0017. */
export interface UserIdentity {
  id: number
  user_id: number
  provider: string   // google|facebook|discord
  provider_user_id: string
  email: string | null
  avatar_url: string | null
  created_at: number
}

export interface AuthSession {
  id: string
  phone: string
  status: string   // pending|verified|failed|expired|used
  jwt: string | null
  user_id: number | null
  telegram_user_id: number | null
  created_at: number
  expires_at: number
  purpose: string  // login|reset|webapp (webapp = Telegram Mini App onboarding)
}

// Admin team roles, most→least privileged.
export const ADMIN_ROLES = ['owner', 'manager', 'staff'] as const
export type AdminRole = (typeof ADMIN_ROLES)[number]

export interface UserActivity {
  id: number
  user_id: number
  action: string
  metadata: string | null
  created_at: number
}

export interface NotificationSent {
  id: number
  user_id: number
  message: string
  button_label: string | null
  button_url: string | null
  telegram_message_id: number | null
  sent_at: number
  sent_by_admin_id: number | null
  status: string
  error_detail: string | null
}

export interface PageVisit {
  id: number
  session_id: string
  page: string
  device_type: string | null
  os: string | null
  browser: string | null
  referrer: string | null
  visited_at: number
}

export interface Admin {
  id: number
  email: string
  password_hash: string
  created_at: number
  role: string  // owner|manager|staff
  tokens_valid_after?: number | null  // migration 0021
  disabled_at?: number | null  // migration 0033; undefined before it is applied
}

export interface Order {
  id: number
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
  status: OrderStatus
  created_at: number
  updated_at: number
  // Added in migration 0009 — production proofs + print artwork + approval
  front_print_key: string | null
  back_print_key: string | null
  front_mockup_key: string | null
  back_mockup_key: string | null
  back_logo_key: string | null
  proof_approved_at: number | null
  proof_approved_by: number | null
  // Added in migration 0010 — interactive 3D review model (.glb)
  model_key: string | null
  // Added in migration 0011
  payment_method: string          // cod (pay on arrival) | p2p | payme | click | uzum
  payment_status: string          // unpaid | pending | paid | refunded | failed
  paid_at: number | null
  // Added in migration 0030 — prepayment by card transfer
  delivery_fee: number            // so'm, already inside total_price
  pay_deadline: number | null
  receipt_key: string | null
  receipt_at: number | null
  pay_reminded_at: number | null
  pay_checked_by: number | null
  pay_checked_at: number | null
  pay_reject_reason: string | null
  // Added in migration 0035 — recipient (NULL = the buyer) and gift
  recipient_name: string | null
  recipient_phone: string | null
  is_gift: number                 // 0 | 1
  gift_note: string | null
}

export interface OrderStatusLog {
  id: number
  order_id: number
  old_status: string | null
  new_status: string
  changed_by: number | null
  changed_at: number
  note: string | null
}

// Migration 0013 — Workers AI neuron ledger for the admin model-comparison
// spike. One row per dispatched env.AI.run(), including failures (a failed
// call can still burn neurons). See lib/ai-models.ts for the estimates.
export interface AiUsage {
  id: number
  model: string
  est_neurons: number
  run_id: string
  prompt: string
  created_at: number
  // Migration 0014 — multi-provider ledger (Workers AI neurons + Google USD)
  provider: string        // 'workers-ai' | 'google'
  est_cost_usd: number    // dollars; 0 for Workers AI rows
}
