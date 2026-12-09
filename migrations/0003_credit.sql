-- credit: attribution for photos we didn't take (e.g. Wikimedia Commons, CC BY/BY-SA). Shown in the gallery when set.
ALTER TABLE photos ADD COLUMN credit TEXT;
ALTER TABLE photos ADD COLUMN credit_url TEXT;
