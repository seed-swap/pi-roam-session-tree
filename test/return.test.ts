import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { uuidv7 } from "@earendil-works/pi-roam/v1/server";
import { owner, TEST_MODEL_PROVIDER, testHarness, testServer } from "@earendil-works/pi-roam/v1/testing";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { returningBatch } from "../return.ts";

it("adds news to the returning input once, not again on the next turn", async (test) => {
	const t = await testServer({ plugins: [".", TEST_MODEL_PROVIDER] }, c);
	test.after(() => t.close(c));
	const h = await testHarness(t, { plugins: ["."] }, c);
	test.after(() => h.close(c));
	const jan = await owner(t, c);
	const requests: string[] = [];
	h.respond(
		[1, 2, 3, 4].map(() => (context) => {
			requests.push(JSON.stringify(context.messages));
			return fauxAssistantMessage("ok");
		}),
	);
	await h.ask("first", c);
	const open = await h.harness(c);
	const main = await open.durable.root(c);
	const at = (await main.entries({}, 1, undefined, c)).items[0]!.id;
	const fork = await main.fork(at, { ownership: { kind: "ownerless" } }, c);
	const id = await open.submit(
		conversationKey(fork.id),
		{ text: "edited", requestId: uuidv7(), author: { kind: "person", person: jan.person, name: "Jan" } },
		c,
	);
	await (await open.durable.submission(id, c))!.wait(c);
	await h.ask("back", c);
	await h.ask("more", c);
	assert.deepEqual(h.errors, []);
	assert.match(requests[1]!, /describe_branch/);
	assert.match(requests[2]!, /Since you were last here/);
	assert.equal(requests[3]!.split("Since you were last here").length, 2);
	assert.match(requests[2]!, /1\.1/);
	assert.doesNotMatch(requests[1]!, /Since you were last here/);
});

it("keeps the edit or letter ahead of transferred inputs in the same request", () => {
	const recent = ["user", "user", "user", "assistant", "user"].map((role, i) => ({
		id: 15 - i,
		model: [{ role, timestamp: 100 - i }],
	})) as unknown as EntryRecord[];
	assert.deepEqual(returningBatch(recent), { input: recent[2], prior: recent[3] });
	assert.deepEqual(returningBatch(recent.slice(0, 3)), { input: recent[2], prior: undefined });
});
