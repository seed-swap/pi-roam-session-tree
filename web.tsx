// The session tree on the page: at each sent message, in a pane beside the transcript, and the sheet a message is
// edited in.

// Needs our fork of Pi Roam: the message actions and revealing an entry. Upstream has no such module, so this facet fails to build there.
import "@earendil-works/pi-roam/v1/janbam-fork";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, command, componentOf, LanIcon, pageHold } from "@earendil-works/pi-roam/v1/web";
import {
	entryRenderer,
	MessageActions,
	SessionParts,
	sidePart,
	toolCard,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Arrival, Departure } from "./cards.tsx";
import { TreePane } from "./contract.web.ts";
import { EditHold } from "./edit-sheet.tsx";
import { SentMessageActions } from "./message-actions.tsx";
import { messages } from "./messages.ts";
import { TRANSITION } from "./transition.ts";
import { ShowTree, TreeCommands, TreePaneView } from "./tree-pane.tsx";

export default defineFacet((_host, self) => {
	entryRenderer(self, TRANSITION, Arrival);
	toolCard(self, "transition", { standalone: true, item: Departure });
	self.contribute(Components, [componentOf(MessageActions, SentMessageActions, { replaces: true })]);
	self.contribute(SessionParts, [
		sidePart({
			token: TreePane,
			title: messages.message("title"),
			icon: LanIcon,
			component: TreePaneView,
			commands: TreeCommands,
		}),
	]);
	command(self, ShowTree);
	pageHold(self, EditHold);
	self.contribute(Translations, messages.translations);
});
