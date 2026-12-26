import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	ConfigError,
	fillWranglerConfig,
	loadConfig,
	parseArgs,
	parseConfig,
	ROOT,
	WORKERS,
	workerUrls,
} from "../lib/config.mjs";

const CONFIG = { workers_subdomain: "example-sub", d1_database_id: "11111111-2222-3333-4444-555555555555" };

test("fills every placeholder in each Worker's wrangler.jsonc", () => {
	for (const name of WORKERS) {
		const text = readFileSync(join(ROOT, "workers", name, "wrangler.jsonc"), "utf8");
		const filled = fillWranglerConfig(text, CONFIG);
		assert.doesNotMatch(filled, /SUBDOMAIN-NOT-SET|D1-DATABASE-ID-NOT-SET/);
		if (text.includes("SUBDOMAIN-NOT-SET")) assert.match(filled, /\.example-sub\.workers\.dev/);
		if (text.includes("D1-DATABASE-ID-NOT-SET")) assert.match(filled, /"database_id": "11111111-2222-3333-4444-555555555555"/);
	}
});

test("the committed wrangler.jsonc files hold placeholders, not someone's values", () => {
	for (const name of WORKERS) {
		const text = readFileSync(join(ROOT, "workers", name, "wrangler.jsonc"), "utf8");
		const urls = text.match(/https:\/\/anki-talk-[a-z-]+\.([a-z0-9-]+)\.workers\.dev/g) ?? [];
		for (const url of urls) assert.match(url, /SUBDOMAIN-NOT-SET/);
		const ids = text.match(/"database_id":\s*"([^"]+)"/g) ?? [];
		for (const id of ids) assert.match(id, /D1-DATABASE-ID-NOT-SET/);
	}
});

test("refuses to leave an unknown placeholder", () => {
	assert.throws(() => fillWranglerConfig('"x": "OTHER-NOT-SET"', CONFIG), ConfigError);
});

test("checks the values in deploy.config.json", () => {
	assert.deepEqual(parseConfig(CONFIG), CONFIG);
	for (const bad of [
		{ ...CONFIG, workers_subdomain: "Has_Upper" },
		{ ...CONFIG, workers_subdomain: "-leading" },
		{ ...CONFIG, workers_subdomain: "trailing-" },
		{ ...CONFIG, workers_subdomain: "a".repeat(64) },
		{ ...CONFIG, workers_subdomain: "sub.workers.dev" },
		{ ...CONFIG, d1_database_id: "not-a-uuid" },
		{ workers_subdomain: "ok" },
		null,
		[],
	]) {
		assert.throws(() => parseConfig(bad), ConfigError, JSON.stringify(bad));
	}
});

test("reads deploy.config.json and explains what to do when it is missing or broken", () => {
	const root = mkdtempSync(join(tmpdir(), "anki-talk-config-"));
	assert.throws(() => loadConfig(root), /npm run init/);
	writeFileSync(join(root, "deploy.config.json"), "{ not json");
	assert.throws(() => loadConfig(root), /not valid JSON/);
	writeFileSync(join(root, "deploy.config.json"), JSON.stringify(CONFIG));
	assert.deepEqual(loadConfig(root), CONFIG);
});

test("builds the public URLs", () => {
	assert.deepEqual(workerUrls(CONFIG), {
		authServer: "https://anki-talk-auth-server.example-sub.workers.dev",
		mcpServer: "https://anki-talk-mcp-server.example-sub.workers.dev/mcp",
		batchApi: "https://anki-talk-batch-api.example-sub.workers.dev",
	});
});

test("parses options", () => {
	assert.deepEqual(parseArgs(["--only", "mcp-server", "--skip-migrations"], { values: ["only"], flags: ["skip-migrations"] }), {
		only: "mcp-server",
		"skip-migrations": true,
	});
	assert.throws(() => parseArgs(["--only"], { values: ["only"] }), /needs a value/);
	assert.throws(() => parseArgs(["--nope"], {}), /Unknown option/);
	assert.throws(() => parseArgs(["stray"], {}), /Unexpected argument/);
});
