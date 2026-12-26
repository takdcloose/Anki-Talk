// A stand-in for the authorization server, bound as AUTH_SERVER in tests.
// It answers validateToken() over RPC the way the real Worker does,
// for a fixed set of made-up tokens.
import { WorkerEntrypoint } from "cloudflare:workers";

const OWNER = { sub: "owner-sub", email: "owner@example.com" };

function validated(resource, overrides = {}) {
	return {
		props: OWNER,
		audience: resource,
		expiresAt: Math.floor(Date.now() / 1000) + 3600,
		scope: ["mcp:use", "offline_access"],
		userId: OWNER.sub,
		clientId: "test-client",
		...overrides,
	};
}

export default class FakeAuthServer extends WorkerEntrypoint {
	fetch() {
		return new Response("The fake authorization server has no HTTP routes", { status: 404 });
	}

	async validateToken(resource, token) {
		switch (token) {
			case "valid-token":
				return validated(resource);
			case "token-without-scope":
				return validated(resource, { scope: ["offline_access"] });
			case "token-for-another-resource":
				return validated(resource, { audience: "https://other.example.com/mcp" });
			case "expired-token":
				return validated(resource, { expiresAt: Math.floor(Date.now() / 1000) - 60 });
			case "token-when-auth-server-is-down":
				throw new Error("authorization server unavailable");
			default:
				return null;
		}
	}
}
