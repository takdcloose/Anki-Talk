// Reads deploy.config.json and fills the placeholders in each Worker's wrangler.jsonc.
// No dependencies, so it runs right after `git clone` and `npm install`.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
export const CONFIG_FILE = "deploy.config.json";
export const DEPLOY_CONFIG_NAME = "wrangler.deploy.jsonc";
export const DATABASE_NAME = "anki-talk";

export const SUBDOMAIN_PLACEHOLDER = "SUBDOMAIN-NOT-SET";
export const DATABASE_ID_PLACEHOLDER = "D1-DATABASE-ID-NOT-SET";

/** Workers in deploy order: the MCP server binds to the auth server. */
export const WORKERS = ["auth-server", "mcp-server", "batch-api"];

const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class ConfigError extends Error {}

export function checkSubdomain(value) {
	if (typeof value !== "string" || !SUBDOMAIN.test(value)) {
		throw new ConfigError(
			`workers_subdomain must be your workers.dev subdomain: lower-case letters, digits and hyphens (got ${JSON.stringify(value)}).`,
		);
	}
	return value;
}

export function checkDatabaseId(value) {
	if (typeof value !== "string" || !UUID.test(value)) {
		throw new ConfigError(`d1_database_id must be the D1 database ID, a UUID (got ${JSON.stringify(value)}).`);
	}
	return value;
}

/** Checks the parsed contents of deploy.config.json. */
export function parseConfig(data) {
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		throw new ConfigError(`${CONFIG_FILE} must contain a JSON object.`);
	}
	return {
		workers_subdomain: checkSubdomain(data.workers_subdomain),
		d1_database_id: checkDatabaseId(data.d1_database_id),
	};
}

export function loadConfig(root = ROOT) {
	const path = join(root, CONFIG_FILE);
	let text;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		throw new ConfigError(`No ${CONFIG_FILE}. Run \`npm run init -- --subdomain <your workers.dev subdomain>\` first.`);
	}
	let data;
	try {
		data = JSON.parse(text);
	} catch (error) {
		throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${error.message}`);
	}
	return parseConfig(data);
}

/** The wrangler.jsonc text with the placeholders replaced. Fails if any placeholder is left. */
export function fillWranglerConfig(text, config) {
	const filled = text
		.replaceAll(SUBDOMAIN_PLACEHOLDER, config.workers_subdomain)
		.replaceAll(DATABASE_ID_PLACEHOLDER, config.d1_database_id);
	const left = filled.match(/\b[A-Z0-9]+(?:-[A-Z0-9]+)*-NOT-SET\b/);
	if (left) throw new ConfigError(`A placeholder was left unfilled: ${left[0]}`);
	return filled;
}

/** The public URLs of the three Workers. */
export function workerUrls(config) {
	const host = (name) => `https://anki-talk-${name}.${config.workers_subdomain}.workers.dev`;
	return {
		authServer: host("auth-server"),
		mcpServer: `${host("mcp-server")}/mcp`,
		batchApi: host("batch-api"),
	};
}

/** Reads `--name value` and `--flag` options. */
export function parseArgs(argv, { values = [], flags = [] }) {
	const result = {};
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		const name = arg.replace(/^--/, "");
		if (!arg.startsWith("--")) throw new ConfigError(`Unexpected argument: ${arg}`);
		if (flags.includes(name)) {
			result[name] = true;
		} else if (values.includes(name)) {
			const value = argv[++index];
			if (value === undefined || value.startsWith("--")) throw new ConfigError(`--${name} needs a value.`);
			result[name] = value;
		} else {
			throw new ConfigError(`Unknown option: ${arg}`);
		}
	}
	return result;
}
