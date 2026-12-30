// The tree as it is drawn: a row per message in the order they were said, the version shown a straight line on lane 0,
// every other one on a lane beside it. A lane leaves from the message it follows, not from where the line it leaves has
// got to meanwhile, or a new version would look like the next message. Pure, so it is tested without a page.

import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Point, Tree, TreeNode } from "./tree.ts";

/** One row: a message on its lane, and the lines beside and around it. */
export type GraphRow = {
	readonly turn: Point;
	/** Its lane: 0 for the version shown. */
	readonly lane: number;
	/** The lanes with a line through the row's upper half, and those with one through its lower half. */
	readonly above: readonly number[];
	readonly below: readonly number[];
	/** The lanes that leave from this message, from its middle to the row's lower edge. */
	readonly forks: readonly number[];
};

/** The rows, and how many lanes they take. */
export type Graph = { readonly rows: readonly GraphRow[]; readonly lanes: number };

/** Messages one after the other on one lane: from the row they leave (-1: the session's start) to their last. */
type Strand = { readonly from: number; end: number; lane: number };

/** The graph of `tree` with line `shown` straight. */
export function graphOf(tree: Tree, shown: ConversationKey): Graph {
	const nodes = [...tree.nodes.values()].sort((a, b) => a.turn.entry - b.turn.entry);
	const rowOf = new Map(nodes.map((node, row) => [node, row]));
	const onShown = new Set((tree.paths.get(shown) ?? []).map(({ entry }) => entry));

	// Each message goes on on the lane of the one it follows, if it is the version shown or the first to follow an
	// unshown one; every other version starts a lane.
	const straight: Strand = { from: -1, end: -1, lane: 0 };
	const strands: Strand[] = [];
	const strandOf = new Map<TreeNode, Strand>();
	for (const [row, node] of nodes.entries()) {
		const { parent } = node;
		const before = parent === undefined ? undefined : strandOf.get(parent);
		let strand = straight;
		if (!onShown.has(node.turn.entry)) {
			const goesOn = before !== undefined && before !== straight && parent?.children[0] === node;
			strand = goesOn ? before : { from: parent === undefined ? -1 : rowOf.get(parent)!, end: row, lane: 0 };
			if (!goesOn) strands.push(strand);
		}
		strand.end = row;
		strandOf.set(node, strand);
	}

	// The nearest lane free from where a strand leaves to its last message; lane 0 is the version shown alone.
	const taken: Strand[][] = [[straight]];
	for (const strand of strands.sort((a, b) => a.from - b.from || a.end - b.end)) {
		const free = taken.findIndex((lane, at) => at > 0 && lane.every((other) => other.end < strand.from));
		strand.lane = free === -1 ? taken.length : free;
		taken[strand.lane] = [...(taken[strand.lane] ?? []), strand];
	}

	// A session that began more than once: each beginning's line comes in from the top. A single one starts at its dot.
	const top = tree.roots.length > 1 ? -1 : 0;
	const all = straight.end === -1 ? strands : [straight, ...strands];
	const lanesAt = (through: (strand: Strand) => boolean) => all.filter(through).map(({ lane }) => lane);
	const rows = nodes.map((node, row): GraphRow => {
		const first = (strand: Strand) => (strand.from === -1 ? top : strand.from);
		return {
			turn: node.turn,
			lane: strandOf.get(node)!.lane,
			above: lanesAt((strand) => first(strand) < row && row <= strand.end),
			below: lanesAt((strand) => first(strand) < row + (strand.from === -1 ? 1 : 0) && row < strand.end),
			forks: lanesAt((strand) => strand.from === row),
		};
	});
	return { rows, lanes: taken.length };
}
