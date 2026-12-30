// A table of contents first. A folded chapter costs no requests for note text or DOM rows for its steps.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Field, Input, TextArea } from "@earendil-works/elanor-react";
import { ErrorLine, useAction } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { Chapter, Detail } from "janbam-notes/contract";
import { NotesTab } from "janbam-notes/web";
import { useEffect, useState } from "react";
import styles from "./book.module.css";
import type { Chapters } from "./chapters.ts";
import type { useGoTo } from "./moves.ts";

/** The viewer controls detail and folds. A tap on a heading never changes the shared main line. */
type Props = { book: Chapters; move: ReturnType<typeof useGoTo>; configure: boolean };
/** The overview stays short even when a session has thousands of assistant steps. */
export function Book({ take, ...props }: Props & { take: () => void }) {
	return (
		<ol
			onKeyDown={take}
			onWheel={take}
			onPointerDown={take}
			className={styles.book}
			aria-label="Branches"
			data-tree-book=""
		>
			{props.book.rows.map((row) => (
				<Section key={row.line.conversation} row={row} {...props} />
			))}
		</ol>
	);
}
/** Stay mounted once opened: folding a chapter over a draft must not discard it. */
function Section({ book, row, move, configure }: Props & { row: Chapters["rows"][number] }) {
	const { line, branch, address, color, name, origin } = row;
	const shown = move.shown === line.conversation;
	const [expanded, toggle] = useState<boolean>();
	const open = expanded ?? shown;
	const [zoom, focus] = useState("Result");
	const side = useSessionSide();
	const result = branch?.result;
	const later = result
		? line.steps.filter((s) =>
				result.editedAt !== undefined && s.at !== undefined ? s.at > result.editedAt : s.entry > result.entry,
			).length
		: 0;
	const disabled = move.pending || (!shown && !configure);
	const go = (entry: number) => move.goTo(line.conversation, entry);
	const steps: { entry: number; text: string; by?: string; headline?: string }[] = open
		? [...line.turns, ...line.steps].sort((a, b) => a.entry - b.entry)
		: [];
	const notes = new Set(steps.flatMap((s) => book.marks?.get(s.entry) ?? []));
	if (result) notes.add(result.note);
	return (
		<li
			className={styles.chapter}
			data-shown={shown || undefined}
			style={{
				borderInlineStartColor: color,
				marginInlineStart: `${Math.min(3, address.split(".").length - 1) * 8}px`,
			}}
		>
			<button
				type="button"
				className={styles.heading}
				aria-expanded={open}
				aria-current={shown ? "location" : undefined}
				onClick={() => toggle(!open)}
			>
				<span className={styles.title}>
					<strong style={{ color }}>{address}</strong>
					<strong>{name}</strong>
					<span aria-hidden="true">{open ? "−" : "+"}</span>
				</span>
				<span className={styles.meta}>
					{shown ? <strong>Shown · </strong> : null}
					{origin} · {line.steps.length} Pi {line.steps.length === 1 ? "step" : "steps"}
					{later ? ` · ${later} after result` : ""}
				</span>
				{result ? <span className={styles.outcome}>{result.headline}</span> : null}
			</button>
			<div hidden={!open} className={styles.inside}>
				<div className={styles.bar}>
					{!shown ? (
						<Button disabled={disabled} hierarchy="secondary" onClick={() => move.goTo(line.conversation)}>
							Show branch
						</Button>
					) : null}
					{[...notes].map((note) => (
						<button
							type="button"
							className={styles.link}
							key={note}
							disabled={!side}
							onClick={() => side?.open(NotesTab, note)}
						>
							{note}
						</button>
					))}
				</div>
				<div className={styles.tabs}>
					{["Result", "Messages", "Steps"].map((level) => (
						<button key={level} type="button" aria-pressed={zoom === level} onClick={() => focus(level)}>
							{level}
						</button>
					))}
				</div>
				<div hidden={zoom !== "Result"}>
					{branch && book.ref ? (
						<Outcome book={book} branch={branch} open={open && zoom === "Result"} />
					) : book.ref ? (
						<Button hierarchy="secondary" onClick={book.refresh}>
							Refresh notes
						</Button>
					) : (
						<span className={styles.meta}>Notes unavailable</span>
					)}
				</div>
				{open && zoom !== "Result" ? (
					<ol className={styles.entries}>
						{(zoom === "Steps" ? steps : line.turns).map((s) => {
							const marks = line.checkpoints.filter((c) => c.step === s.entry);
							return (
								<li key={s.entry}>
									<button type="button" disabled={disabled} onClick={() => go(s.entry)}>
										<span className={styles.meta}>
											{s.entry} · {s.by ?? "Pi"}
											{book.marks?.get(s.entry)?.map((n) => ` · ${n}`)}
										</span>
										{marks.map((c) => (
											<strong key={c.entry}>⚑ {c.name} </strong>
										))}
										{s.headline ?? s.text}
									</button>
								</li>
							);
						})}
					</ol>
				) : null}
			</div>
		</li>
	);
}
/** Keep both bases and their original words, even if an agent publishes a newer result mid-edit. */
type Words = { name: string; headline: string; text: string };
/** Full text and old versions are fetched only on demand. A late read cannot overwrite an edit. */
function Outcome({ book, branch, open }: { book: Chapters; branch: Chapter; open: boolean }) {
	const { ref, session } = book;
	const { run, pending, error } = useAction();
	const { overlap } = useAction();
	const [history, show] = useState<Detail>();
	const [draft, write] = useState<{ base: number; names: number; original: Words; words: Words }>();
	const note = branch.result?.note;
	const base = branch.result?.version ?? 0;
	const [failure, fail] = useState<string>();
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new result version needs a new history.
	useEffect(() => {
		if (!open || !note || !ref) return;
		let keep = true;
		void overlap((ctx) => ref.open({ note }, ctx)).then((result) => {
			if (!keep) return;
			if (result.kind === "done" && result.value) {
				show(result.value);
				fail(undefined);
			} else fail(result.kind === "done" ? "Result unavailable" : result.error);
		});
		return () => {
			keep = false;
		};
	}, [open, note, base, ref, overlap]);
	const versions = history?.note === note ? history?.versions : undefined;
	const current = versions?.find((v) => v.version === base);
	const original = { name: branch.name, headline: branch.result?.headline ?? "", text: current?.text ?? "" };
	if (draft) {
		const { words } = draft;
		// Show the competing words before accepting an explicit retry against their exact bases.
		const changed = base !== draft.base || branch.names.length !== draft.names;
		const loading = !!note && !current;
		const change = Object.fromEntries(
			Object.entries(words).filter(([key, value]) => draft.original[key as keyof Words] !== value),
		);
		return (
			<form
				className={styles.form}
				onSubmit={(event) => {
					event.preventDefault();
					if (loading || (changed && !(event.nativeEvent as SubmitEvent).submitter?.hasAttribute("data-confirm")))
						return;
					void run((ctx) =>
						ref!.describe(
							{ session, conversation: branch.conversation, base, names: branch.names.length, change },
							ctx,
						),
					).then((result) => {
						if (result.kind === "done") write(undefined);
						book.refresh();
					});
				}}
			>
				<ErrorLine text={error} />
				{changed ? (
					<div role="alert" data-tree-conflict="">
						<strong>Changed since you started · {branch.name}</strong>
						<p>{original.headline}</p>
						{loading ? (failure ?? "Loading…") : <div style={{ whiteSpace: "pre-wrap" }}>{original.text}</div>}
						<p>Saving replaces only the fields you edited.</p>
					</div>
				) : null}
				<Field.Root disabled={pending}>
					<Field.Label>Branch name</Field.Label>
					<Input
						required
						maxLength={60}
						value={words.name}
						onValueChange={(name) => write({ ...draft, words: { ...words, name } })}
					/>
				</Field.Root>
				<Field.Root disabled={pending}>
					<Field.Label>Headline</Field.Label>
					<Input
						required={!!words.text || !!draft.base}
						maxLength={140}
						value={words.headline}
						onValueChange={(headline) => write({ ...draft, words: { ...words, headline } })}
					/>
				</Field.Root>
				<Field.Root disabled={pending}>
					<Field.Label>Message · Markdown</Field.Label>
					<TextArea
						rows={8}
						value={words.text}
						onValueChange={(text) => write({ ...draft, words: { ...words, text } })}
					/>
				</Field.Root>
				<div className={styles.bar}>
					<Button
						key={changed ? "retry" : "save"}
						type="submit"
						data-tree-save=""
						data-confirm={changed ? "" : undefined}
						pending={pending}
						disabled={loading || !Object.keys(change).length}
					>
						{changed ? (base ? `Save over v${base}` : "Replace name") : "Save"}
					</Button>
					<Button type="button" hierarchy="secondary" disabled={pending} onClick={() => write(undefined)}>
						Cancel
					</Button>
				</div>
			</form>
		);
	}
	return (
		<>
			<div className={styles.bar}>
				{book.edit ? (
					<Button
						hierarchy="secondary"
						data-tree-edit=""
						disabled={!!note && !current}
						onClick={() => write({ base, names: branch.names.length, words: original, original })}
					>
						Edit branch
					</Button>
				) : null}
				{note ? (
					<span className={styles.meta}>
						{note} · v{base}
					</span>
				) : (
					<span className={styles.meta}>No result yet</span>
				)}
			</div>
			{note ? <ErrorLine text={failure} /> : null}
			{current?.text ? (
				<div className={styles.message}>
					<Markdown text={current.text} />
				</div>
			) : null}
			{branch.names.length > 1 || base > 1 ? (
				<details className={styles.history}>
					<summary data-tree-history="">Earlier versions</summary>
					{branch.names.slice(0, -1).map((name, i) => (
						<p key={`${name}:${i + 1}`}>
							Name {i + 1} · {name}
						</p>
					))}
					{versions
						?.filter((v) => v.version < base)
						.map((v) => (
							<details key={v.version}>
								<summary>
									v{v.version} · {v.author} · {v.headline}
								</summary>
								<div className={styles.message}>
									<Markdown text={v.text} />
								</div>
							</details>
						))}
				</details>
			) : null}
		</>
	);
}
