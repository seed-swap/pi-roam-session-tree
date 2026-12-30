// The tree's place on the page, so another part can open it.

import { treeWeb } from "./web-plugin.ts";

/** The session's tree beside its transcript. */
export const TreePane = treeWeb.sidePart<undefined>("tree");
