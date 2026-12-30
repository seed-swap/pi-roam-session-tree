// A letter at the destination, a link to it at the call. Only a committed move can supply that link.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Link } from "@earendil-works/elanor-react";
import type { RequestId, SessionId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { type EntryRecord, ErrorLine, useHeld, useMessages, useRequest } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, type ItemCall, TranscriptEntryLink } from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./cards.module.css";
import { SessionTree } from "./contract.ts";
import { messages } from "./messages.ts";
import { type HeldTree, LINES, useGoTo } from "./moves.ts";
import { type Letter, SELF_LABEL } from "./transition.ts";
import { cardsLeft } from "./tree.ts";

/** Keep the plugin's quotes plain and separate from the model's Markdown, even if it imitates the separator. */
export function Arrival({ entry, committed, session, conversation }: EntryRendererProps<Letter>) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionTree, { session }, LINES);
	const { from, message } = entry.data;
	const input = committed?.model?.[0];
	const body =
		input?.role === "user" && typeof input.content !== "string" ? saidParts(input.content, committed)[0] : undefined;
	const extra = body?.type === "text" ? body.text.slice(0, -SELF_LABEL.length - message.length) : undefined;
	return (
		<div className={styles.letter}>
			<strong>{t("letter")}</strong>
			<div>{t("arrived", from)}</div>
			<Markdown text={message} />
			{hold.kind === "ready"
				? cardsLeft(hold.held.data.lines, from, conversation).map((card) => (
						<StillOpen key={card.request} session={session} {...card} />
					))
				: null}
			{extra ? (
				<details>
					<summary>{t("read")}</summary>
					<div className={styles.extra}>{extra}</div>
				</details>
			) : null}
		</div>
	);
}

/**
 * A card nobody sees any more, while it waits for an answer. It opens beside the transcript and no version is switched,
 * so the answer comes to where Pi works now.
 */
function StillOpen({
	session,
	conversation,
	entry,
	request,
}: {
	session: SessionId;
	conversation: ConversationKey;
	entry: number;
	request: string;
}) {
	const { t } = useMessages(messages);
	const { shown } = useRequest(request as RequestId);
	if (!shown?.available || shown.outcome !== null) return null;
	return (
		<div>
			{t("open")}{" "}
			<TranscriptEntryLink session={session} conversation={conversation} entry={entry as EntryRecord["id"]}>
				{(href) => <Link href={href}>{shown.description}</Link>}
			</TranscriptEntryLink>
		</div>
	);
}

/** Link the call to the actual destination, not a possibly reused checkpoint name. */
export function Departure({ call }: { call: ItemCall }) {
	const { t } = useMessages(messages);
	const hold = useHeld(SessionTree, { session: call.session }, LINES);
	const detail = call.details;
	if (hold.kind !== "ready" || !detail || typeof detail !== "object" || !("conversation" in detail)) return null;
	const line = hold.held.data.lines.find((l) => l.conversation === detail.conversation);
	const first = line?.turns[0];
	if (!line || !first) return null;
	return (
		<>
			{" "}
			{detail.missing === true ? <div>{t("missing")}</div> : null}
			<Go session={call.session} tree={hold.held} line={line.conversation} entry={first.entry} to={detail.to} />
		</>
	);
}

/** Follow the same permission, refusal and reveal path as a version switch. */
function Go({
	session,
	tree,
	line,
	entry,
	to,
}: {
	session: SessionId;
	tree: HeldTree;
	line: ConversationKey;
	entry: number;
	to: unknown;
}) {
	const { t } = useMessages(messages);
	const { goTo, pending, error } = useGoTo(session, tree);
	return (
		<>
			<button
				type="button"
				className={styles.go}
				disabled={pending || !tree.can.configure}
				onClick={() => goTo(line, entry)}
			>
				{typeof to === "number" ? t("went", to) : t("fresh")}
			</button>
			<ErrorLine text={error} />
		</>
	);
}
