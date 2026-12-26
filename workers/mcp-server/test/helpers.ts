import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { exports } from "cloudflare:workers";

export const MCP_URL = "https://mcp.example.com/mcp";
export const AUTH_SERVER_URL = "https://auth.example.com";

/** A token the fake authorization server accepts. See fake-auth-server.mjs. */
export const VALID_TOKEN = "valid-token";

/**
 * Sends a request to the Worker under test, without going over the network.
 * A real HTTP client always sends a Host header, and the MCP handler checks it,
 * so add one when the caller did not.
 */
export function workerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const request = new Request(input, init);
	if (!request.headers.has("Host")) {
		request.headers.set("Host", new URL(request.url).host);
	}
	return exports.default.fetch(request);
}

/** An MCP request as a client would send it, with or without a bearer token. */
export function mcpPost(token?: string, url = MCP_URL): Promise<Response> {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		Accept: "application/json, text/event-stream",
	};
	if (token !== undefined) headers.Authorization = `Bearer ${token}`;
	return workerFetch(url, {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
	});
}

/** Connects a real MCP client to the Worker under test, signed in as the owner. */
export async function connectClient(token = VALID_TOKEN): Promise<Client> {
	const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), {
		fetch: workerFetch,
		requestInit: { headers: { Authorization: `Bearer ${token}` } },
	});
	const client = new Client({ name: "anki-talk-test", version: "0.0.0" });
	await client.connect(transport);
	return client;
}

/** Returns the text of the first content block of a tool result. */
export function firstText(result: { content?: unknown }): string {
	const blocks = result.content as Array<{ type: string; text?: string }> | undefined;
	const block = blocks?.[0];
	if (!block || block.type !== "text" || typeof block.text !== "string") {
		throw new Error(`Expected a text content block, got: ${JSON.stringify(result.content)}`);
	}
	return block.text;
}
