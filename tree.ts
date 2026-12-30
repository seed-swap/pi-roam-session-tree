// The tree as people think of it, made from the lines Durable keeps: messages, each following the one said before it.
// Two messages that follow the same one are versions of each other. Pure: the page, tests and tools share it.

import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Line, Turn } from "./contract.ts";

/** A message or a stretch of steps, with the notes written on any step it stands for. */
export type Point = Turn & { readonly notes?: readonly string[] };

/** A message in the tree: the one it follows (none: it opened a line) and those that follow it, oldest first. */
export type TreeNode = {
	readonly turn: Point;
	readonly parent: TreeNode | undefined;
	readonly children: readonly TreeNode[];
};

/** A session's tree over its lines. */
export type Tree = {
	/** The messages that follow none, oldest first. */
	readonly roots: readonly TreeNode[];
	readonly nodes: ReadonlyMap<number, TreeNode>;
	/** Each line's messages from the very first, oldest first: those it shares with the lines it left, then its own. */
	readonly paths: ReadonlyMap<ConversationKey, readonly Point[]>;
};

/** The numbers of the notes written on a step, by its entry. */
type Marks = ReadonlyMap<number, readonly string[]>;

/** Promote the first assistant after a real cut, not the answers preceding ordinary edits. */
function points(lines: readonly Line[], marks?: Marks) {
	const cuts = new Map<ConversationKey, number[]>();
	const names = new Map<number, string>();
	for (const line of lines) {
		const { left, turns } = line;
		// A prepared but uncommitted fork has no first input and must not change the tree.
		if (left && turns.length) cuts.set(left.conversation, [...(cuts.get(left.conversation) ?? []), left.after]);
		for (const t of turns) if (t.from && t.headline) names.set(t.from, t.headline);
	}
	const result = new Map<ConversationKey, Point[]>();
	for (const { conversation, turns, steps } of lines) {
		const path = [...turns, ...steps.map((s) => ({ ...s, by: "Pi", count: 1 }))].sort((a, b) => a.entry - b.entry);
		const starts = new Set(cuts.get(conversation)?.map((after) => path.find((t) => t.entry > after)?.entry));
		const visible: Point[] = [];
		// A stretch ends at a message or the next cut. A departure to start or another branch names one even without a local cut.
		for (let i = 0; i < path.length; ) {
			const first = path[i++]!;
			if (first.count === undefined) {
				visible.push(first);
				continue;
			}
			const start = i - 1;
			let headline = names.get(first.entry);
			while (i < path.length && path[i]!.count !== undefined && !starts.has(path[i]!.entry)) {
				headline = names.get(path[i++]!.entry) ?? headline;
			}
			const noted = path.slice(start, i).filter((step) => marks?.has(step.entry));
			// A note belongs to the stretch it was written in and never splits it. Inside a collapsed answer, which has no
			// row, its step gets one of its own, or nothing would lead to it.
			if (starts.has(first.entry) || headline) {
				const notes = [...new Set(noted.flatMap((step) => marks!.get(step.entry)!))];
				visible.push({
					...first,
					count: i - start,
					text: headline ?? first.text,
					...(notes.length ? { notes } : {}),
				});
			} else for (const step of noted) visible.push({ ...step, notes: marks!.get(step.entry)! });
		}
		result.set(conversation, visible);
	}
	return result;
}

/** The tree of `lines`, in any order, with the notes that `marks` gives for their steps. */
export function treeOf(lines: readonly Line[], marks?: Marks): Tree {
	const own = points(lines, marks);
	const byKey = new Map(lines.map((line) => [line.conversation, line]));
	const paths = new Map<ConversationKey, readonly Point[]>();
	const pathOf = (line: Line): readonly Point[] => {
		const known = paths.get(line.conversation);
		if (known !== undefined) return known;
		const { left } = line;
		const above = left === undefined ? undefined : byKey.get(left.conversation);
		// Entry ids rise over the session, so what a line shares with the one it left ends at the entry it left after.
		const shared =
			left === undefined || above === undefined ? [] : pathOf(above).filter(({ entry }) => entry <= left.after);
		const path = [...shared, ...own.get(line.conversation)!];
		paths.set(line.conversation, path);
		return path;
	};

	// A message sits in the tree once, however many lines run through it: its place is the same on each.
	type Growing = { readonly turn: Point; readonly parent: Growing | undefined; readonly children: Growing[] };
	const nodes = new Map<number, Growing>();
	const roots: Growing[] = [];
	for (const line of lines) {
		let parent: Growing | undefined;
		for (const turn of pathOf(line)) {
			let node = nodes.get(turn.entry);
			if (node === undefined) {
				node = { turn, parent, children: [] };
				nodes.set(turn.entry, node);
				(parent?.children ?? roots).push(node);
			}
			parent = node;
		}
	}

	// Versions read oldest first, whatever order the lines came in.
	const older = (a: Growing, b: Growing) => a.turn.entry - b.turn.entry;
	roots.sort(older);
	for (const { children } of nodes.values()) children.sort(older);
	return { roots, nodes, paths };
}

/**
 * The cards Pi left behind when it went on from step `from` to line `here`: those on the branch that step is on, unless
 * `here` shows them too.
 */
export function cardsLeft(lines: readonly Line[], from: number, here: ConversationKey) {
	const byKey = new Map(lines.map((line) => [line.conversation, line]));
	/** The lines a reader of `line` sees, each with the last entry seen of it. */
	const seen = (line: Line | undefined) => {
		const until = new Map<ConversationKey, number>();
		for (let at = line, last = Number.POSITIVE_INFINITY; at; at = at.left && byKey.get(at.left.conversation)) {
			until.set(at.conversation, last);
			last = Math.min(last, at.left?.after ?? last);
		}
		return until;
	};
	const shown = seen(byKey.get(here));
	const left = seen(lines.find(({ steps }) => steps.some(({ entry }) => entry === from)));
	return [...left].flatMap(([conversation, last]) =>
		byKey
			.get(conversation)!
			.cards.filter(({ entry }) => entry <= last && entry > (shown.get(conversation) ?? 0))
			.map((card) => ({ ...card, conversation })),
	);
}

/** The versions of message `entry`, itself among them, oldest first; empty for a message the tree doesn't have. */
export function versionsOf(tree: Tree, entry: number): readonly Point[] {
	const node = tree.nodes.get(entry);
	if (node === undefined) return [];
	return (node.parent?.children ?? tree.roots).map(({ turn }) => turn);
}

/**
 * The line to show for message `entry`: of those running through it, the one that went on the longest since, as a
 * reader coming back to a version wants what came of it. `undefined` for a message the tree doesn't have.
 */
export function lineThrough(tree: Tree, entry: number): ConversationKey | undefined {
	let best: { readonly key: ConversationKey; readonly last: number } | undefined;
	for (const [key, path] of tree.paths) {
		if (!path.some((turn) => turn.entry === entry)) continue;
		const last = path.at(-1)!.entry;
		if (best === undefined || last > best.last) best = { key, last };
	}
	return best?.key;
}
