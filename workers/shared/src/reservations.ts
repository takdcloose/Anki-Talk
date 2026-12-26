// Reservation queue in D1. Shared by the MCP server (Claude) and the batch API (Muse).
// Every query is parameterized.

import { parseReservationInput, type ReservationSource } from "./expressions";

export interface Reservation {
	id: number;
	expression: string;
	context: string | null;
	note: string | null;
	source: ReservationSource;
	attempts: number;
	lastError: string | null;
	createdAt: string;
}

interface ReservationRow {
	id: number;
	expression: string;
	context: string | null;
	note: string | null;
	source: ReservationSource;
	attempts: number;
	last_error: string | null;
	created_at: string;
}

function toReservation(row: ReservationRow): Reservation {
	return {
		id: row.id,
		expression: row.expression,
		context: row.context,
		note: row.note,
		source: row.source,
		attempts: row.attempts,
		lastError: row.last_error,
		createdAt: row.created_at,
	};
}

/**
 * Why an expression cannot be reserved again:
 * - `pending`: a reservation is waiting for the daily job.
 * - `in_anki`: the expression is in the Anki vocabulary.
 * - `card_created`: the daily job made the card, and the vocabulary has not been refreshed since.
 */
export type DuplicateReason = "pending" | "in_anki" | "card_created";

export type ReserveResult =
	| { status: "reserved"; reservation: Reservation }
	| { status: "duplicate"; reason: DuplicateReason; expression: string };

/** Finds why an expression (by its normalized key) is already taken, if it is. */
export async function findDuplicate(
	db: D1Database,
	normalized: string,
): Promise<{ reason: DuplicateReason; expression: string } | null> {
	const [vocabulary, pending, recentlyDone] = await db.batch<{ expression: string }>([
		db.prepare("SELECT expression FROM vocabulary WHERE normalized = ?1").bind(normalized),
		db.prepare("SELECT expression FROM reservations WHERE normalized = ?1 AND status = 'pending' LIMIT 1").bind(normalized),
		// A done reservation counts until the vocabulary is replaced after it was completed.
		db
			.prepare(
				`SELECT r.expression FROM reservations r
				 WHERE r.normalized = ?1 AND r.status = 'done'
				   AND r.completed_at > COALESCE((SELECT updated_at FROM vocabulary_meta WHERE id = 1), '')
				 LIMIT 1`,
			)
			.bind(normalized),
	]);
	const pick = (result: D1Result<{ expression: string }>) => result.results[0]?.expression;
	const inAnki = pick(vocabulary);
	if (inAnki !== undefined) return { reason: "in_anki", expression: inAnki };
	const waiting = pick(pending);
	if (waiting !== undefined) return { reason: "pending", expression: waiting };
	const created = pick(recentlyDone);
	if (created !== undefined) return { reason: "card_created", expression: created };
	return null;
}

/**
 * Reserves an expression unless it is already reserved or in Anki.
 * Throws InvalidReservationError for input that cannot be reserved.
 */
export async function reserveExpression(
	db: D1Database,
	raw: { expression: unknown; context?: unknown; note?: unknown; source: unknown },
	now: Date = new Date(),
): Promise<ReserveResult> {
	const input = parseReservationInput(raw);

	const duplicate = await findDuplicate(db, input.normalized);
	if (duplicate) return { status: "duplicate", ...duplicate };

	// The partial unique index makes a concurrent second insert a no-op.
	const row = await db
		.prepare(
			`INSERT OR IGNORE INTO reservations (expression, normalized, context, note, source, status, created_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6)
			 RETURNING id, expression, context, note, source, attempts, last_error, created_at`,
		)
		.bind(input.expression, input.normalized, input.context, input.note, input.source, now.toISOString())
		.first<ReservationRow>();

	if (!row) {
		const raced = await findDuplicate(db, input.normalized);
		return { status: "duplicate", reason: raced?.reason ?? "pending", expression: raced?.expression ?? input.expression };
	}
	return { status: "reserved", reservation: toReservation(row) };
}

export const MAX_PENDING_LISTED = 50;
export const MAX_ERROR_LENGTH = 500;

/** A completion report the daily job must fix. The message is safe to return. */
export class ReservationResultError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 | 409,
	) {
		super(message);
		this.name = "ReservationResultError";
	}
}

export type ReservationOutcome = { outcome: "done" } | { outcome: "failed"; error: string };

/** Checks a completion report from the daily job. Throws ReservationResultError. */
export function parseReservationOutcome(raw: { outcome?: unknown; error?: unknown }): ReservationOutcome {
	if (raw.outcome === "done") return { outcome: "done" };
	if (raw.outcome === "failed") {
		if (typeof raw.error !== "string" || raw.error.trim().length === 0) {
			throw new ReservationResultError("error must describe why the card could not be made.", 400);
		}
		const error = raw.error.replace(/[\u0000-\u001F\u007F-\u009F]+/g, " ").trim().slice(0, MAX_ERROR_LENGTH);
		return { outcome: "failed", error };
	}
	throw new ReservationResultError('outcome must be "done" or "failed".', 400);
}

/**
 * Records what the daily job did with a reservation.
 * - done: the card was added and synced. Reporting done again is harmless, so a retry after a lost response is safe.
 * - failed: the reservation stays pending; the attempt and the reason are recorded.
 */
export async function recordOutcome(
	db: D1Database,
	id: number,
	result: ReservationOutcome,
	now: Date = new Date(),
): Promise<{ id: number; status: "pending" | "done"; attempts: number }> {
	if (!Number.isSafeInteger(id) || id <= 0) throw new ReservationResultError("No such reservation.", 404);

	if (result.outcome === "done") {
		const updated = await db
			.prepare(
				`UPDATE reservations SET status = 'done', completed_at = ?2, last_error = NULL
				 WHERE id = ?1 AND status = 'pending'
				 RETURNING id, status, attempts`,
			)
			.bind(id, now.toISOString())
			.first<{ id: number; status: "done"; attempts: number }>();
		if (updated) return updated;
	} else {
		const updated = await db
			.prepare(
				`UPDATE reservations SET attempts = attempts + 1, last_error = ?2
				 WHERE id = ?1 AND status = 'pending'
				 RETURNING id, status, attempts`,
			)
			.bind(id, result.error)
			.first<{ id: number; status: "pending"; attempts: number }>();
		if (updated) return updated;
	}

	const existing = await db
		.prepare("SELECT id, status, attempts FROM reservations WHERE id = ?1")
		.bind(id)
		.first<{ id: number; status: "pending" | "done"; attempts: number }>();
	if (!existing) throw new ReservationResultError("No such reservation.", 404);
	if (result.outcome === "done") return existing;
	throw new ReservationResultError("The reservation is already done. A failure cannot be recorded.", 409);
}

/** Pending reservations, oldest first, and how many there are in total. */
export async function listPending(
	db: D1Database,
	limit: number = MAX_PENDING_LISTED,
): Promise<{ total: number; reservations: Reservation[] }> {
	const boundedLimit = Math.max(1, Math.min(Math.trunc(limit), 500));
	const [count, rows] = await db.batch([
		db.prepare("SELECT COUNT(*) AS total FROM reservations WHERE status = 'pending'"),
		db
			.prepare(
				`SELECT id, expression, context, note, source, attempts, last_error, created_at
				 FROM reservations WHERE status = 'pending'
				 ORDER BY created_at ASC, id ASC LIMIT ?1`,
			)
			.bind(boundedLimit),
	]);
	const total = Number((count.results[0] as { total: number } | undefined)?.total ?? 0);
	return { total, reservations: (rows.results as ReservationRow[]).map(toReservation) };
}
