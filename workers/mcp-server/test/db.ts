import { env } from "cloudflare:workers";

/** Empties every table, so each test starts from a blank database. */
export async function resetDatabase(): Promise<void> {
	await env.DB.batch([
		env.DB.prepare("DELETE FROM reservations"),
		env.DB.prepare("DELETE FROM vocabulary"),
		env.DB.prepare("DELETE FROM vocabulary_meta"),
	]);
}

/** Puts expressions into the vocabulary table, as the daily job would. */
export async function seedVocabulary(
	entries: Array<[normalized: string, expression: string, forConversation?: boolean]>,
	updatedAt: string,
) {
	await env.DB.batch([
		...entries.map(([normalized, expression, forConversation = true]) =>
			env.DB.prepare("INSERT INTO vocabulary (normalized, expression, for_conversation) VALUES (?1, ?2, ?3)").bind(
				normalized,
				expression,
				forConversation ? 1 : 0,
			),
		),
		env.DB.prepare(
			"INSERT INTO vocabulary_meta (id, updated_at) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
		).bind(updatedAt),
	]);
}

/** Marks a reservation done, as the daily job does through the batch API. */
export async function markDone(id: number, completedAt: string) {
	await env.DB.prepare("UPDATE reservations SET status = 'done', completed_at = ?2 WHERE id = ?1").bind(id, completedAt).run();
}
