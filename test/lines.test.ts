// The first read of the lines against commits that come while it runs: a stand-in for Durable that commits in the
// middle of a page, which a real session does only by chance.

import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import type { ConversationRecord, EntryRecord, Harness } from "@earendil-works/pi-roam/v1/worker";
import type { Line } from "../contract.ts";
import { observeLines } from "../lines.ts";

/** Message `text` as Durable keeps it, entry `id` of conversation `conversationId`. */
function message(conversationId: number, id: number, text: string): EntryRecord {
	const { content, entry } = inputDraft({ kind: "person", person: ids.person("jan"), name: "Jan" }, text, []);
	const model = [{ role: "user", content, timestamp: id }];
	return { ...entry, conversationId, id, model } as unknown as EntryRecord;
}
const line = (id: number, parent?: { conversationId: number; at: number }) =>
	({ id, ...(parent === undefined ? {} : { parent }) }) as unknown as ConversationRecord;
const change = {
	line: (value: ConversationRecord) => ({ type: "conversation", value }),
	entry: (value: EntryRecord) => ({ type: "entry", value }),
};

it("loses and repeats nothing committed while it reads, and tells what comes after as what was added", async () => {
	const first = message(1, 10, "first");
	const meanwhile = message(1, 20, "sent while it read");
	let commit: (changes: readonly unknown[]) => void = () => {};
	const durable = {
		observeCommits: (observer: { advance(commit: { changes: readonly unknown[] }, ctx: unknown): void }) => {
			commit = (changes) => observer.advance({ changes }, context);
			return { detach: () => {} };
		},
		commit: async (read: (tx: unknown) => unknown) => read({ scanConversations: async () => ({ items: [line(1)] }) }),
		conversation: async () => ({
			entries: async () => {
				// The page read has the message already, or not yet: its commit is told either way. A new line comes too.
				commit([change.entry(first)]);
				commit([change.entry(meanwhile)]);
				commit([change.entry(message(2, 30, "better")), change.line(line(2, { conversationId: 1, at: 5 }))]);
				return { items: [first] };
			},
		}),
	} as unknown as Harness;
	const told: { value: Line[]; ops: readonly unknown[] }[] = [];
	const { value } = await observeLines(
		durable,
		{ advance: ({ value, ops }) => told.push({ value, ops }), end: () => {} },
		context,
	);
	const said = (lines: readonly Line[]) => lines.map(({ turns }) => turns.map(({ text }) => text));
	const read = [["first", "sent while it read"], ["better"]];
	assert.deepEqual(said(value), read);
	assert.equal(told.length, 0, "nothing told twice");

	commit([change.entry(message(2, 40, "more"))]);
	assert.deepEqual(
		told.map(({ ops }) => ops),
		[[["p", [1, "turns"], 1, 0, [{ ...value[1]!.turns[0], entry: 40, text: "more", at: 40 }]]]],
	);
	assert.deepEqual(said(told[0]!.value), [read[0], ["better", "more"]]);
	assert.deepEqual(said(value), read, "what was given stays as it was given");
	// A tool result, a document, a subagent: nothing to tell.
	commit([{ type: "document" }, { type: "task" }]);
	assert.equal(told.length, 1);
});
