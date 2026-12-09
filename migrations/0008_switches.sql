-- Before/after switches in the gallery, aggregated: one row per (photo, Rio day), plus the devices that switched.
CREATE TABLE IF NOT EXISTS switch_daily (
  photo_id TEXT NOT NULL,
  day TEXT NOT NULL,
  switches INTEGER NOT NULL,
  PRIMARY KEY (photo_id, day)
);
CREATE INDEX IF NOT EXISTS switch_daily_by_day ON switch_daily (day, switches);
-- client_id = the same random device UUID as likes; unique devices per photo = COUNT(*).
CREATE TABLE IF NOT EXISTS switch_devices (
  photo_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  PRIMARY KEY (photo_id, client_id)
);
