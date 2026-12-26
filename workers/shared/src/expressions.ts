// Validation and normalization of what the owner asks to remember.
// Shared by the MCP server (Claude) and the batch API (Muse).

export const MAX_EXPRESSION_LENGTH = 100;
export const MAX_CONTEXT_LENGTH = 500;
export const MAX_NOTE_LENGTH = 300;

export const RESERVATION_SOURCES = ["claude", "muse"] as const;
export type ReservationSource = (typeof RESERVATION_SOURCES)[number];

/** Input that cannot become a reservation. The message is safe to show to the caller. */
export class InvalidReservationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvalidReservationError";
	}
}

/** Typographic quotes and apostrophes, mapped to their ASCII forms. */
const QUOTE_MAP: Record<string, string> = {
	"\u2018": "'",
	"\u2019": "'",
	"\u201A": "'",
	"\u201B": "'",
	"\u2032": "'",
	"\u201C": '"',
	"\u201D": '"',
	"\u201E": '"',
	"\u201F": '"',
	"\u2033": '"',
};

// Control characters other than whitespace (which cleanText collapses).
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

/**
 * Unicode NFKC (full-width letters become ASCII), ASCII quotes,
 * and runs of whitespace collapsed to one space.
 */
export function cleanText(value: string): string {
	return value
		.normalize("NFKC")
		.replace(/[\u2018\u2019\u201A\u201B\u2032\u201C\u201D\u201E\u201F\u2033]/g, (char) => QUOTE_MAP[char])
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * The comparison key for an expression: case, surrounding quotes and trailing
 * punctuation do not matter. "Keep me posted." and "keep me posted" are the same.
 */
export function normalizeExpression(expression: string): string {
	let key = cleanText(expression).toLowerCase();
	let previous: string;
	do {
		previous = key;
		key = key
			.replace(/^["'`(\[]+|["'`)\]]+$/g, "")
			.replace(/[.,!?;:\u3002\u3001\uFF01\uFF1F]+$/u, "")
			.trim();
	} while (key !== previous);
	return key;
}

function optionalText(value: unknown, name: string, maxLength: number): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") throw new InvalidReservationError(`${name} must be text.`);
	if (CONTROL_CHARACTERS.test(value)) throw new InvalidReservationError(`${name} contains control characters.`);
	const cleaned = cleanText(value);
	if (cleaned.length === 0) return null;
	if (cleaned.length > maxLength) {
		throw new InvalidReservationError(`${name} is too long (at most ${maxLength} characters).`);
	}
	return cleaned;
}

export interface ReservationInput {
	expression: string;
	normalized: string;
	context: string | null;
	note: string | null;
	source: ReservationSource;
}

/** Checks and cleans a reservation request. Throws InvalidReservationError. */
export function parseReservationInput(raw: {
	expression: unknown;
	context?: unknown;
	note?: unknown;
	source: unknown;
}): ReservationInput {
	if (typeof raw.expression !== "string") {
		throw new InvalidReservationError("expression must be text.");
	}
	if (CONTROL_CHARACTERS.test(raw.expression)) {
		throw new InvalidReservationError("expression contains control characters.");
	}
	const expression = cleanText(raw.expression);
	if (expression.length === 0) {
		throw new InvalidReservationError("expression is empty.");
	}
	if (expression.length > MAX_EXPRESSION_LENGTH) {
		throw new InvalidReservationError(
			`expression is too long (at most ${MAX_EXPRESSION_LENGTH} characters). Reserve the shortest reusable chunk.`,
		);
	}
	if (!/[A-Za-z]/.test(expression)) {
		throw new InvalidReservationError("expression must be English: it contains no Latin letters.");
	}
	if (/[<>]/.test(expression)) {
		throw new InvalidReservationError("expression must not contain < or >.");
	}
	const normalized = normalizeExpression(expression);
	if (!/[a-z]/.test(normalized)) {
		throw new InvalidReservationError("expression must be English: it contains no Latin letters.");
	}

	if (!RESERVATION_SOURCES.includes(raw.source as ReservationSource)) {
		throw new InvalidReservationError(`source must be one of: ${RESERVATION_SOURCES.join(", ")}.`);
	}

	return {
		expression,
		normalized,
		context: optionalText(raw.context, "context", MAX_CONTEXT_LENGTH),
		note: optionalText(raw.note, "note", MAX_NOTE_LENGTH),
		source: raw.source as ReservationSource,
	};
}
