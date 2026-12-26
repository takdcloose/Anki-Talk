import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	plugins: [
		cloudflareTest({
			wrangler: { configPath: "./wrangler.jsonc" },
			miniflare: {
				// Test-only values. Nothing here is a real credential.
				bindings: {
					ISSUER: "https://auth.example.com",
					MCP_SERVER_URL: "https://mcp.example.com/mcp",
					ALLOWED_REDIRECT_HOSTS: "claude.ai,claude.com",
					GOOGLE_CLIENT_ID: "test-google-client-id",
					GOOGLE_CLIENT_SECRET: "test-google-client-secret",
					ALLOWED_EMAIL: "owner@example.com",
				},
			},
		}),
	],
	test: {
		include: ["test/**/*.test.ts"],
	},
});
