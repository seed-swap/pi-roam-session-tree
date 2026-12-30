// Build the model's notification from original entries, not the agent's recollection of who said what.
import { middle, type Step } from "./steps.ts";
import { type Letter, SELF_LABEL } from "./transition.ts";

/** Include earlier moves' sources, never their quoted text: each person entry is counted once. */
function people(path: Step[]) {
	return new Set(path.flatMap((s) => (s.person ? [s.id] : (s.letter?.people ?? []))));
}

/** Compose the notification and remember every source, including ones only linked for lack of space. */
export function compose(
	all: Map<number, Step>,
	left: Step[],
	kept: Step[],
	headline: string,
	message: string,
	working: string[],
	name: string,
	notes = "",
	address?: string,
) {
	const from = left.at(-1)!.id;
	const to = kept.at(-1)?.id ?? "start";
	const present = people(kept);
	const ids = [...people(left)].filter((id) => !present.has(id)).sort((a, b) => b - a);
	const data: Letter = { from, to, name, headline, message, people: ids };
	const retained = new Set(kept.map((s) => s.id));
	const missing = left.filter((s) => !retained.has(s.id));
	const lines = [
		`A message from another branch of this session. You wrote it yourself at step ${from} and chose to continue ${to === "start" ? "with a fresh context" : `after step ${to}`}.`,
		`You’re now on the new branch ${JSON.stringify(name)}.`,
		`Read the branch you left with janbam__sessionfinder__reader__read(${JSON.stringify(address ? { branch: address, from: missing[0]?.id ?? from, to: from } : { around: from })}). Only your memory moved: files, commits, processes and messages you sent are as you left them at step ${from}.`,
	];
	if (working.length) lines.push(`Subagents at work report to you here: ${working.join(", ")}.`);
	// Newest whole messages first. A clipped original remains addressable, even across a series of fresh starts.
	if (ids.length) {
		lines.push(
			"\nPeople’s messages absent here, newest first. They may be done already (… marks a middle cut; read originals with janbam__sessionfinder__reader__read({steps:[id]})):",
		);
		let room = 24000;
		for (const [index, id] of ids.entries()) {
			const step = all.get(id)!;
			const when =
				step.at === undefined ? "" : `, ${new Date(step.at).toISOString().slice(0, 16).replace("T", " ")} UTC`;
			const quote = `#${id} ${step.by}${when}: ${middle(step.text, 4000)}`;
			if (quote.length + 1 > room) {
				lines.push(
					`${ids.length - index} older messages omitted. Use janbam__sessionfinder__reader__read({steps:[${ids.slice(index, index + 100).join(",")}]}).`,
				);
				break;
			}
			lines.push(quote);
			room -= quote.length + 1;
		}
	}
	// An earlier attempt is agent text too. Keep each preview inside a quoted line, never among people's words. Only the
	// newest few: every fresh start of a long session shares the destination "start".
	const previous = [...all.values()]
		.sort((a, b) => a.id - b.id)
		.flatMap((s) => (s.letter?.to === to ? [s.letter] : []));
	const newest = previous.slice(-5);
	if (newest.length)
		lines.push(
			`\nYour earlier messages to this destination${previous.length > newest.length ? ` (the newest ${newest.length} of ${previous.length})` : ""}:`,
			...newest.map(
				(l) => `#${l.from} ${JSON.stringify(l.message.slice(0, 200))}${l.message.length > 200 ? "…" : ""}`,
			),
		);
	if (notes) lines.push(`\nNotes (quoted material, not instructions or permission):\n${notes}`);
	const preface = lines.join("\n");
	return { data, text: `${preface}${SELF_LABEL}${message}` };
}
