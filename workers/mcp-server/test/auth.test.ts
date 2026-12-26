import { describe, expect, it } from "vitest";
import { AUTH_SERVER_URL, MCP_URL, mcpPost, VALID_TOKEN, workerFetch } from "./helpers";

const METADATA_URL = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";

async function expectChallenge(response: Response) {
	expect(response.status).toBe(401);
	const challenge = response.headers.get("WWW-Authenticate") ?? "";
	expect(challenge).toMatch(/^Bearer /);
	expect(challenge).toContain(`resource_metadata="${METADATA_URL}"`);
	expect(await response.text()).not.toContain("tools");
}

describe("requests that must be refused", () => {
	it("challenges a request without a token and tells the client where to sign in", async () => {
		const response = await mcpPost();
		const challenge = response.headers.get("WWW-Authenticate") ?? "";
		expect(challenge).toContain('scope="mcp:use"');
		await expectChallenge(response);
	});

	it("challenges a token the authorization server does not know", async () => {
		await expectChallenge(await mcpPost("made-up-token"));
	});

	it("challenges an empty bearer token", async () => {
		await expectChallenge(await mcpPost(""));
	});

	it("challenges a token issued for another resource", async () => {
		await expectChallenge(await mcpPost("token-for-another-resource"));
	});

	it("challenges an expired token", async () => {
		await expectChallenge(await mcpPost("expired-token"));
	});

	it("does not accept credentials in other forms", async () => {
		const basic = await workerFetch(MCP_URL, {
			method: "POST",
			headers: { Authorization: `Basic ${btoa(`owner:${VALID_TOKEN}`)}`, "Content-Type": "application/json" },
			body: "{}",
		});
		expect(basic.status).toBe(401);

		const inQuery = await mcpPost(undefined, `${MCP_URL}?access_token=${VALID_TOKEN}`);
		expect(inQuery.status).toBe(401);
	});

	it("answers 403 for a valid token that lacks the MCP scope", async () => {
		const response = await mcpPost("token-without-scope");
		expect(response.status).toBe(403);
		const challenge = response.headers.get("WWW-Authenticate") ?? "";
		expect(challenge).toContain('error="insufficient_scope"');
		expect(challenge).toContain('scope="mcp:use"');
	});

	it("fails closed when the authorization server cannot be reached", async () => {
		const response = await mcpPost("token-when-auth-server-is-down");
		expect(response.status).toBe(503);
		expect(await response.text()).not.toContain("tools");
	});

	it("refuses GET on the MCP endpoint without a token", async () => {
		const response = await workerFetch(MCP_URL);
		expect(response.status).toBe(401);
	});
});

describe("requests that must be served", () => {
	it("serves MCP for the owner's token", async () => {
		const response = await mcpPost(VALID_TOKEN);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("ping");
	});

	it("publishes protected resource metadata without a token", async () => {
		const response = await workerFetch(METADATA_URL);
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.resource).toBe(MCP_URL);
		expect(metadata.authorization_servers).toEqual([AUTH_SERVER_URL]);
		expect(metadata.scopes_supported).toEqual(["mcp:use"]);
	});
});

describe("paths outside the MCP endpoint", () => {
	it("serves nothing else, with or without a token", async () => {
		for (const token of [undefined, VALID_TOKEN]) {
			const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
			for (const path of ["/", "/admin", "/mcp-other"]) {
				const response = await workerFetch(`https://mcp.example.com${path}`, { headers });
				expect([401, 404]).toContain(response.status);
			}
		}
	});
});
