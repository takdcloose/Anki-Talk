-- Expressions the owner asked to remember. The daily job on the Muse VM turns
-- each pending reservation into an Anki card and marks it done.
CREATE TABLE reservations (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	-- As the owner said it, cleaned of extra whitespace.
	expression TEXT NOT NULL,
	-- Comparison key: see normalizeExpression() in shared/src/expressions.ts.
	normalized TEXT NOT NULL,
	-- The sentence from the conversation where the expression came up.
	context TEXT,
	-- Anything else the owner wants on the card.
	note TEXT,
	-- Where the reservation came from.
	source TEXT NOT NULL CHECK (source IN ('claude', 'muse')),
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
	-- Failed attempts by the daily job, and why the last one failed.
	attempts INTEGER NOT NULL DEFAULT 0,
	last_error TEXT,
	-- ISO 8601 timestamps in UTC.
	created_at TEXT NOT NULL,
	completed_at TEXT
);

-- At most one pending reservation per expression, even when two requests race.
CREATE UNIQUE INDEX reservations_pending_normalized ON reservations (normalized) WHERE status = 'pending';
CREATE INDEX reservations_status_created ON reservations (status, created_at);
CREATE INDEX reservations_normalized_completed ON reservations (normalized, completed_at);

-- Every expression in the owner's Anki collection, replaced in full by the daily job.
CREATE TABLE vocabulary (
	normalized TEXT PRIMARY KEY,
	expression TEXT NOT NULL
);

-- When the vocabulary was last replaced. One row at most.
CREATE TABLE vocabulary_meta (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	updated_at TEXT NOT NULL
);
