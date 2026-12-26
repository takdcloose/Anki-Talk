import { describe, expect, it } from "vitest";
import { assertUrlsConfigured, grantedScopes, MCP_SCOPE, OFFLINE_ACCESS_SCOPE } from "../src/config";
import { isAllowedEmail, isAllowedRedirectUri, isAllowedUser, parseAllowedHosts } from "../src/policy";

const HOSTS = ["claude.ai", "claude.com"];

describe("parseAllowedHosts", () => {
	it("splits, trims and lower-cases", () => {
		expect(parseAllowedHosts(" Claude.ai , claude.com ,, ")).toEqual(["claude.ai", "claude.com"]);
	});

	it("returns nothing for a missing value", () => {
		expect(parseAllowedHosts(undefined)).toEqual([]);
		expect(parseAllowedHosts("")).toEqual([]);
	});
});

describe("isAllowedRedirectUri", () => {
	it("allows https on an allowlisted host", () => {
		expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback", HOSTS)).toBe(true);
		expect(isAllowedRedirectUri("https://claude.com/api/mcp/auth_callback", HOSTS)).toBe(true);
	});

	it("allows loopback hosts over http", () => {
		expect(isAllowedRedirectUri("http://localhost:6274/oauth/callback", HOSTS)).toBe(true);
		expect(isAllowedRedirectUri("http://127.0.0.1:3118/callback", HOSTS)).toBe(true);
		expect(isAllowedRedirectUri("http://[::1]:3118/callback", HOSTS)).toBe(true);
	});

	it("refuses hosts that are not on the allowlist", () => {
		expect(isAllowedRedirectUri("https://evil.example/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("https://claude.ai.evil.example/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("https://sub.claude.ai/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("https://notclaude.ai/callback", HOSTS)).toBe(false);
	});

	it("refuses plain http on a remote host, even an allowlisted one", () => {
		expect(isAllowedRedirectUri("http://claude.ai/api/mcp/auth_callback", HOSTS)).toBe(false);
	});

	it("refuses userinfo tricks, other schemes and non-URLs", () => {
		expect(isAllowedRedirectUri("https://claude.ai@evil.example/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("https://user:pw@claude.ai/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("javascript:alert(1)", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("com.example.app:/callback", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri("not a url", HOSTS)).toBe(false);
		expect(isAllowedRedirectUri(undefined, HOSTS)).toBe(false);
		expect(isAllowedRedirectUri(["https://claude.ai/cb"], HOSTS)).toBe(false);
	});

	it("refuses every remote host when the allowlist is empty", () => {
		expect(isAllowedRedirectUri("https://claude.ai/api/mcp/auth_callback", [])).toBe(false);
	});
});

describe("isAllowedEmail", () => {
	it("matches regardless of case and surrounding spaces", () => {
		expect(isAllowedEmail("Owner@Example.com", " owner@example.com ")).toBe(true);
	});

	it("refuses a different address", () => {
		expect(isAllowedEmail("other@example.com", "owner@example.com")).toBe(false);
		expect(isAllowedEmail("owner@example.com.evil.example", "owner@example.com")).toBe(false);
	});

	it("never matches when the allowed address is empty or missing", () => {
		expect(isAllowedEmail("", "")).toBe(false);
		expect(isAllowedEmail("owner@example.com", "")).toBe(false);
		expect(isAllowedEmail("owner@example.com", "   ")).toBe(false);
		expect(isAllowedEmail("owner@example.com", undefined)).toBe(false);
	});

	it("refuses values that are not strings", () => {
		expect(isAllowedEmail(undefined, "owner@example.com")).toBe(false);
		expect(isAllowedEmail(null, "owner@example.com")).toBe(false);
		expect(isAllowedEmail(["owner@example.com"], "owner@example.com")).toBe(false);
	});
});

describe("isAllowedUser", () => {
	const owner = { sub: "1", email: "owner@example.com", emailVerified: true };

	it("allows the owner with a verified address", () => {
		expect(isAllowedUser(owner, "owner@example.com")).toBe(true);
	});

	it("refuses an unverified address, even the owner's", () => {
		expect(isAllowedUser({ ...owner, emailVerified: false }, "owner@example.com")).toBe(false);
	});

	it("refuses anyone else", () => {
		expect(isAllowedUser({ ...owner, email: "other@example.com" }, "owner@example.com")).toBe(false);
	});
});

describe("grantedScopes", () => {
	it("always grants the MCP scope", () => {
		expect(grantedScopes([])).toEqual([MCP_SCOPE]);
	});

	it("keeps supported scopes and drops the rest", () => {
		expect(grantedScopes([OFFLINE_ACCESS_SCOPE, "admin", MCP_SCOPE]).sort()).toEqual(
			[MCP_SCOPE, OFFLINE_ACCESS_SCOPE].sort(),
		);
	});
});

describe("assertUrlsConfigured", () => {
	it("throws while the placeholder subdomain is in place", () => {
		expect(() =>
			assertUrlsConfigured({ ISSUER: "https://anki-talk-auth-server.SUBDOMAIN-NOT-SET.workers.dev" }),
		).toThrow(/ISSUER is not configured/);
		expect(() => assertUrlsConfigured({ ISSUER: undefined })).toThrow(/ISSUER is not configured/);
	});

	it("accepts real URLs", () => {
		expect(() => assertUrlsConfigured({ ISSUER: "https://auth.example.com" })).not.toThrow();
	});
});
