// npm run deploy [-- --only <auth-server|mcp-server|batch-api>] [--skip-migrations]
//
// 1. Writes workers/<name>/wrangler.deploy.jsonc: wrangler.jsonc with the values
//    from deploy.config.json (kept next to it, so its relative paths still work).
// 2. Applies the D1 migrations.
// 3. Deploys auth-server, mcp-server, batch-api, in that order.
// 4. Checks that each public URL refuses a request without credentials.
// Stops at the first failure.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	ConfigError,
	DATABASE_NAME,
	DEPLOY_CONFIG_NAME,
	fillWranglerConfig,
	loadConfig,
	parseArgs,
	ROOT,
	WORKERS,
	workerUrls,
} from "./lib/config.mjs";
import { run as defaultRun } from "./lib/run.mjs";

const USER_AGENT = "anki-talk-deploy/1.0";

export class DeployError extends Error {}

export function writeDeployConfigs(config, root = ROOT, workers = WORKERS) {
	return workers.map((name) => {
		const directory = join(root, "workers", name);
		const filled = fillWranglerConfig(readFileSync(join(directory, "wrangler.jsonc"), "utf8"), config);
		const path = join(directory, DEPLOY_CONFIG_NAME);
		writeFileSync(path, filled);
		return path;
	});
}

/** What a request without credentials must get from each Worker. */
export function refusalChecks(config) {
	const urls = workerUrls(config);
	return {
		"auth-server": {
			description: "publishes its metadata",
			request: () => new Request(`${urls.authServer}/.well-known/oauth-authorization-server`),
			async check(response) {
				if (response.status !== 200) return `expected 200, got ${response.status}`;
				const body = await response.json().catch(() => ({}));
				return body.issuer === urls.authServer ? null : `issuer is ${JSON.stringify(body.issuer)}, expected ${urls.authServer}`;
			},
		},
		"mcp-server": {
			description: "refuses a request without a token (401 with WWW-Authenticate)",
			request: () =>
				new Request(urls.mcpServer, {
					method: "POST",
					headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
				}),
			async check(response) {
				if (response.status !== 401) return `expected 401, got ${response.status}`;
				return /^Bearer /.test(response.headers.get("WWW-Authenticate") ?? "") ? null : "401 without a Bearer WWW-Authenticate header";
			},
		},
		"batch-api": {
			description: "refuses a request without a service token (403 from Access, or 503 before Access is set up)",
			request: () => new Request(`${urls.batchApi}/v1/health`),
			async check(response) {
				return response.status === 403 || response.status === 503 ? null : `expected 403 or 503, got ${response.status}`;
			},
		},
	};
}

export async function verify(name, config, { fetch: fetchImpl = fetch, attempts = 6, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
	const spec = refusalChecks(config)[name];
	let problem = "no attempt made";
	for (let attempt = 1; attempt <= attempts; attempt++) {
		try {
			const request = spec.request();
			request.headers.set("User-Agent", USER_AGENT);
			const response = await fetchImpl(request, { redirect: "manual" });
			problem = await spec.check(response);
		} catch (error) {
			problem = `request failed: ${error.message}`;
		}
		if (problem === null) return;
		// A new deployment can take a few seconds to reach every location.
		if (attempt < attempts) await wait(5000);
	}
	throw new DeployError(`${name}: ${spec.description} — ${problem}`);
}

export async function deploy(argv, { run = defaultRun, root = ROOT, fetch: fetchImpl = fetch, wait, log = console.log } = {}) {
	const options = parseArgs(argv, { values: ["only"], flags: ["skip-migrations"] });
	if (options.only && !WORKERS.includes(options.only)) {
		throw new ConfigError(`--only must be one of: ${WORKERS.join(", ")}`);
	}
	const config = loadConfig(root);
	const workers = options.only ? [options.only] : WORKERS;
	writeDeployConfigs(config, root);

	const touchesDatabase = workers.some((name) => name !== "auth-server");
	if (touchesDatabase && !options["skip-migrations"]) {
		log("Applying the D1 migrations...");
		const migrations = run(
			"npx",
			["wrangler", "d1", "migrations", "apply", DATABASE_NAME, "--remote", "-c", DEPLOY_CONFIG_NAME],
			{ cwd: join(root, "workers", "mcp-server"), capture: true },
		);
		if (migrations.status !== 0) {
			log(migrations.stdout);
			throw new DeployError("Applying the D1 migrations failed. Nothing was deployed.");
		}
	}

	for (const name of workers) {
		log(`Deploying ${name}...`);
		const result = run("npx", ["wrangler", "deploy", "-c", DEPLOY_CONFIG_NAME], { cwd: join(root, "workers", name) });
		if (result.status !== 0) throw new DeployError(`Deploying ${name} failed.`);
	}

	for (const name of workers) {
		await verify(name, config, { fetch: fetchImpl, wait });
		log(`OK  ${name}: ${refusalChecks(config)[name].description}`);
	}
	const urls = workerUrls(config);
	log(`\nDone.\n  MCP server (add to Claude): ${urls.mcpServer}\n  Auth server:                ${urls.authServer}\n  Batch API:                  ${urls.batchApi}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	deploy(process.argv.slice(2)).catch((error) => {
		if (!(error instanceof ConfigError || error instanceof DeployError)) throw error;
		console.error(`Error: ${error.message}`);
		process.exit(1);
	});
}
