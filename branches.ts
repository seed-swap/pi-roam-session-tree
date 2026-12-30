// Everything the tree says to notes. That is another plugin: it may be off, starting or stuck, and moving must work on.
import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	type Ctx,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Harness, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type Closing, type Move, Notes, type Stretch } from "janbam-notes/contract";

import { catalog } from "./origins.ts";

/** What a worker says to notes: how a line came to be shown, and a transition's closing note with it. */
type Report = { move: Move; recover?: Closing[]; closing?: Closing };

/** Leave the tip open so new writes belong to the shown line without further reports. */
async function path(durable: Harness, tip: ConversationKey, ctx: Context) {
	return durable.commit(async (tx) => {
		const parts: Stretch[] = [{ conversation: tip, first: 1 }];
		let ceiling = Infinity;
		let parent = (await tx.conversation(conversationId(tip)))?.parent;
		while (parent) {
			ceiling = Math.min(ceiling, parent.at);
			parts.unshift({ conversation: conversationKey(parent.conversationId), first: 1, last: ceiling });
			parent = (await tx.conversation(parent.conversationId))?.parent;
		}
		return parts;
	}, ctx);
}

/** The move from one line to another. Read only the fork records, not the transcript. */
export async function moveOf(
	durable: Harness,
	key: string,
	kind: Move["kind"],
	from: ConversationKey,
	to: ConversationKey,
	ctx: Context,
): Promise<Move> {
	const shown = await path(durable, to, ctx);
	const left: Stretch[] = [];
	for (const part of await path(durable, from, ctx)) {
		const kept = shown.find((p) => p.conversation === part.conversation);
		if (!kept) left.push(part);
		else if (kept.last !== undefined && (part.last === undefined || part.last > kept.last))
			left.push({ ...part, first: kept.last + 1 });
	}
	return {
		key,
		kind,
		shown,
		left,
		origins: (await catalog(durable, ctx, kind === "edit" ? { from, to } : undefined)).origins,
	};
}

/**
 * Runs calls that together wait at most 5 seconds, the start of the notes server included. A transition makes up to
 * three, and notes that don't answer must not hold it up three times. Only the waiting counts, not the work between.
 */
export function patience() {
	let left = 5000;
	return async <T>(call: (ctx: Context) => Promise<T>, context: Context): Promise<T> => {
		const began = performance.now();
		const limited = withAbortSignal(AbortSignal.timeout(Math.max(0, Math.ceil(left))), context);
		try {
			return await awaitWithContext(call(limited), limited);
		} finally {
			left -= performance.now() - began;
		}
	};
}

/** One call to notes, in the name of this session. Only within `patience`: nothing else ends it. */
export function ask<T>(
	runtime: WorkerRuntime,
	call: (notes: Reference<typeof Notes>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
	context: Context,
): Promise<T> {
	return runtime.host.root(async (ctx) => call(await ctx.get(Notes, {}), ctx), context);
}

/** A session worker's reports. The last one to arrive says what is shown, so each waits for the one before it. */
export function reporter() {
	let last: Promise<unknown> = Promise.resolve();
	const report = (runtime: WorkerRuntime, read: (ctx: Context) => Promise<Report>, context: Context) => {
		const sent = last.then(() =>
			awaitWithContext(
				ask(runtime, async (notes, ctx) => notes.moved(await read(ctx), ctx), context),
				context,
			),
		);
		// One that failed was reported to its caller; it holds up nobody after it.
		last = sent.catch(() => {});
		return sent;
	};
	return {
		report,
		/** Beside a move that is done already: nobody waits for it, and it outlives the request that made the move. */
		tell(
			runtime: WorkerRuntime,
			read: (ctx: Context) => Promise<Move>,
			recovery?: (ctx: Context) => Promise<Closing[]>,
		) {
			patience()(
				(ctx) =>
					report(
						runtime,
						async (own) => ({ move: await read(own), ...(recovery ? { recover: await recovery(own) } : {}) }),
						ctx,
					),
				BACKGROUND_CONTEXT,
			).catch((error) => reportError("session-tree: notes could not be told which version is shown", error));
		},
	};
}
/** See `reporter`. */
export type Reporter = ReturnType<typeof reporter>;
