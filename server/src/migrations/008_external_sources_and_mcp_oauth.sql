-- Two additions that ship together.
--
-- 1. Tracks that don't live in Dropbox. A playlist can now hold a YouTube
--    video, a Google Drive file or a direct audio URL next to its Dropbox
--    files. Existing rows are all Dropbox, so the default keeps them as they
--    are. External rows keep `file_path` NOT NULL and unique per playlist by
--    storing a synthetic key ("ext:<type>:<url>"), so the existing UNIQUE
--    constraint also stops the same link being added twice. Every stream and
--    duration path filters on source_type = 'dropbox', so an external row can
--    never be handed to the Dropbox API.
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'dropbox';
ALTER TABLE tracks ADD COLUMN IF NOT EXISTS source_url  text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'tracks_source_type_check') THEN
    ALTER TABLE tracks ADD CONSTRAINT tracks_source_type_check
      CHECK (source_type IN ('dropbox', 'youtube', 'gdrive', 'url'));
  END IF;
END $$;

-- 2. OAuth for the MCP endpoint (/mcp), so Claude can be added as a custom
--    connector with nothing but a URL. Clients register themselves (dynamic
--    client registration); the admin approves each one by logging in with the
--    existing ADMIN_EMAIL credentials. Codes and tokens are stored only as
--    SHA-256 hashes, so a database dump holds nothing usable.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id   text PRIMARY KEY,
  client_info jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash      text PRIMARY KEY,
  client_id      text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  subject        text NOT NULL,
  code_challenge text NOT NULL,
  redirect_uri   text NOT NULL,
  scopes         text[] NOT NULL DEFAULT '{}',
  resource       text,
  expires_at     timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('access', 'refresh')),
  client_id  text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  subject    text NOT NULL,
  scopes     text[] NOT NULL DEFAULT '{}',
  resource   text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_tokens_expiry_idx ON oauth_tokens (expires_at);
