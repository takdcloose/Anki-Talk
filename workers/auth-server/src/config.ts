import { MCP_SCOPE, OFFLINE_ACCESS_SCOPE } from "../../shared/src/auth";

export { assertUrlsConfigured, type AuthProps, MCP_SCOPE, OFFLINE_ACCESS_SCOPE } from "../../shared/src/auth";

/** Everything this authorization server can grant. */
export const SUPPORTED_SCOPES = [MCP_SCOPE, OFFLINE_ACCESS_SCOPE] as const;

/** Path that Google redirects back to after sign-in. */
export const GOOGLE_CALLBACK_PATH = "/callback";

const THIRTY_DAYS_IN_SECONDS = 30 * 24 * 60 * 60;

/** A grant lives 30 days, and each refresh moves its expiry another 30 days out. */
export const REFRESH_TOKEN_TTL_SECONDS = THIRTY_DAYS_IN_SECONDS;
export const REFRESH_TOKEN_IDLE_TTL_SECONDS = THIRTY_DAYS_IN_SECONDS;

/**
 * Scopes to store on a grant: what the client asked for, limited to what this
 * server supports. The MCP scope is always included, because it is the only
 * capability this server has and the consent page names it.
 */
export function grantedScopes(requested: readonly string[]): string[] {
	const supported: readonly string[] = SUPPORTED_SCOPES;
	const granted = new Set<string>([MCP_SCOPE]);
	for (const scope of requested) {
		if (supported.includes(scope)) granted.add(scope);
	}
	return [...granted];
}
