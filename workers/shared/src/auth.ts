// Shared between the authorization server, which issues tokens,
// and the MCP server, which accepts them.

/** The one scope a client needs to use the MCP server. */
export const MCP_SCOPE = "mcp:use";

/** Lets a client receive refresh tokens. */
export const OFFLINE_ACCESS_SCOPE = "offline_access";

/** What the authorization flow stores with a grant. The MCP server receives it as `ctx.props`. */
export interface AuthProps {
	/** Google account ID (the `sub` claim). */
	sub: string;
	/** Verified Google email address, in lower case. */
	email: string;
}

const PLACEHOLDER_MARKER = "SUBDOMAIN-NOT-SET";

/**
 * Stops a Worker from starting with the placeholder URLs from wrangler.jsonc,
 * which would otherwise deploy a server that no client can use.
 */
export function assertUrlsConfigured(urls: Record<string, string | undefined>): void {
	for (const [name, value] of Object.entries(urls)) {
		if (!value || value.includes(PLACEHOLDER_MARKER)) {
			throw new Error(
				`${name} is not configured. Replace ${PLACEHOLDER_MARKER} in wrangler.jsonc with your workers.dev subdomain.`,
			);
		}
	}
}
