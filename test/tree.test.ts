// The tree over plain lines: which messages are versions of each other, and which line shows one.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { type Line, openingWords, type Turn } from "../contract.ts";
import { lineThrough, treeOf, versionsOf } from "../tree.ts";

const key = (id: number) => String(id) as ConversationKey;
const turn = (entry: number): Turn => ({ entry, by: "Jan", text: `m${entry}` });
const line = (conversation: number, turns: readonly number[], left?: readonly [number, number]): Line => ({
	conversation: key(conversation),
	steps: [],
	cards: [],
	checkpoints: [],
	inputs: [],
	...(left === undefined ? {} : { left: { conversation: key(left[0]), after: left[1] } }),
	turns: turns.map(turn),
});
const entries = (turns: readonly Turn[]) => turns.map(({ entry }) => entry);

describe("the tree", () => {
	it("keeps edits message-shaped but gives a mid-turn fork its own old version", () => {
		const original = { ...line(1, [10, 30]), steps: [turn(15), turn(20), turn(25)] };
		const edited = line(2, [40], [1, 25]);
		const before = treeOf([original, edited]);
		assert.deepEqual(entries(before.paths.get(key(1))!), [10, 30]);
		assert.deepEqual(entries(versionsOf(before, 40)), [30, 40]);
		const moved = { ...line(3, [], [1, 16]), turns: [{ ...turn(50), from: 25, headline: "the clock" }] };
		const tree = treeOf([original, edited, moved]);
		assert.deepEqual(
			versionsOf(tree, 50).map((t) => [t.entry, t.text, t.count]),
			[
				[20, "the clock", 2],
				[50, "m50", undefined],
			],
		);
		assert.deepEqual(entries(versionsOf(tree, 40)), [30, 40]);
	});
	it("keeps a stretch whole with all its notes, and gives a row only to a noted step without one", () => {
		// Two stretches, the first left at its last step, where its closing note is, and the second at a cut in the middle.
		const steps = [turn(11), turn(12), turn(13), turn(14), turn(21), turn(22)];
		const long = { ...line(1, [10, 20]), steps };
		const moved = { ...line(2, [], [1, 11]), turns: [{ ...turn(30), from: 14, headline: "done" }] };
		const marks = new Map([
			[12, ["n1"]],
			[13, ["n1", "n2"]],
			[14, ["n3"]],
			[22, ["n4"]],
		]);
		const rows = (tree: ReturnType<typeof treeOf>) =>
			tree.paths.get(key(1))!.map((t) => [t.entry, t.text, t.count, t.notes?.join()]);
		assert.deepEqual(rows(treeOf([long, moved], marks)), [
			[10, "m10", undefined, undefined],
			[12, "done", 3, "n1,n2,n3"],
			[20, "m20", undefined, undefined],
			[22, "m22", 1, "n4"],
		]);
	});
	it("takes messages that follow the same one as versions, also when a version was edited again", () => {
		// Line 2 replaced message 20. Line 3 replaced line 2's own first message, so it left at the same place.
		const tree = treeOf([line(1, [10, 20, 30]), line(2, [40], [1, 15]), line(3, [50], [2, 15])]);
		for (const entry of [20, 40, 50]) assert.deepEqual(entries(versionsOf(tree, entry)), [20, 40, 50]);
		assert.deepEqual(entries(versionsOf(tree, 10)), [10]);
		assert.deepEqual(entries(versionsOf(tree, 30)), [30]);
	});

	it("takes the first messages of lines that began from nothing as versions of the session's first", () => {
		const tree = treeOf([line(1, [10, 20]), line(2, [40])]);
		assert.deepEqual(entries(versionsOf(tree, 40)), [10, 40]);
	});

	it("gives each line its whole path, through every line it left", () => {
		const tree = treeOf([line(1, [10, 20, 30]), line(2, [40, 50], [1, 25]), line(3, [60], [2, 45])]);
		assert.deepEqual(entries(tree.paths.get(key(3))!), [10, 20, 40, 60]);
	});

	it("shows a version on the line that went on the longest, never on one opened and left empty", () => {
		const tree = treeOf([line(1, [10, 20, 30]), line(2, [40], [1, 15]), line(3, [], [1, 25])]);
		assert.equal(lineThrough(tree, 20), key(1));
		assert.equal(lineThrough(tree, 40), key(2));
		// Shared by all of them: the newest message decides.
		assert.equal(lineThrough(tree, 10), key(2));
		assert.equal(lineThrough(tree, 99), undefined);
	});

	it("reads the same whatever order the lines come in", () => {
		const lines = [line(1, [10, 20]), line(2, [40], [1, 15]), line(3, [50], [2, 15])];
		const shape = (tree: ReturnType<typeof treeOf>) =>
			[...tree.nodes.values()]
				.map(({ turn: { entry }, children }) => [entry, children.map((child) => child.turn.entry)])
				.sort();
		assert.deepEqual(shape(treeOf([...lines].reverse())), shape(treeOf(lines)));
	});
});

it("uses whole words for a long opening and leaves short names alone", () => {
	const prefix = "Back from the digging branch (n1). `head -n 1 stock.csv`";
	assert.equal(openingWords(`${prefix} printed three`), `${prefix}…`);
	assert.equal(openingWords(prefix), prefix);
	assert.equal(openingWords("😊".repeat(32)), `${"😊".repeat(29)}…`);
});
