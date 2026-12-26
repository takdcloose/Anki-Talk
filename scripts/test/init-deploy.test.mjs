import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, ROOT, WORKERS } from "../lib/config.mjs";
import { deploy, DeployError } from "../deploy.mjs";
import { init } from "../init.mjs";

const ID = "11111111-2222-3333-4444-555555555555";
const CONFIG = { workers_subdomain: "example-sub", d1_database_id: ID };
const quiet = () => {};

/** A copy of the repository's wrangler.jsonc files in a temporary folder. */
function fakeRepo({ withConfig = true } = {}) {
	const root = mkdtempSync(join(tmpdir(), "anki-talk-repo-"));
	for (const name of WORKERS) {
		mkdirSync(join(root, "workers", name), { recursive: true });
		cpSync(join(ROOT, "workers", name, "wrangler.jsonc"), join(root, "workers", name, "wrangler.jsonc"));
	}
	if (withConfig) writeFileSync(join(root, "deploy.config.json"), JSON.stringify(CONFIG));
	return root;
}

/** Records commands; answers each with the given status (and stdout). */
function fakeRun(answers = {}) {
	const calls = [];
	const run = (command, args, options) => {
		const key = args.slice(1, 3).join(" ");
		calls.push({ command, args, cwd: options?.cwd });
		const answer = answers[key] ?? { status: 0, stdout: "" };
		return typeof answer === "function" ? answer() : answer;
	};
	return { run, calls };
}

/** Answers like correctly deployed Workers: metadata 200, MCP 401, batch 403. */
function fakeFetch(overrides = {}) {
	return async (request) => {
		const url = new URL(request.url);
		assert.equal(request.headers.get("User-Agent"), "anki-talk-deploy/1.0");
		const key = url.hostname.split(".")[0];
		if (overrides[key]) return overrides[key](request);
		if (key === "anki-talk-auth-server") {
			return Response.json({ issuer: "https://anki-talk-auth-server.example-sub.workers.dev" });
		}
		if (key === "anki-talk-mcp-server") {
			return new Response("{}", { status: 401, headers: { "WWW-Authenticate": 'Bearer realm="OAuth"' } });
		}
		return new Response("forbidden", { status: 403 });
	};
}

const noWait = async () => {};

test("init uses an existing database", () => {
	const root = fakeRepo({ withConfig: false });
	const { run, calls } = fakeRun({ "d1 list": { status: 0, stdout: JSON.stringify([{ name: "anki-talk", uuid: ID }]) } });
	assert.deepEqual(init(["--subdomain", "Example-Sub"], { run, root, log: quiet }), CONFIG);
	assert.deepEqual(JSON.parse(readFileSync(join(root, "deploy.config.json"), "utf8")), CONFIG);
	assert.equal(calls.some((call) => call.args.includes("create")), false);
});

test("init creates the database when there is none", () => {
	const root = fakeRepo({ withConfig: false });
	const { run, calls } = fakeRun({
		"d1 list": { status: 0, stdout: "[]" },
		"d1 create": { status: 0, stdout: `✅ Created\n{\n  "d1_databases": [{ "database_id": "${ID}" }]\n}` },
	});
	assert.equal(init(["--subdomain", "example-sub"], { run, root, log: quiet }).d1_database_id, ID);
	assert.ok(calls.some((call) => call.args.join(" ") === "wrangler d1 create anki-talk"));
});

test("init refuses to replace deploy.config.json without --force, and checks the subdomain", () => {
	const root = fakeRepo();
	const { run } = fakeRun({ "d1 list": { status: 0, stdout: JSON.stringify([{ name: "anki-talk", uuid: ID }]) } });
	assert.throws(() => init(["--subdomain", "example-sub"], { run, root, log: quiet }), /--force/);
	init(["--subdomain", "other-sub", "--force"], { run, root, log: quiet });
	assert.equal(JSON.parse(readFileSync(join(root, "deploy.config.json"), "utf8")).workers_subdomain, "other-sub");
	assert.throws(() => init(["--subdomain", "bad_name", "--force"], { run, root, log: quiet }), ConfigError);
	assert.throws(() => init([], { run, root, log: quiet }), /--subdomain/);
});

test("init reports a failed wrangler call", () => {
	const root = fakeRepo({ withConfig: false });
	const { run } = fakeRun({ "d1 list": { status: 1, stdout: "" } });
	assert.throws(() => init(["--subdomain", "example-sub"], { run, root, log: quiet }), /wrangler login/);
	assert.equal(existsSync(join(root, "deploy.config.json")), false);
});

test("deploy migrates, deploys in order, and checks each Worker refuses anonymous requests", async () => {
	const root = fakeRepo();
	const { run, calls } = fakeRun();
	await deploy([], { run, root, fetch: fakeFetch(), wait: noWait, log: quiet });
	const steps = calls.map((call) => `${call.args.slice(1, 3).join(" ")} @ ${call.cwd.split("/").pop()}`);
	assert.deepEqual(steps, [
		"d1 migrations @ mcp-server",
		"deploy -c @ auth-server",
		"deploy -c @ mcp-server",
		"deploy -c @ batch-api",
	]);
	for (const call of calls) assert.ok(call.args.includes("wrangler.deploy.jsonc"));
	for (const name of WORKERS) {
		const written = readFileSync(join(root, "workers", name, "wrangler.deploy.jsonc"), "utf8");
		assert.doesNotMatch(written, /SUBDOMAIN-NOT-SET|D1-DATABASE-ID-NOT-SET/);
	}
});

test("deploy stops before deploying when the migrations fail", async () => {
	const root = fakeRepo();
	const { run, calls } = fakeRun({ "d1 migrations": { status: 1, stdout: "error" } });
	await assert.rejects(deploy([], { run, root, fetch: fakeFetch(), wait: noWait, log: quiet }), DeployError);
	assert.equal(calls.filter((call) => call.args[1] === "deploy").length, 0);
});

test("deploy stops at the first Worker that fails to deploy", async () => {
	const root = fakeRepo();
	const failing = fakeRun({ "deploy -c": () => ({ status: 1, stdout: "" }) });
	await assert.rejects(deploy([], { ...failing, root, fetch: fakeFetch(), wait: noWait, log: quiet }), /auth-server failed/);
	assert.equal(failing.calls.filter((call) => call.args[1] === "deploy").length, 1);
});

test("deploy fails when a Worker answers an anonymous request", async () => {
	const root = fakeRepo();
	const open = fakeFetch({ "anki-talk-mcp-server": () => new Response("{}", { status: 200 }) });
	await assert.rejects(deploy([], { run: fakeRun().run, root, fetch: open, wait: noWait, log: quiet }), /mcp-server.*got 200/);
	const openBatch = fakeFetch({ "anki-talk-batch-api": () => new Response("{}", { status: 200 }) });
	await assert.rejects(deploy([], { run: fakeRun().run, root, fetch: openBatch, wait: noWait, log: quiet }), /batch-api.*got 200/);
	const noChallenge = fakeFetch({ "anki-talk-mcp-server": () => new Response("{}", { status: 401 }) });
	await assert.rejects(deploy([], { run: fakeRun().run, root, fetch: noChallenge, wait: noWait, log: quiet }), /WWW-Authenticate/);
});

test("deploy retries a check while a new deployment spreads, then passes", async () => {
	const root = fakeRepo();
	let calls = 0;
	const flaky = fakeFetch({
		"anki-talk-batch-api": () => (++calls < 3 ? new Response("not yet", { status: 404 }) : new Response("", { status: 503 })),
	});
	await deploy([], { run: fakeRun().run, root, fetch: flaky, wait: noWait, log: quiet });
	assert.equal(calls, 3);
});

test("deploy --only deploys one Worker; auth-server alone skips the migrations", async () => {
	const root = fakeRepo();
	const mcp = fakeRun();
	await deploy(["--only", "mcp-server"], { run: mcp.run, root, fetch: fakeFetch(), wait: noWait, log: quiet });
	assert.deepEqual(mcp.calls.map((call) => call.args[1]), ["d1", "deploy"]);

	const auth = fakeRun();
	await deploy(["--only", "auth-server"], { run: auth.run, root, fetch: fakeFetch(), wait: noWait, log: quiet });
	assert.deepEqual(auth.calls.map((call) => call.args[1]), ["deploy"]);

	const skip = fakeRun();
	await deploy(["--skip-migrations"], { run: skip.run, root, fetch: fakeFetch(), wait: noWait, log: quiet });
	assert.equal(skip.calls.some((call) => call.args[1] === "d1"), false);

	await assert.rejects(deploy(["--only", "nope"], { run: fakeRun().run, root, log: quiet }), /--only must be one of/);
});

test("deploy explains what to do without deploy.config.json", async () => {
	const root = fakeRepo({ withConfig: false });
	await assert.rejects(deploy([], { run: fakeRun().run, root, log: quiet }), /npm run init/);
});
