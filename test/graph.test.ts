// The drawn tree, as text: a row's lanes at its middle, then the lanes that leave from it.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Line } from "../contract.ts";
import { graphOf } from "../graph.ts";
import { treeOf } from "../tree.ts";

const key = (id: number) => String(id) as ConversationKey;
const line = (conversation: number, turns: readonly number[], left?: readonly [number, number]): Line => ({
	conversation: key(conversation),
	steps: [],
	cards: [],
	checkpoints: [],
	inputs: [],
	...(left === undefined ? {} : { left: { conversation: key(left[0]), after: left[1] } }),
	turns: turns.map((entry) => ({ entry, by: "Jan", text: `m${entry}` })),
});

/** The rows drawn: `●` the message, then per lane `╵` a line from above, `╷` one to below, `│` both; `+n` lane n leaves. */
function drawn(lines: readonly Line[], shown: number): string[] {
	const { rows, lanes } = graphOf(treeOf(lines), key(shown));
	return rows.map(({ turn, lane, above, below, forks }) => {
		const cells = Array.from({ length: lanes }, (_, at) => {
			const half = above.includes(at) ? (below.includes(at) ? "│" : "╵") : below.includes(at) ? "╷" : " ";
			return at === lane ? `●${half}` : ` ${half}`;
		});
		return `${cells.join("")} m${turn.entry}${forks.map((fork) => ` +${fork}`).join("")}`;
	});
}

describe("the drawn tree", () => {
	it("draws a session without versions as one line", () => {
		assert.deepEqual(drawn([line(1, [10, 20, 30])], 1), ["●╷ m10", "●│ m20", "●╵ m30"]);
	});

	it("keeps the version shown straight and lets the other leave from the message both follow", () => {
		const lines = [line(1, [10, 20, 30]), line(2, [40, 50], [1, 15])];
		assert.deepEqual(drawn(lines, 2), ["●╷   m10 +1", " │●│ m20", " │●╵ m30", "●│   m40", "●╵   m50"]);
		// The same tree with the older version shown: the newer one still leaves from m10, not from m30 above it.
		assert.deepEqual(drawn(lines, 1), ["●╷   m10 +1", "●│ │ m20", "●╵ │ m30", "  ●│ m40", "  ●╵ m50"]);
	});

	it("brings versions of the first message in from the top, side by side", () => {
		const lines = [line(1, [10, 20]), line(2, [30])];
		assert.deepEqual(drawn(lines, 2), [" │●│ m10", " │●╵ m20", "●╵   m30"]);
	});

	it("gives a lane back once its version ended, never to one that leaves from there", () => {
		// Lane 1 is line 1's rest until m30. Line 3 leaves later, from m40, and takes it again.
		const lines = [line(1, [10, 20, 30]), line(2, [40, 50, 60], [1, 15]), line(3, [70], [2, 45])];
		assert.deepEqual(drawn(lines, 3), [
			"●╷   m10 +1",
			" │●│ m20",
			" │●╵ m30",
			"●│   m40 +1",
			" │●│ m50",
			" │●╵ m60",
			"●╵   m70",
		]);
	});

	it("draws versions of a version beside it", () => {
		const lines = [line(1, [10, 20]), line(2, [30, 40], [1, 15]), line(3, [50], [2, 35]), line(4, [60], [1, 15])];
		assert.deepEqual(drawn(lines, 4), [
			"●╷     m10 +1 +2",
			" │●╵ │ m20",
			" │  ●│ m30 +1",
			" │ │●╵ m40",
			" │●╵   m50",
			"●╵     m60",
		]);
	});
});
