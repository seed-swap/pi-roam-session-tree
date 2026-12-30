// What the page's controls share: the tree of the lines they hold, and going to a message of it.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type EntryRecord, type Held, useAction, useLinks, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useRevealEntry } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useState } from "react";
import type { Line, SessionTree } from "./contract.ts";
import { type Tree, treeOf } from "./tree.ts";

/** What the page reads of a session's tree. */
export const LINES = ["lines"] as const;
/** What the page reads of the session itself: whether Pi works. */
const ACTIVITY = ["activity"] as const;

/** The session's tree as a component holds it. */
export type HeldTree = Held<typeof SessionTree, typeof LINES>;

const trees = new WeakMap<readonly Line[], Tree>();

/** The tree of `lines`, made once per change however many messages of a transcript ask for it. */
export function treeFor(lines: readonly Line[]): Tree {
	let tree = trees.get(lines);
	if (tree === undefined) {
		tree = treeOf(lines);
		trees.set(lines, tree);
	}
	return tree;
}

/**
 * Takes the page's address off a message it names (a search hit's, an Inbox entry's), before the session shows another
 * line: the host reads an address on a line not shown as a subagent's and opens it beside the transcript, on a phone in
 * front of it. The session's own address also brings the transcript to the front.
 */
export function useLeaveAddress(session: SessionId): () => void {
	const links = useLinks();
	return useCallback(
		() => links.replace({ kind: "workspace", workspace: session }, { kind: "piece", piece: [] }),
		[links, session],
	);
}

/** The session's way to a message: the line shown now, and going to a message, with why it couldn't. */
export function useGoTo(session: SessionId, tree: HeldTree) {
	const moves = tree.can.configure;
	const { run, pending, error } = useAction(moves);
	const reveal = useRevealEntry();
	const leaveAddress = useLeaveAddress(session);
	const hold = useMainConversation(session);
	const shown = hold.kind === "ready" ? hold.main : undefined;
	const row = useWorkspace(session, ACTIVITY);
	const working = row.kind === "ready" && row.held.data.activity.attention === "working";
	// Why a switch was refused holds only until Pi is done or another version shows.
	const [over, setOver] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: another version shown ends it as well.
	useEffect(() => {
		if (!working) setOver(true);
	}, [working, shown]);
	const goTo = (line: ConversationKey, entry?: number) => {
		setOver(false);
		// A branch switch alone leaves the side tab open and lets the transcript open at its end.
		if (entry !== undefined) leaveAddress();
		// Asked for before the move, so the transcript opens at the message instead of jumping there from its end.
		// Cast: the tree's entries are the transcript's, with Durable's brand.
		const takeBack = entry === undefined ? undefined : reveal(session, line, entry as EntryRecord["id"]);
		if (line === shown || moves === undefined || shown === undefined) return;
		// Refused, nobody comes there now: whoever shows that version later opens it as ever.
		const requestId = crypto.randomUUID();
		void run((ctx) => moves.show({ from: shown, conversation: line, requestId }, ctx)).then(({ kind }) => {
			if (kind !== "done") takeBack?.();
		});
	};
	return { shown, goTo, pending, error: over ? undefined : error };
}
