// The session tree in a browser on Pi Roam's real server, with a mouse on a wide screen and with a finger on a phone:
// what a person sees when they edit a message, switch between versions and walk the tree. Skipped without
// `PI_ROAM_BROWSER_TESTS=1` and `CHROMIUM_BIN`.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { PartyMention } from "@earendil-works/pi-roam/v1/mentions";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { Pane } from "janbam-notes/contract";
import { PLUGINS, SAW, sessionWorld } from "./world.ts";

const SHEET = "[data-session-tree-edit-sheet]";
const FIELD = `${SHEET} [contenteditable]`;
const COUNT = "[data-session-tree-count]";
/** The session's own composer. */
const COMPOSER = "[data-composer-field] [contenteditable]";

/** The message in the transcript holding `text`, as an expression in the page. */
const message = (text: string) =>
	`[...document.querySelectorAll("[data-transcript-user]")].find((e) => e.textContent.includes(${JSON.stringify(text)}))`;
/** Presses `control` (an expression) as a person does, with a real click, which moves the focus too. */
async function press(browser: Page["browser"], control: string) {
	await browser.evaluate(
		`document.querySelector("#pressed")?.removeAttribute("id"); ${control}.id = "pressed"; void 0`,
	);
	await browser.click("#pressed");
}
/** Control `label` of the message holding `text`. */
const control = (text: string, label: string) => `${message(text)}.querySelector('[aria-label="${label}"]')`;

type Page = Awaited<ReturnType<typeof openPage>>;

/** Keeps what the page sends to the server from now on, until the page's `letGo()`: as on a line that hangs. */
const HOLD_BACK = `{
	const send = WebSocket.prototype.send;
	const kept = [];
	WebSocket.prototype.send = function (data) { kept.push(() => send.call(this, data)); };
	window.letGo = () => { WebSocket.prototype.send = send; for (const go of kept) go(); };
}`;

for (const [name, viewport] of [
	["on a wide screen", DESKTOP],
	["on a phone", PHONE],
] as const)
	describe(`the session tree ${name}`, { skip: BROWSER_SKIP }, () => {
		/** A page on a new session whose model answers from `script`; `run` gets both, and everything is closed after it. */
		async function withPage(
			script: readonly string[],
			run: (on: {
				browser: Page["browser"];
				world: Awaited<ReturnType<typeof sessionWorld>>;
				open(piece?: string): Promise<void>;
			}) => Promise<void>,
			withNotes = false,
		) {
			const page = await openPage(
				{
					plugins: withNotes ? [...PLUGINS, "node_modules/janbam-notes", "../session-search"] : PLUGINS,
					as: owner,
					viewport,
				},
				context,
			);
			try {
				// Notes needs a validated Finder policy before showing even the owner a list.
				if (withNotes) {
					await writeFile(
						join(page.server.dataDir, "janbam.sessionfinder.json"),
						JSON.stringify({ protected: [] }),
					);
					await (await page.server.host.registry(ServerRuntime, context)).value.config.reconcile(context);
				}
				const world = await sessionWorld(page.server, page.as, script);
				const open = (piece = "") => page.open(`/at/w/${world.session}${piece}?app=pi.coding.app`);
				await run({ browser: page.browser, world, open });
				assert.deepEqual(page.browser.errors, []);
			} finally {
				await page.close(context);
			}
		}

		it("edits a message only once it is sent, and shows the new version alone", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await world.say("first");
				const party = { kind: "person", person: world.jan.person } as const;
				await world.say([
					"ask ",
					{ kind: "mention", type: PartyMention.name, subject: party, label: "Jan" },
					" about it",
				]);
				const line = await world.main();
				// Opened from a search hit: the address names the very message that is about to leave the screen.
				await open(`/-/~c/${line}/~entry/${(await world.said("ask @Jan about it")).entry}`);
				await browser.wait(`${message("about it")}?.querySelector("[data-session-tree-edit]")`);
				await press(browser, control("about it", "Edit message"));
				await browser.wait(`document.querySelector('${FIELD}')?.textContent.includes("about it")`);
				await browser.type(FIELD, " today");

				// Closed by Back: nothing happened, and what was written is still there.
				await browser.back();
				await browser.wait(`document.querySelector("${SHEET}") === null`);
				assert.equal(await world.main(), line);
				await browser.wait(
					`document.activeElement === ${message("about it")}.querySelector("[data-session-tree-edit]")`,
				);
				await press(browser, control("about it", "Edit message"));
				await browser.wait(`document.querySelector('${FIELD}')?.textContent.includes("about it today")`);

				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(`${message("about it today")}?.querySelector("${COUNT}")?.textContent === "2/2"`);
				await browser.wait(`document.querySelector("${SHEET}") === null`);
				const made = await world.main();
				await browser.wait(`document.body.textContent.includes("${SAW[1]}")`);
				assert.deepEqual(await world.transcript(made), ["first", SAW[0], "ask @Jan about it today", SAW[1]]);
				assert.equal(await world.mentions(made, "ask @Jan about it today"), 1, "still a mention, not its words");
				// The version left is not opened beside it, or in front of it on a phone.
				assert.deepEqual(
					await browser.evaluate(
						`[...document.querySelectorAll("[data-transcript]")].map((e) => e.dataset.transcript)`,
					),
					[made],
				);
			});
		});

		it("sends one new message at a time, and closes over nothing written since", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await world.say("first");
				await open();
				await browser.wait(`${message("first")}?.querySelector("[data-session-tree-edit]")`);
				await press(browser, control("first", "Edit message"));
				const field = `document.querySelector('${FIELD}')?.textContent`;
				await browser.wait(`${field} === "first"`);
				await browser.type(FIELD, " one");
				await browser.evaluate(HOLD_BACK);
				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(
					`document.querySelector("${SHEET}").textContent.includes("Your new message is on its way")`,
				);

				// Closed and opened again meanwhile: the message isn't put in, its new words may come back.
				await browser.back();
				await browser.wait(`document.querySelector("${SHEET}") === null`);
				await press(browser, control("first", "Edit message"));
				await browser.wait(`document.querySelector('${FIELD}[data-empty]')`);
				await browser.type(FIELD, "second thoughts");
				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(`document.querySelector("${SHEET}").textContent.includes("Not sent")`);
				assert.equal(await browser.evaluate(field), "second thoughts", "given back");

				await browser.evaluate("letGo()");
				await browser.wait(`${message("first one")}?.querySelector("${COUNT}")?.textContent === "2/2"`);
				await browser.wait(
					`!document.querySelector("${SHEET}").textContent.includes("Your new message is on its way")`,
				);
				assert.equal(await browser.evaluate(field), "second thoughts", "still there to send");
				assert.equal((await world.lines((now) => now.length === 2)).length, 2);
				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(`${message("second thoughts")}?.querySelector("${COUNT}")?.textContent === "3/3"`);
				await browser.wait(`document.querySelector("${SHEET}") === null`);
			});
		});

		it("keeps what was written over a message through a page load, and starts from the message once it was sent", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await world.say("first");
				const edit = async (says: string) => {
					await browser.wait(`${message("first")}?.querySelector("[data-session-tree-edit]")`);
					await press(browser, control("first", "Edit message"));
					await browser.wait(`document.querySelector('${FIELD}')?.textContent === ${JSON.stringify(says)}`);
				};
				const old = await world.main();
				await open();
				await edit("first");
				await browser.type(FIELD, " draft");
				await open();
				await edit("first draft");
				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(`${message("first draft")}?.querySelector("${COUNT}")`);
				await browser.wait(`document.querySelector("${SHEET}") === null`);
				await world.show(old);
				await browser.wait(`${message("first draft")} === undefined`);
				await edit("first");
			});
		});

		it("brings a message back in front of its sender when another device showed another version first", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await world.say("first");
				const old = await world.main();
				const made = await world.resend("first", "instead", old);
				await world.show(old);
				await open();
				await browser.wait(message("first"));
				await browser.type(COMPOSER, "too late");
				await browser.evaluate(HOLD_BACK);
				await browser.click("[data-composer-send]");
				await browser.wait(`document.querySelector('${COMPOSER}[data-empty]')`);
				await world.show(made);
				await browser.evaluate("letGo()");
				await browser.wait(message("instead"));
				await browser.wait(`document.querySelector('${COMPOSER}')?.textContent === "too late"`);
				await browser.wait(`document.body.textContent.includes("this session shows another version now")`);
				for (const line of [old, made]) assert.ok(!(await world.transcript(line)).includes("too late"));
			});
		});

		it("delivers a waiting message after the edit, without also returning a draft", async () => {
			await withPage([SAW[0], callAnswer("bash", { command: "sleep 60" })], async ({ browser, world, open }) => {
				await world.say("first");
				await world.say("work", false);
				const old = await world.main();
				await open();
				await browser.wait(`${message("first")}?.querySelector("[data-session-tree-edit]")`);
				await browser.type(COMPOSER, "and then this");
				await browser.click("[data-composer-send]");
				await browser.wait(message("and then this"));
				await press(browser, control("first", "Edit message"));
				await browser.wait(`document.querySelector('${FIELD}')?.textContent === "first"`);
				await browser.type(FIELD, " again");
				await browser.click(`${SHEET} [data-composer-send]`);
				await browser.wait(`${message("first again")}?.querySelector("${COUNT}")?.textContent === "2/2"`);
				await browser.wait(`document.querySelector("${SHEET}") === null`);
				await browser.wait(`document.body.textContent.includes("${SAW[0]}")`);
				const words = await world.transcript(await world.main());
				assert.equal(words.filter((w) => w === "and then this").length, 1);
				assert.ok(!(await world.transcript(old)).includes("and then this"));
				await press(browser, control("first again", "Older version"));
				await browser.wait(`${message("first")}?.querySelector("${COUNT}")?.textContent === "1/2"`);
				assert.equal(await browser.evaluate(`document.querySelector('${COMPOSER}')?.textContent`), "");
			});
		});

		it("switches to another version and stays at the message, marked for a moment", async () => {
			const long = "A long answer. ".repeat(120);
			await withPage([long], async ({ browser, world, open }) => {
				for (let i = 1; i <= 8; i++) await world.say(`question ${i}`);
				const old = await world.main();
				await world.resend("question 3", "question 3, better", old);
				await open();
				await browser.wait(`${message("question 3, better")}?.querySelector("${COUNT}")`);
				const steps = (await browser.history()).urls.length;
				await press(browser, control("question 3, better", "Older version"));
				// Five questions follow it on this version: the transcript would open at the last one.
				const top = `Math.round(document.querySelector("[data-reveal-entry]")?.getBoundingClientRect().top ?? -1)`;
				await browser.wait(`document.querySelector("[data-reveal-entry] ${COUNT}")?.textContent === "1/2"`);
				await browser.settled("[data-reveal-entry]");
				const at = await browser.evaluate<number>(top);
				assert.ok(at > 0 && at < viewport.height / 2, `the message stands at ${at}`);
				await browser.wait(`document.querySelector("[data-reveal-entry]") === null`);
				assert.equal(
					await browser.evaluate(
						`Math.round(${message("question 3")}.closest("[data-row-key]").getBoundingClientRect().top)`,
					),
					at,
					"the mark goes, the reader stays",
				);
				assert.equal(await world.main(), old);
				assert.equal((await browser.history()).urls.length, steps, "no step for Back to undo");
			});
		});

		it("says why it can't switch while Pi works, and stays", async () => {
			await withPage([SAW[0], callAnswer("bash", { command: "sleep 60" })], async ({ browser, world, open }) => {
				await world.say("first");
				const old = await world.main();
				const made = await world.resend("first", "instead", old);
				await world.say("work", false);
				await open();
				await browser.wait(`${message("instead")}?.querySelector("${COUNT}")`);
				await press(browser, control("instead", "Older version"));
				await browser.wait(`${message("instead")}.textContent.includes("Pi is still working here")`);
				assert.equal(await world.main(), made);
				// Shown later by another device: the press refused is long over, and marks nothing now.
				await world.stop(made);
				await browser.wait(`!${message("instead")}.textContent.includes("Pi is still working here")`);
				await world.show(old);
				await browser.wait(message("first"));
				await browser.settled("[data-transcript-user]");
				assert.equal(await browser.evaluate(`document.querySelector("[data-reveal-entry]") === null`), true);
			});
		});

		it("says so in a session where nothing was said yet, and lists the first message once it is", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await open("/-/~side/janbam.sessiontree.tree");
				await browser.wait(`document.body.textContent.includes("Nothing said yet")`);
				await world.say("first");
				await browser.wait(`document.querySelector("[data-tree-graph]")`);
				await browser.click("[data-tree-graph]");
				await browser.wait(`document.querySelectorAll('ol[aria-label="Session tree"] button').length === 1`);
			});
		});

		it("edits a result in place, keeps an earlier version and refuses a stale draft", async () => {
			await withPage(
				[callAnswer("describe_branch", { headline: "First result", text: "Earlier version" }), "ok"],
				async ({ browser, world, open }) => {
					await world.say("Evaluate the design");
					await open("/-/~side/janbam.sessiontree.tree");
					const book = 'document.querySelector("[data-tree-book]")';
					// A long message or conflict can put the button below the fold on either screen.
					const tap = async (selector: string) => {
						await browser.wait(
							`document.querySelector("${selector}") && !document.querySelector("${selector}").disabled`,
						);
						await browser.evaluate(
							`document.querySelector("${selector}").scrollIntoView({block:"center",behavior:"instant"})`,
						);
						await browser.settled(selector);
						await browser.click(selector);
					};
					await browser.wait(`${book}?.textContent.includes("Earlier version")`);
					await tap("[data-tree-edit]");
					await browser.type("[data-tree-book] textarea", " and more");
					await tap("[data-tree-save]");
					await browser.wait(
						`${book}?.textContent.includes("Earlier version and more") && !${book}.querySelector("textarea") && ${book}.querySelector("[data-tree-history]")`,
					);
					await tap("[data-tree-history]");
					await browser.wait(`${book}.querySelector("details[open]")?.textContent.includes("Earlier version")`);
					await tap("[data-tree-edit]");
					await browser.type("[data-tree-book] textarea", " draft");
					await world.as(world.jan, async (ctx) =>
						(await ctx.get(Pane, {})).save({ note: "n1", base: 2, text: "Other device" }, ctx),
					);
					await tap("[data-tree-save]");
					await browser.wait(
						`${book}.querySelector("[data-tree-conflict]")?.textContent.includes("Other device")`,
					);
					assert.ok(
						await browser.evaluate(`document.querySelector("[data-tree-book] textarea").value.includes("draft")`),
					);
					await tap("[data-tree-save]");
					await browser.wait(`${book}.textContent.includes("v4") && !${book}.querySelector("textarea")`);
					const result = await world.as(world.jan, async (ctx) =>
						(await ctx.get(Pane, {})).open({ note: "n1" }, ctx),
					);
					assert.deepEqual(
						result?.versions.slice(0, 2).map((v) => v.text),
						["Earlier version and more draft", "Other device"],
					);
				},
				true,
			);
		});

		it("opens Contents at the shown branch and keeps it visible after switching", async () => {
			await withPage(Array(11).fill("ok"), async ({ browser, world, open }) => {
				let text = "first";
				await world.say(text);
				const first = await world.main();
				for (let i = 1; i <= 10; i++) {
					const next = `Edited message ${i} with a long enough heading to wrap on a phone`;
					await world.resend(text, next, await world.main());
					text = next;
				}
				await open("/-/~side/janbam.sessiontree.tree");
				const book = 'document.querySelector("[data-tree-book]")';
				await browser.wait(`${book}?.children.length===11`);
				await browser.settled('[data-tree-book] [aria-current="location"]');
				await press(browser, `${book}.firstElementChild.querySelector("button")`);
				await press(
					browser,
					`[...${book}.firstElementChild.querySelectorAll("button")].find(b=>b.textContent==="Show branch")`,
				);
				await browser.wait(`${book}?.firstElementChild.hasAttribute("data-shown")`);
				await browser.settled('[data-tree-book] [aria-current="location"]');
				assert.equal(await world.main(), first);
			});
		});

		it("draws the tree, and a tap goes to the message on the version it belongs to", async () => {
			await withPage(SAW, async ({ browser, world, open }) => {
				await world.say("first");
				await world.say("second");
				const old = await world.main();
				await world.resend("second", "second, better", old);
				await open();
				await browser.wait(`document.querySelector("${COUNT}")`);
				await press(browser, `document.querySelector("${COUNT}")`);
				await browser.wait(`document.querySelector("[data-tree-graph]")`);
				await browser.click("[data-tree-graph]");
				const rows = `[...document.querySelectorAll('ol[aria-label="Session tree"] button')]`;
				await browser.wait(`${rows}.length === 3`);
				const drawn = `${rows}.map((e) => [e.querySelector("svg + span").textContent, "sessionTreeShown" in e.dataset])`;
				assert.deepEqual(await browser.evaluate(drawn), [
					["first", true],
					["second", false],
					["second, better", true],
				]);
				await press(browser, `${rows}[1]`);
				// In front, also on a phone, where the tree covered it.
				await browser.wait(
					`${message("second")}?.checkVisibility() && document.querySelector("${COUNT}")?.textContent === "1/2"`,
				);
				assert.equal(await world.main(), old);
			});
		});
	});
