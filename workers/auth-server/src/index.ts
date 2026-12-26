import { WorkerEntrypoint } from "cloudflare:workers";
import { handleAuthorizationFlow } from "./authorize";
import { type AuthProps, GOOGLE_CALLBACK_PATH } from "./config";
import { authorizationServer } from "./oauth";
import { isAllowedEmail } from "./policy";

export default class AuthServer extends WorkerEntrypoint<Env> {
	async fetch(request: Request): Promise<Response> {
		const { pathname } = new URL(request.url);
		if (pathname === "/authorize" || pathname === GOOGLE_CALLBACK_PATH) {
			return handleAuthorizationFlow(
				request,
				this.env,
				authorizationServer.getOAuthApi(this.env),
				pathname === "/authorize" ? "authorize" : "callback",
			);
		}
		// Discovery metadata, client registration, and the token endpoint.
		return authorizationServer.fetch(request, this.env, this.ctx);
	}

	/**
	 * Called by the MCP server over its Service Binding, never over the internet.
	 * A token is valid only while its grant belongs to the owner's address, so
	 * changing ALLOWED_EMAIL cuts off tokens issued before the change.
	 */
	async validateToken(resource: string, token: string) {
		const validated = await authorizationServer.validateToken<AuthProps>(resource, token, this.env);
		if (!validated) return null;
		if (!isAllowedEmail(validated.props?.email, this.env.ALLOWED_EMAIL)) return null;
		return validated;
	}
}
