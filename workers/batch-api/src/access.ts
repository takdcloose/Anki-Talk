import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/** Where the request came from, as proven by the Access JWT. */
export interface AccessIdentity {
	serviceTokenClientId: string;
}

export type AccessCheck =
	| { ok: true; identity: AccessIdentity }
	| { ok: false; status: 401 | 403 | 503; reason: string };

export interface AccessConfig {
	teamDomain: string | undefined;
	aud: string | undefined;
	allowedClientId: string | undefined;
}

const TEAM_DOMAIN = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/;
const JWKS_TIMEOUT_MS = 5_000;

/**
 * Cleans settings typed by hand: surrounding whitespace, a trailing slash,
 * upper-case letters in the domain. Returns which setting is unusable, by name only.
 */
export function normalizeAccessConfig(
	config: AccessConfig,
): { ok: true; teamDomain: string; aud: string; allowedClientId: string } | { ok: false; reason: string } {
	const teamDomain = (config.teamDomain ?? "").trim().toLowerCase().replace(/\/+$/, "");
	const aud = (config.aud ?? "").trim();
	const allowedClientId = (config.allowedClientId ?? "").trim();
	if (!teamDomain) return { ok: false, reason: "ACCESS_TEAM_DOMAIN_missing" };
	if (!TEAM_DOMAIN.test(teamDomain)) return { ok: false, reason: "ACCESS_TEAM_DOMAIN_format" };
	if (!aud) return { ok: false, reason: "ACCESS_AUD_missing" };
	if (!allowedClientId) return { ok: false, reason: "ALLOWED_SERVICE_TOKEN_CLIENT_ID_missing" };
	return { ok: true, teamDomain, aud, allowedClientId };
}

const keySets = new Map<string, JWTVerifyGetKey>();

/** Access signing keys for a team, fetched on first use and cached in memory. */
function teamKeySet(teamDomain: string): JWTVerifyGetKey {
	let keySet = keySets.get(teamDomain);
	if (!keySet) {
		keySet = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), { timeoutDuration: JWKS_TIMEOUT_MS });
		keySets.set(teamDomain, keySet);
	}
	return keySet;
}

/**
 * Verifies the Cf-Access-Jwt-Assertion header that Cloudflare Access adds after
 * it admitted a request: signature against the team's keys, issuer, audience
 * (this application), expiry, and that a service token, and the allowed one,
 * authenticated the request. Anything missing or unconfigured is refused.
 */
export async function checkAccess(
	request: Request,
	config: AccessConfig,
	keySet?: JWTVerifyGetKey,
): Promise<AccessCheck> {
	const settings = normalizeAccessConfig(config);
	if (!settings.ok) return { ok: false, status: 503, reason: settings.reason };
	const { teamDomain, aud, allowedClientId } = settings;

	const token = request.headers.get("Cf-Access-Jwt-Assertion");
	if (!token) return { ok: false, status: 401, reason: "access_jwt_missing" };

	let payload: Record<string, unknown>;
	try {
		const verified = await jwtVerify(token, keySet ?? teamKeySet(teamDomain), {
			issuer: teamDomain,
			audience: aud,
			algorithms: ["RS256"],
			requiredClaims: ["exp", "iat"],
		});
		payload = verified.payload;
	} catch {
		return { ok: false, status: 403, reason: "access_jwt_invalid" };
	}

	// A service token's JWT names the token in common_name and has an empty subject.
	// A person's JWT has a subject and an email, and is refused here.
	if (payload.type !== "app" || payload.sub !== "" || typeof payload.common_name !== "string") {
		return { ok: false, status: 403, reason: "not_a_service_token" };
	}
	if (payload.common_name !== allowedClientId) {
		return { ok: false, status: 403, reason: "service_token_not_allowed" };
	}
	return { ok: true, identity: { serviceTokenClientId: payload.common_name } };
}
