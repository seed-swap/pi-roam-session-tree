// Bring together the worker's immutable lines and the person's view of Notes. The graph and contents share the join.
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { addresses } from "janbam-notes/addresses";
import { type Chapter, Pane } from "janbam-notes/contract";
import { useEffect, useMemo, useState } from "react";
import { type Line, openingWords } from "./contract.ts";

/** A number always belongs to the line that wrote the message, even on the graph's shared trunk. */
export function contents(lines: readonly Line[], saved: Chapter[], title?: string) {
	const owners = new Map<number, ConversationKey>();
	const numbered = addresses(
		lines.map((line) => {
			let first: number | undefined;
			for (const group of [line.turns, line.steps, line.inputs]) {
				for (const { entry } of group) owners.set(entry, line.conversation);
				if (group[0]) first = Math.min(first ?? Infinity, group[0].entry);
			}
			return { ...line, first };
		}),
	);
	const rows = lines.flatMap((line) => {
		const id = numbered.get(line.conversation);
		if (!id) return [];
		const branch = saved.find((b) => b.conversation === line.conversation);
		const first = line.turns[0];
		const source = line.source ?? (first?.from && owners.get(first.from));
		const from = branch?.from ?? (source ? numbered.get(source)?.address : undefined);
		const after = branch?.after ?? first?.after ?? line.left?.after;
		const name =
			branch?.name ??
			(numbered.size === 1 ? title : undefined) ??
			first?.name ??
			(openingWords(first?.text ?? "") || `Branch ${id.address}`);
		const origin = after
			? `from step ${after}`
			: from
				? `fresh from ${from}`
				: id.address === "1"
					? "Beginning"
					: "Fresh start";
		return [
			{
				line,
				branch,
				name,
				origin,
				address: id.address,
				color: `var(--semantic-color-text-message-sender-${id.color + 1})`,
			},
		];
	});
	// Depth first like a book; children ten and eleven come after nine.
	rows.sort((a, b) => a.address.localeCompare(b.address, "en", { numeric: true }));
	const byKey = new Map(rows.map((r) => [r.line.conversation, r]));
	return { rows, at: (entry: number) => byKey.get(owners.get(entry)!) };
}
/** An open tree refreshes on transcript changes and after saves. Never keep results across a lost hold. */
export function useChapters(session: SessionId, lines: readonly Line[]) {
	const workspace = useWorkspace(session, ["info"] as const);
	const title = workspace.kind === "ready" ? workspace.held.data.info.name : undefined;
	const pane = useHeld(Pane, {}, []);
	const ref = pane.kind === "ready" ? pane.held.plain : undefined;
	const { overlap } = useAction();
	const [snapshot, set] = useState<{ rows: Chapter[]; edit: boolean; marks: Map<number, string[]> }>();
	const [refresh, repeat] = useState(0);
	const revision = lines.reduce((n, l) => n + l.steps.length + l.turns.length, 0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new step or save may change the notes.
	useEffect(() => {
		if (!ref) {
			set(undefined);
			return;
		}
		let current = true;
		void overlap(async (ctx) => {
			const [index, points] = await Promise.all([ref.chapters({ session }, ctx), ref.marks({ session }, ctx)]);
			const marks = new Map<number, string[]>();
			for (const { entry, note } of points) marks.set(entry, [...(marks.get(entry) ?? []), note]);
			return { ...index, marks };
		}).then((result) => {
			if (current) set(result.kind === "done" ? result.value : undefined);
		});
		return () => {
			current = false;
		};
	}, [ref, session, revision, refresh, overlap]);
	const book = ref ? snapshot : undefined;
	const index = useMemo(() => contents(lines, book?.rows ?? [], title), [lines, book, title]);
	return { ...index, session, ref, marks: book?.marks, edit: book?.edit, refresh: () => repeat((n) => n + 1) };
}
/** The two views use the same local snapshot and page authority. */
export type Chapters = ReturnType<typeof useChapters>;
