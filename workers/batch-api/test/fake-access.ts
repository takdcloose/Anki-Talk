import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";
import { vi } from "vitest";

export const TEAM_DOMAIN = "https://test-team.cloudflareaccess.com";
export const CERTS_URL = `${TEAM_DOMAIN}/cdn-cgi/access/certs`;
export const AUD = "test-application-aud";
export const ALLOWED_CLIENT_ID = "allowed-client.access";

const KEY_ID = "test-access-key";

export interface AccessClaims {
	type?: string;
	sub?: string;
	common_name?: string | null;
	email?: string;
	issuer?: string;
	audience?: string;
	/** Seconds from now. Negative values make an expired token. */
	expiresIn?: number;
}

/**
 * A stand-in for Cloudflare Access: it signs application tokens with a key
 * pair that exists only in the test, and serves the public key at the team's
 * certs URL. Any other outbound request fails the test.
 */
export class FakeAccess {
	private constructor(
		private readonly privateKey: CryptoKey,
		private readonly publicJwk: JWK,
	) {}

	static async create(): Promise<FakeAccess> {
		const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
		return new FakeAccess(privateKey, { ...(await exportJWK(publicKey)), kid: KEY_ID, alg: "RS256", use: "sig" });
	}

	/** A service token JWT for the allowed client, unless claims say otherwise. */
	async token(claims: AccessClaims = {}, signingKey: CryptoKey = this.privateKey): Promise<string> {
		const payload: Record<string, unknown> = { type: claims.type ?? "app" };
		const commonName = "common_name" in claims ? claims.common_name : ALLOWED_CLIENT_ID;
		if (commonName !== null && commonName !== undefined) payload.common_name = commonName;
		if (claims.email !== undefined) payload.email = claims.email;
		const now = Math.floor(Date.now() / 1000);
		return new SignJWT(payload)
			.setProtectedHeader({ alg: "RS256", kid: KEY_ID })
			.setIssuer(claims.issuer ?? TEAM_DOMAIN)
			.setAudience(claims.audience ?? AUD)
			.setSubject(claims.sub ?? "")
			.setIssuedAt(now)
			.setExpirationTime(now + (claims.expiresIn ?? 300))
			.sign(signingKey);
	}

	stubFetch() {
		return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
			const request = new Request(input as RequestInfo, init);
			if (request.url === CERTS_URL) return Response.json({ keys: [this.publicJwk] });
			throw new Error(`Unexpected outbound request in a test: ${request.method} ${request.url}`);
		});
	}
}

export async function foreignKey(): Promise<CryptoKey> {
	return (await generateKeyPair("RS256", { extractable: true })).privateKey;
}
