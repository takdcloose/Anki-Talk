import { checkAccess } from "./access";
import { errorResponse, route } from "./routes";

export default {
	/**
	 * Every request must carry a valid Access JWT for the allowed service token.
	 * Nothing, including the 404 for unknown paths, is answered before that check.
	 */
	async fetch(request: Request, env: Env): Promise<Response> {
		const access = await checkAccess(request, {
			teamDomain: env.ACCESS_TEAM_DOMAIN,
			aud: env.ACCESS_AUD,
			allowedClientId: env.ALLOWED_SERVICE_TOKEN_CLIENT_ID,
		});
		if (!access.ok) {
			console.warn(JSON.stringify({ event: "access_denied", reason: access.reason }));
			return errorResponse(access.status, access.status === 503 ? "not_configured" : "access_denied");
		}
		return route(request, env.DB);
	},
} satisfies ExportedHandler<Env>;
