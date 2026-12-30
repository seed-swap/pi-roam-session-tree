// What the server and browser tests share: a session with a scripted model, and what people do in it.

import { fileURLToPath } from "node:url";
import {
	type Context,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputMentions, type ModelChoice, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
	AgentConversation,
	AgentKind,
	type SendPart,
	SessionControl,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { type Line, SessionTree } from "../contract.ts";

/** The plugins a test server loads: this one, and the scripted model's. */
export const PLUGINS = [fileURLToPath(new URL("../", import.meta.url)), TEST_MODEL_PROVIDER];

/**
 * What the scripted model says: it picks its answer by how many earlier answers the request shows it, so each answer
 * proves what the model really had in its context on that line.
 */
export const SAW = ["saw nothing", "saw 1 answer", "saw 2 answers", "saw 3 answers"] as const;

/** A session on test server `t` whose model answers from `script`, made by `jan`, who acts in it. */
export async function sessionWorld(t: TestServer, jan: PagePerson, script: readonly string[] = SAW) {
	const pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const provider = await testModelProvider(t, { workspace: pi, by: jan, script }, context);
	const model: ModelChoice = { provider, model: ids.model("faux-1"), thinking: "off" };
	const by = { kind: "person", person: jan.person } as const;
	const session: SessionId = await t.host.root(async (ctx) => {
		const made = { workspace: pi, name: "Tree", input: { model }, by };
		return sessionOf((await makeWorkspace(await ctx.get(Things, {}), SessionWorkspace, made, ctx)).workspace);
	}, context);

	/** Runs `fn` signed in as `who`. */
	const as = async <T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, caller: Context = context) =>
		(await t.client(who, context)).root(fn, caller);

	/** The session's agent thing, as the caller of `ctx`. */
	const agentThing = async (ctx: Ctx<PiRoamPrincipal>) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
		return ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	};
	/** The session's main line now. */
	const main = () =>
		as(jan, async (ctx) => (await until((await agentThing(ctx)).main, (key) => key !== null, within("main", ctx)))!);

	/** Waits until `ready` holds for what line `conversation` shows. */
	const shows = (conversation: ConversationKey, what: string, ready: (view: ConversationView) => boolean) =>
		as(jan, async (ctx) => {
			const read = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
			await until(read.view, (view) => view !== null && ready(view as ConversationView), within(what, ctx));
		});
	const works = (view: ConversationView) => view.docs["pi.live"]?.run !== undefined;
	/** Waits until the newest message on `conversation` has its answer. */
	const answered = (conversation: ConversationKey) =>
		shows(
			conversation,
			"the answer",
			(view) => !works(view) && view.entries.at(-1)?.model?.[0]?.role === "assistant",
		);

	/** Sends `parts` as `who` from a composer still showing line `conversation`, once it is connected and `go` came. */
	const send = (who: PagePerson, conversation: ConversationKey, parts: SendPart[], go?: Promise<unknown>) =>
		as(who, async (ctx) => {
			const feed = withTicks(await ctx.get(AgentConversation, { session, conversation }), "send")!;
			await go;
			await feed.submit({ parts, whenBusy: "steer", requestId: uuidv7() }, ctx);
		});
	/** Sends `text` as a program does, a webhook's news, which names no conversation; once `go` came. */
	const news = (text: string, go?: Promise<unknown>) =>
		t.host.root(async (ctx) => {
			const control = await ctx.get(SessionControl, { session });
			await go;
			const author = { kind: "plugin", plugin: ids.plugin("test.news"), name: "News" } as const;
			await control.send({ text, author, requestId: uuidv7() }, ctx);
		}, context);
	/** Stops the agent on `conversation`, as Jan. */
	const stop = (conversation: ConversationKey) =>
		as(jan, async (ctx) =>
			withTicks(await ctx.get(AgentConversation, { session, conversation }), "stop")!.abort(ctx),
		);
	/** Whether the agent works on `conversation` right now. */
	const working = (conversation: ConversationKey) =>
		as(jan, async (ctx) => {
			const read = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
			return works((await until(read.view, (view) => view !== null, within("the line", ctx))) as ConversationView);
		});

	/** Says `said` on the main line as Jan, and waits until the agent answered, or only works with `wait` false. */
	const say = async (said: string | readonly SendPart[], wait = true) => {
		const conversation = await main();
		await send(jan, conversation, typeof said === "string" ? [said] : [...said]);
		await (wait ? answered(conversation) : shows(conversation, "the run", works));
	};

	/** The entries of `conversation` that say something, oldest first, each with its words. */
	const spoken = (conversation: ConversationKey) =>
		as(jan, async (ctx) => {
			const feed = withTicks(await ctx.get(AgentConversation, { session, conversation }), "read")!;
			const { items } = await feed.entries({ limit: 100, order: "ascending" }, ctx);
			return (items as EntryRecord[]).flatMap((entry) => {
				const message = entry.model?.[0];
				if (message?.role !== "user" && message?.role !== "assistant") return [];
				const texts = (message.content as { type: string; text?: string }[]).flatMap((part) =>
					part.type === "text" ? [part.text!] : [],
				);
				// A person's input holds the sender block first, then their words, then what its mentions expand to.
				const words = message.role === "user" ? saidParts(texts, entry)[0] : texts.at(-1);
				return words === undefined ? [] : [{ entry, words }];
			});
		});
	/** What `conversation` holds as text, oldest first: people's words and the agent's. */
	const transcript = async (conversation: ConversationKey) => (await spoken(conversation)).map(({ words }) => words);
	/** How many mentions message `text` of `conversation` carries. */
	const mentions = async (conversation: ConversationKey, text: string) =>
		inputMentions((await spoken(conversation)).find(({ words }) => words === text)?.entry).length;

	/** The session's lines, once `ready` holds for them. */
	const lines = (ready: (lines: readonly Line[]) => boolean) =>
		as(jan, async (ctx) => {
			const tree = withTicks(await ctx.get(SessionTree, { session }), "read")!;
			return until(tree.lines, (now) => ready(now), within("the lines", ctx));
		});
	/** The message said as `text`, on whichever line. */
	const said = async (text: string) => {
		const found = await lines((now) => now.some(({ turns }) => turns.some((turn) => turn.text === text)));
		return found.flatMap(({ turns }) => turns).find((turn) => turn.text === text)!;
	};
	/** Asks, as `who`, for `parts` in place of message `entry` of line `conversation`; the new line. */
	const replace = ({
		who = jan,
		requestId = uuidv7(),
		context: caller = context,
		go,
		...message
	}: {
		readonly who?: PagePerson;
		readonly requestId?: string;
		/** The caller's, to go away halfway. */
		readonly context?: Context;
		/** Waited for once connected, so that what is measured from it is the move alone. */
		readonly go?: Promise<unknown>;
		readonly conversation: ConversationKey;
		readonly entry: number;
		readonly parts: SendPart[];
	}) =>
		as(
			who,
			async (ctx) => {
				const tree = withTicks(await ctx.get(SessionTree, { session }), "configure")!;
				const agent = await agentThing(ctx);
				const from = (await until(agent.main, (key) => key !== null, within("main", ctx)))!;
				await go;
				const result = await tree.resend({ from, ...message, requestId }, ctx);
				return result.conversation;
			},
			caller,
		);
	/** Says `instead` in place of message `text` of line `conversation`; the new line, once the agent answered. */
	const resend = async (text: string, instead: string, conversation: ConversationKey) => {
		const made = await replace({ conversation, entry: (await said(text)).entry, parts: [instead] });
		await answered(made);
		return made;
	};
	/** Makes `conversation` the main line, as Jan, once connected and `go` came. */
	const show = (conversation: ConversationKey, go?: Promise<unknown>) =>
		as(jan, async (ctx) => {
			const tree = withTicks(await ctx.get(SessionTree, { session }), "configure")!;
			const agent = await agentThing(ctx);
			const from = (await until(agent.main, (key) => key !== null, within("main", ctx)))!;
			await go;
			await tree.show({ from, conversation, requestId: uuidv7() }, ctx);
			await until(agent.main, (key) => key === conversation, within("shown", ctx));
		});

	return {
		answered,
		jan,
		session,
		model,
		mentions,
		as,
		agentThing,
		main,
		shows,
		works,
		say,
		transcript,
		lines,
		said,
		send,
		news,
		stop,
		working,
		replace,
		resend,
		show,
	};
}
