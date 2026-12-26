import type { Client } from "@modelcontextprotocol/client";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sampleConversationVocabulary } from "../../shared/src/vocabulary";
import { focusCount, shuffled, vocabularyLimit } from "../src/server";
import { resetDatabase, seedVocabulary } from "./db";
import { connectClient, firstText } from "./helpers";

let client: Client;

beforeEach(async () => {
	await resetDatabase();
	client = await connectClient();
});

afterEach(async () => {
	await client.close();
});

const UPDATED = "2026-12-17T00:00:00.000Z";

function entries(count: number, forConversation = true): Array<[string, string, boolean]> {
	return Array.from({ length: count }, (_, index) => [`word ${index}`, `Word ${index}`, forConversation]);
}

interface VocabularyResult {
	text: string;
	focus: string[];
	others: string[];
}

async function getVocabulary(): Promise<VocabularyResult> {
	const result = await client.callTool({ name: "get_vocabulary" });
	expect(result.isError).toBeFalsy();
	const output = firstText(result);
	const lines = output.split("\n");
	const focus = lines.filter((line) => line.startsWith("- Word ")).map((line) => line.slice(2));
	const othersHeading = lines.findIndex((line) => line.startsWith("OTHER EXPRESSIONS"));
	const others = othersHeading >= 0 ? lines[othersHeading + 1].split("; ") : [];
	return { text: output, focus, others };
}

describe("get_vocabulary", () => {
	it("tells Claude to call it once at the start and use the focus expressions actively", async () => {
		const { tools } = await client.listTools();
		const tool = tools.find((candidate) => candidate.name === "get_vocabulary");
		expect(tool?.description).toMatch(/exactly once at the start/);
		expect(tool?.description).toMatch(/actively use the focus expressions/);
		expect(tool?.annotations?.readOnlyHint).toBe(true);
	});

	it("says when the list is empty", async () => {
		const { text } = await getVocabulary();
		expect(text).toMatch(/empty for now/);
	});

	it("picks focus expressions, explains how to use them, and lists the rest", async () => {
		await seedVocabulary(entries(5), UPDATED);
		const { text, focus, others } = await getVocabulary();
		expect(text).toMatch(/^FOCUS EXPRESSIONS for this conversation \(3, chosen at random from the user's 5\):/);
		expect(text).toMatch(/Work about one focus expression into each of your replies/);
		expect(text).toMatch(/Ask questions that give the user a chance to use them/);
		expect(text).toMatch(/Coach with the vocabulary/);
		expect(text).toMatch(/You could also say that with/);
		expect(text).toMatch(/at most once per reply/);
		expect(focus).toHaveLength(3);
		expect(others).toHaveLength(2);
		expect([...focus, ...others].sort()).toEqual(["Word 0", "Word 1", "Word 2", "Word 3", "Word 4"]);
	});

	it("changes the focus expressions from one conversation to the next", async () => {
		await seedVocabulary(entries(5), UPDATED);
		const seen = new Set<string>();
		for (let attempt = 0; attempt < 8; attempt++) {
			seen.add((await getVocabulary()).focus.sort().join("|"));
		}
		expect(seen.size).toBeGreaterThan(1);
	});

	it("samples at random when there are more expressions than the limit", async () => {
		await seedVocabulary(entries(40), UPDATED);
		const { text, focus, others } = await getVocabulary();
		expect(text).toMatch(/\(3, chosen at random from the user's 40\)/);
		expect(text).toMatch(/OTHER EXPRESSIONS the user is learning \(2 more, chosen at random\)/);
		expect(new Set([...focus, ...others]).size).toBe(5);
	});

	it("leaves out expressions from decks not chosen for conversation", async () => {
		await seedVocabulary([...entries(2), ["other deck word", "Other deck word", false]], UPDATED);
		const { text, focus } = await getVocabulary();
		expect(focus.sort()).toEqual(["Word 0", "Word 1"]);
		expect(text).not.toContain("Other deck word");
		expect(text).not.toContain("OTHER EXPRESSIONS");
	});
});

describe("settings", () => {
	it("reads the limits and falls back for bad values", () => {
		expect(vocabularyLimit("200")).toBe(200);
		for (const bad of [undefined, "", "abc", "0", "-5", "1.5", "100000"]) {
			expect(vocabularyLimit(bad)).toBe(1500);
		}
		expect(focusCount("5")).toBe(5);
		for (const bad of [undefined, "0", "31", "x"]) {
			expect(focusCount(bad)).toBe(8);
		}
	});

	it("shuffles without losing or repeating items", () => {
		const items = Array.from({ length: 50 }, (_, index) => index);
		const result = shuffled(items);
		expect([...result].sort((a, b) => a - b)).toEqual(items);
		expect(items).toEqual(Array.from({ length: 50 }, (_, index) => index));
	});
});

describe("sampleConversationVocabulary", () => {
	it("counts only expressions offered in conversation", async () => {
		await seedVocabulary([...entries(3), ...entries(4, false).map(([n, e]) => [`x ${n}`, e, false] as [string, string, boolean])], UPDATED);
		const { total } = await sampleConversationVocabulary(env.DB, 100);
		expect(total).toBe(3);
	});
});
