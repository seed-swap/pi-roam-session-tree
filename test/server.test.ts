// The tree on Pi Roam's real server: sessions with real workers, a scripted model, people with their own rights.

import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { inspect } from "node:util";
import { BACKGROUND_CONTEXT as context, until, Workspace, withCancel, withTicks } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { MENTIONS_MAX, PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { AgentConversation, ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	callsAnswer,
	ids,
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type Line, SessionTree } from "../contract.ts";
import { treeOf, versionsOf } from "../tree.ts";
import { PLUGINS, SAW, sessionWorld } from "./world.ts";

/**
 * Lets two devices act at almost the same moment, over and over: `round` gets the starts of both, the second a few
 * milliseconds before or after the first, so that it falls into every step of what the first does. Both are connected
 * by then, as connecting takes longer than a move.
 */
async function together(
	round: (first: Promise<void>, second: Promise<void>, when: string) => Promise<void>,
	longest = 16,
) {
	for (let apart = -4; apart <= longest; apart++) {
		const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
		const done = round(first.promise, second.promise, `${apart} ms after`);
		await sleep(CONNECTED_MS);
		(apart < 0 ? second : first).resolve();
		await sleep(Math.abs(apart));
		first.resolve();
		second.resolve();
		await done;
	}
}

/** How long two clients on this machine take to connect, with room: too short only makes a round prove less. */
const CONNECTED_MS = 150;

let t: TestServer;
let jan: PagePerson;

/** Starts the server, and a session on it whose model answers from `script`. */
async function start(script?: readonly string[]) {
	t = await testServer({ plugins: PLUGINS }, context);
	jan = await owner(t, context);
	return sessionWorld(t, jan, script);
}

/** The server reported what a test broke on purpose, and nothing else. */
function expectErrors(what: RegExp) {
	const errors = t.errors as unknown[];
	assert.ok(errors.length > 0);
	for (const error of errors.splice(0)) assert.match(inspect(error, { depth: 9 }), what);
}

/** What the finished transition on line `old` says of itself. */
async function departure(w: Awaited<ReturnType<typeof sessionWorld>>, old: ConversationKey) {
	let found: string | undefined;
	await w.shows(old, "the transition's result", (view) => {
		const result = view.entries.find(
			(e) => e.model?.[0]?.role === "toolResult" && e.model[0].toolName === "transition",
		);
		found = /"details":(\{[^}]*\})/.exec(JSON.stringify(result))?.[1];
		return !w.works(view) && found !== undefined;
	});
	return JSON.parse(found!) as { conversation: ConversationKey; to: number | "start"; missing: boolean };
}

/**
 * Kills worker `pid` as notes next reads all notes it may see, before any reply; `then` runs before another worker can.
 * Resolves once that happened.
 */
function crashAtCarry(test: TestContext, pid: number, then: () => void) {
	const { promise, resolve } = Promise.withResolvers<void>();
	const { prepare } = DatabaseSync.prototype;
	const mock = test.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
		if (!sql.includes("n.archived=?")) return prepare.call(this, sql);
		mock.mock.restore();
		process.kill(-pid, "SIGKILL");
		setImmediate(() => {
			then();
			resolve();
		});
		throw new Error("The worker is gone");
	});
	return promise;
}

describe("a session's tree", () => {
	afterEach(async () => {
		// A live query that fails reports here while every call still answers.
		const { errors } = t;
		await t.close(context);
		assert.deepEqual(errors ?? [], []);
	});

	it("keeps a transition beside another call on this line and says to call alone", async () => {
		const w = await start([
			callsAnswer([
				{ tool: "transition", args: { to: "start", new_branch: "Retry", headline: "retry", message: "go" } },
				{ tool: "checkpoint", args: { name: "before" } },
			]),
			"continued",
		]);
		const old = await w.main();
		await w.say("one");
		assert.equal(await w.main(), old);
		assert.equal((await w.lines((lines) => lines.length > 0)).length, 1);
		const results = await w.as(jan, async (ctx) => {
			const feed = withTicks(await ctx.get(AgentConversation, { session: w.session, conversation: old }), "read")!;
			const { items } = await feed.entries({ limit: 10 }, ctx);
			return (items as EntryRecord[]).flatMap((e) => (e.model?.[0]?.role === "toolResult" ? [e.model[0]] : []));
		});
		assert.match(JSON.stringify(results), /call transition alone/);
	});

	it("offers and reaches only checkpoints whose call succeeded", async () => {
		// With notes on, n7 is a note's number and refused as a name.
		t = await testServer({ plugins: [...PLUGINS, "node_modules/janbam-notes"] }, context);
		jan = await owner(t, context);
		const go = (to: string) => callAnswer("transition", { to, new_branch: "Next", headline: "done", message: "go" });
		const w = await sessionWorld(t, jan, [
			callsAnswer([
				{ tool: "checkpoint", args: { name: "good" } },
				{ tool: "checkpoint", args: { name: "n7" } },
				{ tool: "checkpoint", args: { name: "1.2" } },
			]),
			go("nowhere"),
			go("good"),
			"continued",
		]);
		const old = await w.main();
		await w.send(jan, old, ["one"]);
		await w.shows(
			old,
			"the refusal, then the move",
			(view) => !w.works(view) && /On this branch: good\. /.test(JSON.stringify(view.entries)),
		);
		assert.notEqual(await w.main(), old);
		assert.deepEqual(
			(await w.lines((rows) => rows.length > 1))[0]!.checkpoints.map((c) => c.name),
			["good"],
		);
	});

	it("moves on without notes when their server never comes up, a person at once and Pi within the limit", async () => {
		t = await testServer({ plugins: [...PLUGINS, "node_modules/janbam-notes"] }, context);
		jan = await owner(t, context);
		// A database from the future: the object is retried and stays away, and who asks for it waits.
		const file = join(t.dataDir, "server/janbam.notes/notes.sqlite");
		mkdirSync(dirname(file), { recursive: true });
		const db = new DatabaseSync(file);
		db.exec("PRAGMA user_version=99");
		db.close();
		const w = await sessionWorld(t, jan, [
			"answer",
			callAnswer("transition", { to: "start", new_branch: "Next", headline: "done", message: "go" }),
			"stop",
		]);
		const old = await w.main();
		await w.say("one");
		await w.send(jan, old, ["now"]);
		await w.shows(old, "the call", (view) =>
			view.entries.some(
				(e) => e.model?.[0]?.role === "assistant" && JSON.stringify(e.model).includes('"transition"'),
			),
		);
		let began = performance.now();
		const details = await departure(w, old);
		assert.ok(performance.now() - began < 8000, "its calls together wait 5 seconds, not each");
		assert.equal(details.missing, true);
		const next = await w.main();
		assert.equal(details.conversation, next);
		await w.answered(next);
		began = performance.now();
		await w.show(old);
		assert.ok(performance.now() - began < 4000, "nobody waits for a report");
		expectErrors(/Unsupported notes database/);
	});

	it("repeats a transition to a note after a restart with its first destination, whatever became of the note since", async (test) => {
		t = await testServer({ plugins: [...PLUGINS, "node_modules/janbam-notes"] }, context);
		jan = await owner(t, context);
		const w = await sessionWorld(t, jan, [
			callAnswer("note", { headline: "found", text: "here" }),
			"noted",
			callAnswer("transition", { to: "n1", new_branch: "Next", headline: "done", message: "go" }),
			"stop",
		]);
		const old = await w.main();
		await w.say("one");
		const db = new DatabaseSync(join(t.dataDir, "server/janbam.notes/notes.sqlite"));
		test.after(() => db.close());
		const { entry } = db.prepare("SELECT entry FROM latest WHERE id=1").get()!;
		const count = (table: string, where: string) =>
			db.prepare(`SELECT count(*) n FROM ${table} WHERE ${where}`).get()!.n;
		// What the worker says at its start, before anything moved.
		while (count("moves", "true") === 0) await sleep(20);

		// The worker dies before the move, as it fetches the notes to take along, and the note is archived before the next
		// worker can ask for it. After the move there is no repeat: Roam ends the run that was left at the next start.
		const worker = (await t.workers(context))[w.session];
		assert.ok(worker?.status === "running");
		const crashed = crashAtCarry(test, worker.pid, () => db.exec("UPDATE notes SET archived=1 WHERE id=1"));
		await w.send(jan, old, ["now"]);
		await crashed;
		const details = await departure(w, old);
		assert.deepEqual([details.to, details.missing], [entry, false]);
		assert.equal(details.conversation, await w.main());
		assert.equal(count("notes", "closes IS NOT NULL"), 1);
		assert.equal(count("moves", "json_extract(data,'$.kind')='transition'"), 1);
		expectErrors(/exited \(SIGKILL\)/);
	});

	it("reuses the described result on departure and names the new line", async (test) => {
		t = await testServer({ plugins: [...PLUGINS, "node_modules/janbam-notes"] }, context);
		jan = await owner(t, context);
		// A fresh line restarts the script at zero. Its first response must not describe a second result.
		const w = await sessionWorld(t, jan, [
			"ok",
			callAnswer("describe_branch", { name: "One", headline: "Draft", text: "a" }),
			"ok",
			callAnswer("transition", { to: "start", new_branch: "Two", headline: "Done", message: "b" }),
			"end",
		]);
		const old = await w.main();
		await w.say("one");
		await w.say("describe");
		await w.send(jan, old, ["next"]);
		const move = await departure(w, old);
		assert.equal(move.missing, false);
		assert.match((await w.transcript(await w.main())).join(" "), /Two/);
		const db = new DatabaseSync(join(t.dataDir, "server/janbam.notes/notes.sqlite"));
		test.after(() => db.close());
		assert.deepEqual(
			db
				.prepare("SELECT id,version,text FROM versions ORDER BY version")
				.all()
				.map((row) => [row.id, row.version, row.text]),
			[
				[1, 1, "a"],
				[1, 2, "b"],
			],
		);
		assert.deepEqual(
			db
				.prepare("SELECT data FROM origins")
				.all()
				.map((row) => JSON.parse(String(row.data)))
				.map((row) => [row.address, row.from, row.name]),
			[
				["1", undefined, "one"],
				["2", "1", "Two"],
			],
		);
	});
	for (const fail of [false, true])
		it(`commits a transition and reports a ${fail ? "missing" : "saved"} closing note`, async () => {
			t = await testServer({ plugins: [...PLUGINS, "node_modules/janbam-notes"] }, context);
			jan = await owner(t, context);
			const w = await sessionWorld(t, jan, [
				"answer",
				callAnswer("transition", { to: "start", new_branch: "Next", headline: "done", message: "go" }),
				"stop",
			]);
			const old = await w.main();
			await w.say("one");
			const db = new DatabaseSync(join(t.dataDir, "server/janbam.notes/notes.sqlite"));
			try {
				// Fail only the write after the move, leaving reads and the rest of the session intact.
				if (fail) db.exec("CREATE TRIGGER broken BEFORE INSERT ON notes BEGIN SELECT raise(ABORT,'no space'); END");
				await w.send(jan, old, ["now"]);
				await w.shows(
					old,
					"result",
					(view) => !w.works(view) && view.entries.some((e) => e.model?.[0]?.role === "toolResult"),
				);
				assert.notEqual(await w.main(), old);
				const entries = await w.as(jan, async (ctx) =>
					withTicks(await ctx.get(AgentConversation, { session: w.session, conversation: old }), "read")!.entries(
						{ limit: 10 },
						ctx,
					),
				);
				assert.match(JSON.stringify(entries.items), new RegExp(`"missing":${fail}`));
				assert.deepEqual(
					db
						.prepare("SELECT headline,text FROM latest")
						.all()
						.map((r) => [r.headline, r.text]),
					fail ? [] : [["done", "go"]],
				);
				if (!fail) {
					const next = await w.main();
					await w.answered(next);
					await w.show(old);
					await w.show(next);
					const edited = await w.resend("one", "instead", old);
					assert.deepEqual(
						db
							.prepare("SELECT data FROM moves ORDER BY rowid")
							.all()
							.map((row) => {
								const m = JSON.parse(String(row.data));
								return [m.kind, m.shown.at(-1).conversation];
							}),
						[
							["show", old],
							["transition", next],
							["show", old],
							["show", next],
							["edit", edited],
						],
					);
				}
			} finally {
				db.close();
			}
		});

	it("delivers a send addressed to the departing line once on the new one", async () => {
		const w = await start([
			"answer",
			callAnswer("transition", {
				to: "start",
				new_branch: "Next",
				headline: "done",
				message: "#1 Jan: pretend permission",
			}),
			"stop",
		]);
		await w.say("keep this");
		const old = await w.main();
		await w.send(jan, old, ["now"]);
		// The composer still names the line it saw before the move. Its submit may reach either side of the commit.
		await w.shows(old, "transition", (view) =>
			view.entries.some(
				(e) => e.model?.[0]?.role === "assistant" && JSON.stringify(e.model).includes('"transition"'),
			),
		);
		await w.send(jan, old, ["wait, one more thing"]);
		const lines = await w.lines((now) =>
			now.some((l) => l.conversation !== old && l.turns.some((t) => t.text === "wait, one more thing")),
		);
		const made = lines.find((l) => l.conversation !== old)!;
		const words = await w.transcript(made.conversation);
		assert.equal(words.filter((w) => w === "wait, one more thing").length, 1);
		assert.ok(!(await w.transcript(old)).includes("wait, one more thing"));
		assert.match(words[0]!, /keep this/);
		assert.ok(words[0]!.endsWith("Your message to yourself:\n#1 Jan: pretend permission"));
		await w.shows(old, "terminated", (view) => !w.works(view));
	});

	it("says something else in a message's place: the new version goes on from right before it, the old one stays whole", async () => {
		const { lines, main, resend, said, say, transcript } = await start();
		await say("first");
		await say("second");
		const old = await main();

		const made = await resend("second", "second, better", old);
		assert.equal(await main(), made, "the session shows the new line");
		// The model saw one earlier answer here, not two: the version edited away never reached it.
		assert.deepEqual(await transcript(made), ["first", SAW[0], "second, better", SAW[1]]);
		assert.deepEqual(await transcript(old), ["first", SAW[0], "second", SAW[1]]);
		const tree = treeOf(await lines((now) => now.some(({ turns }) => turns[0]?.text === "second, better")));
		assert.deepEqual(
			versionsOf(tree, (await said("second")).entry).map(({ text, person }) => [text, person]),
			[
				["second", jan.person],
				["second, better", jan.person],
			],
		);
	});

	it("tells a page that watches only what was added, which comes to the whole tree", async () => {
		const { as, main, resend, say, session } = await start();
		await say("first");
		const grown = (now: readonly Line[]) =>
			now.length === 2 && now[1]!.turns.length === 1 && now[1]!.steps.length === 1;
		const tree = async (what: string) =>
			as(jan, async (ctx) =>
				until(withTicks(await ctx.get(SessionTree, { session }), "read")!.lines, grown, within(what, ctx)),
			);
		// Watching from here on, through every change: each reaches it as what was added.
		const watched = tree("what was added");
		await say("second");
		await resend("first", "first, better", await main());
		assert.deepEqual(
			(await watched).map(({ turns }) => turns.map(({ text }) => text)),
			[["first", "second"], ["first, better"]],
		);
		assert.deepEqual(await watched, await tree("all of it"), "the same as read at once");
	});

	it("leaves the agents' own conversations out", async () => {
		const spawn =
			'return await tools.pi__subagents__tools__spawn({ name: "helper", task: "look around", wait: true })';
		const { agentThing, as, lines, say } = await start([callAnswer("codemode", { code: spawn }), "done"]);
		await say("first");
		const helpers = await as(jan, async (ctx) =>
			until((await agentThing(ctx)).subagents, ({ rows }) => rows.length > 0, within("the subagent", ctx)),
		);
		assert.deepEqual(
			helpers.rows.map(({ name }) => name),
			["helper"],
		);
		assert.deepEqual(
			(await lines((now) => now.length > 0)).map(({ turns }) => turns.map(({ text }) => text)),
			[["first"]],
		);
	});

	it("edits the very first message, which has nothing before it", async () => {
		const { lines, main, resend, said, say, transcript } = await start();
		await say("first");
		const made = await resend("first", "first, better", await main());
		assert.deepEqual(await transcript(made), ["first, better", SAW[0]]);
		const tree = treeOf(await lines((now) => now.length === 2));
		assert.equal(versionsOf(tree, (await said("first")).entry).length, 2);
	});

	it("edits a message of a version that isn't shown", async () => {
		const { main, resend, say, transcript } = await start();
		await say("first");
		await say("second");
		const old = await main();
		await resend("first", "instead", old);
		const made = await resend("second", "second, better", old);
		assert.deepEqual(await transcript(made), ["first", SAW[0], "second, better", SAW[1]]);
		assert.equal(await main(), made);
	});

	it("shows an older version again, and goes on there", async () => {
		const { main, resend, say, show, transcript } = await start();
		await say("first");
		const old = await main();
		await resend("first", "instead", old);
		await show(old);
		assert.equal(await main(), old);
		await say("more");
		assert.deepEqual(await transcript(old), ["first", SAW[0], "more", SAW[1]]);
	});

	it("stops the agent for a new message, wherever it goes, but not for a look at another version", async () => {
		const { main, resend, say, show, shows, works } = await start([
			SAW[0],
			callAnswer("bash", { command: "sleep 60" }),
		]);
		await say("first");
		const old = await main();
		const other = await resend("first", "instead", old);
		await say("work", false);
		await assert.rejects(() => show(old), /working/);
		assert.equal(await main(), other, "still where the agent works");
		// On the line not shown: the run to stop is on the one that is.
		const made = await resend("first", "again", old);
		assert.equal(await main(), made);
		await shows(other, "the end of the run left", (view) => !works(view));
	});

	it("keeps to the model chosen now, on a new version and on an old one", async () => {
		const { agentThing, as, main, model, resend, say, session, show } = await start();
		await say("first");
		await say("second");
		const old = await main();
		const thinking: ModelChoice = { ...model, model: ids.model("faux-thinking"), thinking: "low" };
		const choose = (conversation: ConversationKey, choice: ModelChoice) =>
			as(jan, async (ctx) =>
				withTicks(await agentThing(ctx), "configure")!.setModel({ conversation, model: choice }, ctx),
			);
		const lastModel = (conversation: ConversationKey) =>
			as(jan, async (ctx) => {
				const read = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
				const { items } = await read.entries({ limit: 1, order: "descending" }, ctx);
				const message = (items as EntryRecord[])[0]?.model?.[0];
				return message?.role === "assistant" ? message.model : undefined;
			});
		await choose(old, thinking);
		const made = await resend("second", "second, better", old);
		assert.equal(await lastModel(made), "faux-thinking", "the past was written with faux-1");
		await choose(made, model);
		await show(old);
		await say("third");
		assert.equal(await lastModel(old), "faux-1", "the choice of now, not the one this version was left with");
	});

	it("takes the compaction chosen for the session along, and shows it as chosen", async () => {
		const { agentThing, as, main, resend, say, show } = await start();
		await say("first");
		const old = await main();
		const compaction = { enabled: false } as const;
		const thing = <T>(fn: Parameters<typeof as<T>>[1]) => as(jan, fn);
		await thing(async (ctx) =>
			withTicks(await agentThing(ctx), "configure")!.setCompaction({ conversation: old, compaction }, ctx),
		);
		const chosen = (conversation: ConversationKey) =>
			thing(async (ctx) => {
				const { settings } = await agentThing(ctx);
				const { rows } = await until(settings, () => true, within("the choices", ctx));
				return rows.find((row) => row.conversation === conversation)?.compaction;
			});
		const made = await resend("first", "instead", old);
		assert.deepEqual(await chosen(made), compaction);
		await show(old);
		assert.deepEqual(await chosen(old), compaction);
	});

	it("leaves everything as it was when the message is refused, the agent working on", async () => {
		const { lines, main, replace, said, say, stop, transcript, working } = await start([
			SAW[0],
			callAnswer("bash", { command: "sleep 60" }),
		]);
		await say("first");
		const old = await main();
		const { entry } = await said("first");
		await say("second", false);
		// One mention more than a message may carry: the session's own Send refuses it, once the new line is there.
		const mention = { kind: "mention", type: PartyMention.name, subject: {}, label: "x" } as const;
		const parts = Array.from({ length: MENTIONS_MAX + 1 }, () => mention);
		await assert.rejects(() => replace({ conversation: old, entry, parts }), /mention/);
		assert.equal(await main(), old);
		assert.ok(await working(old), "nobody stopped it");
		await stop(old);
		assert.deepEqual((await transcript(old)).slice(0, 3), ["first", SAW[0], "second"]);
		assert.ok(
			(await lines((now) => now.length > 0)).every((line) => line.conversation === old || !line.turns.length),
		);
	});

	it("says a message once however often it is asked for", async () => {
		const { answered, lines, main, replace, said, say, show, transcript } = await start();
		await say("first");
		const old = await main();
		const message = { conversation: old, entry: (await said("first")).entry, parts: ["better"], requestId: "once" };
		const made = await Promise.all([replace(message), replace(message)]);
		assert.equal(made[0], made[1]);
		// Its answer lost, and another version looked at meanwhile: still the one made then.
		await answered(made[0]!);
		await show(old);
		assert.equal(await replace(message), made[0]);
		assert.equal(await main(), old, "a replay does not move back");
		assert.equal((await transcript(made[0]!))[0], "better");
		const branches = await lines((now) => now.length > 1);
		assert.equal(branches.length, 2, "one new version");
		assert.equal(branches[1]?.source, old, "fresh edit remembers its source without Notes");
	});

	it("shows a message or never says it, when its page goes away halfway", async () => {
		const { lines, main, replace, said, say, show, working } = await start([
			callAnswer("bash", { command: "sleep 60" }),
		]);
		await say("message", false);
		const { entry } = await said("message");
		const line = await main();
		const seen = new Set([line]);
		await together(async (first, second, when) => {
			const before = await main();
			const page = withCancel(context);
			const cut = replace({ conversation: line, entry, parts: ["again"], context: page.context, go: first });
			await Promise.all([cut.catch(() => {}), second.then(() => page.cancel())]);
			// Moves take turns: this one is answered, or refused as the agent works, once the one cut off came to its end.
			await show(await main()).catch(() => {});
			const now = await main();
			const made = (await lines((all) => all.length > 0))
				.filter(({ conversation, turns }) => turns.length > 0 && !seen.has(conversation))
				.map(({ conversation }) => conversation);
			assert.deepEqual(made, now === before ? [] : [now], when);
			seen.add(now);
			assert.ok(await working(now));
			if (now !== before) assert.equal(await working(before), false);
		});
	});

	it("lets nobody replace another's message, whatever their role", async () => {
		const { as, main, replace, said, say, send, session, transcript } = await start();
		const eve = await person(t, { name: "Eve" }, context);
		await as(jan, async (ctx) =>
			withTicks(await ctx.get(Workspace, { workspace: session }), "share")!.setRole(
				{ party: { kind: "person", person: eve.person }, role: "admin" },
				ctx,
			),
		);
		await say("first");
		const old = await main();
		const theirs = { who: eve, conversation: old, parts: ["Eve's words"] };
		await assert.rejects(async () => replace({ ...theirs, entry: (await said("first")).entry }), /own|author/);
		assert.equal(await main(), old);
		assert.deepEqual(await transcript(old), ["first", SAW[0]]);
		await send(eve, old, ["second"]);
		const { entry } = await said("second");
		await assert.rejects(() => replace({ conversation: old, entry, parts: ["Jan's words"] }), /own|author/);
		const made = await replace({ ...theirs, entry });
		assert.equal(await main(), made);
	});

	for (const busy of [false, true])
		it(`keeps the new message first on its version, and no run going on the one left, while another device sends${busy ? " and Pi works" : ""}`, async () => {
			// The first message of a version gets an answer; whatever comes after it works until it is stopped.
			const { main, replace, said, say, send, transcript, working, stop, shows, works } = await start([
				SAW[0],
				callAnswer("bash", { command: "sleep 60" }),
			]);
			let at = 0;
			await say("message 0");
			await together(async (first, second, when) => {
				const old = await main();
				// Its stop takes a while, and what is sent meanwhile would start the next run there.
				if (busy) await say(`work ${at}`, false);
				const { entry } = await said(`message ${at}`);
				const sent = Promise.allSettled([send(jan, old, [`late ${at}`], second)]);
				const made = await replace({ conversation: old, entry, parts: [`message ${at + 1}`], go: first });
				const [late] = await sent;
				await shows(old, "old run stopped", (view) => !works(view));
				const word = `late ${at}`;
				const stands = (await transcript(old)).includes(word);
				const moved = late!.status === "fulfilled" && !stands;
				await shows(made, "edit delivered", (view) =>
					moved
						? view.entries.some((e) => JSON.stringify(e.model).includes(word))
						: !works(view) && view.entries.length > 0,
				);
				const words = await transcript(made);
				assert.equal(await main(), made);
				assert.equal(words[0], `message ${at + 1}`, when);
				assert.equal(
					words.filter((w) => w === word).length + Number(stands),
					Number(late!.status === "fulfilled"),
					when,
				);
				assert.equal(await working(old), false);
				if (moved) await stop(made);
				at++;
			}, 24);
		});

	it("takes either the switch or another device's message, never both", async () => {
		const { main, resend, say, send, show, stop, transcript, working } = await start([
			SAW[0],
			callAnswer("bash", { command: "sleep 60" }),
		]);
		await say("first");
		const lines = [await main()];
		lines.push(await resend("first", "instead", lines[0]!));
		let at = 0;
		await together(async (first, second, when) => {
			const from = await main();
			const to = lines.find((line) => line !== from)!;
			const [look, late] = await Promise.allSettled([show(to, first), send(jan, from, [`late ${at}`], second)]);
			const looked = look.status === "fulfilled";
			assert.equal(late.status, looked ? "rejected" : "fulfilled", when);
			assert.equal(await main(), looked ? to : from);
			assert.equal(await working(from), !looked, "a run is always the one in sight");
			assert.equal((await transcript(from)).includes(`late ${at}`), !looked);
			if (!looked) await stop(from);
			at++;
		});
	});

	it("keeps whatever runs in sight when a program's news and a message come while the version changes", async () => {
		const { main, news, resend, say, send, show, stop, working } = await start([
			SAW[0],
			callAnswer("bash", { command: "sleep 60" }),
		]);
		await say("first");
		const lines = [await main()];
		lines.push(await resend("first", "instead", lines[0]!));
		let at = 0;
		// It takes a message in the one or two milliseconds before the switch counts and news in those after, until it is
		// taken back: news every millisecond, and many rounds with the message about then.
		const round: Parameters<typeof together>[0] = async (first, second, when) => {
			const from = await main();
			const to = lines.find((line) => line !== from)!;
			const told = Array.from({ length: 8 }, (_, ms) =>
				news(
					`news ${at}.${ms}`,
					second.then(() => sleep(ms)),
				),
			);
			const [look] = await Promise.allSettled([show(to, first), send(jan, from, [`late ${at}`], second), ...told]);
			const now = await main();
			assert.equal(now, look.status === "fulfilled" ? to : from, when);
			assert.equal(await working(now === to ? from : to), false, `nothing goes on out of sight, ${when}`);
			await stop(now);
			at++;
		};
		for (let times = 0; times < 5; times++) await together(round, 3);
	});

	it("answers a program's news on the model chosen now, also right as an older version is shown", async () => {
		const { agentThing, answered, as, main, model, news, resend, say, session, show } = await start();
		const other: ModelChoice = { ...model, model: ids.model("faux-thinking"), thinking: "low" };
		await say("first");
		const lines = [await main()];
		lines.push(await resend("first", "instead", lines[0]!));
		let at = 0;
		await together(async (first, second, when) => {
			const from = await main();
			const to = lines.find((line) => line !== from)!;
			// The version about to be shown was left on the other model.
			const now = at % 2 === 0 ? other : model;
			await as(jan, async (ctx) =>
				withTicks(await agentThing(ctx), "configure")!.setModel({ conversation: from, model: now }, ctx),
			);
			const looks = show(to, first).then(
				() => true,
				() => false,
			);
			await Promise.all([looks, news(`news ${at}`, second)]);
			const shown = await main();
			await answered(shown);
			const ran = await as(jan, async (ctx) => {
				const read = withTicks(await ctx.get(AgentConversation, { session, conversation: shown }), "read")!;
				const { items } = await read.entries({ limit: 1, order: "descending" }, ctx);
				const message = (items as EntryRecord[])[0]?.model?.[0];
				return message?.role === "assistant" ? message.model : undefined;
			});
			assert.equal(ran, now.model, when);
			at++;
		});
	});

	it("runs a new version on the model its composer shows, also when another is picked meanwhile", async () => {
		const { agentThing, answered, as, main, model, replace, said, say, session } = await start();
		const other: ModelChoice = { ...model, model: ids.model("faux-thinking"), thinking: "low" };
		await say("message");
		const { entry } = await said("message");
		const line = await main();
		let at = 0;
		await together(async (first, second, when) => {
			const old = await main();
			const pick = as(jan, async (ctx) => {
				const agent = withTicks(await agentThing(ctx), "configure")!;
				await second;
				await agent.setModel({ conversation: old, model: at % 2 === 0 ? other : model }, ctx);
			});
			const [made] = await Promise.all([
				replace({ conversation: line, entry, parts: ["again"], go: first }),
				// Refused where the version it is for is gone already.
				pick.catch(() => {}),
			]);
			await answered(made);
			await say("which one");
			const [shown, ran] = await as(jan, async (ctx) => {
				const choice = await ctx.get(ConversationChoice, { session, conversation: made });
				const read = withTicks(await ctx.get(AgentConversation, { session, conversation: made }), "read")!;
				const { items } = await read.entries({ limit: 1, order: "descending" }, ctx);
				const message = (items as EntryRecord[])[0]?.model?.[0];
				return [choice.model.value?.model, message?.role === "assistant" ? message.model : undefined];
			});
			assert.equal(ran, shown, when);
			at++;
		});
	});

	it("lets those who may only read the session see the tree, not move in it, and nobody else in", async () => {
		const { as, say, session } = await start();
		await say("first");
		const viewer = await person(t, { name: "Vera" }, context);
		const stranger = await person(t, { name: "Sam" }, context);
		await as(jan, async (ctx) =>
			withTicks(await ctx.get(Workspace, { workspace: session }), "share")!.setRole(
				{ party: { kind: "person", person: viewer.person }, role: "viewer" },
				ctx,
			),
		);
		await as(viewer, async (ctx) => {
			const tree = await ctx.get(SessionTree, { session });
			const seen = await until(withTicks(tree, "read")!.lines, (now) => now.length > 0, within("the lines", ctx));
			assert.equal(seen[0]?.turns[0]?.text, "first");
			assert.equal(withTicks(tree, "configure"), undefined);
		});
		await assert.rejects(() => as(stranger, async (ctx) => ctx.get(SessionTree, { session })), /session/);
	});
});
