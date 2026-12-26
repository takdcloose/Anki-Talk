import { env, exports } from "cloudflare:workers";

export const BASE = "https://anki-talk-batch-api.example.workers.dev";

/** Sends a request to the Worker under test with the given Access JWT, if any. */
export function call(
	path: string,
	options: { jwt?: string; method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
	const headers = new Headers(options.headers);
	if (options.jwt !== undefined) headers.set("Cf-Access-Jwt-Assertion", options.jwt);
	let body: string | undefined;
	if (options.body !== undefined) {
		body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
		if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
	}
	return exports.default.fetch(new Request(`${BASE}${path}`, { method: options.method ?? "GET", headers, body }));
}

/** Empties every table, so each test starts from a blank database. */
export async function resetDatabase(): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("DELETE FROM vocabulary_staging"),
		env.DB.prepare("DELETE FROM vocabulary_uploads"),
		env.DB.prepare("DELETE FROM reservations"),
		env.DB.prepare("DELETE FROM vocabulary"),
		env.DB.prepare("DELETE FROM vocabulary_meta"),
	]);
}
