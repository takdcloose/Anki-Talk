import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/client";
import { connectClient, firstText } from "./helpers";
import { resetDatabase, seedVocabulary } from "./db";

let client: Client;

beforeEach(async () => {
	await resetDatabase();
	client = await connectClient();
});

afterEach(async () => {
	await client.close();
});

function remember(args: Record<string, unknown>) {
	return client.callTool({ name: "remember_expression", arguments: args });
}

describe("tool list", () => {
	it("sends instructions for the conversation when the client connects", () => {
		expect(client.getInstructions()).toMatch(/call get_vocabulary once/);
		expect(client.getInstructions()).toMatch(/actively work them into your replies/);
		expect(client.getInstructions()).toMatch(/You could also say that with/);
		expect(client.getInstructions()).toMatch(/only when the user explicitly asks/);
	});

	it("offers the reservation tools with descriptions that limit when to reserve", async () => {
		const { tools } = await client.listTools();
		const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
		expect(Object.keys(byName).sort()).toEqual(["get_vocabulary", "list_pending", "ping", "remember_expression"]);
		expect(byName.remember_expression.description).toMatch(/ONLY when the user explicitly asks/);
		expect(byName.remember_expression.inputSchema.required).toEqual(["expression"]);
		expect(byName.list_pending.annotations?.readOnlyHint).toBe(true);
	});
});

describe("remember_expression", () => {
	it("reserves an expression from Claude", async () => {
		const result = await remember({ expression: "keep me posted", context: "Please keep me posted." });
		expect(result.isError).toBeFalsy();
		expect(firstText(result)).toBe('Reserved "keep me posted". It will become an Anki card by tomorrow.');

		const row = await env.DB.prepare("SELECT source, context, status FROM reservations").first();
		expect(row).toEqual({ source: "claude", context: "Please keep me posted.", status: "pending" });
	});

	it("says so when the expression is already reserved", async () => {
		await remember({ expression: "keep me posted" });
		const result = await remember({ expression: "Keep me posted." });
		expect(result.isError).toBeFalsy();
		expect(firstText(result)).toBe('"keep me posted" is already reserved. It will become a card by tomorrow.');
	});

	it("says so when the expression is already in Anki", async () => {
		await seedVocabulary([["keep me posted", "keep me posted"]], "2026-12-16T00:00:00.000Z");
		const result = await remember({ expression: "keep me posted" });
		expect(firstText(result)).toBe('"keep me posted" is already in Anki. Nothing was added.');
	});

	it("reports invalid input as a tool error without storing it", async () => {
		const result = await remember({ expression: "覚えて" });
		expect(result.isError).toBe(true);
		expect(firstText(result)).toMatch(/^Not reserved: .*English/);
		const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{ n: number }>();
		expect(count?.n).toBe(0);
	});

	it("rejects a call without an expression", async () => {
		const outcome = await remember({}).then(
			(result) => ({ rejected: false, result }),
			() => ({ rejected: true, result: undefined }),
		);
		// The SDK reports schema failures either as a protocol error or as an error result.
		if (!outcome.rejected) expect(outcome.result?.isError).toBe(true);
		const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first<{ n: number }>();
		expect(count?.n).toBe(0);
	});
});

describe("list_pending", () => {
	it("says when nothing is waiting", async () => {
		const result = await client.callTool({ name: "list_pending" });
		expect(firstText(result)).toBe("No expressions are waiting to become cards.");
	});

	it("lists what is waiting", async () => {
		await remember({ expression: "keep me posted" });
		await remember({ expression: "call it a day" });
		const result = await client.callTool({ name: "list_pending" });
		const lines = firstText(result).split("\n");
		expect(lines[0]).toBe("2 expressions are waiting to become cards:");
		expect(lines[1]).toMatch(/^1\. keep me posted \(reserved \d{4}-\d{2}-\d{2}\)$/);
		expect(lines[2]).toMatch(/^2\. call it a day \(reserved \d{4}-\d{2}-\d{2}\)$/);
	});
});
