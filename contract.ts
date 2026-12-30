// What a session's tree is to every facet: its lines, and the two moves a person makes in it. Data only.
//
// Nothing here is stored by this plugin. Durable already keeps every conversation, where it left another one, and every
// message; the tree is read from that. So removing the plugin loses nothing, and another tree can take over any time.

import {
	arr,
	EpochMs,
	int,
	method,
	obj,
	opt,
	PersonId,
	Session,
	SessionId,
	type Static,
	str,
	whileFollowed,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { SendPart } from "@earendil-works/pi-roam/v1/sessions";
import { treePlugin } from "./plugin.ts";

export { openingWords } from "janbam-notes/addresses";

/** How much of a message the tree carries: one line of a list. The whole message is its transcript entry. */
export const TURN_TEXT_MAX = 160;

/** How much of an assistant step the tree carries: every step of the session goes to every open transcript. */
export const STEP_TEXT_MAX = 60;

/** A transcript entry's id: rising over the whole session, so a later message always has the higher one. */
export const TurnEntry = int({ min: 1 });

/** One message somebody sent to the agent: a point of the tree. */
export const Turn = obj({
	entry: TurnEntry,
	/** Who said it, by name; `person` for a person, absent for another agent or a plugin. */
	by: str(),
	person: opt(PersonId),
	/** Its first words, at most `TURN_TEXT_MAX` characters. */
	text: str(),
	at: opt(EpochMs),
	/** A letter names the step that sent it. A stretch counts the assistant steps it represents. */
	from: opt(TurnEntry),
	name: opt(str()),
	after: opt(TurnEntry),
	headline: opt(str()),
	count: opt(int()),
});
/** One message somebody sent to the agent (see `Turn`). */
export type Turn = Static<typeof Turn>;

/** One assistant step: only its place and first words, as few of the thousands ever become points of the tree. */
export const StepPreview = obj({ entry: TurnEntry, text: str(), at: opt(EpochMs) });
/** One assistant step (see `StepPreview`). */
export type StepPreview = Static<typeof StepPreview>;

/** A card Pi raised for a person, by its entry. Whether it is still open is the request's own to say. */
export const Raised = obj({ entry: TurnEntry, request: str() });
/** A card Pi raised (see `Raised`). */
export type Raised = Static<typeof Raised>;

/**
 * One line of the session: a conversation nobody's task owns (never a subagent's), from where it left another line to
 * its newest message.
 */
export const Line = obj({
	conversation: ConversationKey,
	/** First-message edit, with no inherited prefix. */
	source: opt(ConversationKey),
	/** The line it left, and the last entry the two share; absent for a line that began from nothing. */
	left: opt(obj({ conversation: ConversationKey, after: TurnEntry })),
	/** What was said on it since, oldest first. */
	turns: arr(Turn),
	/** Assistant previews, promoted to points only where a version actually branches. */
	steps: arr(StepPreview),
	/** Questions and other requests to people. Their cards stay on this line when Pi leaves it. */
	cards: arr(Raised),
	/** Only successful checkpoint calls, linked to the assistant step, ordered by result entry. */
	checkpoints: arr(obj({ entry: TurnEntry, step: TurnEntry, name: str() })),
	/** Inputs without a readable preview count for branch numbering, never for version switching. */
	inputs: arr(obj({ entry: TurnEntry })),
});
/** One line of the session (see `Line`). */
export type Line = Static<typeof Line>;

/**
 * A session's tree, served by the session's own worker to whoever may read its transcript. Moving in it takes the same
 * right as choosing the session's model (Configure on its agent).
 */
export const SessionTree = treePlugin.remote("tree", {
	version: 2,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { lines: whileFollowed(arr(Line)) },
	methods: {
		/**
		 * Says `parts` in place of the caller's own message `entry` of line `conversation`: on a new line that leaves right
		 * before that message, on the model used now, which becomes the session's main one once the message is on it. The
		 * line left stays as it is; a run on the line shown is stopped, since nobody would see it go on. Refused, everything
		 * is as before. The same `requestId` again answers the same new line.
		 */
		resend: method(
			obj({
				from: ConversationKey,
				conversation: ConversationKey,
				entry: TurnEntry,
				// As the composer sends them (`AgentConversation.submit`), which checks them again.
				parts: arr(SendPart, { min: 1, max: 1_000 }),
				requestId: str({ min: 1, max: 200 }),
			}),
			obj({ conversation: ConversationKey }),
		),
		/** Makes line `conversation` the session's main one, on the model used now. Refused while the agent works. */
		show: method(obj({ from: ConversationKey, conversation: ConversationKey, requestId: str({ min: 1, max: 200 }) })),
	},
	// Named as the agent thing's own, so a person's rights there decide here too.
	ticks: {
		read: { gives: ["lines"] },
		configure: { gives: ["resend", "show"] },
	},
});
