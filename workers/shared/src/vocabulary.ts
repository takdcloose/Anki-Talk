// Vocabulary replacement in D1, used by the batch API.
// The daily job uploads every expression in the Anki collection in chunks and commits once.

import { cleanText, normalizeExpression } from "./expressions";

export const MAX_VOCABULARY_ENTRY_LENGTH = 200;
export const MAX_ENTRIES_PER_CHUNK = 1000;
/** Rows per INSERT statement: D1 allows at most 100 bound parameters per statement. */
const ROWS_PER_INSERT = 25;
/** An upload that was never committed is removed after this long. */
const STALE_UPLOAD_MS = 24 * 60 * 60 * 1000;

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const CONTENT_HASH = /^[0-9a-f]{64}$/;

/** A request the uploader must fix. The message is safe to return. */
export class VocabularyRequestError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 | 409 = 400,
	) {
		super(message);
		this.name = "VocabularyRequestError";
	}
}

export interface VocabularyMeta {
	count: number;
	updatedAt: string | null;
	contentHash: string | null;
}

export async function getVocabularyMeta(db: D1Database): Promise<VocabularyMeta> {
	const row = await db
		.prepare("SELECT entry_count, updated_at, content_hash FROM vocabulary_meta WHERE id = 1")
		.first<{ entry_count: number; updated_at: string; content_hash: string | null }>();
	if (!row) return { count: 0, updatedAt: null, contentHash: null };
	return { count: row.entry_count, updatedAt: row.updated_at, contentHash: row.content_hash };
}

/** Starts an upload. Also removes uploads that were abandoned. */
export async function startUpload(db: D1Database, now: Date = new Date()): Promise<string> {
	const id = crypto.randomUUID();
	const staleBefore = new Date(now.getTime() - STALE_UPLOAD_MS).toISOString();
	await db.batch([
		db.prepare("DELETE FROM vocabulary_staging WHERE upload_id IN (SELECT id FROM vocabulary_uploads WHERE created_at < ?1)").bind(staleBefore),
		db.prepare("DELETE FROM vocabulary_uploads WHERE created_at < ?1").bind(staleBefore),
		db.prepare("INSERT INTO vocabulary_uploads (id, created_at) VALUES (?1, ?2)").bind(id, now.toISOString()),
	]);
	return id;
}

async function assertUploadExists(db: D1Database, uploadId: string): Promise<void> {
	const row = await db.prepare("SELECT id FROM vocabulary_uploads WHERE id = ?1").bind(uploadId).first();
	if (!row) throw new VocabularyRequestError("No such upload. It may have expired or been committed.", 404);
}

/**
 * Adds a chunk of entries to an upload. Each entry is either a string (offered
 * in conversation) or `{ expression, conversation }`. Entries that are empty,
 * too long or contain control characters are skipped and counted. Duplicates
 * (by normalized key) are stored once, offered in conversation if any copy is.
 */
export async function addUploadEntries(
	db: D1Database,
	uploadId: string,
	expressions: unknown,
): Promise<{ accepted: number; skipped: number; staged: number }> {
	if (!Array.isArray(expressions)) throw new VocabularyRequestError("expressions must be an array.");
	if (expressions.length > MAX_ENTRIES_PER_CHUNK) {
		throw new VocabularyRequestError(`At most ${MAX_ENTRIES_PER_CHUNK} expressions per request.`);
	}
	await assertUploadExists(db, uploadId);

	const entries = new Map<string, { expression: string; conversation: boolean }>();
	let skipped = 0;
	for (const item of expressions) {
		let value: unknown = item;
		let conversation = true;
		if (item !== null && typeof item === "object" && !Array.isArray(item)) {
			const record = item as Record<string, unknown>;
			value = record.expression;
			if (record.conversation !== undefined && typeof record.conversation !== "boolean") {
				skipped++;
				continue;
			}
			conversation = record.conversation !== false;
		}
		if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) {
			skipped++;
			continue;
		}
		const expression = cleanText(value);
		const normalized = normalizeExpression(expression);
		if (expression.length === 0 || expression.length > MAX_VOCABULARY_ENTRY_LENGTH || normalized.length === 0) {
			skipped++;
			continue;
		}
		const existing = entries.get(normalized);
		if (existing) existing.conversation ||= conversation;
		else entries.set(normalized, { expression, conversation });
	}

	// Multi-row inserts (D1 allows 100 bound parameters per statement, 4 per row)
	// and the count, in one batch: one round trip to the database.
	const rows = [...entries];
	const statements: D1PreparedStatement[] = [];
	for (let start = 0; start < rows.length; start += ROWS_PER_INSERT) {
		const slice = rows.slice(start, start + ROWS_PER_INSERT);
		const values = slice.map(() => "(?, ?, ?, ?)").join(", ");
		const params = slice.flatMap(([normalized, entry]) => [uploadId, normalized, entry.expression, entry.conversation ? 1 : 0]);
		statements.push(
			db
				.prepare(
					`INSERT INTO vocabulary_staging (upload_id, normalized, expression, for_conversation) VALUES ${values}
					 ON CONFLICT (upload_id, normalized) DO UPDATE
					 SET for_conversation = MAX(vocabulary_staging.for_conversation, excluded.for_conversation)`,
				)
				.bind(...params),
		);
	}
	// The distinct entries staged so far. The uploader commits with this number,
	// so the server's de-duplication, not the uploader's, decides the count.
	statements.push(db.prepare("SELECT COUNT(*) AS n FROM vocabulary_staging WHERE upload_id = ?1").bind(uploadId));
	const results = await db.batch<{ n: number }>(statements);
	const staged = results[results.length - 1].results[0];
	return { accepted: entries.size, skipped, staged: Number(staged?.n ?? 0) };
}

/**
 * Replaces the vocabulary with the upload's entries in one transaction.
 * `expectedCount` must equal the number of distinct entries staged, so a
 * partly sent upload is never committed.
 */
export async function commitUpload(
	db: D1Database,
	uploadId: string,
	options: { expectedCount: unknown; contentHash?: unknown },
	now: Date = new Date(),
): Promise<VocabularyMeta> {
	const { expectedCount } = options;
	if (typeof expectedCount !== "number" || !Number.isInteger(expectedCount) || expectedCount < 0) {
		throw new VocabularyRequestError("expected_count must be a non-negative integer.");
	}
	const contentHash = options.contentHash ?? null;
	if (contentHash !== null && (typeof contentHash !== "string" || !CONTENT_HASH.test(contentHash))) {
		throw new VocabularyRequestError("content_hash must be a lower-case hex SHA-256.");
	}
	await assertUploadExists(db, uploadId);

	const staged = await db
		.prepare("SELECT COUNT(*) AS n FROM vocabulary_staging WHERE upload_id = ?1")
		.bind(uploadId)
		.first<{ n: number }>();
	const stagedCount = Number(staged?.n ?? 0);
	if (stagedCount !== expectedCount) {
		throw new VocabularyRequestError(
			`The upload has ${stagedCount} distinct entries, but expected_count is ${expectedCount}. Nothing was changed.`,
			409,
		);
	}

	const updatedAt = now.toISOString();
	// D1 runs a batch as one transaction: either all of it applies or none.
	await db.batch([
		db.prepare("DELETE FROM vocabulary WHERE normalized NOT IN (SELECT normalized FROM vocabulary_staging WHERE upload_id = ?1)").bind(uploadId),
		db
			.prepare(
				`INSERT INTO vocabulary (normalized, expression, for_conversation)
				 SELECT normalized, expression, for_conversation FROM vocabulary_staging WHERE upload_id = ?1
				 ON CONFLICT (normalized) DO UPDATE
				 SET expression = excluded.expression, for_conversation = excluded.for_conversation
				 WHERE vocabulary.expression <> excluded.expression OR vocabulary.for_conversation <> excluded.for_conversation`,
			)
			.bind(uploadId),
		db
			.prepare(
				`INSERT INTO vocabulary_meta (id, updated_at, entry_count, content_hash) VALUES (1, ?1, ?2, ?3)
				 ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at,
				   entry_count = excluded.entry_count, content_hash = excluded.content_hash`,
			)
			.bind(updatedAt, stagedCount, contentHash),
		db.prepare("DELETE FROM vocabulary_staging WHERE upload_id = ?1").bind(uploadId),
		db.prepare("DELETE FROM vocabulary_uploads WHERE id = ?1").bind(uploadId),
	]);
	return { count: stagedCount, updatedAt, contentHash: contentHash as string | null };
}

export const DEFAULT_CONVERSATION_LIMIT = 1500;

/**
 * Expressions to offer in conversation: all of them when there are at most
 * `limit`, otherwise `limit` distinct ones picked at random.
 */
export async function sampleConversationVocabulary(
	db: D1Database,
	limit: number,
): Promise<{ total: number; expressions: string[] }> {
	const bounded = Math.max(1, Math.min(Math.trunc(limit), 10_000));
	const count = await db
		.prepare("SELECT COUNT(*) AS n FROM vocabulary WHERE for_conversation = 1")
		.first<{ n: number }>();
	const total = Number(count?.n ?? 0);
	if (total === 0) return { total, expressions: [] };
	const query =
		total <= bounded
			? db.prepare("SELECT expression FROM vocabulary WHERE for_conversation = 1 ORDER BY normalized")
			: db.prepare("SELECT expression FROM vocabulary WHERE for_conversation = 1 ORDER BY RANDOM() LIMIT ?1").bind(bounded);
	const { results } = await query.all<{ expression: string }>();
	return { total, expressions: results.map((row) => row.expression) };
}
