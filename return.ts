// A request hook adds a separate attributed input, never a changing section or words in a person's mouth.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type Cursor,
	defineDoc,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	type Harness,
	hook,
	type Message,
} from "@earendil-works/pi-roam/v1/worker";
import type { Chapter, Origin } from "janbam-notes/contract";
import { conversationsOf } from "./lines.ts";
import { catalog } from "./origins.ts";
import { treePlugin } from "./plugin.ts";
import { letterOf } from "./transition.ts";

/** Freeze news at first delivery. Future requests, including inherited prefixes, keep exactly the same bytes. */
const News = defineDoc<{ items: Record<string, { time: number; text: string }> }>({
	kind: treePlugin.id("news"),
	scope: "session",
	version: 1,
	initial: () => ({ items: {} }),
	checkpointWhen: () => true,
});
/** Restrict variable words even for a long list or a headline made entirely of emoji. */
function clip(s: string, budget: number) {
	let out = "";
	for (const ch of s.replace(/\s+/g, " ")) {
		budget -= ch.charCodeAt(0) < 128 ? 1 : 4;
		if (budget < 0) break;
		out += ch;
	}
	return out;
}
/** Newest first: a move places its own input before the inbox it carries along. */
export function returningBatch(recent: EntryRecord[]) {
	const index = recent.findIndex((e) => e.model?.[0]?.role === "assistant");
	return { input: recent[(index === -1 ? recent.length : index) - 1], prior: recent[index] };
}
/** Only inspect the rest of the session when another branch could have spoken in the gap. */
export function returns(
	open: () => Harness | undefined,
	read: (ctx: Context, origins?: Origin[]) => Promise<Chapter[] | undefined>,
) {
	return hook(GenerationTask, {
		beforeRequest: async ({ messages }, api, ctx) => {
			const durable = open();
			if (!durable) return;
			const news = { ...(await api.snapshot(News, ctx))?.items };
			const last = messages.findLast((m) => m.role !== "system");
			if (last?.role === "user") {
				const record = await durable.commit((tx) => tx.conversation(api.conversationId), ctx);
				if (!record || record.owner !== undefined) return;
				// A single assistant step may have dozens of tool results. Don't mistake the next input for a first message.
				const recent: EntryRecord[] = [];
				let cursor: Cursor | undefined;
				do {
					const page = await api.entries(
						record.parent ? { minEntryId: (record.parent.at + 1) as EntryId } : {},
						12,
						cursor,
						ctx,
					);
					recent.push(
						...page.items.filter(
							(e) =>
								e.conversationId === api.conversationId &&
								e.model?.some((m) => m.role === "assistant" || m.role === "user"),
						),
					);
					cursor = page.next;
				} while (cursor && !returningBatch(recent).prior);
				const { input, prior } = returningBatch(recent);
				if (
					input &&
					!news[input.id] &&
					recent[0]?.model?.[0]?.timestamp === last.timestamp &&
					(!prior || input.id > prior.id + 1)
				) {
					const here = conversationKey(api.conversationId);
					let text = "";
					const letter = letterOf(input);
					// A letter already says what its sender knew, but not what another branch did since the sending step.
					if (letter) {
						if (input.id > letter.from + 1)
							text = await newsSince(durable, here, letter.from as EntryId, input.id, read, ctx);
					} else if (!prior) {
						const { origins } = await catalog(durable, ctx);
						// The initial worker report can predate the first message. Never wait for Notes on a new branch.
						void read(BACKGROUND_CONTEXT, origins);
						if (origins.length > 1 && inputAuthor(input)?.kind === "person")
							text = `You’re on branch ${origins.find((o) => o.conversation === here)?.address}, started by editing a message. Give it a short name with describe_branch.`;
					} else text = await newsSince(durable, here, prior.id, input.id, read, ctx);
					if (text) {
						const item = { time: input.model![0]!.timestamp, text };
						await durable.commit(async (tx) => {
							(await tx.doc(News)).items[input.id] = item;
						}, ctx);
						news[input.id] = item;
					}
				}
			}
			// Timestamp identifies the input in the model view, which has no entry ids. Never repeat a notice in one request.
			const byTime = new Map(Object.values(news).map((n) => [n.time, n.text]));
			if (!byTime.size) return;
			const result: Message[] = [];
			for (const message of messages) {
				result.push(message);
				if (message.role !== "user") continue;
				const text = byTime.get(message.timestamp);
				if (!text) continue;
				byTime.delete(message.timestamp);
				result.push({
					role: "user",
					timestamp: message.timestamp,
					content: [
						{ type: "text", text: '<sender kind="plugin" name="Session tree"/>' },
						{ type: "text", text },
					],
				});
			}
			return { messages: result };
		},
	});
}
/** Restrict reads to the interval off this branch. Normal turns never scan old transcript bodies. */
async function newsSince(
	durable: Harness,
	here: string,
	after: EntryId,
	before: EntryId,
	read: (ctx: Context) => Promise<Chapter[] | undefined>,
	ctx: Context,
) {
	const away = new Map<string, number>();
	let count = 0;
	for await (const row of conversationsOf(durable, ctx)) {
		const key = conversationKey(row.id);
		if (row.owner !== undefined || key === here) continue;
		if ((row.parent?.at ?? 0) >= before - 1) continue;
		const line = await durable.conversation(row.id, ctx);
		if (!line) continue;
		let cursor: Cursor | undefined;
		do {
			const page = await line.entries(
				{ minEntryId: (Math.max(after, row.parent?.at ?? 0) + 1) as EntryId, maxEntryId: (before - 1) as EntryId },
				40,
				cursor,
				ctx,
			);
			for (const entry of page.items)
				if (
					entry.conversationId === row.id &&
					entry.model?.some((m) => m.role === "user" || m.role === "assistant")
				) {
					count++;
					if (!away.has(key)) away.set(key, entry.id);
				}
			cursor = page.next;
		} while (cursor);
	}
	if (!count) return "";
	const chapters = (await read(ctx)) ?? [];
	const { origins } = await catalog(durable, ctx);
	const lines = [...away].sort((a, b) => b[1] - a[1]);
	const top = lines.slice(0, 3).map(([line]) => {
		const b = chapters.find((c) => c.conversation === line);
		const origin = origins.find((o) => o.conversation === line)!;
		const label = b ? `${b.name}${b.result ? `: ${b.result.headline}` : ""}` : origin.name;
		return clip(`${origin.address} ${label}`, Math.floor(62 / Math.min(3, lines.length)));
	});
	return `Since you were last here: ${lines.length} ${lines.length === 1 ? "branch" : "branches"}, ${count} ${count === 1 ? "step" : "steps"}. ${top.join(" · ")}${lines.length > 3 ? ` +${lines.length - 3}` : ""}. Files may have changed.`;
}
