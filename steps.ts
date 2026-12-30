// Read each top-level line once. Keep step text, not results, images or private thinking, and reconstruct shared prefixes by id.
import { CompactionEntry, type Context } from "@earendil-works/pi-roam/v1";
import {
	type ConversationKey,
	conversationKey,
	inputAuthor,
	inputMentions,
	saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import type { EntryId, EntryRecord, Harness } from "@earendil-works/pi-roam/v1/worker";
import { addresses } from "janbam-notes/addresses";
import { conversationsOf, entriesOf } from "./lines.ts";
import { type Letter, letterOf } from "./transition.ts";

/** One target, inclusive of its results through `end`. */
export type Step = {
	id: EntryId;
	end: EntryId;
	line: ConversationKey;
	by: string;
	text: string;
	person: boolean;
	marks: string[];
	model?: string;
	window?: number;
	letter?: Letter;
	forks: number;
	/** When it was said. */
	at?: number;
};
/** A name cannot be mistaken for a step number or the empty context. */
export function validName(name: unknown): name is string {
	return (
		typeof name === "string" &&
		!!name.trim() &&
		name === name.trim() &&
		!/^\d+(?:\.\d+)*$/.test(name) &&
		name !== "start"
	);
}

/**
 * A person's answer on a question card, known by the kind Roam gives it (`settlementNotice` in its sessions plugin): it
 * names no author. A question declined or closed has none. An entry from before Roam kept the question names none.
 */
function answerOf({ kind, data }: EntryRecord) {
	if (kind !== "pi.things.reply") return;
	const { question, answer } = data as { readonly question?: string; readonly answer?: { readonly text: string } };
	if (!answer) return;
	// The question is the agent's. Kept on one line and inside its quotes, it can't pass for something a person said.
	const asked = question?.replace(/\s+/g, " ").replace(/[“”]/g, '"');
	return { by: `Answer to Pi's question${asked ? ` “${asked}”` : ""}`, text: answer.text };
}

/** A call as a listing shows it. */
function called({ name, arguments: args }: { name: string; arguments: unknown }) {
	return `${name}(${JSON.stringify(args)})`;
}

/** Only sender metadata determines whose words these are. Mention expansions aren't what the person typed. */
export function stepOf(entry: EntryRecord): Step | undefined {
	const message = entry.model?.[0];
	const base = { id: entry.id, end: entry.id, line: conversationKey(entry.conversationId), forks: 0 };
	const marks: string[] = [];
	if (message?.role === "assistant") {
		const parts = message.content.flatMap((part) =>
			part.type === "text" ? [part.text] : part.type === "toolCall" ? [called(part)] : [],
		);
		return {
			...base,
			by: "Pi",
			person: false,
			text: parts.join(" · "),
			marks,
			model: message.model,
			at: message.timestamp,
			window: message.usage.totalTokens,
		};
	}
	if (message?.role !== "user") return;
	// An answer on a card is a person's word like any message, and must come along when Pi moves to before it.
	const answer = answerOf(entry);
	if (answer !== undefined) return { ...base, marks, person: true, at: message.timestamp, ...answer };
	const author = inputAuthor(entry);
	const letter = letterOf(entry);
	// Only an input with an author starts with a sender block to leave out; a compaction summary is all text.
	const words =
		typeof message.content === "string"
			? message.content
			: (author ? saidParts(message.content, entry) : message.content)
					.map((p) => (p.type === "text" ? p.text : "[picture]"))
					.join("");
	const pictures =
		inputMentions(entry).some((m) => m.blocks > 0) &&
		typeof message.content !== "string" &&
		message.content.some((p) => p.type === "image");
	return {
		...base,
		marks,
		by: author?.name ?? (entry.kind === CompactionEntry.kind ? "Compaction summary" : "Input"),
		person: author?.kind === "person",
		at: message.timestamp,
		text: letter?.message ?? words + (pictures ? " [picture]" : ""),
		...(letter ? { letter } : {}),
	};
}

/** Branches in transcript order and a session-wide index without duplicate prefixes. */
export async function history(durable: Harness, ctx: Context) {
	const all = new Map<number, Step>();
	const lines = [];
	const paths = new Map<ConversationKey, Step[]>();
	for await (const record of conversationsOf(durable, ctx)) {
		if (record.owner !== undefined) continue;
		const parent = record.parent;
		const origin: {
			conversation: ConversationKey;
			first?: number;
			left?: { conversation: ConversationKey; after: number };
		} = {
			conversation: conversationKey(record.id),
			...(parent ? { left: { conversation: conversationKey(parent.conversationId), after: parent.at } } : {}),
		};
		lines.push(origin);
		const path = parent
			? (paths.get(conversationKey(parent.conversationId)) ?? []).filter((s) => s.id <= parent.at)
			: [];
		paths.set(conversationKey(record.id), path);
		let last: Step | undefined;
		// A checkpoint exists once its call succeeded: a refused name would be offered and never reached.
		const asked = new Map<string, { step: Step; name: string; call: string }>();
		for await (const entry of entriesOf(durable, record, ctx)) {
			const step = stepOf(entry);
			for (const message of entry.model ?? []) {
				if (step && message.role === "assistant")
					for (const part of message.content) {
						if (part.type !== "toolCall" || part.name !== "checkpoint") continue;
						const { name } = part.arguments;
						// Older dotted names remain visible and reachable by the listed step number. The tool result proves success.
						if (typeof name === "string") asked.set(part.id, { step, name, call: called(part) });
					}
				const done = message.role === "toolResult" && !message.isError && asked.get(message.toolCallId);
				if (!done) continue;
				done.step.marks.push(done.name);
				done.step.text = done.step.text.replace(done.call, () => `⚑ ${done.name} checkpoint`);
			}
			// The next input or answer starts another row; a fork before it keeps all this step's results.
			if (!step) {
				if (last) last.end = entry.id;
				continue;
			}
			if (!last && path.length) path.at(-1)!.forks++;
			origin.first ??= step.id;
			all.set(step.id, step);
			path.push(step);
			last = step;
		}
	}
	return { all, paths, numbers: addresses(lines) };
}
/** Shorten the middle, retaining both the question and its outcome. */
export function middle(text: string, max: number) {
	if (text.length <= max) return text;
	const left = Math.floor((max - 3) / 2);
	return `${text.slice(0, left)} … ${text.slice(left + 3 - max)}`;
}
/** Unknown ids are never rounded to a different cut. */
export function target(all: Map<number, Step>, id: number) {
	const step = all.get(id);
	if (step) return step;
	const near = [...all.keys()].sort((a, b) => Math.abs(a - id) - Math.abs(b - id)).slice(0, 2);
	throw new Error(
		`Nothing changed: no step ${id}. Nearby: ${near.join(", ")}. Check janbam__sessionfinder__reader__map({}).`,
	);
}

/** An unresolved address must never quietly select the current line. */
export function lineAt(numbers: ReturnType<typeof addresses>, name: string) {
	for (const [line, b] of numbers) if (b.address === name) return line;
	throw new Error(`Unknown branch ${name}.`);
}
