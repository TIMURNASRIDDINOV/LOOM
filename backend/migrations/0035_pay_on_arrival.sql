-- 0035: pay on arrival next to card prepay (LOOM-389, PRD-220).
-- Additive only. Pay on arrival reuses payment_method = 'cod' (the value old
-- cash orders already carry): no pay window, no receipt; staff confirm the
-- order before printing and mark it paid when the courier hands over the money.
-- The recipient can differ from the buyer; NULL means "same as the buyer".
-- The founder applies it remotely BEFORE the Worker deploy.
ALTER TABLE orders ADD COLUMN recipient_name TEXT;
ALTER TABLE orders ADD COLUMN recipient_phone TEXT;
ALTER TABLE orders ADD COLUMN is_gift INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN gift_note TEXT;
