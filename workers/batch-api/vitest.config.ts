import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const migrationsDir = fileURLToPath(new URL("../shared/migrations", import.meta.url));

export default defineConfig(async () => {
	const migrations = await readD1Migrations(migrationsDir);
	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: "./wrangler.jsonc" },
				miniflare: {
					// Test-only values. Nothing here is a real credential.
					bindings: {
						ACCESS_TEAM_DOMAIN: "https://test-team.cloudflareaccess.com",
						ACCESS_AUD: "test-application-aud",
						ALLOWED_SERVICE_TOKEN_CLIENT_ID: "allowed-client.access",
						TEST_MIGRATIONS: migrations,
					},
				},
			}),
		],
		test: {
			include: ["test/**/*.test.ts"],
			setupFiles: ["./test/apply-migrations.ts"],
		},
	};
});
