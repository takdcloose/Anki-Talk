import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const fakeAuthServer = readFileSync(new URL("./test/fake-auth-server.mjs", import.meta.url), "utf8");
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
						MCP_SERVER_URL: "https://mcp.example.com/mcp",
						AUTH_SERVER_URL: "https://auth.example.com",
						// Small, so the tests can exercise random sampling.
						VOCABULARY_LIMIT: "5",
						FOCUS_COUNT: "3",
						TEST_MIGRATIONS: migrations,
					},
					// The AUTH_SERVER binding from wrangler.jsonc resolves to this stand-in.
					workers: [
						{
							name: "anki-talk-auth-server",
							modules: [{ type: "ESModule", path: "fake-auth-server.mjs", contents: fakeAuthServer }],
							compatibilityDate: "2026-12-16",
						},
					],
				},
			}),
		],
		test: {
			include: ["test/**/*.test.ts"],
			setupFiles: ["./test/apply-migrations.ts"],
		},
	};
});
