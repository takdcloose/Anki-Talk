import { describe, expect, it } from "vitest";
import {
	cleanText,
	InvalidReservationError,
	MAX_CONTEXT_LENGTH,
	MAX_EXPRESSION_LENGTH,
	MAX_NOTE_LENGTH,
	normalizeExpression,
	parseReservationInput,
} from "../../shared/src/expressions";

describe("normalizeExpression", () => {
	it("ignores case, surrounding whitespace and repeated spaces", () => {
		expect(normalizeExpression("  Keep   ME\tposted ")).toBe("keep me posted");
	});

	it("ignores surrounding quotes and trailing punctuation", () => {
		for (const variant of ['"keep me posted."', "'Keep me posted!'", "keep me posted?!", "(keep me posted)", "“keep me posted”。"]) {
			expect(normalizeExpression(variant)).toBe("keep me posted");
		}
	});

	it("treats typographic and ASCII apostrophes the same", () => {
		expect(normalizeExpression("It\u2019s up to you")).toBe(normalizeExpression("it's up to you"));
	});

	it("treats full-width letters as ASCII", () => {
		expect(normalizeExpression("ｋｅｅｐ ｍｅ ｐｏｓｔｅｄ")).toBe("keep me posted");
	});

	it("keeps punctuation inside the expression", () => {
		expect(normalizeExpression("so far, so good.")).toBe("so far, so good");
		expect(normalizeExpression("What's up?")).toBe("what's up");
	});
});

describe("cleanText", () => {
	it("collapses whitespace, including newlines", () => {
		expect(cleanText(" a\n\n b \t c ")).toBe("a b c");
	});
});

function parse(overrides: Record<string, unknown>) {
	return parseReservationInput({ expression: "keep me posted", source: "claude", ...overrides });
}

function expectInvalid(overrides: Record<string, unknown>, message: RegExp) {
	expect(() => parse(overrides)).toThrow(InvalidReservationError);
	expect(() => parse(overrides)).toThrow(message);
}

describe("parseReservationInput", () => {
	it("cleans the fields and computes the comparison key", () => {
		expect(
			parse({ expression: "  Keep me posted. ", context: " Please  keep me posted. ", note: "  ", source: "muse" }),
		).toEqual({
			expression: "Keep me posted.",
			normalized: "keep me posted",
			context: "Please keep me posted.",
			note: null,
			source: "muse",
		});
	});

	it("treats missing optional fields as empty", () => {
		expect(parse({})).toMatchObject({ context: null, note: null });
		expect(parse({ context: null, note: undefined })).toMatchObject({ context: null, note: null });
	});

	it("rejects an empty expression", () => {
		expectInvalid({ expression: "" }, /empty/);
		expectInvalid({ expression: "   " }, /empty/);
	});

	it("rejects an expression that is not text", () => {
		expectInvalid({ expression: 42 }, /must be text/);
		expectInvalid({ expression: ["keep me posted"] }, /must be text/);
	});

	it("rejects an expression that is too long", () => {
		expect(() => parse({ expression: "a".repeat(MAX_EXPRESSION_LENGTH) })).not.toThrow();
		expectInvalid({ expression: "a".repeat(MAX_EXPRESSION_LENGTH + 1) }, /too long/);
	});

	it("rejects an expression without English letters", () => {
		expectInvalid({ expression: "覚えて" }, /English/);
		expectInvalid({ expression: "123 !!" }, /English/);
		expectInvalid({ expression: "\"...\"" }, /English/);
	});

	it("rejects markup and control characters", () => {
		expectInvalid({ expression: "<b>keep</b> me posted" }, /< or >/);
		expectInvalid({ expression: "keep\u0000me posted" }, /control characters/);
		expectInvalid({ context: "bad\u0007bell" }, /context contains control characters/);
	});

	it("rejects context and note that are too long or not text", () => {
		expect(() => parse({ context: "a".repeat(MAX_CONTEXT_LENGTH) })).not.toThrow();
		expectInvalid({ context: "a".repeat(MAX_CONTEXT_LENGTH + 1) }, /context is too long/);
		expectInvalid({ note: "a".repeat(MAX_NOTE_LENGTH + 1) }, /note is too long/);
		expectInvalid({ note: 5 }, /note must be text/);
	});

	it("rejects an unknown source", () => {
		expectInvalid({ source: "someone" }, /source must be one of/);
		expectInvalid({ source: undefined }, /source must be one of/);
	});
});
