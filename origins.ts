// Read one opening input per conversation. A branch exists only after its first message, not on preparation.
import type { Context } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Harness } from "@earendil-works/pi-roam/v1/worker";
import { addresses } from "janbam-notes/addresses";
import type { Closing, Origin } from "janbam-notes/contract";
import { openingWords } from "./contract.ts";
import { conversationsOf, Edits, entriesOf, turnOf } from "./lines.ts";
import { letterOf } from "./transition.ts";

/** A move may name the source of a fresh edit. A transition carries its source and recovery receipt in the letter. */
export async function catalog(durable: Harness, ctx: Context, edit?: { from: ConversationKey; to: ConversationKey }) {
	const lines = [];
	const recover: Closing[] = [];
	for await (const record of conversationsOf(durable, ctx)) {
		if (record.owner !== undefined) continue;
		const conversation = conversationKey(record.id);
		const left = record.parent && {
			conversation: conversationKey(record.parent.conversationId),
			after: record.parent.at,
		};
		let first: number | undefined;
		let name = "";
		let source: ConversationKey | undefined;
		let cut: number | undefined;
		for await (const entry of entriesOf(durable, record, ctx, 1)) {
			if (!entry.model?.some((m) => m.role === "user" || m.role === "assistant")) continue;
			first = entry.id;
			const letter = letterOf(entry);
			name = letter?.name ?? openingWords(turnOf(entry)?.text ?? "");
			if (letter?.receipt) {
				source = letter.receipt.step.conversation;
				recover.push({
					...letter.receipt,
					at: entry.model[0]!.timestamp,
					headline: letter.headline,
					message: letter.message,
				});
			}
			if (typeof letter?.to === "number") cut = letter.to;
			break;
		}
		lines.push({ conversation, left, first, name, source, cut });
	}
	const numbers = addresses(lines);
	const sources = lines.length > 1 ? (await durable.snapshot(Edits, ctx))?.sources : undefined;
	const origins: Origin[] = [];
	for (const row of lines) {
		if (!row.first) continue;
		const { conversation, first, left } = row;
		const address = numbers.get(conversation)!.address;
		const from = row.source ?? sources?.[conversation] ?? (edit?.to === conversation ? edit.from : undefined);
		origins.push({
			conversation,
			address,
			first,
			name: row.name || `Branch ${address}`,
			...(left ? { after: row.cut ?? left.after } : from ? { from: numbers.get(from)?.address } : {}),
		});
	}
	return { origins, recover };
}
