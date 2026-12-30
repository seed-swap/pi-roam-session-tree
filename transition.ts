// A letter travels as a plugin input. Only its structured IDs, never text in it, can vouch for a person's words.
import { arr, checkValue, int, obj, oneOf, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { drawnInput } from "@earendil-works/pi-roam/v1/harness";
import { Step } from "janbam-notes/contract";
import { treePlugin } from "./plugin.ts";

/** A successful move, kept on the destination entry (not the possibly refused tool call). */
export const TRANSITION = treePlugin.entry<Letter>("transition");
/** The two steps, the agent's own words and the original ids to look up again on a subsequent move. */
const Letter = obj({
	from: int(),
	name: opt(str()),
	receipt: opt(obj({ step: Step, first: int() })),
	to: union([int(), oneOf("start")]),
	headline: str(),
	message: str(),
	people: arr(int()),
});
/** What travels, besides the text shown to the model. */
export type Letter = Static<typeof Letter>;
/** Recognize only our own drawn notification. */
export function letterOf(entry: { kind: string; data?: unknown }): Letter | undefined {
	if (entry.kind !== TRANSITION.kind) return;
	const drawn = drawnInput(entry);
	if (
		drawn?.author.kind !== "plugin" ||
		drawn.author.plugin !== treePlugin.name ||
		checkValue(Letter, drawn.data) !== undefined
	)
		return;
	return drawn.data as Letter;
}

/** The last section is always the author's, even if it quotes the label itself. */
export const SELF_LABEL = "\n\nYour message to yourself:\n";
