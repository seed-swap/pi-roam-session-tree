// The tree owns who may edit which message. Roam owns the move, including a retry after a lost reply.
// Needs our fork of Pi Roam: moving the main line. Upstream has no such module, so this facet fails to build there.
import "@earendil-works/pi-roam/v1/janbam-fork";
import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	forbidden,
	invalid,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	admitBySessionAccess,
	type Conversation,
	type EntryId,
	WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { MainLine, type MoveMainResult } from "@earendil-works/pi-roam/v1/worker/sessions";
import { NotesWriter } from "janbam-notes/contract";
import { moveOf, reporter } from "./branches.ts";
import { SessionTree } from "./contract.ts";
import { Edits, observeLines, turnOf } from "./lines.ts";
import { messages } from "./messages.ts";
import { catalog } from "./origins.ts";
import { treePlugin } from "./plugin.ts";
import { tools } from "./tools.ts";

export default defineFacet((host) => {
	const reports = reporter();
	tools(host, reports);
	// A report can be lost with a worker or while notes is off. Say what is shown once both are there.
	contribute(host, treePlugin.id("shown"), (self) => {
		const harness = self.registry(SessionHarness);
		const plugins = self.registry(HarnessPlugins);
		const runtime = self.registry(WorkerRuntime);
		const both = self.derive([harness, plugins], ([open, all]) => open !== undefined && all.has(NotesWriter));
		self.on(both, async ({ value }) => {
			const open = harness.value;
			if (!value || !open) return;
			const key = `${treePlugin.name}:open:${crypto.randomUUID()}`;
			reports.tell(
				runtime.value,
				async (ctx) => {
					const main = await open.main(ctx);
					return moveOf(open.durable, key, "show", main, main, ctx);
				},
				async (ctx) => (await catalog(open.durable, ctx)).recover,
			);
		});
	});
	host.serve(
		SessionTree,
		({ session }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			const runtime = self.registry(WorkerRuntime);
			const plugins = self.registry(HarnessPlugins);
			const movers = self.registry(MainLine);
			const opened = async (ctx: Context) => (await until(harness, (open) => open !== undefined, ctx))!;
			const mover = async (ctx: Context) => (await until(movers, (value) => value !== undefined, ctx))!;
			return {
				// Only while a page shows the tree: nobody else pays for walking a long session.
				lines: () => {
					self.retryOn(harness);
					return self.follow(harness, (open: OpenHarness, observer, ctx) =>
						observeLines(open.durable, observer, ctx),
					);
				},

				resend: async ({ from, conversation, entry, parts, requestId }, ctx) => {
					const open = await opened(ctx);
					// The message must be on this line, and the caller's own: nobody puts words in another's place.
					const left = await lineOf(open, conversation, ctx);
					const [said] = (await left.entries(only(entry), 1, undefined, ctx)).items;
					if (said === undefined || turnOf(said) === undefined)
						throw invalid("args", `session-tree: no message ${entry} on line ${conversation}`, {
							message: messages.message("noMessage"),
						});
					const author = inputAuthor(said);
					const caller = ctx.principal;
					if (caller?.kind !== "person" || author?.kind !== "person" || author.person !== caller.person)
						throw forbidden("session-tree: only its author replaces a message", {
							message: messages.message("notYours"),
						});
					const shown = await ctx.get(AgentConversation, { session, conversation: from });
					if (withTicks(shown, "send", "stop") === undefined) throw mayNotSend();

					// Keep the prefix through the entry immediately before the original, including any tool results.
					const [last] = (await left.entries({ maxEntryId: (entry - 1) as EntryId }, 1, undefined, ctx)).items;
					const key = `${treePlugin.name}:edit:${caller.person}:${requestId}`;
					const result = await (await mover(ctx)).move(
						{
							from,
							requestId: key,
							to: last === undefined ? { kind: "fresh" } : { kind: "fork", conversation, at: last.id },
							input: { kind: "person", parts },
							onRunning: { kind: "stop" },
						},
						ctx,
					);
					const to = destination(result);
					// Keep the original source even on a replay or if the sending page goes away after the move.
					if (!last && result.kind === "moved")
						await open.durable.commit(async (tx) => {
							(await tx.doc(Edits)).sources[to] = result.from;
						}, BACKGROUND_CONTEXT);
					if (plugins.value.has(NotesWriter))
						reports.tell(runtime.value, (own) => moveOf(open.durable, key, "edit", from, to, own));
					return { conversation: to };
				},
				show: async ({ from, conversation, requestId }, ctx) => {
					// A look at another version never interrupts work.
					const open = await opened(ctx);
					await lineOf(open, conversation, ctx);
					const caller = ctx.principal;
					if (caller?.kind !== "person") throw forbidden("session-tree: only people switch versions");
					const key = `${treePlugin.name}:show:${caller.person}:${requestId}`;
					const to = destination(
						await (await mover(ctx)).move(
							{
								from,
								requestId: key,
								to: { kind: "existing", conversation },
								onRunning: { kind: "refuse" },
							},
							ctx,
						),
					);
					if (plugins.value.has(NotesWriter))
						reports.tell(runtime.value, (own) => moveOf(open.durable, key, "show", from, to, own));
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(SessionTree) },
	);
});

/** A refusal keeps the old version in sight. Explain what the reader can do next. */
function destination(result: MoveMainResult) {
	if (result.kind === "moved") return result.conversation;
	const key = (
		{
			working: "working",
			target_running: "stopping",
			main_changed: "changed",
			ended: "ended",
			invalid_target: "noLine",
			not_running: "changed",
			not_alone: "working",
		} as const
	)[result.reason];
	throw invalid("args", `session-tree: ${result.reason}`, { message: messages.message(key) });
}

/** Line `key` of the session. Refuses a subagent's conversation, which can never be the main one. */
async function lineOf(open: OpenHarness, key: ConversationKey, context: Context): Promise<Conversation> {
	const id = conversationId(key);
	const record = await open.durable.commit((tx) => tx.conversation(id), context);
	const line = record?.owner === undefined ? await open.durable.conversation(id, context) : undefined;
	if (line === undefined)
		throw invalid("args", `session-tree: no line ${key} here`, { message: messages.message("noLine") });
	return line;
}

/** Entry `entry` alone, as a query. */
const only = (entry: number) => ({ minEntryId: entry as EntryId, maxEntryId: entry as EntryId });

/** The refusal of a new message by someone without the rights it takes. */
function mayNotSend() {
	return forbidden("session-tree: sending and stopping here takes both rights", {
		message: messages.message("mayNotSend"),
	});
}
