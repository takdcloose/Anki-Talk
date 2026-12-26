import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeAccess } from "./fake-access";
import { call, resetDatabase } from "./helpers";

let access: FakeAccess;
let jwt: string;

beforeAll(async () => {
	access = await FakeAccess.create();
});

beforeEach(async () => {
	await resetDatabase();
	access.stubFetch();
	jwt = await access.token();
});

afterEach(() => {
	vi.restoreAllMocks();
});

function api(path: string, options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}) {
	return call(path, { ...options, jwt });
}

async function reserve(expression: string, extra: Record<string, unknown> = {}) {
	return api("/v1/reservations", { method: "POST", body: { expression, ...extra } });
}

async function pending() {
	const response = await api("/v1/reservations/pending");
	expect(response.status).toBe(200);
	return (await response.json()) as { total: number; reservations: Array<{ id: number; expression: string; source: string; attempts: number; lastError: string | null }> };
}

describe("POST /v1/reservations", () => {
	it("reserves an expression from Muse", async () => {
		const response = await reserve("call it a day", { context: "Let's call it a day." });
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({
			status: "reserved",
			reservation: { expression: "call it a day", context: "Let's call it a day.", source: "muse" },
		});
	});

	it("reports a duplicate, including one reserved from Claude", async () => {
		await env.DB.prepare(
			"INSERT INTO reservations (expression, normalized, source, created_at) VALUES ('keep me posted', 'keep me posted', 'claude', '2026-12-17T00:00:00.000Z')",
		).run();
		const response = await reserve("Keep me posted.");
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ status: "duplicate", reason: "pending", expression: "keep me posted" });
	});

	it("rejects invalid input", async () => {
		const response = await reserve("覚えて");
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_reservation" });
	});

	it("rejects a body that is not JSON", async () => {
		expect((await api("/v1/reservations", { method: "POST", body: "{nope" })).status).toBe(400);
		expect((await api("/v1/reservations", { method: "POST", body: "[]" })).status).toBe(400);
		expect(
			(await api("/v1/reservations", { method: "POST", body: "expression=x", headers: { "Content-Type": "text/plain" } }))
				.status,
		).toBe(415);
	});

	it("rejects a body that is too large", async () => {
		const response = await reserve("x", { note: "a".repeat(600 * 1024) });
		expect(response.status).toBe(413);
	});

	it("rejects other methods", async () => {
		const response = await api("/v1/reservations", { method: "DELETE" });
		expect(response.status).toBe(405);
		expect(response.headers.get("Allow")).toBe("POST");
	});
});

describe("GET /v1/reservations/pending", () => {
	it("lists pending reservations oldest first", async () => {
		await reserve("first one");
		await reserve("second one");
		const { total, reservations } = await pending();
		expect(total).toBe(2);
		expect(reservations.map((reservation) => reservation.expression)).toEqual(["first one", "second one"]);
	});

	it("checks the limit", async () => {
		expect((await api("/v1/reservations/pending?limit=0")).status).toBe(400);
		expect((await api("/v1/reservations/pending?limit=abc")).status).toBe(400);
		expect((await api("/v1/reservations/pending?limit=501")).status).toBe(400);
		expect((await api("/v1/reservations/pending?limit=1")).status).toBe(200);
	});
});

describe("POST /v1/reservations/:id/result", () => {
	async function reservedId(expression = "keep me posted"): Promise<number> {
		const body = (await (await reserve(expression)).json()) as { reservation: { id: number } };
		return body.reservation.id;
	}

	function report(id: number | string, body: unknown) {
		return api(`/v1/reservations/${id}/result`, { method: "POST", body });
	}

	it("marks a reservation done and removes it from the pending list", async () => {
		const id = await reservedId();
		const response = await report(id, { outcome: "done" });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ id, status: "done", attempts: 0 });
		expect((await pending()).total).toBe(0);
	});

	it("accepts done twice, so a retry after a lost response is safe", async () => {
		const id = await reservedId();
		await report(id, { outcome: "done" });
		const again = await report(id, { outcome: "done" });
		expect(again.status).toBe(200);
		expect(await again.json()).toMatchObject({ id, status: "done" });
	});

	it("records a failure and keeps the reservation pending", async () => {
		const id = await reservedId();
		await report(id, { outcome: "failed", error: "image generation timed out" });
		const response = await report(id, { outcome: "failed", error: "sync\nfailed" });
		expect(await response.json()).toEqual({ id, status: "pending", attempts: 2 });
		const { reservations } = await pending();
		expect(reservations[0]).toMatchObject({ id, attempts: 2, lastError: "sync failed" });
	});

	it("refuses a failure for a reservation that is already done", async () => {
		const id = await reservedId();
		await report(id, { outcome: "done" });
		expect((await report(id, { outcome: "failed", error: "late" })).status).toBe(409);
	});

	it("refuses unknown reservations and malformed reports", async () => {
		expect((await report(999999, { outcome: "done" })).status).toBe(404);
		const id = await reservedId();
		expect((await report(id, { outcome: "maybe" })).status).toBe(400);
		expect((await report(id, { outcome: "failed" })).status).toBe(400);
		expect((await report(id, { outcome: "failed", error: "  " })).status).toBe(400);
		expect((await report("abc", { outcome: "done" })).status).toBe(404);
	});
});

describe("vocabulary upload", () => {
	async function upload(chunks: unknown[][], options: { expectedCount?: number; contentHash?: string } = {}) {
		const started = await api("/v1/vocabulary/uploads", { method: "POST" });
		expect(started.status).toBe(201);
		const { upload_id } = (await started.json()) as { upload_id: string };
		let accepted = 0;
		for (const expressions of chunks) {
			const response = await api(`/v1/vocabulary/uploads/${upload_id}/entries`, { method: "POST", body: { expressions } });
			expect(response.status).toBe(200);
			accepted += ((await response.json()) as { accepted: number }).accepted;
		}
		const commit = await api(`/v1/vocabulary/uploads/${upload_id}/commit`, {
			method: "POST",
			body: { expected_count: options.expectedCount ?? accepted, content_hash: options.contentHash },
		});
		return { uploadId: upload_id, commit };
	}

	async function vocabulary(): Promise<string[]> {
		const { results } = await env.DB.prepare("SELECT expression FROM vocabulary ORDER BY normalized").all<{ expression: string }>();
		return results.map((row) => row.expression);
	}

	it("replaces the vocabulary in chunks and reports the new state", async () => {
		const hash = "a".repeat(64);
		const { commit } = await upload([["keep me posted", "call it a day"], ["break the ice"]], { contentHash: hash });
		expect(commit.status).toBe(200);
		expect(await commit.json()).toMatchObject({ count: 3, contentHash: hash });
		expect(await vocabulary()).toEqual(["break the ice", "call it a day", "keep me posted"]);

		const meta = await api("/v1/vocabulary");
		expect(await meta.json()).toMatchObject({ count: 3, contentHash: hash, updatedAt: expect.any(String) });

		// A second upload removes what is gone and adds what is new.
		await upload([["keep me posted", "on the fence"]]);
		expect(await vocabulary()).toEqual(["keep me posted", "on the fence"]);
	});

	it("stores duplicates once and skips unusable entries", async () => {
		const started = await api("/v1/vocabulary/uploads", { method: "POST" });
		const { upload_id } = (await started.json()) as { upload_id: string };
		const response = await api(`/v1/vocabulary/uploads/${upload_id}/entries`, {
			method: "POST",
			body: { expressions: ["Keep me posted", "keep me posted.", "", "a".repeat(201), 42, "bad\u0000entry", "犬"] },
		});
		expect(await response.json()).toEqual({ accepted: 2, skipped: 4, staged: 2 });
	});

	it("stores a chunk larger than one INSERT statement", async () => {
		const many = Array.from({ length: 120 }, (_, index) => ({ expression: `expression ${index}`, conversation: index % 2 === 0 }));
		const { commit } = await upload([many]);
		expect(commit.status).toBe(200);
		expect(await commit.json()).toMatchObject({ count: 120 });
		const row = await env.DB.prepare("SELECT COUNT(*) AS n, SUM(for_conversation) AS c FROM vocabulary").first();
		expect(row).toEqual({ n: 120, c: 60 });
	});

	it("reports the running number of distinct staged entries across chunks", async () => {
		const started = await api("/v1/vocabulary/uploads", { method: "POST" });
		const { upload_id } = (await started.json()) as { upload_id: string };
		const send = async (expressions: unknown[]) =>
			(await (await api(`/v1/vocabulary/uploads/${upload_id}/entries`, { method: "POST", body: { expressions } })).json()) as {
				staged: number;
			};
		expect((await send(["keep me posted", "call it a day"])).staged).toBe(2);
		// A later chunk repeats an entry in another spelling: still 3 distinct.
		expect((await send(["Keep me posted.", "break the ice"])).staged).toBe(3);
	});

	it("changes nothing when the count does not match", async () => {
		await upload([["keep me posted"]]);
		const { commit } = await upload([["call it a day", "break the ice"]], { expectedCount: 5 });
		expect(commit.status).toBe(409);
		expect(await vocabulary()).toEqual(["keep me posted"]);
	});

	it("refuses an upload that does not exist or was already committed", async () => {
		const { uploadId } = await upload([["keep me posted"]]);
		const again = await api(`/v1/vocabulary/uploads/${uploadId}/commit`, { method: "POST", body: { expected_count: 1 } });
		expect(again.status).toBe(404);
		const missing = await api(`/v1/vocabulary/uploads/${crypto.randomUUID()}/entries`, {
			method: "POST",
			body: { expressions: ["x"] },
		});
		expect(missing.status).toBe(404);
	});

	it("checks the request shape", async () => {
		const started = await api("/v1/vocabulary/uploads", { method: "POST" });
		const { upload_id } = (await started.json()) as { upload_id: string };
		const entries = (body: unknown) => api(`/v1/vocabulary/uploads/${upload_id}/entries`, { method: "POST", body });
		expect((await entries({ expressions: "keep me posted" })).status).toBe(400);
		expect((await entries({ expressions: Array.from({ length: 1001 }, (_, index) => `word ${index}`) })).status).toBe(400);
		const commit = (body: unknown) => api(`/v1/vocabulary/uploads/${upload_id}/commit`, { method: "POST", body });
		expect((await commit({ expected_count: -1 })).status).toBe(400);
		expect((await commit({ expected_count: 0, content_hash: "not-hex" })).status).toBe(400);
	});

	it("records which entries are offered in conversation", async () => {
		const { commit } = await upload([
			[
				"keep me posted",
				{ expression: "call it a day", conversation: true },
				{ expression: "photosynthesis", conversation: false },
				// The same expression from a chosen deck and from another deck: offered.
				{ expression: "break the ice", conversation: false },
				{ expression: "Break the ice.", conversation: true },
			],
		]);
		expect(commit.status).toBe(200);
		const { results } = await env.DB.prepare(
			"SELECT expression, for_conversation FROM vocabulary ORDER BY normalized",
		).all<{ expression: string; for_conversation: number }>();
		expect(results).toEqual([
			{ expression: "break the ice", for_conversation: 1 },
			{ expression: "call it a day", for_conversation: 1 },
			{ expression: "keep me posted", for_conversation: 1 },
			{ expression: "photosynthesis", for_conversation: 0 },
		]);

		// A later upload can change the flag.
		await upload([[{ expression: "keep me posted", conversation: false }]]);
		const row = await env.DB.prepare("SELECT for_conversation FROM vocabulary WHERE normalized = 'keep me posted'").first();
		expect(row).toEqual({ for_conversation: 0 });
	});

	it("skips entries with a malformed conversation flag", async () => {
		const started = await api("/v1/vocabulary/uploads", { method: "POST" });
		const { upload_id } = (await started.json()) as { upload_id: string };
		const response = await api(`/v1/vocabulary/uploads/${upload_id}/entries`, {
			method: "POST",
			body: { expressions: [{ expression: "ok" }, { expression: "bad", conversation: "yes" }, { conversation: true }] },
		});
		expect(await response.json()).toEqual({ accepted: 1, skipped: 2, staged: 1 });
	});

	it("makes a reserved expression a duplicate once it is in the vocabulary", async () => {
		await upload([["keep me posted"]]);
		const response = await reserve("keep me posted");
		expect(await response.json()).toMatchObject({ status: "duplicate", reason: "in_anki" });
	});
});
