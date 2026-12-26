// npm run init -- --subdomain <your workers.dev subdomain> [--force]
//
// Finds the D1 database "anki-talk", or creates it, and writes deploy.config.json.

import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_FILE, checkDatabaseId, checkSubdomain, ConfigError, DATABASE_NAME, parseArgs, ROOT } from "./lib/config.mjs";
import { run as defaultRun } from "./lib/run.mjs";

function wrangler(run, args) {
	return run("npx", ["wrangler", ...args], { cwd: ROOT, capture: true });
}

/** The ID of an existing database named anki-talk, or null. */
export function findDatabase(run) {
	const { status, stdout } = wrangler(run, ["d1", "list", "--json"]);
	if (status !== 0) throw new ConfigError("`wrangler d1 list` failed. Run `npx wrangler login` first.");
	let list;
	try {
		list = JSON.parse(stdout.slice(stdout.indexOf("[")));
	} catch {
		throw new ConfigError("Could not read the output of `wrangler d1 list --json`.");
	}
	const found = list.find((database) => database.name === DATABASE_NAME);
	return found ? (found.uuid ?? found.database_id ?? null) : null;
}

export function createDatabase(run) {
	const { status, stdout } = wrangler(run, ["d1", "create", DATABASE_NAME]);
	if (status !== 0) throw new ConfigError("`wrangler d1 create` failed.");
	const match = stdout.match(/"database_id":\s*"([0-9a-f-]{36})"/) ?? stdout.match(/database_id\s*=\s*"([0-9a-f-]{36})"/);
	if (!match) throw new ConfigError("Could not find the new database ID in the output of `wrangler d1 create`.");
	return match[1];
}

export function init(argv, { run = defaultRun, root = ROOT, log = console.log } = {}) {
	const options = parseArgs(argv, { values: ["subdomain"], flags: ["force"] });
	if (!options.subdomain) throw new ConfigError("Pass --subdomain <your workers.dev subdomain>.");
	const subdomain = checkSubdomain(options.subdomain.trim().toLowerCase());
	const path = join(root, CONFIG_FILE);
	if (existsSync(path) && !options.force) {
		throw new ConfigError(`${CONFIG_FILE} already exists. Pass --force to replace it.`);
	}

	let databaseId = findDatabase(run);
	if (databaseId) {
		log(`Using the existing D1 database "${DATABASE_NAME}" (${databaseId}).`);
	} else {
		databaseId = createDatabase(run);
		log(`Created the D1 database "${DATABASE_NAME}" (${databaseId}).`);
	}
	const config = { workers_subdomain: subdomain, d1_database_id: checkDatabaseId(databaseId) };
	writeFileSync(path, `${JSON.stringify(config, null, "\t")}\n`);
	log(`Wrote ${CONFIG_FILE}. Next: npm run deploy`);
	return config;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		init(process.argv.slice(2));
	} catch (error) {
		if (!(error instanceof ConfigError)) throw error;
		console.error(`Error: ${error.message}`);
		process.exit(1);
	}
}
