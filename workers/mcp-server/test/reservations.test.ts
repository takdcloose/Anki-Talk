import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { InvalidReservationError } from "../../shared/src/expressions";
import { findDuplicate, listPending, reserveExpression } from "../../shared/src/reservations";
import { markDone, resetDatabase, seedVocabulary } from "./db";

beforeEach(resetDatabase);

const NOW = new Date("2026-12-17T10:00:00.000Z");

function reserve(expression: string, extra: Record<string, unknown> = {}, now = NOW) {
	return reserveExpression(env.DB, { expression, source: "claude", ...extra }, now);
}

describe("reserveExpression", () => {
	it("stores a new reservation", async () => {
		const result = await reserve("keep me posted", { context: "Please keep me posted.", note: "仕事で" });
		expect(result).toEqual({
			status: "reserved",
			reservation: {
				id: expect.any(Number),
				expression: "keep me posted",
				context: "Please keep me posted.",
				note: "仕事で",
				source: "claude",
				attempts: 0,
				lastError: null,
				createdAt: NOW.toISOString(),
			},
		});
	});

	it("does not reserve the same expression twice, whatever the case or punctuation", async () => {
		expect((await reserve("keep me posted")).status).toBe("reserved");
		for (const variant of ["Keep me posted.", "  KEEP   me posted!", "“keep me posted”"]) {
			expect(await reserve(variant)).toEqual({ status: "duplicate", reason: "pending", expression: "keep me posted" });
		}
		expect((await listPending(env.DB)).total).toBe(1);
	});

	it("treats a reservation from Muse and one from Claude as the same", async () => {
		await reserve("keep me posted", { source: "muse" });
		expect(await reserve("keep me posted")).toMatchObject({ status: "duplicate", reason: "pending" });
	});

	it("does not reserve an expression that is already in Anki", async () => {
		await seedVocabulary([["keep me posted", "Keep me posted"]], "2026-12-16T00:00:00.000Z");
		expect(await reserve("keep me posted.")).toEqual({
			status: "duplicate",
			reason: "in_anki",
			expression: "Keep me posted",
		});
		expect((await listPending(env.DB)).total).toBe(0);
	});

	it("does not reserve an expression whose card was made after the last vocabulary refresh", async () => {
		await seedVocabulary([], "2026-12-16T00:00:00.000Z");
		const first = await reserve("keep me posted");
		if (first.status !== "reserved") throw new Error("expected a reservation");
		await markDone(first.reservation.id, "2026-12-17T21:00:00.000Z");

		expect(await reserve("keep me posted", {}, new Date("2026-12-17T22:00:00.000Z"))).toMatchObject({
			status: "duplicate",
			reason: "card_created",
		});
	});

	it("allows an expression again once a refreshed vocabulary no longer has it", async () => {
		// The card was made, then the owner deleted it in Anki, and the vocabulary was refreshed.
		const first = await reserve("keep me posted");
		if (first.status !== "reserved") throw new Error("expected a reservation");
		await markDone(first.reservation.id, "2026-12-17T21:00:00.000Z");
		await seedVocabulary([], "2026-12-18T09:00:00.000Z");

		expect((await reserve("keep me posted", {}, new Date("2026-12-18T10:00:00.000Z"))).status).toBe("reserved");
	});

	it("counts a done reservation as a duplicate when there has never been a vocabulary refresh", async () => {
		const first = await reserve("keep me posted");
		if (first.status !== "reserved") throw new Error("expected a reservation");
		await markDone(first.reservation.id, "2026-12-17T21:00:00.000Z");
		expect(await findDuplicate(env.DB, "keep me posted")).toEqual({ reason: "card_created", expression: "keep me posted" });
	});

	it("keeps at most one pending reservation when requests race", async () => {
		const results = await Promise.all(Array.from({ length: 5 }, () => reserve("keep me posted")));
		expect(results.filter((result) => result.status === "reserved")).toHaveLength(1);
		expect((await listPending(env.DB)).total).toBe(1);
	});

	it("rejects invalid input without storing anything", async () => {
		await expect(reserve("")).rejects.toThrow(InvalidReservationError);
		await expect(reserve("覚えて")).rejects.toThrow(InvalidReservationError);
		expect((await listPending(env.DB)).total).toBe(0);
	});

	it("stores text that looks like SQL as plain text", async () => {
		const expression = "drop it'); DELETE FROM reservations; --";
		expect((await reserve(expression)).status).toBe("reserved");
		const { reservations } = await listPending(env.DB);
		expect(reservations.map((reservation) => reservation.expression)).toEqual([expression]);
	});
});

describe("listPending", () => {
	it("lists pending reservations oldest first, and leaves out done ones", async () => {
		await reserve("second one", {}, new Date("2026-12-17T11:00:00.000Z"));
		await reserve("first one", {}, new Date("2026-12-17T09:00:00.000Z"));
		const done = await reserve("already done", {}, new Date("2026-12-17T08:00:00.000Z"));
		if (done.status !== "reserved") throw new Error("expected a reservation");
		await markDone(done.reservation.id, "2026-12-17T12:00:00.000Z");

		const { total, reservations } = await listPending(env.DB);
		expect(total).toBe(2);
		expect(reservations.map((reservation) => reservation.expression)).toEqual(["first one", "second one"]);
	});

	it("limits how many it returns but reports the full count", async () => {
		for (let index = 0; index < 5; index++) {
			await reserve(`expression number ${index}`, {}, new Date(NOW.getTime() + index * 1000));
		}
		const { total, reservations } = await listPending(env.DB, 3);
		expect(total).toBe(5);
		expect(reservations).toHaveLength(3);
	});
});
