import { InvalidReservationError } from "../../shared/src/expressions";
import {
	listPending,
	parseReservationOutcome,
	recordOutcome,
	ReservationResultError,
	reserveExpression,
} from "../../shared/src/reservations";
import {
	addUploadEntries,
	commitUpload,
	getVocabularyMeta,
	startUpload,
	VocabularyRequestError,
} from "../../shared/src/vocabulary";

/** Largest request body accepted, in bytes. A full chunk of vocabulary fits well within it. */
export const MAX_BODY_BYTES = 512 * 1024;

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

export function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
	return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

export function errorResponse(status: number, error: string, message?: string, headers?: Record<string, string>): Response {
	return json(message ? { error, message } : { error }, status, headers);
}

class BadRequest extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

async function readJson(request: Request): Promise<Record<string, unknown>> {
	const type = request.headers.get("Content-Type") ?? "";
	if (!type.toLowerCase().startsWith("application/json")) {
		throw new BadRequest(415, "unsupported_media_type", "Send JSON with Content-Type: application/json.");
	}
	const declared = Number(request.headers.get("Content-Length") ?? "0");
	if (declared > MAX_BODY_BYTES) throw new BadRequest(413, "payload_too_large", "The request body is too large.");
	const text = await request.text();
	if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
		throw new BadRequest(413, "payload_too_large", "The request body is too large.");
	}
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new BadRequest(400, "invalid_json", "The request body is not valid JSON.");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new BadRequest(400, "invalid_json", "The request body must be a JSON object.");
	}
	return body as Record<string, unknown>;
}

function methodNotAllowed(allow: string): Response {
	return errorResponse(405, "method_not_allowed", undefined, { Allow: allow });
}

type Route = { pattern: RegExp; handlers: Record<string, (request: Request, db: D1Database, params: string[]) => Promise<Response>> };

const ROUTES: Route[] = [
	{
		pattern: /^\/v1\/health$/,
		handlers: { GET: async () => json({ ok: true }) },
	},
	{
		pattern: /^\/v1\/reservations$/,
		handlers: {
			// Reserve an expression from Muse. Same rules as remember_expression in the MCP server.
			POST: async (request, db) => {
				const body = await readJson(request);
				const result = await reserveExpression(db, {
					expression: body.expression,
					context: body.context,
					note: body.note,
					source: "muse",
				});
				return json(result, result.status === "reserved" ? 201 : 200);
			},
		},
	},
	{
		pattern: /^\/v1\/reservations\/pending$/,
		handlers: {
			GET: async (request, db) => {
				const limitParam = new URL(request.url).searchParams.get("limit");
				const limit = limitParam === null ? 500 : Number(limitParam);
				if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
					throw new BadRequest(400, "invalid_limit", "limit must be an integer from 1 to 500.");
				}
				return json(await listPending(db, limit));
			},
		},
	},
	{
		pattern: /^\/v1\/reservations\/(\d{1,15})\/result$/,
		handlers: {
			POST: async (request, db, [id]) => {
				const body = await readJson(request);
				const outcome = parseReservationOutcome({ outcome: body.outcome, error: body.error });
				return json(await recordOutcome(db, Number(id), outcome));
			},
		},
	},
	{
		pattern: /^\/v1\/vocabulary$/,
		handlers: { GET: async (_request, db) => json(await getVocabularyMeta(db)) },
	},
	{
		pattern: /^\/v1\/vocabulary\/uploads$/,
		handlers: { POST: async (_request, db) => json({ upload_id: await startUpload(db) }, 201) },
	},
	{
		pattern: /^\/v1\/vocabulary\/uploads\/([0-9a-f-]{36})\/entries$/,
		handlers: {
			POST: async (request, db, [uploadId]) => {
				const body = await readJson(request);
				return json(await addUploadEntries(db, uploadId, body.expressions));
			},
		},
	},
	{
		pattern: /^\/v1\/vocabulary\/uploads\/([0-9a-f-]{36})\/commit$/,
		handlers: {
			POST: async (request, db, [uploadId]) => {
				const body = await readJson(request);
				return json(
					await commitUpload(db, uploadId, { expectedCount: body.expected_count, contentHash: body.content_hash }),
				);
			},
		},
	},
];

/** Routes an authenticated request. */
export async function route(request: Request, db: D1Database): Promise<Response> {
	const { pathname } = new URL(request.url);
	for (const { pattern, handlers } of ROUTES) {
		const match = pathname.match(pattern);
		if (!match) continue;
		const handler = handlers[request.method];
		if (!handler) return methodNotAllowed(Object.keys(handlers).join(", "));
		try {
			return await handler(request, db, match.slice(1));
		} catch (error) {
			if (error instanceof BadRequest) return errorResponse(error.status, error.code, error.message);
			if (error instanceof InvalidReservationError) return errorResponse(400, "invalid_reservation", error.message);
			if (error instanceof ReservationResultError) return errorResponse(error.status, "invalid_result", error.message);
			if (error instanceof VocabularyRequestError) return errorResponse(error.status, "invalid_vocabulary", error.message);
			throw error;
		}
	}
	return errorResponse(404, "not_found");
}
