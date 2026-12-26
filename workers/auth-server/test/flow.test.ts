import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { handleAuthorizationFlow } from "../src/authorize";
import { MCP_SCOPE, OFFLINE_ACCESS_SCOPE } from "../src/config";
import { pkceChallenge } from "../src/google";
import { authorizationServer } from "../src/oauth";
import { FakeGoogle, type IdTokenClaims, TEST_GOOGLE_CLIENT_ID } from "./fake-google";

const ISSUER = "https://auth.example.com";
const RESOURCE = "https://mcp.example.com/mcp";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CLIENT_VERIFIER = "client-pkce-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
const CLIENT_STATE = "client-state-1";

let google: FakeGoogle;

beforeAll(async () => {
	google = await FakeGoogle.create();
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** A browser's cookie jar, reduced to what the flow needs. */
class CookieJar {
	private readonly cookies = new Map<string, string>();

	store(response: Response): void {
		for (const header of response.headers.getSetCookie()) {
			const [pair, ...attributes] = header.split(";");
			const separator = pair.indexOf("=");
			const name = pair.slice(0, separator).trim();
			const value = pair.slice(separator + 1).trim();
			const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute));
			if (expired || value === "") this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	header(): string {
		return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
	}
}

function send(jar: CookieJar | undefined, url: string, init: RequestInit = {}): Promise<Response> {
	const headers = new Headers(init.headers);
	const cookie = jar?.header();
	if (cookie) headers.set("Cookie", cookie);
	return exports.default.fetch(new Request(url, { ...init, headers, redirect: "manual" }));
}

async function registerClient(redirectUri = CLAUDE_CALLBACK): Promise<Response> {
	return send(undefined, `${ISSUER}/oauth/register`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			client_name: "Claude",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
		}),
	});
}

async function registeredClientId(redirectUri = CLAUDE_CALLBACK): Promise<string> {
	const response = await registerClient(redirectUri);
	expect(response.status).toBe(201);
	const body = (await response.json()) as { client_id: string };
	return body.client_id;
}

async function authorizeUrl(clientId: string, redirectUri = CLAUDE_CALLBACK): Promise<string> {
	const url = new URL(`${ISSUER}/authorize`);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", clientId);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("scope", `${MCP_SCOPE} ${OFFLINE_ACCESS_SCOPE}`);
	url.searchParams.set("state", CLIENT_STATE);
	url.searchParams.set("resource", RESOURCE);
	url.searchParams.set("code_challenge", await pkceChallenge(CLIENT_VERIFIER));
	url.searchParams.set("code_challenge_method", "S256");
	return url.toString();
}

function handleFrom(html: string): string {
	const match = html.match(/name="handle" value="([^"]+)"/);
	if (!match) throw new Error("The consent page has no handle");
	return match[1];
}

/** Opens the consent page and presses a button. Returns the response to the form post. */
async function consent(jar: CookieJar, clientId: string, decision: "approve" | "deny"): Promise<Response> {
	const url = await authorizeUrl(clientId);
	const page = await send(jar, url);
	expect(page.status).toBe(200);
	jar.store(page);
	const posted = await send(jar, url, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ handle: handleFrom(await page.text()), decision }),
	});
	jar.store(posted);
	return posted;
}

/** Runs the flow up to Google's callback, with Google answering as `claims` describe. */
async function signIn(claims: IdTokenClaims = {}): Promise<{ response: Response; jar: CookieJar; clientId: string }> {
	const clientId = await registeredClientId();
	const jar = new CookieJar();
	const toGoogle = await consent(jar, clientId, "approve");
	expect(toGoogle.status).toBe(302);
	const googleUrl = new URL(toGoogle.headers.get("Location")!);
	expect(googleUrl.origin).toBe("https://accounts.google.com");

	const state = googleUrl.searchParams.get("state")!;
	const nonce = googleUrl.searchParams.get("nonce")!;
	const { tokenRequests } = google.stubFetch(async () =>
		Response.json({ access_token: "unused", id_token: await google.signIdToken({ nonce, ...claims }) }),
	);

	const response = await send(jar, `${ISSUER}/callback?code=google-code-1&state=${encodeURIComponent(state)}`);

	// The code exchange must carry our client credentials, the PKCE verifier and the registered callback.
	if (tokenRequests.length > 0) {
		const form = tokenRequests[0];
		expect(form.get("client_id")).toBe(TEST_GOOGLE_CLIENT_ID);
		expect(form.get("client_secret")).toBe("test-google-client-secret");
		expect(form.get("code")).toBe("google-code-1");
		expect(form.get("redirect_uri")).toBe(`${ISSUER}/callback`);
		expect(await pkceChallenge(form.get("code_verifier")!)).toBe(googleUrl.searchParams.get("code_challenge"));
	}
	return { response, jar, clientId };
}

async function exchangeCode(clientId: string, code: string): Promise<Response> {
	return send(undefined, `${ISSUER}/oauth/token`, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			client_id: clientId,
			redirect_uri: CLAUDE_CALLBACK,
			code_verifier: CLIENT_VERIFIER,
			resource: RESOURCE,
		}),
	});
}

describe("discovery", () => {
	it("publishes what Claude needs to connect", async () => {
		const response = await send(undefined, `${ISSUER}/.well-known/oauth-authorization-server`);
		expect(response.status).toBe(200);
		const metadata = (await response.json()) as Record<string, unknown>;
		expect(metadata.issuer).toBe(ISSUER);
		expect(metadata.authorization_endpoint).toBe(`${ISSUER}/authorize`);
		expect(metadata.token_endpoint).toBe(`${ISSUER}/oauth/token`);
		expect(metadata.registration_endpoint).toBe(`${ISSUER}/oauth/register`);
		expect(metadata.client_id_metadata_document_supported).toBe(true);
		expect(metadata.token_endpoint_auth_methods_supported).toContain("none");
		expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
		expect(metadata.scopes_supported).toEqual([MCP_SCOPE, OFFLINE_ACCESS_SCOPE]);
	});
});

describe("client registration", () => {
	it("accepts a client that redirects to Claude", async () => {
		expect((await registerClient()).status).toBe(201);
	});

	it("accepts a local app", async () => {
		expect((await registerClient("http://localhost:6274/oauth/callback")).status).toBe(201);
	});

	it("refuses a client that redirects anywhere else", async () => {
		const response = await registerClient("https://evil.example/callback");
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_redirect_uri" });
	});
});

describe("sign-in with the owner's Google account", () => {
	it("issues a token that validates for the MCP server only", async () => {
		const { response, clientId } = await signIn({ sub: "owner-sub", email: "owner@example.com" });
		expect(response.status).toBe(302);
		const back = new URL(response.headers.get("Location")!);
		expect(back.origin + back.pathname).toBe(CLAUDE_CALLBACK);
		expect(back.searchParams.get("state")).toBe(CLIENT_STATE);
		expect(back.searchParams.get("iss")).toBe(ISSUER);
		const code = back.searchParams.get("code")!;
		expect(code).toBeTruthy();

		const tokenResponse = await exchangeCode(clientId, code);
		expect(tokenResponse.status).toBe(200);
		const tokens = (await tokenResponse.json()) as Record<string, string>;
		expect(tokens.access_token).toBeTruthy();
		expect(tokens.refresh_token).toBeTruthy();
		expect(tokens.resource).toBe(RESOURCE);

		const validated = await exports.default.validateToken(RESOURCE, tokens.access_token);
		expect(validated).toMatchObject({
			audience: RESOURCE,
			userId: "owner-sub",
			clientId,
			props: { sub: "owner-sub", email: "owner@example.com" },
		});
		expect(validated!.scope.sort()).toEqual([MCP_SCOPE, OFFLINE_ACCESS_SCOPE].sort());

		// The code works once.
		expect((await exchangeCode(clientId, code)).status).toBe(400);
	});

	it("does not accept made-up tokens", async () => {
		await expect(exports.default.validateToken(RESOURCE, "not-a-token")).resolves.toBeNull();
		await expect(exports.default.validateToken(RESOURCE, "user:grant:secret")).resolves.toBeNull();
	});
});

describe("sign-in that must not produce a token", () => {
	it("refuses another Google account", async () => {
		const { response } = await signIn({ email: "someone-else@example.com" });
		expect(response.status).toBe(403);
		expect(response.headers.get("Location")).toBeNull();
		const html = await response.text();
		expect(html).not.toContain("owner@example.com");
		expect(html).not.toContain("someone-else@example.com");
	});

	it("refuses the owner's address when Google has not verified it", async () => {
		const { response } = await signIn({ email: "owner@example.com", email_verified: false });
		expect(response.status).toBe(403);
		expect(response.headers.get("Location")).toBeNull();
	});

	it("refuses an ID token for another app", async () => {
		const { response } = await signIn({ audience: "another-client-id" });
		expect(response.status).toBe(502);
		expect(response.headers.get("Location")).toBeNull();
	});

	it("refuses when Google rejects the code", async () => {
		const clientId = await registeredClientId();
		const jar = new CookieJar();
		const toGoogle = await consent(jar, clientId, "approve");
		const state = new URL(toGoogle.headers.get("Location")!).searchParams.get("state")!;
		google.stubFetch(() => Response.json({ error: "invalid_grant" }, { status: 400 }));

		const response = await send(jar, `${ISSUER}/callback?code=bad-code&state=${encodeURIComponent(state)}`);
		expect(response.status).toBe(502);
		expect(response.headers.get("Location")).toBeNull();
	});

	it("returns access_denied to the client when the owner cancels at Google", async () => {
		const clientId = await registeredClientId();
		const jar = new CookieJar();
		const toGoogle = await consent(jar, clientId, "approve");
		const state = new URL(toGoogle.headers.get("Location")!).searchParams.get("state")!;
		const { tokenRequests } = google.stubFetch(() => Response.json({}));

		const response = await send(jar, `${ISSUER}/callback?error=access_denied&state=${encodeURIComponent(state)}`);
		expect(response.status).toBe(302);
		const back = new URL(response.headers.get("Location")!);
		expect(back.origin + back.pathname).toBe(CLAUDE_CALLBACK);
		expect(back.searchParams.get("error")).toBe("access_denied");
		expect(back.searchParams.get("code")).toBeNull();
		expect(tokenRequests).toHaveLength(0);
	});

	it("returns access_denied to the client when the owner presses Deny", async () => {
		const clientId = await registeredClientId();
		const response = await consent(new CookieJar(), clientId, "deny");
		expect(response.status).toBe(302);
		const back = new URL(response.headers.get("Location")!);
		expect(back.origin + back.pathname).toBe(CLAUDE_CALLBACK);
		expect(back.searchParams.get("error")).toBe("access_denied");
	});

	it("refuses a callback from a browser that did not start the sign-in", async () => {
		const clientId = await registeredClientId();
		const toGoogle = await consent(new CookieJar(), clientId, "approve");
		const state = new URL(toGoogle.headers.get("Location")!).searchParams.get("state")!;
		const { tokenRequests } = google.stubFetch(() => Response.json({}));

		const response = await send(new CookieJar(), `${ISSUER}/callback?code=stolen&state=${encodeURIComponent(state)}`);
		expect(response.status).toBe(400);
		expect(response.headers.get("Location")).toBeNull();
		expect(tokenRequests).toHaveLength(0);
	});

	it("refuses a consent form posted from a browser that did not open the page", async () => {
		const clientId = await registeredClientId();
		const url = await authorizeUrl(clientId);
		const page = await send(undefined, url);
		const response = await send(new CookieJar(), url, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ handle: handleFrom(await page.text()), decision: "approve" }),
		});
		expect(response.status).toBe(400);
		expect(response.headers.get("Location")).toBeNull();
	});

	it("shows no consent page for a client whose redirect host is not allowed", async () => {
		// Registration refuses such a client, so create one directly to test the second check.
		const redirectUri = "https://evil.example/callback";
		const client = await authorizationServer.getOAuthApi(env).createClient({
			clientName: "Not Claude",
			redirectUris: [redirectUri],
			tokenEndpointAuthMethod: "none",
		});
		const response = await send(undefined, await authorizeUrl(client.clientId, redirectUri));
		expect(response.status).toBe(400);
		expect(response.headers.get("Location")).toBeNull();
		expect(await response.text()).not.toContain('name="handle"');
	});

	it("shows an error, not a redirect, for an unknown client", async () => {
		const response = await send(undefined, await authorizeUrl("no-such-client"));
		expect(response.status).toBe(400);
		expect(response.headers.get("Location")).toBeNull();
	});
});

describe("a token for a grant that is no longer the owner's", () => {
	it("stops validating", async () => {
		// Store a grant for another address, as if ALLOWED_EMAIL had been changed after sign-in.
		const clientId = await registeredClientId();
		const oauth = authorizationServer.getOAuthApi(env);
		const request = await oauth.parseAuthRequest(new Request(await authorizeUrl(clientId)));
		const { redirectTo } = await oauth.completeAuthorization({
			request,
			userId: "former-owner",
			metadata: {},
			scope: [MCP_SCOPE],
			props: { sub: "former-owner", email: "former-owner@example.com" },
		});
		const tokenResponse = await exchangeCode(clientId, new URL(redirectTo).searchParams.get("code")!);
		expect(tokenResponse.status).toBe(200);
		const { access_token } = (await tokenResponse.json()) as { access_token: string };

		// The library itself still knows the token, but the Worker's validator refuses it.
		await expect(authorizationServer.validateToken(RESOURCE, access_token, env)).resolves.not.toBeNull();
		await expect(exports.default.validateToken(RESOURCE, access_token)).resolves.toBeNull();
	});
});

describe("consent page", () => {
	it("names the client and the redirect host, forbids framing, and escapes client input", async () => {
		const client = await authorizationServer.getOAuthApi(env).createClient({
			clientName: '<script>alert("x")</script>',
			redirectUris: [CLAUDE_CALLBACK],
			tokenEndpointAuthMethod: "none",
		});
		const response = await send(undefined, await authorizeUrl(client.clientId));
		expect(response.status).toBe(200);
		expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
		expect(response.headers.get("X-Frame-Options")).toBe("DENY");
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		const html = await response.text();
		expect(html).toContain("claude.ai");
		expect(html).not.toContain("<script>");
		expect(html).toContain("&#60;script&#62;");
	});
});

describe("a Worker without its sign-in secrets", () => {
	it("refuses to start an authorization", async () => {
		const clientId = await registeredClientId();
		for (const missing of ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "ALLOWED_EMAIL"] as const) {
			const response = await handleAuthorizationFlow(
				new Request(await authorizeUrl(clientId)),
				{ ...env, [missing]: "" },
				authorizationServer.getOAuthApi(env),
				"authorize",
			);
			expect(response.status).toBe(503);
		}
	});
});
