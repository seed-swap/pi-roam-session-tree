// The session's tree beside its transcript: a row per message in the order they were said, the version shown a straight
// line, the others branching off it. A press goes to the message, on whichever version it is.

import { EmptyState } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type Command,
	ErrorLine,
	LanIcon,
	NotAvailable,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { TimeAgo } from "@earendil-works/pi-roam/v1/web/sessions";
import { type SideCommandsProps, type SidePartProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { NotesTab } from "janbam-notes/web";
import { type KeyboardEvent, memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import ui from "./book.module.css";
import { Book } from "./book.tsx";
import { useChapters } from "./chapters.ts";
import { SessionTree } from "./contract.ts";
import { type GraphRow, graphOf } from "./graph.ts";
import { messages } from "./messages.ts";
import { type HeldTree, LINES, treeFor, useGoTo } from "./moves.ts";
import { treePlugin } from "./plugin.ts";
import { lineThrough, treeOf } from "./tree.ts";
import styles from "./tree-pane.module.css";

/** Session tree: opens the pane, from the command menu. */
export const ShowTree: Command = {
	id: treePlugin.id("show"),
	title: messages.message("title"),
	icon: LanIcon,
};

/** The pane's command, in every view that has a place for the pane. */
export function TreeCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(ShowTree, () => open());
	return null;
}

/** The pane (see the file's head). */
export function TreePaneView({ session }: SidePartProps<undefined>) {
	const hold = useHeld(SessionTree, { session }, LINES);
	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <Rows key={session} held={hold.held} session={session} />;
	}
}

/** The mark and step are separate buttons: opening a note must never switch versions. */
function Rows({ session, held }: { readonly session: SessionId; readonly held: HeldTree }) {
	const { t } = useMessages(messages);
	const move = useGoTo(session, held);
	const { shown, goTo, pending, error } = move;
	const book = useChapters(session, held.data.lines);
	const { marks } = book;
	const [map, setMap] = useState(false);
	const side = useSessionSide();
	const tree = useMemo(
		() => (marks?.size ? treeOf(held.data.lines, marks) : treeFor(held.data.lines)),
		[held.data.lines, marks],
	);
	const graph = useMemo(() => (!map || shown === undefined ? undefined : graphOf(tree, shown)), [tree, shown, map]);
	const contents = useRef<HTMLDivElement>(null);
	const list = useRef<HTMLOListElement>(null);

	// Opens where the reader is: at the newest message of the version shown, as the transcript does. Rows still come in
	// after the first, such as those with notes, so it stays there until the reader takes over.
	const taken = useRef(false);
	const take = () => {
		taken.current = true;
	};
	useLayoutEffect(() => {
		if (taken.current || !shown || !book.rows.length) return;
		// Names and headlines can change row heights after the first paint. Stop following at the first gesture.
		if (!map) contents.current?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: "center" });
		if (graph)
			[...(list.current?.querySelectorAll("[data-session-tree-shown]") ?? [])]
				.at(-1)
				?.scrollIntoView({ block: "center" });
	}, [graph, map, book.rows, shown]);

	if (shown === undefined) return null;
	if (!book.rows.length)
		return (
			<EmptyState.Root>
				<EmptyState.Copy>
					<EmptyState.Title level={2}>{t("empty")}</EmptyState.Title>
					<EmptyState.Description>{t("emptyHint")}</EmptyState.Description>
				</EmptyState.Copy>
			</EmptyState.Root>
		);
	// Names only where they tell something: most sessions have one person in them.
	const named = graph && new Set(graph.rows.map(({ turn }) => turn.by)).size > 1;
	return (
		<div className={styles.pane}>
			<div className={ui.tabs}>
				<button
					type="button"
					aria-pressed={!map}
					onClick={() => {
						taken.current = false;
						setMap(false);
					}}
				>
					Contents · {book.rows.length}
				</button>
				<button
					type="button"
					aria-pressed={map}
					data-tree-graph=""
					onClick={() => {
						taken.current = false;
						setMap(true);
					}}
				>
					Graph
				</button>
			</div>
			<ErrorLine text={error} />
			<div ref={contents} hidden={map}>
				<Book take={take} book={book} move={move} configure={held.can.configure !== undefined} />
			</div>
			{graph ? (
				<ol
					aria-label={t("title")}
					className={styles.list}
					onKeyDown={(event) => {
						take();
						walk(event);
					}}
					onPointerDown={take}
					onWheel={take}
					ref={list}
				>
					{graph.rows.map((row) => {
						// A version nobody shows needs the right to show it.
						const chapter = book.at(row.turn.entry);
						const reachable = row.lane === 0 || held.can.configure !== undefined;
						return (
							<li key={row.turn.entry} className={styles.marked}>
								<button
									className={styles.row}
									data-session-tree-shown={row.lane === 0 ? "" : undefined}
									disabled={pending || !reachable}
									onClick={() =>
										goTo(row.lane === 0 ? shown! : lineThrough(tree, row.turn.entry)!, row.turn.entry)
									}
									type="button"
								>
									<Lanes lanes={graph.lanes} row={row} />
									<span className={styles.said}>
										{named ? <span className={styles.by}>{row.turn.by}</span> : null}
										{row.turn.count === undefined ? null : t("steps", row.turn.count)}
										{/* A letter mostly begins with the task. What the branch it came from found says more. */}
										{row.turn.from === undefined ? row.turn.text : row.turn.headline}
									</span>
									{chapter ? (
										<strong title={`${chapter.name} · ${chapter.origin}`} style={{ color: chapter.color }}>
											{chapter.address}
										</strong>
									) : null}
									{row.turn.at === undefined ? null : <TimeAgo at={row.turn.at} className={styles.time} />}
								</button>
								{row.turn.notes?.map((note) => (
									<button
										type="button"
										className={styles.note}
										key={note}
										disabled={!side}
										onClick={() => side?.open(NotesTab, note)}
									>
										{note}
									</button>
								))}
							</li>
						);
					})}
				</ol>
			) : null}
		</div>
	);
}

/** The arrow keys walk the messages, as in the terminal's `/tree`; Enter is the button's own. */
function walk(event: KeyboardEvent<HTMLOListElement>): void {
	const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
	if (step === 0) return;
	const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
	rows[rows.indexOf(document.activeElement as HTMLButtonElement) + step]?.focus();
	event.preventDefault();
}

/** A row's height and a lane's width, in pixels: a finger's height, so a tap never picks the neighbour. */
const ROW = 44;
const LANE = 14;
const MIDDLE = ROW / 2;
const across = (lane: number) => LANE / 2 + 3 + lane * LANE;

/** The lines beside a message and its dot, drawn per row so that rows meet at their edges without being measured. */
const Lanes = memo(function Lanes({ row, lanes }: { readonly row: GraphRow; readonly lanes: number }) {
	const { lane, above, below, forks } = row;
	const line = (at: number, path: string, part: string) => (
		<path className={styles.line} d={path} data-lane={at === 0 ? "shown" : undefined} key={`${part}${at}`} />
	);
	return (
		<svg aria-hidden="true" className={styles.lanes} height={ROW} width={across(lanes - 1) + LANE / 2 + 3}>
			{above.map((at) => line(at, `M${across(at)} 0V${MIDDLE}`, "above"))}
			{below.map((at) => line(at, `M${across(at)} ${MIDDLE}V${ROW}`, "below"))}
			{forks.map((at) =>
				line(
					at,
					`M${across(lane)} ${MIDDLE}C${across(lane)} ${ROW} ${across(at)} ${MIDDLE} ${across(at)} ${ROW}`,
					"fork",
				),
			)}
			<circle
				className={styles.dot}
				cx={across(lane)}
				cy={MIDDLE}
				data-lane={lane === 0 ? "shown" : undefined}
				r={4.5}
			/>
		</svg>
	);
});
