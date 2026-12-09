-- likes: one per (photo, device). client_id is a random UUID the browser keeps in localStorage.
CREATE TABLE IF NOT EXISTS likes (
  photo_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (photo_id, client_id)
);
-- like_count: denormalized COUNT(*) of likes, recomputed in the same batch as every like/unlike.
ALTER TABLE photos ADD COLUMN like_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS photos_by_likes ON photos (status, like_count, generated_at, id);
