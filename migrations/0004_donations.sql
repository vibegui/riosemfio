-- donations: one row per Pix charge created at AbacatePay (id = their charge id, e.g. pix_char_…).
-- pending → paid by POST /api/pix/webhook (transparent.completed); pending → expired by the cron after expiresIn.
CREATE TABLE IF NOT EXISTS donations (
  id TEXT PRIMARY KEY,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | expired
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  is_test INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS donations_created ON donations (created_at);
