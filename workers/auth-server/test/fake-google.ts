import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { vi } from "vitest";

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const TEST_GOOGLE_CLIENT_ID = "test-google-client-id";

const KEY_ID = "test-key-1";

export interface IdTokenClaims {
	sub?: string;
	email?: string;
	email_verified?: unknown;
	nonce?: string;
	issuer?: string;
	audience?: string;
	/** Seconds from now. Negative values make an expired token. */
	expiresIn?: number;
}

/**
 * A stand-in for Google's token endpoint and signing keys.
 * It signs ID tokens with a key pair that exists only in the test.
 */
export class FakeGoogle {
	private constructor(
		private readonly privateKey: CryptoKey,
		readonly publicJwk: JWK,
	) {}

	static async create(): Promise<FakeGoogle> {
		const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
		const publicJwk = await exportJWK(publicKey);
		return new FakeGoogle(privateKey, { ...publicJwk, kid: KEY_ID, alg: "RS256", use: "sig" });
	}

	async signIdToken(claims: IdTokenClaims = {}, signingKey: CryptoKey = this.privateKey): Promise<string> {
		const now = Math.floor(Date.now() / 1000);
		// A key that is present but undefined leaves the claim out of the token.
		const payload: Record<string, unknown> = {};
		const email = "email" in claims ? claims.email : "owner@example.com";
		if (email !== undefined) payload.email = email;
		const emailVerified = "email_verified" in claims ? claims.email_verified : true;
		if (emailVerified !== undefined) payload.email_verified = emailVerified;
		if (claims.nonce !== undefined) payload.nonce = claims.nonce;
		return new SignJWT(payload)
			.setProtectedHeader({ alg: "RS256", kid: KEY_ID })
			.setIssuer(claims.issuer ?? "https://accounts.google.com")
			.setAudience(claims.audience ?? TEST_GOOGLE_CLIENT_ID)
			.setSubject(claims.sub ?? "google-user-1")
			.setIssuedAt(now)
			.setExpirationTime(now + (claims.expiresIn ?? 3600))
			.sign(signingKey);
	}

	/**
	 * Replaces the global fetch for one test. Google's two endpoints answer from
	 * this fake; any other outbound request fails the test instead of reaching the network.
	 * `tokenResponse` builds the token endpoint's answer from the posted form.
	 */
	stubFetch(tokenResponse: (form: URLSearchParams) => Promise<Response> | Response) {
		const tokenRequests: URLSearchParams[] = [];
		const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const request = new Request(input as RequestInfo, init);
			if (request.url === GOOGLE_TOKEN_URL && request.method === "POST") {
				const form = new URLSearchParams(await request.text());
				tokenRequests.push(form);
				return tokenResponse(form);
			}
			if (request.url === GOOGLE_JWKS_URL) {
				return Response.json({ keys: [this.publicJwk] });
			}
			throw new Error(`Unexpected outbound request in a test: ${request.method} ${request.url}`);
		});
		return { spy, tokenRequests };
	}
}

/** A second key pair, for tokens that Google did not sign. */
export async function foreignSigningKey(): Promise<CryptoKey> {
	const { privateKey } = await generateKeyPair("RS256", { extractable: true });
	return privateKey;
}
