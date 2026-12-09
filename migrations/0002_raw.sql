-- raw: the vision model's answer as returned (debug view in the admin MCP app). NULL for photos classified before this.
ALTER TABLE photos ADD COLUMN raw TEXT;
