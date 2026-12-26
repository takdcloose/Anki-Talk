import {
	type AuthorizationServerBinding,
	insufficientScope,
	OAuthResourceServer,
} from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { assertUrlsConfigured, type AuthProps, MCP_SCOPE } from "../../shared/src/auth";
import { createServer, SERVER_NAME } from "./server";

assertUrlsConfigured({ MCP_SERVER_URL: env.MCP_SERVER_URL, AUTH_SERVER_URL: env.AUTH_SERVER_URL });

// Serves MCP at the path of MCP_SERVER_URL, and only for that hostname.
const mcpHandler = createMcpHandler(createServer, {
	route: new URL(env.MCP_SERVER_URL).pathname,
	allowedHostnames: [new URL(env.MCP_SERVER_URL).hostname],
});

/**
 * The Worker is an OAuth resource server: it answers a request without a valid
 * token with a 401 that points at the authorization server, and calls the MCP
 * handler only after the authorization server confirmed the token.
 */
export default new OAuthResourceServer<Env, AuthProps>({
	resourceMetadata: {
		// Tokens issued for any other resource are refused.
		resource: env.MCP_SERVER_URL,
		authorization_servers: [env.AUTH_SERVER_URL],
		resource_name: SERVER_NAME,
	},
	requiredScopes: [MCP_SCOPE],
	validateToken: (env) => (env.AUTH_SERVER as unknown as AuthorizationServerBinding<AuthProps>).validateToken,
	handler: {
		fetch(request, env, ctx) {
			// requiredScopes is only advertised to clients. Enforce it here.
			if (!ctx.auth.scope.includes(MCP_SCOPE)) {
				return insufficientScope(ctx.auth, [MCP_SCOPE]);
			}
			return mcpHandler(request, env, ctx);
		},
	},
});
