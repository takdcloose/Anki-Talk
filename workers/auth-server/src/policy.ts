import type { GoogleIdentity } from "./google";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "[::1]"]);

function isLoopbackHostname(hostname: string): boolean {
	return LOOPBACK_HOSTNAMES.has(hostname) || /^127(\.\d{1,3}){3}$/.test(hostname);
}

/** Parses the comma-separated ALLOWED_REDIRECT_HOSTS variable. */
export function parseAllowedHosts(value: string | undefined): string[] {
	return (value ?? "")
		.split(",")
		.map((host) => host.trim().toLowerCase())
		.filter((host) => host.length > 0);
}

/**
 * Whether an authorization code may be sent to this redirect URI.
 *
 * Allowed: https on a host from the allowlist (exact match, no subdomains),
 * and http or https on a loopback host, which only reaches an app on the
 * user's own machine. Everything else is refused, so a client that someone
 * else registered cannot receive a code even if the owner approves it by mistake.
 */
export function isAllowedRedirectUri(redirectUri: unknown, allowedHosts: readonly string[]): boolean {
	if (typeof redirectUri !== "string") return false;
	let url: URL;
	try {
		url = new URL(redirectUri);
	} catch {
		return false;
	}
	if (url.username || url.password) return false;
	const hostname = url.hostname.toLowerCase();
	if (isLoopbackHostname(hostname)) {
		return url.protocol === "http:" || url.protocol === "https:";
	}
	return url.protocol === "https:" && allowedHosts.includes(hostname);
}

function normalizeEmail(email: string): string {
	return email.trim().toLowerCase();
}

/**
 * Whether an email address is the owner's. An empty or missing allowed
 * address never matches, so a Worker without the secret denies everyone.
 */
export function isAllowedEmail(email: unknown, allowedEmail: string | undefined): boolean {
	if (typeof email !== "string" || typeof allowedEmail !== "string") return false;
	const allowed = normalizeEmail(allowedEmail);
	if (allowed.length === 0) return false;
	return normalizeEmail(email) === allowed;
}

/** Whether a Google identity may use this server: Google verified the address, and it is the owner's. */
export function isAllowedUser(identity: GoogleIdentity, allowedEmail: string | undefined): boolean {
	return identity.emailVerified === true && isAllowedEmail(identity.email, allowedEmail);
}
