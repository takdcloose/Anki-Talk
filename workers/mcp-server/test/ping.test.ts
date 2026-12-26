import { describe, expect, it } from "vitest";
import { connectClient, firstText } from "./helpers";

describe("ping tool", () => {
	it("is listed by the server", async () => {
		const client = await connectClient();
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name)).toContain("ping");
		await client.close();
	});

	it("answers 'pong'", async () => {
		const client = await connectClient();
		const result = await client.callTool({ name: "ping" });
		expect(result.isError).toBeFalsy();
		expect(firstText(result)).toBe("pong");
		await client.close();
	});
});
