// At each sent message: its versions, one press apart, and Edit on the reader's own.

import { IconButton, Message } from "@earendil-works/elanor-react";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	EditIcon,
	ErrorLine,
	useHeld,
	useMe,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type MessageActionsProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ReactNode } from "react";
import { SessionTree, type Turn } from "./contract.ts";
import { TreePane } from "./contract.web.ts";
import { useEditMessage } from "./edit-sheet.tsx";
import styles from "./message-actions.module.css";
import { messages } from "./messages.ts";
import { type HeldTree, LINES, treeFor, useGoTo, useLeaveAddress } from "./moves.ts";
import { lineThrough, versionsOf } from "./tree.ts";

/** The actions of a sent message; nothing for one that is no point of the tree. */
export function SentMessageActions(props: MessageActionsProps) {
	const { session, entry } = props;
	const hold = useHeld(SessionTree, { session }, LINES);
	const me = useMe();
	// An extra at every message: where the tree can't be had, each stands as it did without it, and says nothing.
	if (hold.kind !== "ready") return null;
	const { held } = hold;
	const versions = versionsOf(treeFor(held.data.lines), entry.id);
	if (versions.length === 0) return null;
	const author = inputAuthor(entry);
	const own = me?.kind === "person" && author?.kind === "person" && author.person === me.person;
	const edit = own && held.can.configure !== undefined ? <Edit {...props} /> : null;
	if (versions.length > 1) return <Versions {...{ edit, held, session, versions }} entry={entry.id} />;
	return edit === null ? null : <Message.Actions className={styles.actions}>{edit}</Message.Actions>;
}

/** Edit: opens the message in the edit sheet. */
function Edit({ session, conversation, entry }: MessageActionsProps) {
	const { t } = useMessages(messages);
	const edit = useEditMessage();
	const leaveAddress = useLeaveAddress(session);
	return (
		<IconButton
			aria-label={t("edit")}
			className={styles.control}
			data-session-tree-edit=""
			onClick={() => {
				// Now, not at the send: the open sheet is a history step of its own, and closing it would bring the address back.
				leaveAddress();
				edit(session, conversation, entry);
			}}
		>
			<EditIcon />
		</IconButton>
	);
}

/**
 * Which of its versions message `entry` is, the one before and the one after a press away, and the whole tree behind
 * the number. Its own component: it follows the session's status, which no message without versions should.
 */
function Versions(props: {
	readonly session: MessageActionsProps["session"];
	readonly held: HeldTree;
	readonly versions: readonly Turn[];
	readonly entry: number;
	readonly edit: ReactNode;
}) {
	const { t } = useMessages(messages);
	const { session, held, versions, entry, edit } = props;
	const { goTo, pending, error } = useGoTo(session, held);
	const side = useSessionSide();
	const at = versions.findIndex((turn) => turn.entry === entry);
	const step = (to: Turn | undefined, label: string, Icon: typeof ChevronLeftIcon) => (
		<IconButton
			aria-label={label}
			className={styles.control}
			disabled={to === undefined || pending || held.can.configure === undefined}
			// Every message of the tree lies on a line.
			onClick={() => to !== undefined && goTo(lineThrough(treeFor(held.data.lines), to.entry)!, to.entry)}
		>
			<Icon />
		</IconButton>
	);
	return (
		<>
			<Message.Actions className={styles.actions}>
				{edit}
				{step(versions[at - 1], t("older"), ChevronLeftIcon)}
				<button
					aria-label={t("versionOf", at + 1, versions.length)}
					className={styles.count}
					data-session-tree-count=""
					disabled={side === undefined}
					onClick={() => side?.open(TreePane)}
					type="button"
				>
					{at + 1}/{versions.length}
				</button>
				{step(versions[at + 1], t("newer"), ChevronRightIcon)}
			</Message.Actions>
			{error === undefined ? null : (
				<Message.Footer>
					<ErrorLine text={error} />
				</Message.Footer>
			)}
		</>
	);
}
