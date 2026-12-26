import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const GOOGLE_TIMEOUT_MS = 8_000;

/** Google's public signing keys, fetched on first use and cached in memory. */
const googleKeySet = createRemoteJWKSet(new URL(GOOGLE_JWKS_URL), {
	timeoutDuration: GOOGLE_TIMEOUT_MS,
});

/** What an ID token says about the person who signed in. */
export interface GoogleIdentity {
	sub: string;
	email: string;
	emailVerified: boolean;
}

/** A Google sign-in that did not produce a usable identity. `reason` is safe to log. */
export class GoogleSignInError extends Error {
	constructor(readonly reason: string) {
		super(`Google sign-in failed: ${reason}`);
		this.name = "GoogleSignInError";
	}
}

/** A random URL-safe value for PKCE verifiers and nonces (256 bits). */
export function randomToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return base64Url(bytes);
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** PKCE S256 challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	return base64Url(new Uint8Array(digest));
}

/** The URL that starts a Google sign-in for the `openid email` scopes. */
export function googleAuthorizeUrl(params: {
	clientId: string;
	redirectUri: string;
	state: string;
	codeChallenge: string;
	nonce: string;
}): string {
	const url = new URL(GOOGLE_AUTHORIZE_URL);
	url.searchParams.set("client_id", params.clientId);
	url.searchParams.set("redirect_uri", params.redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", "openid email");
	url.searchParams.set("state", params.state);
	url.searchParams.set("nonce", params.nonce);
	url.searchParams.set("code_challenge", params.codeChallenge);
	url.searchParams.set("code_challenge_method", "S256");
	// Always show the account chooser, so the owner can pick the right account.
	url.searchParams.set("prompt", "select_account");
	return url.toString();
}

/** Exchanges Google's authorization code for an ID token. */
export async function exchangeGoogleCode(params: {
	code: string;
	codeVerifier: string;
	clientId: string;
	clientSecret: string;
	redirectUri: string;
}): Promise<string> {
	let response: Response;
	try {
		response = await fetch(GOOGLE_TOKEN_URL, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code: params.code,
				code_verifier: params.codeVerifier,
				client_id: params.clientId,
				client_secret: params.clientSecret,
				redirect_uri: params.redirectUri,
			}),
			signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
		});
	} catch {
		throw new GoogleSignInError("token_request_failed");
	}

	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new GoogleSignInError(`token_response_not_json_${response.status}`);
	}
	const fields = (body ?? {}) as Record<string, unknown>;
	if (!response.ok) {
		// Google's error code (for example invalid_grant or redirect_uri_mismatch) is not a secret.
		const code = typeof fields.error === "string" ? fields.error.replace(/[^a-z_]/gi, "") : "unknown";
		throw new GoogleSignInError(`token_endpoint_${response.status}_${code}`);
	}
	if (typeof fields.id_token !== "string" || fields.id_token.length === 0) {
		throw new GoogleSignInError("id_token_missing");
	}
	return fields.id_token;
}

/**
 * Verifies a Google ID token: signature against Google's keys, issuer,
 * audience (our client ID), expiry, and the nonce we sent with the sign-in.
 */
export async function verifyGoogleIdToken(
	idToken: string,
	expected: { clientId: string; nonce: string },
	keySet: JWTVerifyGetKey = googleKeySet,
): Promise<GoogleIdentity> {
	let payload: Record<string, unknown>;
	try {
		const verified = await jwtVerify(idToken, keySet, {
			issuer: GOOGLE_ISSUERS,
			audience: expected.clientId,
			algorithms: ["RS256"],
			requiredClaims: ["sub", "exp", "iat"],
		});
		payload = verified.payload;
	} catch {
		throw new GoogleSignInError("id_token_invalid");
	}
	if (typeof payload.nonce !== "string" || payload.nonce !== expected.nonce) {
		throw new GoogleSignInError("id_token_nonce_mismatch");
	}
	if (typeof payload.sub !== "string" || payload.sub.length === 0) {
		throw new GoogleSignInError("id_token_sub_missing");
	}
	if (typeof payload.email !== "string" || payload.email.length === 0) {
		throw new GoogleSignInError("id_token_email_missing");
	}
	return {
		sub: payload.sub,
		email: payload.email.trim().toLowerCase(),
		emailVerified: payload.email_verified === true,
	};
}
