import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import {
	InvalidReservationError,
	MAX_CONTEXT_LENGTH,
	MAX_EXPRESSION_LENGTH,
	MAX_NOTE_LENGTH,
} from "../../shared/src/expressions";
import { type DuplicateReason, listPending, reserveExpression } from "../../shared/src/reservations";
import { DEFAULT_CONVERSATION_LIMIT, sampleConversationVocabulary } from "../../shared/src/vocabulary";

export const SERVER_NAME = "anki-talk";
export const SERVER_VERSION = "0.4.0";

/** How Claude should use this server, sent to the client when it connects. */
export const SERVER_INSTRUCTIONS = [
	"anki-talk supports English conversation practice backed by the user's Anki flashcards.",
	"At the start of an English conversation, before your first reply, call get_vocabulary once.",
	"It returns a few focus expressions for this conversation: actively work them into your replies, about one per reply, until each has been used,",
	"and ask questions that give the user a chance to use them too.",
	"When something the user says could be said with an expression from the list, briefly show them how (You could also say that with ...), then continue. Never read the list aloud.",
	"Call remember_expression only when the user explicitly asks to remember or save an expression, then confirm in one short sentence and continue.",
	"Call list_pending when the user asks what is waiting to become a card.",
].join(" ");

/** How many expressions get_vocabulary returns at most. Set VOCABULARY_LIMIT in wrangler.jsonc to change it. */
export function vocabularyLimit(value: unknown): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= 10_000 ? parsed : DEFAULT_CONVERSATION_LIMIT;
}

export const DEFAULT_FOCUS_COUNT = 8;

/** How many focus expressions each conversation gets. Set FOCUS_COUNT in wrangler.jsonc to change it. */
export function focusCount(value: unknown): number {
	const parsed = Number(value);
	return Number.isInteger(parsed) && parsed >= 1 && parsed <= 30 ? parsed : DEFAULT_FOCUS_COUNT;
}

/** A shuffled copy (Fisher-Yates with crypto randomness), so each conversation gets different focus expressions. */
export function shuffled<T>(items: readonly T[]): T[] {
	const copy = [...items];
	const random = new Uint32Array(copy.length);
	crypto.getRandomValues(random);
	for (let index = copy.length - 1; index > 0; index--) {
		const pick = random[index] % (index + 1);
		[copy[index], copy[pick]] = [copy[pick], copy[index]];
	}
	return copy;
}

const FOCUS_GUIDANCE = [
	"How to use the focus expressions in this conversation:",
	"- Work about one focus expression into each of your replies, naturally, until every one has been used at least once. Then use them again when they fit.",
	"- Steer the topic gently (the user's day, plans, work, hobbies, a small story) so they fit, instead of forcing them into unrelated sentences.",
	"- Ask questions that give the user a chance to use them too. When the user uses one well, acknowledge it in a few words and keep talking.",
	"- Coach with the vocabulary: when something the user just said could be said with an expression from either list below, first rephrase it for them in one short line,",
	'  for example: You could also say that with "keep me posted": "Keep me posted on the delivery." Then reply to what they said and continue the conversation.',
	"  Do this only when the expression really fits what they meant, at most once per reply, and do not repeat the same suggestion in one conversation.",
	"- Keep your replies short and conversational. Do not announce, list or read out these expressions, and do not quiz the user unless asked.",
].join("\n");

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function text(message: string, isError = false): ToolResult {
	return isError ? { content: [{ type: "text", text: message }], isError } : { content: [{ type: "text", text: message }] };
}

const DUPLICATE_MESSAGES: Record<DuplicateReason, (expression: string) => string> = {
	pending: (expression) => `"${expression}" is already reserved. It will become a card by tomorrow.`,
	in_anki: (expression) => `"${expression}" is already in Anki. Nothing was added.`,
	card_created: (expression) => `A card for "${expression}" was already created. Nothing was added.`,
};

/**
 * Builds a fresh MCP server. The handler calls this once per request,
 * so the server holds no state between requests. Data lives in D1.
 */
export function createServer(): McpServer {
	const server = new McpServer(
		{
			name: SERVER_NAME,
			version: SERVER_VERSION,
		},
		{ instructions: SERVER_INSTRUCTIONS },
	);

	server.registerTool(
		"ping",
		{
			description: "Check that the anki-talk server is reachable. Returns the text 'pong'.",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => text("pong"),
	);

	server.registerTool(
		"get_vocabulary",
		{
			title: "Get the user's Anki vocabulary",
			description: [
				"Returns English expressions the user is learning in Anki: a few focus expressions for this conversation, and the rest of the list.",
				"Call this exactly once at the start of every English conversation, before your first reply, and do not call it again in the same conversation.",
				"Then actively use the focus expressions in your replies, about one per reply, and when the user says something that an expression from the list could express, briefly show them how, as the result explains.",
				"Do not read the list aloud and do not quiz the user unless asked.",
			].join(" "),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const limit = vocabularyLimit(env.VOCABULARY_LIMIT);
			const { total, expressions } = await sampleConversationVocabulary(env.DB, limit);
			if (total === 0) {
				return text("The vocabulary list is empty for now. Talk normally; the list fills in after the next daily update.");
			}
			const mixed = shuffled(expressions);
			const focus = mixed.slice(0, focusCount(env.FOCUS_COUNT));
			const others = mixed.slice(focus.length).sort((a, b) => a.localeCompare(b));
			const sections = [
				`FOCUS EXPRESSIONS for this conversation (${focus.length}, chosen at random from the user's ${total}):`,
				...focus.map((expression) => `- ${expression}`),
				"",
				FOCUS_GUIDANCE,
			];
			if (others.length > 0) {
				const scope = expressions.length < total ? `${others.length} more, chosen at random` : `${others.length} more`;
				sections.push("", `OTHER EXPRESSIONS the user is learning (${scope}). Use them too when they fit naturally:`, others.join("; "));
			}
			return text(sections.join("\n"));
		},
	);

	server.registerTool(
		"remember_expression",
		{
			title: "Remember an expression",
			description: [
				"Reserve an English expression so that it becomes an Anki flashcard (illustration, example sentence, audio) by tomorrow.",
				"Call this ONLY when the user explicitly asks to remember, save or add an expression,",
				"for example 'remember that', 'add it to Anki', '覚えて', 'それ登録して'. Never call it on your own initiative.",
				"Pass the shortest reusable chunk (a phrasal verb, idiom, collocation or sentence pattern), not a whole sentence,",
				"in its dictionary form (e.g. 'keep someone posted', not 'kept me posted').",
				"If the user's request is ambiguous, ask which expression they mean before calling.",
				"After the call, tell the user the result in one short sentence and continue the conversation.",
			].join(" "),
			inputSchema: z.object({
				expression: z
					.string()
					.min(1)
					.max(MAX_EXPRESSION_LENGTH * 2)
					.describe(`The English expression to remember, at most ${MAX_EXPRESSION_LENGTH} characters.`),
				context: z
					.string()
					.max(MAX_CONTEXT_LENGTH * 2)
					.optional()
					.describe("The sentence from this conversation where the expression came up, if any."),
				note: z
					.string()
					.max(MAX_NOTE_LENGTH * 2)
					.optional()
					.describe("Anything the user wants on the card, such as the meaning they had in mind."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
		},
		async ({ expression, context, note }) => {
			try {
				const result = await reserveExpression(env.DB, { expression, context, note, source: "claude" });
				if (result.status === "duplicate") {
					return text(DUPLICATE_MESSAGES[result.reason](result.expression));
				}
				return text(`Reserved "${result.reservation.expression}". It will become an Anki card by tomorrow.`);
			} catch (error) {
				if (error instanceof InvalidReservationError) {
					return text(`Not reserved: ${error.message}`, true);
				}
				throw error;
			}
		},
	);

	server.registerTool(
		"list_pending",
		{
			title: "List pending expressions",
			description:
				"List the expressions reserved for Anki that have not been made into cards yet, oldest first. " +
				"Use it when the user asks what they have reserved or what is waiting to become a card.",
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const { total, reservations } = await listPending(env.DB);
			if (total === 0) return text("No expressions are waiting to become cards.");
			const lines = reservations.map((reservation, index) => {
				const day = reservation.createdAt.slice(0, 10);
				const retry = reservation.attempts > 0 ? `, failed ${reservation.attempts} time(s) so far` : "";
				return `${index + 1}. ${reservation.expression} (reserved ${day}${retry})`;
			});
			const more = total > reservations.length ? `\n...and ${total - reservations.length} more.` : "";
			const heading = total === 1 ? "1 expression is waiting" : `${total} expressions are waiting`;
			return text(`${heading} to become cards:\n${lines.join("\n")}${more}`);
		},
	);

	return server;
}
