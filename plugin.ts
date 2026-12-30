// The maker of the plugin's names, importing nothing of the plugin's so that no file declaring a name makes a cycle.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of the plugin's names. */
export const treePlugin = plugin("janbam.sessiontree");
