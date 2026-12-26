// Secrets set with `npx wrangler secret put`. See wrangler.jsonc.
// An unset secret is undefined at runtime; the authorization flow refuses to run until all are set.

interface AnkiTalkAuthSecrets {
	GOOGLE_CLIENT_ID: string;
	GOOGLE_CLIENT_SECRET: string;
	ALLOWED_EMAIL: string;
}

declare namespace Cloudflare {
	interface Env extends AnkiTalkAuthSecrets {}
}

interface Env extends AnkiTalkAuthSecrets {}
