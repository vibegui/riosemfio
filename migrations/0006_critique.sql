-- gen_prompt_version: PROMPT_VERSION (src/core.ts) used for the current generated image. NULL = v1 (before versioning).
-- critique: Jev's self-critique of the generation (JSON); critique_score 0-10; needs_review = 1 when it flagged something.
ALTER TABLE photos ADD COLUMN gen_prompt_version INTEGER;
ALTER TABLE photos ADD COLUMN critique TEXT;
ALTER TABLE photos ADD COLUMN critique_score INTEGER;
ALTER TABLE photos ADD COLUMN needs_review INTEGER NOT NULL DEFAULT 0;
