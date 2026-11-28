-- Cross-device sync ("mã đồng bộ"). The server only stores an opaque, client-side-encrypted
-- string under a key that is a SHA-256 of the user's secret code; it can read neither.
-- Safe to rerun (IF NOT EXISTS). On Supabase: run this in the SQL editor.

CREATE TABLE IF NOT EXISTS sync_blobs (
  id         CHAR(64)    PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  data       TEXT        NOT NULL CHECK (length(data) <= 1500000),
  version    INTEGER     NOT NULL CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Daily stale-blob cleanup scans by age.
CREATE INDEX IF NOT EXISTS sync_blobs_updated_at_idx ON sync_blobs (updated_at);

-- Only the API role (the connection string's user) touches this table; keep it away from
-- Supabase's public PostgREST/anon API if RLS is enabled on the project.
ALTER TABLE sync_blobs ENABLE ROW LEVEL SECURITY;
