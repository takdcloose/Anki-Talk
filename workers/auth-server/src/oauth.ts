import { OAuthAuthorizationServer } from "@cloudflare/workers-oauth-provider";
import { env } from "cloudflare:workers";
import {
	assertUrlsConfigured,
	REFRESH_TOKEN_IDLE_TTL_SECONDS,
	REFRESH_TOKEN_TTL_SECONDS,
	SUPPORTED_SCOPES,
} from "./config";
import { isAllowedRedirectUri, parseAllowedHosts } from "./policy";

assertUrlsConfigured({ ISSUER: env.ISSUER, MCP_SERVER_URL: env.MCP_SERVER_URL });

/** The OAuth authorization server. Built once per isolate. */
export const authorizationServer = new OAuthAuthorizationServer<Env>({
	issuer: env.ISSUER,
	// The only resource this server issues tokens for.
	resources: [env.MCP_SERVER_URL],
	scopesSupported: [...SUPPORTED_SCOPES],
	refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
	refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL_SECONDS,
	// Claude identifies itself with a Client ID Metadata Document when it can,
	// and falls back to Dynamic Client Registration.
	clientIdMetadataDocumentEnabled: true,
	clientRegistrationEndpoint: "/oauth/register",
	// Refuse to store a client that could send codes anywhere but an allowed host.
	// /authorize checks the redirect URI again for every request, whatever the client type.
	clientRegistrationCallback: async ({ clientMetadata }) => {
		const allowedHosts = parseAllowedHosts(env.ALLOWED_REDIRECT_HOSTS);
		const redirectUris = clientMetadata.redirect_uris;
		const allAllowed =
			Array.isArray(redirectUris) &&
			redirectUris.length > 0 &&
			redirectUris.every((uri) => isAllowedRedirectUri(uri, allowedHosts));
		if (allAllowed) return;
		return {
			code: "invalid_redirect_uri",
			description: "This server only accepts clients that redirect to an allowed host.",
			status: 400,
		};
	},
});
