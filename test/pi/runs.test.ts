// The agent's runs tool with the built castro, outside Casterm and herdr: runs need a pane each, so the tool says so, and
// points the agent at bash's run_in_background instead. Runs in herdr are in test/e2e/runs.test.ts.
import { describe } from "vitest";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

describe("the runs tool outside Casterm and herdr", () => {
	test("says what runs need", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "runs", arguments: { action: "list" } }] },
			{ text: "No runs here." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("List the runs\r");
			await agent.waitForScreen("Runs need Casterm or herdr", 30_000);
			await agent.waitForScreen("No runs here.", 30_000);
		} finally {
			agent.dispose();
		}
	});
});
