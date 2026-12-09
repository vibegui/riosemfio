-- Instant generation: set when a paid image call is about to start (or the photo was just handed to the queue),
-- cleared when it ends. A recent value = "generating now" for the page, and the cron leaves the photo alone.
ALTER TABLE photos ADD COLUMN generating_at INTEGER;
-- Share clicks (native share, copy link, WhatsApp) per photo per day, next to the before/after switches.
ALTER TABLE switch_daily ADD COLUMN shares INTEGER NOT NULL DEFAULT 0;
