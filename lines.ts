// The session's lines as Durable keeps them, read once and then followed commit by commit. In memory only, and only
// while somebody looks: a long session is walked in pages, keeping of each message just what a list shows.

import type { Context, EpochMs, JsonValue } from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationKey,
	INPUT_ENTRY,
	inputAuthor,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import type { ConversationRecord, Cursor, EntryId, EntryRecord, Harness } from "@earendil-works/pi-roam/v1/worker";
import { defineDoc } from "@earendil-works/pi-roam/v1/worker";
import { type Line, type Raised, STEP_TEXT_MAX, type StepPreview, TURN_TEXT_MAX, type Turn } from "./contract.ts";
import { treePlugin } from "./plugin.ts";
import { letterOf } from "./transition.ts";

/** First-message edits have no parent in Durable. Keep their source across worker and Notes restarts. */
export const Edits = defineDoc<{ sources: Record<string, ConversationKey> }>({
	kind: treePlugin.id("edits"),
	scope: "session",
	version: 1,
	initial: () => ({ sources: {} }),
	checkpointWhen: () => true,
});
/** How many records one read takes: tool results are large, so few at a time. */
const PAGE = 50;

/** One line or message added at the end of the list at `path`: what a page gets instead of the whole tree again. */
type Added = readonly ["p", path: readonly (string | number)[], at: number, removed: 0 | 1, added: JsonValue[]];

/** Durable's observer of a value that `self.follow` hands over: called with each next value, and what changed to it. */
type LinesObserver = {
	advance(
		call: { readonly kind: "value"; readonly value: Line[]; readonly ops: Added[]; readonly retired: false },
		context: Context,
	): void;
	end(end: unknown): void;
};

/** One thing a commit adds to the tree: a line, or a message on one. All that is kept of a commit. */
type Addition =
	| { kind: "source"; conversation: ConversationKey; source: ConversationKey }
	| { readonly kind: "line"; readonly line: Line }
	| ({ readonly kind: "turn"; readonly conversation: ConversationKey } & (
			| { readonly field: "steps"; readonly turn: StepPreview }
			| { readonly field: "turns"; readonly turn: Turn }
			| { readonly field: "checkpoints"; readonly turn: Line["checkpoints"][number] }
			| { readonly field: "inputs"; readonly turn: { entry: number } }
			| { readonly field: "cards"; readonly turn: Raised }
	  ));

/** The lines of `durable`'s session now, and `observer` told of each change until `detach`. */
export async function observeLines(
	durable: Harness,
	observer: LinesObserver,
	context: Context,
): Promise<{ readonly value: Line[]; detach(): void }> {
	// Replaced at each change, never written into: what a page was given stays as it was given.
	let value: Line[] = [];
	/** What was committed while the first read ran: applied after it, or a message sent just then would be lost. */
	let early: Addition[] | undefined = [];

	const add = (added: Addition): Added[] => {
		const key = added.kind === "line" ? added.line.conversation : added.conversation;
		const at = value.findIndex(({ conversation }) => conversation === key);
		if (added.kind === "line") {
			// The first read and an early commit may both bring it, as a message below.
			if (at !== -1) return [];
			value = [...value, added.line];
			return [["p", [], value.length - 1, 0, [added.line]]];
		}
		const line = value[at];
		if (added.kind === "source") {
			if (!line || line.source === added.source) return [];
			const next = { ...line, source: added.source };
			value = value.with(at, next);
			return [["p", [], at, 1, [next]]];
		}
		const { field, turn } = added;
		if (line === undefined || turn.entry <= (line[field].at(-1)?.entry ?? 0)) return [];
		value = value.with(at, { ...line, [field]: [...line[field], turn] });
		return [["p", [at, field], line[field].length, 0, [turn]]];
	};

	// Attached before the first read, so nothing falls between the two.
	const pending: Requests = new Map();
	const commits = durable.observeCommits({
		advance: ({ changes }, ctx) => {
			// A commit lists its changes in no order: a line comes before what is said on it.
			const additions: Addition[] = [
				...changes.flatMap((change) => (change.type === "conversation" ? lineOf(change.value) : [])),
				...changes.flatMap((change) => (change.type === "entry" ? saidIn(change.value, pending) : [])),
			];
			// A move can finish before its first input lands. Publish its origin independently.
			for (const change of changes)
				if (
					change.type === "document" &&
					change.kind === "change" &&
					change.record.kind === treePlugin.id("edits")
				) {
					for (const [id, source] of Object.entries(
						(change.value as { sources: Record<string, ConversationKey> }).sources,
					))
						additions.push({ kind: "source", conversation: id as ConversationKey, source });
				}
			if (early !== undefined) {
				early.push(...additions);
				return;
			}
			const ops = additions.flatMap(add);
			if (ops.length > 0) observer.advance({ kind: "value", value, ops, retired: false }, ctx);
		},
		end: (end) => observer.end(end),
	});

	try {
		value = await readLines(durable, context, pending);
	} catch (error) {
		commits.detach();
		throw error;
	}
	for (const addition of early) add(addition);
	early = undefined;
	return { value, detach: () => commits.detach() };
}

/** The lines as they are stored now, each read once from its start: a long session is copied nowhere on the way. */
async function readLines(durable: Harness, context: Context, pending: Requests): Promise<Line[]> {
	const found: { readonly record: ConversationRecord; readonly line: Line }[] = [];
	for await (const record of conversationsOf(durable, context))
		for (const { line } of lineOf(record)) found.push({ record, line });
	const lines: Line[] = [];
	const sources = found.length > 1 ? (await durable.snapshot(Edits, context))?.sources : undefined;
	for (const { record, line } of found) {
		for await (const entry of entriesOf(durable, record, context)) {
			for (const added of saidIn(entry, pending)) {
				if (added.field === "steps") line.steps.push(added.turn);
				else if (added.field === "cards") line.cards.push(added.turn);
				else if (added.field === "inputs") line.inputs.push(added.turn);
				else if (added.field === "checkpoints") line.checkpoints.push(added.turn);
				else line.turns.push(added.turn);
			}
		}
		const source = sources?.[line.conversation];
		if (source) line.source = source;
		lines.push(line);
	}
	return lines;
}

/** Conversation `record` as a line without its messages; nothing for a subagent's, which is no version of anything. */
function lineOf({ id, owner, parent }: ConversationRecord): Extract<Addition, { kind: "line" }>[] {
	if (owner !== undefined) return [];
	const left = parent && { conversation: conversationKey(parent.conversationId), after: parent.at };
	const line: Line = {
		conversation: conversationKey(id),
		...(left === undefined ? {} : { left }),
		turns: [],
		steps: [],
		cards: [],
		checkpoints: [],
		inputs: [],
	};
	return [{ kind: "line", line }];
}

/** Match checkpoint results to requests without passing other tool arguments to the page. */
type Requests = Map<string, { step: number; name: string }>;
/** Entry `entry` as a message said; nothing for one that is no point of the tree. */
function saidIn(entry: EntryRecord, pending: Requests): Extract<Addition, { kind: "turn" }>[] {
	const conversation = conversationKey(entry.conversationId);
	const message = entry.model?.[0];
	// The sessions plugin places a card as this kind, with the request it draws.
	if (entry.kind === "pi.things.request") {
		const { request } = (entry.data ?? {}) as { readonly request?: unknown };
		if (typeof request !== "string") return [];
		return [{ kind: "turn", conversation, field: "cards", turn: { entry: entry.id, request } }];
	}
	// Only successful results turn a request into a checkpoint.
	if (message?.role === "toolResult") {
		const key = `${conversation}:${message.toolCallId}`;
		const mark = pending.get(key);
		if (mark && !message.isError)
			return [{ kind: "turn", conversation, field: "checkpoints", turn: { entry: entry.id, ...mark } }];
	}
	// Only the first words or a tool name: never send private thinking to the tree.
	if (message?.role === "assistant") {
		for (const part of message.content)
			if (part.type === "toolCall" && part.name === "checkpoint" && typeof part.arguments.name === "string")
				pending.set(`${conversation}:${part.id}`, { name: part.arguments.name, step: entry.id });
		const words =
			message.content.find((p) => p.type === "text")?.text ||
			message.content.find((p) => p.type === "toolCall")?.name ||
			"";
		return [
			{
				kind: "turn",
				conversation,
				field: "steps",
				turn: { entry: entry.id, text: words.slice(0, STEP_TEXT_MAX), at: message.timestamp as EpochMs },
			},
		];
	}
	const turn = turnOf(entry);
	return turn
		? [{ kind: "turn", conversation, field: "turns", turn }]
		: message?.role === "user"
			? [{ kind: "turn", conversation, field: "inputs", turn: { entry: entry.id } }]
			: [];
}

/** Every conversation of the session, oldest first. */
export async function* conversationsOf(durable: Harness, context: Context): AsyncGenerator<ConversationRecord> {
	let cursor: Cursor | undefined;
	do {
		const from = cursor;
		const page = await durable.commit((tx) => tx.scanConversations({}, PAGE, from), context);
		yield* page.items;
		cursor = page.next;
	} while (cursor !== undefined);
}

/** The entries of conversation `record` itself, oldest first: none of those it shares with the one it left. */
export async function* entriesOf(
	durable: Harness,
	record: ConversationRecord,
	context: Context,
	size = PAGE,
): AsyncGenerator<EntryRecord> {
	const conversation = await durable.conversation(record.id, context);
	if (conversation === undefined) return;
	const own = record.parent === undefined ? {} : { minEntryId: (record.parent.at + 1) as EntryId };
	let cursor: Cursor | undefined;
	do {
		const page = await conversation.entries({ ...own, order: "ascending" }, size, cursor, context);
		yield* page.items;
		cursor = page.next;
	} while (cursor !== undefined);
}

/**
 * Entry `entry` as a message of the tree; `undefined` for anything else. Only what the harness places as a plain input:
 * another plugin's entry (a page's send, the answer to an agent's question) has raw text the transcript never shows.
 */
export function turnOf(entry: EntryRecord): Turn | undefined {
	const letter = letterOf(entry);
	if (letter)
		return {
			entry: entry.id,
			by: "↩ Pi",
			text: letter.message.slice(0, TURN_TEXT_MAX),
			from: letter.from,
			...(letter.name ? { name: letter.name } : {}),
			...(typeof letter.to === "number" ? { after: letter.to } : {}),
			headline: letter.headline,
		};
	const author = entry.kind === INPUT_ENTRY ? inputAuthor(entry) : undefined;
	// The session's own agents writing to each other are steps of the work, not places a person goes back to.
	if (author === undefined || author.kind === "subagent" || author.kind === "conversation") return undefined;
	const message = entry.model?.[0];
	if (message?.role !== "user" || typeof message.content === "string") return undefined;
	const words = saidParts(message.content, entry).flatMap((part) => (part.type === "text" ? [part.text] : []));
	return {
		entry: entry.id,
		by: author.name,
		...(author.kind === "person" ? { person: author.person } : {}),
		text: words.join(" ").slice(0, TURN_TEXT_MAX),
		at: message.timestamp as EpochMs,
	};
}
