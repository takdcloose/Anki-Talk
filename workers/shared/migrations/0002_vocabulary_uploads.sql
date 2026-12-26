-- The daily job replaces the vocabulary in chunks: start an upload, send the
-- entries in several requests, then commit. Nothing changes until the commit.

ALTER TABLE vocabulary_meta ADD COLUMN entry_count INTEGER NOT NULL DEFAULT 0;
-- SHA-256 of the committed list, computed by the uploader. Lets it skip an unchanged upload.
ALTER TABLE vocabulary_meta ADD COLUMN content_hash TEXT;

CREATE TABLE vocabulary_uploads (
	id TEXT PRIMARY KEY,
	created_at TEXT NOT NULL
);

CREATE TABLE vocabulary_staging (
	upload_id TEXT NOT NULL REFERENCES vocabulary_uploads (id) ON DELETE CASCADE,
	normalized TEXT NOT NULL,
	expression TEXT NOT NULL,
	PRIMARY KEY (upload_id, normalized)
);
