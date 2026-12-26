declare namespace Cloudflare {
	interface Env {
		/** D1 migrations read by vitest.config.ts. Tests only. */
		TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
	}
}
