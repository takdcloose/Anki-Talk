import { createLocalJWKSet } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { googleAuthorizeUrl, GoogleSignInError, pkceChallenge, randomToken, verifyGoogleIdToken } from "../src/google";
import { FakeGoogle, foreignSigningKey, TEST_GOOGLE_CLIENT_ID } from "./fake-google";

const NONCE = "nonce-for-this-sign-in";
const expected = { clientId: TEST_GOOGLE_CLIENT_ID, nonce: NONCE };

let google: FakeGoogle;
let keySet: ReturnType<typeof createLocalJWKSet>;

beforeAll(async () => {
	google = await FakeGoogle.create();
	keySet = createLocalJWKSet({ keys: [google.publicJwk] });
});

async function expectRejected(token: string, reason: string) {
	const error = await verifyGoogleIdToken(token, expected, keySet).catch((caught) => caught);
	expect(error).toBeInstanceOf(GoogleSignInError);
	expect((error as GoogleSignInError).reason).toBe(reason);
}

describe("verifyGoogleIdToken", () => {
	it("returns the identity from a valid token", async () => {
		const token = await google.signIdToken({ nonce: NONCE, sub: "12345", email: "Owner@Example.com" });
		await expect(verifyGoogleIdToken(token, expected, keySet)).resolves.toEqual({
			sub: "12345",
			email: "owner@example.com",
			emailVerified: true,
		});
	});

	it("accepts Google's issuer without the scheme", async () => {
		const token = await google.signIdToken({ nonce: NONCE, issuer: "accounts.google.com" });
		await expect(verifyGoogleIdToken(token, expected, keySet)).resolves.toMatchObject({ emailVerified: true });
	});

	it("reports an unverified address instead of treating it as verified", async () => {
		for (const value of [false, "true", "false", 1, null, undefined]) {
			const token = await google.signIdToken({ nonce: NONCE, email_verified: value });
			const identity = await verifyGoogleIdToken(token, expected, keySet);
			expect(identity.emailVerified).toBe(false);
		}
	});

	it("rejects a token signed by someone else", async () => {
		const token = await google.signIdToken({ nonce: NONCE }, await foreignSigningKey());
		await expectRejected(token, "id_token_invalid");
	});

	it("rejects a token issued for another app", async () => {
		const token = await google.signIdToken({ nonce: NONCE, audience: "another-client-id" });
		await expectRejected(token, "id_token_invalid");
	});

	it("rejects a token from another issuer", async () => {
		const token = await google.signIdToken({ nonce: NONCE, issuer: "https://accounts.evil.example" });
		await expectRejected(token, "id_token_invalid");
	});

	it("rejects an expired token", async () => {
		const token = await google.signIdToken({ nonce: NONCE, expiresIn: -3600 });
		await expectRejected(token, "id_token_invalid");
	});

	it("rejects an unsigned token", async () => {
		const header = btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "");
		const payload = btoa(
			JSON.stringify({
				iss: "https://accounts.google.com",
				aud: TEST_GOOGLE_CLIENT_ID,
				sub: "1",
				email: "owner@example.com",
				email_verified: true,
				nonce: NONCE,
				iat: Math.floor(Date.now() / 1000),
				exp: Math.floor(Date.now() / 1000) + 3600,
			}),
		).replace(/=+$/, "");
		await expectRejected(`${header}.${payload}.`, "id_token_invalid");
	});

	it("rejects a token with another sign-in's nonce, or none", async () => {
		await expectRejected(await google.signIdToken({ nonce: "some-other-nonce" }), "id_token_nonce_mismatch");
		await expectRejected(await google.signIdToken({}), "id_token_nonce_mismatch");
	});

	it("rejects a token without an email address", async () => {
		await expectRejected(await google.signIdToken({ nonce: NONCE, email: undefined }), "id_token_email_missing");
	});

	it("rejects garbage", async () => {
		await expectRejected("not-a-jwt", "id_token_invalid");
	});
});

describe("sign-in request helpers", () => {
	it("builds the Google authorization URL with PKCE, state and nonce", () => {
		const url = new URL(
			googleAuthorizeUrl({
				clientId: "client-1",
				redirectUri: "https://auth.example.com/callback",
				state: "state-1",
				codeChallenge: "challenge-1",
				nonce: "nonce-1",
			}),
		);
		expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
		expect(Object.fromEntries(url.searchParams)).toEqual({
			client_id: "client-1",
			redirect_uri: "https://auth.example.com/callback",
			response_type: "code",
			scope: "openid email",
			state: "state-1",
			nonce: "nonce-1",
			code_challenge: "challenge-1",
			code_challenge_method: "S256",
			prompt: "select_account",
		});
	});

	it("computes the S256 challenge from RFC 7636's example", async () => {
		await expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).resolves.toBe(
			"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
		);
	});

	it("generates distinct URL-safe random tokens", () => {
		const first = randomToken();
		const second = randomToken();
		expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(first).not.toBe(second);
	});
});
