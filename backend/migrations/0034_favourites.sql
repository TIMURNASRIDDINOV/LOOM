-- 0034 — Favourites on the account (LOOM-388). A signed-in buyer saves a
-- garment (products.id) or a designer print (artworks.id). One row per pair;
-- adding twice is a no-op. The primary key starts with user_id, so it is also
-- the per-user index the list query uses. item_id has no foreign key because
-- it points at one of two tables; the list joins and hides rows whose item is
-- gone, inactive or not approved. Additive: the Worker before this ticket
-- ignores the table. The founder applies it remotely.

CREATE TABLE IF NOT EXISTS favourites (
  user_id    INTEGER NOT NULL REFERENCES users(id),
  item_type  TEXT    NOT NULL CHECK (item_type IN ('product', 'artwork')),
  item_id    INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, item_type, item_id)
);
