// Secrets set with `npx wrangler secret put`. See wrangler.jsonc.
// An unset secret is undefined at runtime, and the Worker then refuses every request.

interface AnkiTalkBatchSecrets {
	/** https://<team-name>.cloudflareaccess.com */
	ACCESS_TEAM_DOMAIN: string;
	/** Application Audience (AUD) tag of the Access application in front of this Worker. */
	ACCESS_AUD: string;
	/** Client ID of the one service token allowed to call this API (ends with ".access"). */
	ALLOWED_SERVICE_TOKEN_CLIENT_ID: string;
}

declare namespace Cloudflare {
	interface Env extends AnkiTalkBatchSecrets {}
}

interface Env extends AnkiTalkBatchSecrets {}
