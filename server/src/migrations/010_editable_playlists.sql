-- Editable playlists: the owner can let listeners add their own links.
--
-- When is_editable is true, anyone who can already see the playlist (on the
-- public site, or through a share link to its collection) may append a
-- YouTube video or a Google Drive file to it. Off by default, so every
-- existing playlist stays read-only until the owner turns it on.
--
-- added_by_listener marks the rows that came in that way, so the studio can
-- tell them apart from the owner's own tracks.
ALTER TABLE playlists ADD COLUMN IF NOT EXISTS is_editable boolean NOT NULL DEFAULT false;
ALTER TABLE tracks    ADD COLUMN IF NOT EXISTS added_by_listener boolean NOT NULL DEFAULT false;
