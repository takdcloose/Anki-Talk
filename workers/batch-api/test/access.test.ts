import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAccess } from "../src/access";
import { ALLOWED_CLIENT_ID, AUD, FakeAccess, foreignKey, TEAM_DOMAIN } from "./fake-access";
import { call, resetDatabase } from "./helpers";

let access: FakeAccess;

beforeAll(async () => {
	access = await FakeAccess.create();
});

beforeEach(async () => {
	await resetDatabase();
	access.stubFetch();
});

afterEach(() => {
	vi.restoreAllMocks();
});

async function expectRefused(jwt: string | undefined, status: number) {
	for (const [method, path, body] of [
		["GET", "/v1/health", undefined],
		["GET", "/v1/reservations/pending", undefined],
		["POST", "/v1/reservations", { expression: "keep me posted" }],
		["GET", "/no/such/path", undefined],
	] as const) {
		const response = await call(path, { jwt, method, body });
		expect(response.status, `${method} ${path}`).toBe(status);
		expect(await response.json()).toEqual({ error: "access_denied" });
	}
	const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{ n: number }>();
	expect(count?.n).toBe(0);
}

describe("requests that must be refused", () => {
	it("refuses a request without an Access JWT", async () => {
		await expectRefused(undefined, 401);
	});

	it("refuses an Access JWT signed by someone else", async () => {
		await expectRefused(await access.token({}, await foreignKey()), 403);
	});

	it("refuses a JWT for another Access application", async () => {
		await expectRefused(await access.token({ audience: "another-application" }), 403);
	});

	it("refuses a JWT from another team", async () => {
		await expectRefused(await access.token({ issuer: "https://other-team.cloudflareaccess.com" }), 403);
	});

	it("refuses an expired JWT", async () => {
		await expectRefused(await access.token({ expiresIn: -60 }), 403);
	});

	it("refuses a JWT for another service token", async () => {
		await expectRefused(await access.token({ common_name: "another-client.access" }), 403);
	});

	it("refuses a person's JWT, even from an allowed login", async () => {
		await expectRefused(
			await access.token({ sub: "user-uuid", common_name: null, email: "owner@example.com" }),
			403,
		);
		await expectRefused(await access.token({ type: "org" }), 403);
	});

	it("refuses garbage", async () => {
		await expectRefused("not-a-jwt", 403);
	});
});

describe("requests that must be served", () => {
	it("serves the allowed service token", async () => {
		const response = await call("/v1/health", { jwt: await access.token() });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	it("answers 404 for an unknown path, only after the check", async () => {
		const response = await call("/v1/unknown", { jwt: await access.token() });
		expect(response.status).toBe(404);
	});
});

describe("a Worker without its Access settings", () => {
	it("refuses everything", async () => {
		const jwt = await access.token();
		const request = () =>
			new Request("https://batch.example/v1/health", { headers: { "Cf-Access-Jwt-Assertion": jwt } });
		const full = { teamDomain: TEAM_DOMAIN, aud: AUD, allowedClientId: ALLOWED_CLIENT_ID };
		expect((await checkAccess(request(), full)).ok).toBe(true);
		const reasons = {
			teamDomain: "ACCESS_TEAM_DOMAIN_missing",
			aud: "ACCESS_AUD_missing",
			allowedClientId: "ALLOWED_SERVICE_TOKEN_CLIENT_ID_missing",
		} as const;
		for (const missing of ["teamDomain", "aud", "allowedClientId"] as const) {
			expect(await checkAccess(request(), { ...full, [missing]: "  " })).toEqual({
				ok: false,
				status: 503,
				reason: reasons[missing],
			});
		}
		// A team domain that is not a Cloudflare Access domain is never fetched.
		for (const teamDomain of ["https://evil.example", "test-team.cloudflareaccess.com", "http://test-team.cloudflareaccess.com"]) {
			expect(await checkAccess(request(), { ...full, teamDomain })).toEqual({
				ok: false,
				status: 503,
				reason: "ACCESS_TEAM_DOMAIN_format",
			});
		}
	});

	it("tolerates whitespace, a trailing slash and upper case in hand-typed settings", async () => {
		const jwt = await access.token();
		const request = new Request("https://batch.example/v1/health", { headers: { "Cf-Access-Jwt-Assertion": jwt } });
		const result = await checkAccess(request, {
			teamDomain: ` ${TEAM_DOMAIN.toUpperCase().replace("HTTPS", "https")}/ \n`,
			aud: ` ${AUD}\n`,
			allowedClientId: `${ALLOWED_CLIENT_ID} `,
		});
		expect(result.ok).toBe(true);
	});
});
