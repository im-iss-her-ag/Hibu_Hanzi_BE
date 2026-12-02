-- Word usage notes and example sentences (content/examples-*.txt, data-tools/apply-examples.mts).
-- Served lazily by /examples and /words/:word, never in /bundle.
-- Safe to rerun (IF NOT EXISTS / OR REPLACE). On Supabase: run this in the SQL editor.

ALTER TABLE words ADD COLUMN IF NOT EXISTS usage_vi TEXT;

CREATE TABLE IF NOT EXISTS word_examples (
  id         SERIAL      PRIMARY KEY,
  word_id    INTEGER     NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  ord        SMALLINT    NOT NULL CHECK (ord BETWEEN 1 AND 3),
  zh         TEXT        NOT NULL,
  pinyin     TEXT        NOT NULL,
  vi         TEXT        NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Its index starts with word_id, so it also serves lookups by word; no separate index needed.
  UNIQUE (word_id, ord)
);

CREATE OR REPLACE TRIGGER touch BEFORE UPDATE ON word_examples FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Same as the other content tables (01-schema.sql): RLS with no policies keeps the table out of
-- Supabase's public REST API; the backend connects as the owner, which bypasses RLS.
ALTER TABLE word_examples ENABLE ROW LEVEL SECURITY;
