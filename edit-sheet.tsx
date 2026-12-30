// A sent message to say again in other words: the session's own composer in a sheet, holding the message as it was sent.
// Nothing changes until Send, and closing the sheet changes nothing. A page hold draws it, not the message it was opened
// from: Send makes another version the one shown, which takes that message off the screen with everything it drew.

import { Text } from "@earendil-works/elanor-react";
import type { JsonValue, SessionId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	type EntryRecord,
	SheetFrame,
	slotOf,
	useHeld,
	useHost,
	useMessages,
	usePageSlot,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import { useDialog } from "@earendil-works/pi-roam/v1/web/kit";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	Composer,
	type ComposerHandle,
	type ComposerPart,
	type ComposerProps,
	type ComposerSegment,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type RefObject, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef } from "react";
import { SessionTree } from "./contract.ts";
import styles from "./edit-sheet.module.css";
import { messages } from "./messages.ts";
import { treeWeb } from "./web-plugin.ts";

/** A message to edit: where it is, and what it said. */
type Editing = {
	readonly session: SessionId;
	/** The line it was shown on. */
	readonly conversation: ConversationKey;
	readonly entry: number;
	readonly said: readonly ComposerSegment[];
};

/** The message the sheet is open for. */
const EditingSlot = treeWeb.pageSlot<Editing | undefined>("editing", { initial: undefined });

/** Opens the edit sheet for committed message `entry`, shown on line `conversation`: one function for the page's life. */
export function useEditMessage(): (session: SessionId, conversation: ConversationKey, entry: EntryRecord) => void {
	const host = useHost();
	return useCallback(
		(session, conversation, entry) => {
			slotOf(host, EditingSlot).set({ session, conversation, entry: entry.id, said: saidIn(entry) });
		},
		[host],
	);
}

/** The edit sheet a message asked for (a page hold of the web facet). */
export function EditHold() {
	const [editing, setEditing] = usePageSlot(EditingSlot);
	const nowhere = useRef<HTMLSpanElement>(null);
	useLayoutEffect(() => {
		if (editing === undefined) return;
		const before = document.activeElement;
		return () => {
			// The composer of the version shown now takes the focus by itself, but not on a touch screen, where it would
			// bring up the keyboard.
			if (document.activeElement?.closest("[data-composer-field]")) return;
			// Back to the message's Edit. A dialog whose opener is gone, as after a send, puts the focus on any control
			// still there, with a ring around it: better on nothing.
			if (before instanceof HTMLElement && before.isConnected) before.focus();
			else nowhere.current?.focus();
		};
	}, [editing]);
	return (
		<>
			<span ref={nowhere} tabIndex={-1} />
			{editing === undefined ? null : (
				<EditSheet {...editing} key={editing.entry} onClose={() => setEditing(undefined)} />
			)}
		</>
	);
}

/** The composer's parts that belong to a message, without the session's own rows under it. */
const SLOTS: readonly ComposerPart["slot"][] = ["controls", "attach", "suggestions"];
const NO_READ = [] as const;
const ACTIVITY = ["activity"] as const;

/**
 * The last send of a message's new words that isn't known to have arrived, by the message's draft: `out` while its answer
 * is awaited. The same words sent again go under the same `request`, so a message whose answer was lost is said once.
 */
type Attempt = { readonly request: string; readonly parts: string; readonly out: boolean };

/** Each message's `Attempt`: of the page, as a sheet may be closed and opened again while one is out. */
const AttemptSlot = treeWeb.pageSlot<Attempt | undefined>("attempt", { initial: undefined });

function EditSheet({ session, conversation, entry, said, onClose }: Editing & { readonly onClose: () => void }) {
	const { t } = useMessages(messages);
	const { sheet, open } = useDialog(onClose);
	const hold = useHeld(SessionTree, { session }, NO_READ);
	const moves = hold.kind === "ready" ? hold.held.can.configure : undefined;
	// The sheet can outlive a switch. Edit its original message but stop only the line shown at Send.
	const shown = useMainConversation(session);
	const row = useWorkspace(session, ACTIVITY);
	const working = row.kind === "ready" && row.held.data.activity.attention === "working";
	const draft = `edit/${session}/${entry}`;
	const attempt = slotOf(useHost(), AttemptSlot, draft);
	const [{ out } = NOTHING_OUT] = usePageSlot(AttemptSlot, draft);
	const where = useMemo(() => ({ workspace: session, session, conversation }), [session, conversation]);
	const content = useRef<HTMLDivElement>(null);

	const send: ComposerProps["send"] = async (sent, _how, ctx) => {
		if (shown.kind !== "ready") throw new Error(t("changed"));
		const last = attempt.read();
		// One at a time: two would each make a version, and the first to arrive would close the sheet on the other.
		if (last?.out) throw new Error(t("oneAtATime"));
		const parts = JSON.stringify(sent);
		const request = last?.parts === parts ? last.request : crypto.randomUUID();
		attempt.set({ request, parts, out: true });
		try {
			// A right taken back while the sheet was open: the worker says so, and the composer gives the words back.
			await moves!.resend({ from: shown.main, conversation, entry, parts: [...sent], requestId: request }, ctx);
		} catch (error) {
			attempt.set({ request, parts, out: false });
			throw error;
		}
		attempt.remove();
	};
	// Closed by the arrival itself, so that a sheet opened again meanwhile closes too: its message left the screen. Not
	// over words written since.
	const wasOut = useRef(out);
	useEffect(() => {
		if (wasOut.current && attempt.read() === undefined && isEmpty(content.current)) sheet.close();
		wasOut.current = out;
	}, [out, attempt, sheet]);

	if (!open || moves === undefined) return null;
	return (
		<SheetFrame onClose={() => sheet.close()} title={t("editTitle")}>
			<div className={styles.sheet} data-session-tree-edit-sheet="" ref={content}>
				<Text className={styles.note}>{t(out ? "sending" : working ? "editWorking" : "editNote")}</Text>
				<Prefilled content={content} draft={draft} out={out} said={said} send={send} where={where} />
			</div>
		</SheetFrame>
	);
}

/**
 * The composer in the sheet's `content`, opening with the message as it was sent (`said`) in an empty field alone:
 * anything else there was written over it, before the sheet was closed, by accident or by a swipe on a tablet, or before
 * the page was loaded again. Nothing goes in while its new words are `out`: they may come back.
 */
function Prefilled({
	said,
	out,
	content,
	...props
}: Pick<ComposerProps, "draft" | "send" | "where"> &
	Pick<Editing, "said"> & { readonly out: boolean; readonly content: RefObject<HTMLElement | null> }) {
	const composer = useRef<ComposerHandle>(null);
	const begin = useEffectEvent(() => {
		if (!out && isEmpty(content.current)) composer.current?.insert(said);
	});
	useEffect(() => begin(), []);
	return <Composer {...props} ref={composer} slots={SLOTS} />;
}

/** No send awaited. */
const NOTHING_OUT = { out: false } as const;

/** Whether nothing is written in the composer inside `element` (Elanor marks its empty field). */
function isEmpty(element: HTMLElement | null): boolean {
	return element?.querySelector("[data-message][data-empty]") != null;
}

/** What message `entry` said, as the composer holds it: its words, and its mentions as chips where they stood. */
function saidIn(entry: EntryRecord): ComposerSegment[] {
	const message = entry.model?.[0];
	const parts = message?.role === "user" && typeof message.content !== "string" ? message.content : [];
	const text = saidParts(parts, entry)
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n");
	const segments: ComposerSegment[] = [];
	let from = 0;
	for (const { type, subject, label, at, end } of inputMentions(entry)) {
		// Only where its words still stand as the send placed them; else they stay words.
		if (at < from || text.slice(at, end) !== `@${label}`) continue;
		if (at > from) segments.push(text.slice(from, at));
		// Cast: a stored subject is the JSON its type's schema took at the send.
		segments.push({ kind: "mention", id: crypto.randomUUID(), label, type, subject: subject as JsonValue });
		from = end;
	}
	if (from < text.length) segments.push(text.slice(from));
	return segments;
}
