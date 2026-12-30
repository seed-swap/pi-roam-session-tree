// The two direct tools can mark and leave a round; only a script needs the longer branch listing.
import {
	type Context,
	contribute,
	type FacetHost,
	int,
	obj,
	opt,
	type PiRoamPrincipal,
	reportError,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Cursor, chord, defineExtension, LiveDoc, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { MainLine } from "@earendil-works/pi-roam/v1/worker/sessions";
import { NotesWriter, type Stretch } from "janbam-notes/contract";
import { ask, moveOf, patience, type Reporter } from "./branches.ts";
import { compose } from "./letter.ts";
import { catalog } from "./origins.ts";
import { treePlugin } from "./plugin.ts";
import { returns } from "./return.ts";
import { history, lineAt, type Step, target, validName } from "./steps.ts";
import { TRANSITION } from "./transition.ts";

/** A note's number, which goes to its step where notes are there. */
const NOTE = /^n[1-9]\d*$/;
/** A number reaches any top-level line; a checkpoint only names the latest call on this path. */
function resolve(to: string | number, all: Map<number, Step>, path: Step[]) {
	if (to === "start") return;
	if (typeof to === "number") return target(all, Number(to));
	const found = path.findLast((s) => s.marks.includes(to));
	if (!found)
		throw new Error(
			`Nothing changed: no checkpoint ${to}. On this branch: ${path.flatMap((s) => s.marks).join(", ") || "none"}. Use janbam__sessionfinder__reader__map to find a number.`,
		);
	return found;
}
/** The old path minus the prefix shared with the destination, grouped by original conversation. */
function leaving(path: Step[], kept: Step[]) {
	const retained = new Set(kept.map((s) => s.id));
	const left: Stretch[] = [];
	for (const s of path) {
		if (retained.has(s.id)) continue;
		const last = left.at(-1);
		if (last?.conversation === s.line) last.last = s.id;
		else left.push({ conversation: s.line, first: s.id, last: s.id });
	}
	return left;
}
/** Where note `n41` was last written, if that was in this session. Nothing has moved yet, so any failure may end the call. */
async function stepOfNote(
	runtime: WorkerRuntime,
	note: string,
	wait: ReturnType<typeof patience>,
	context: Context,
): Promise<number> {
	let entry: number | null;
	try {
		entry = await wait((ctx) => ask(runtime, (notes, own) => notes.destination({ note }, own), ctx), context);
	} catch (error) {
		reportError("session-tree: notes gave no step to go to", error);
		throw new Error("Nothing changed: notes don't answer now. Choose a step or start.");
	}
	if (entry === null)
		throw new Error("Nothing changed: no available step for that note in this session. Choose a step or start.");
	return entry;
}
/** Register the tools on this session worker; reads never open another session. */
export function tools(host: FacetHost<PiRoamPrincipal>, reports: Reporter) {
	contribute(host, treePlugin.id("news-hook"), (self) => {
		const harness = self.registry(SessionHarness);
		const runtime = self.registry(WorkerRuntime);
		const plugins = self.registry(HarnessPlugins);
		const withNotes = () => plugins.value.has(NotesWriter);
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: treePlugin.id("news-hook"),
				hooks: [
					returns(
						() => harness.value?.durable,
						async (ctx, origins) => {
							if (!withNotes()) return;
							try {
								return await patience()(
									(c) => ask(runtime.value, (n, own) => n.chapters(origins ? { origins } : {}, own), c),
									ctx,
								);
							} catch (e) {
								reportError("session-tree: news without branch names", e);
								return;
							}
						},
					),
				],
			}),
		]);
	});
	contribute(host, treePlugin.id("tools"), (self) => {
		const harness = self.registry(SessionHarness);
		const movers = self.registry(MainLine);
		const runtime = self.registry(WorkerRuntime);
		const plugins = self.registry(HarnessPlugins);
		const settings = self.registry(SessionSettings);
		const store = () => {
			const open = harness.value;
			if (!open || open.closing) throw new Error("Nothing changed: session not ready. Try again when open.");
			return open.durable;
		};
		// A mark costs no write: the call itself in the latest answer is the checkpoint.
		const checkpoint = defineTool({
			name: "checkpoint",
			scope: "main",
			direct: true,
			callers: ["model"],
			description:
				"Name this step for transition. The newest use on this branch wins. Can accompany other calls. Avoid branch addresses and start.",
			parameters: obj({ name: str({ min: 1 }) }),
			replay: "safe",
			execute: async ({ name }, api, context) => {
				if (!validName(name) || (withNotes() && NOTE.test(name)))
					throw new Error(
						"Not marked. Pick a name without outer whitespace, not start, a note number or branch address.",
					);
				const line = await store().conversation(api.conversationId, context);
				// A faster sibling tool may already have committed a result, but never another answer.
				let cursor: Cursor | undefined;
				do {
					const page = await line!.entries({}, 10, cursor, context);
					const step = page.items.find((entry) => entry.model?.[0]?.role === "assistant");
					if (step) return { output: [{ type: "text", text: `Checkpoint ${name} is step ${step.id}.` }] };
					cursor = page.next;
				} while (cursor);
				throw new Error("No assistant step to mark.");
			},
		});
		const working = async (ctx: Context) => {
			const now = settings.value;
			const names: string[] = [];
			if (now?.known)
				for (const [key, row] of now.conversations) {
					if (row.name && !row.archived && (await store().snapshot(LiveDoc, conversationId(key), ctx))?.run)
						names.push(row.name);
				}
			return names;
		};
		// Read at call time: the notes plugin can be switched independently of this one.
		const withNotes = () => plugins.value.has(NotesWriter);
		const describe = defineTool({
			name: "describe_branch",
			direct: true,
			callers: ["model"],
			replay: "safe",
			description:
				'Name this branch in a few plain words for readers, e.g. “Reading the inventory”, or update its result (first result needs a headline). Omitted fields stay. For another branch give its address, e.g. "1.2".',
			parameters: obj({
				branch: opt(str()),
				version: opt(int({ min: 1 })),
				name: opt(str({ min: 1, max: 60, pattern: "\\S" })),
				headline: opt(str({ min: 1, max: 140, pattern: "\\S" })),
				text: opt(str()),
			}),
			execute: async ({ branch, ...change }, api, ctx) => {
				if (!withNotes()) throw new Error("Nothing changed: enable Notes to describe a branch.");
				const { origins } = await catalog(store(), ctx);
				const here = conversationKey(api.conversationId);
				const target = origins.find((o) => (branch === undefined ? o.conversation === here : o.address === branch));
				if (!target) throw new Error("Choose a branch address in this session.");
				// The latest assistant step is the caller even if a sibling tool finished first.
				const line = await store().conversation(api.conversationId, ctx);
				let cursor: Cursor | undefined;
				do {
					const page = await line!.entries({}, 10, cursor, ctx);
					for (const entry of page.items) {
						const m = entry.model?.[0];
						if (m?.role !== "assistant" || !m.content.some((p) => p.type === "toolCall" && p.id === api.callId))
							continue;
						const step = {
							conversation: here,
							entry: entry.id,
							at: m.timestamp,
							task: String(api.taskId),
							model: m.model,
						};
						const text = await patience()(
							(c) =>
								ask(
									runtime.value,
									(n, own) => n.describe({ origins, step, conversation: target.conversation, change }, own),
									c,
								),
							ctx,
						);
						return { output: [{ type: "text", text }] };
					}
					cursor = page.next;
				} while (cursor);
				throw new Error("No calling step. Nothing saved.");
			},
		});
		const transition = defineTool({
			name: "transition",
			scope: "main",
			direct: true,
			callers: ["model"],
			description:
				"Continue with a message to yourself after a step (including its results), a branch tip (address string), a checkpoint here, or 'start' for fresh context. With Notes, n41 goes to its latest writing step here; name notes in your message to bring their text. The message and headline become a closing note. Find numbers on any branch with janbam__sessionfinder__reader__map. Drop detours or return with findings. Files and processes stay put. new_branch: a few plain words for readers, e.g. “Reading the inventory”, not a checkpoint slug. Headline: outcome of the branch you leave. Message: what changed, what you learned, what to do next. What people said since is added for you. Call alone.",
			parameters: obj({
				new_branch: str({ min: 1, max: 60, pattern: "\\S" }),
				to: union([int({ min: 1 }), str({ min: 1 })]),
				headline: str({ min: 1, max: 140, pattern: "\\S" }),
				message: str({ min: 1, pattern: "\\S" }),
			}),
			replay: "safe",
			execute: async ({ to, headline, message, new_branch }, api, ctx) => {
				const from = conversationKey(api.conversationId);
				const { all, paths, numbers } = await history(store(), ctx);
				const path = paths.get(from)!;
				const notes = withNotes();
				const wait = patience();
				if (typeof to === "string" && NOTE.test(to)) {
					// A repeat after a restart goes where the first try went. By now the note can be changed, archived or out of
					// reach, while the move is long done.
					const before = await api.memo<number>("destination", ctx);
					if (before !== undefined) to = before;
					// Never fall through from an unreadable note to a checkpoint with the same spelling.
					else if (notes) to = await api.memo("destination", await stepOfNote(runtime.value, to, wait, ctx), ctx);
				}
				if (typeof to === "string" && /^\d+(?:\.\d+)*$/.test(to)) {
					const tip = paths.get(lineAt(numbers, to))!.at(-1)!;
					to = await api.memo("destination", tip.id, ctx);
				}
				const cut = resolve(to, all, path);
				if (cut === path.at(-1))
					throw new Error("Nothing changed: this step is still running. Pick an earlier step or start.");
				const kept = cut ? paths.get(cut.line)!.filter((s) => s.id <= cut.id) : [];
				const left = leaving(path, kept);
				// Optional quotes must not block a move when the notes store is unavailable.
				let quotes = "";
				if (notes)
					try {
						quotes = await wait(
							(limited) =>
								ask(
									runtime.value,
									(n, own) => n.carry({ message, left, ...(cut ? { to: cut.id } : {}) }, own),
									limited,
								),
							ctx,
						);
					} catch (error) {
						reportError("session-tree: a transition goes without its notes", error);
						quotes = "Notes unavailable at transition time.";
					}
				const { data, text } = compose(
					all,
					path,
					kept,
					headline,
					message,
					await working(ctx),
					new_branch.trim(),
					quotes,
					numbers.get(from)?.address,
				);
				// A crash after the move aborts this tool. The letter can finish the same note on worker reopen.
				const receipt = {
					first: left[0]?.first ?? data.from,
					step: {
						conversation: from,
						entry: data.from,
						at: path.at(-1)!.at!,
						model: path.at(-1)!.model!,
						task: String(api.taskId),
					},
				};
				const closing = { ...receipt, headline, message };
				data.receipt = receipt;
				// The mover checks the sole live slot and task in the committing transaction. A replay returns the same line.
				const key = `${treePlugin.name}:transition:${api.taskId}`;
				const result = await chord(
					(own) =>
						movers.value!.move(
							{
								from,
								requestId: key,
								follow: true,
								to: cut ? { kind: "fork", conversation: cut.line, at: cut.end } : { kind: "fresh" },
								onRunning: { kind: "terminate", taskId: api.taskId },
								input: {
									kind: "input",
									text,
									author: { kind: "plugin", plugin: treePlugin.name, name: "Session tree" },
									entry: { kind: TRANSITION.kind, data },
								},
							},
							own,
						),
					ctx,
				);
				if (result.kind === "refused")
					throw new Error(
						`Nothing changed: ${result.reason === "not_alone" ? "call transition alone." : "this run or version changed. Check janbam__sessionfinder__reader__map on the current main line."}`,
					);
				// A failed note must never turn a committed move into a failed tool or restart the old run.
				let missing = false;
				if (notes)
					try {
						const moved = async (own: Context) => ({
							// The steps left are known exactly here, unlike to a person's switch.
							move: { ...(await moveOf(store(), key, "transition", from, result.conversation, own)), left },
							closing,
						});
						await wait((limited) => reports.report(runtime.value, moved, limited), ctx);
					} catch (error) {
						reportError("session-tree: a transition left no closing note", error);
						missing = true;
					}
				return {
					output: [
						{
							type: "text",
							text: `You went on from ${data.to === "start" ? "the start" : `step ${data.to}`} on another branch. If you read this, someone came back here: carry on.`,
						},
					],
					details: { conversation: result.conversation, to: data.to, missing },
					control: { terminate: true },
				};
			},
		});
		self.contribute(HarnessPlugins, [
			defineExtension({
				name: treePlugin.id("moves"),
				tools: [checkpoint, transition, describe],
			}),
		]);
	});
}
