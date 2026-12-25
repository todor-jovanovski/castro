// The limit prompt with the built castro (the spec's "Providers and accounts"): an account that hits a limit opens the
// /model picker, headed by what ran out and when it resets; the model you pick carries the work on, or past the size a
// switch hands off at, a continued session on it does; Esc leaves the session stopped. pi never asks the spent account
// again.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { settingsFile } from "../../src/settings.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { addLogin, answers, sessions } from "./account-sessions.ts";
import { test } from "./fixtures.ts";
import { type ScriptStep, scriptedModel } from "./scripted-model.ts";

/** A request refused as Anthropic refuses one past a subscription's 5-hour limit, which resets in two hours. */
function fiveHourLimit(): ScriptStep {
	return {
		error: {
			message:
				'429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}',
			status: 429,
			headers: {
				"anthropic-ratelimit-unified-status": "rejected",
				"anthropic-ratelimit-unified-representative-claim": "five_hour",
				"anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + 2 * 3600),
				"retry-after": "7200",
			},
		},
	};
}

async function eventually(check: () => boolean, what: string, ms = 20_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

describe("the limit prompt", () => {
	test("opens the picker as the session's account hits a limit, and the model you pick carries the work on", async ({
		sandbox,
	}) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "echo first-step" } }] },
			fiveHourLimit(),
			{ text: "Carried on." },
		]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen("castro-test hit its 5-hour limit, which resets at", 30_000);
			await agent.waitForScreen("Pick a model to carry the work on with.");
			// The spent account's model says so, and the same model on the other account is the one selected.
			await agent.waitForScreen(/ {2}scripted .* castro-test +Castro test API key +this session's.* limit reached/);
			await agent.waitForScreen(/❯ scripted .* castro-test-2 +Castro test API key/);
			await agent.waitForScreen("esc leave the session stopped");
			// The orchestrator sees a session that waits on you, with what it asks.
			await eventually(() => {
				const record = openSessions(sandbox.home)[0];
				return record?.state === "waiting" && record.detail?.includes("5-hour limit") === true;
			}, "the record waiting on the limit");
			agent.write("\r");
			await agent.waitForScreen("● Carries the work on  with castro-test-2, after castro-test hit its 5-hour limit");
			await agent.waitForScreen("Carried on.", 30_000);
			await agent.waitForScreen("scripted castro-test-2");
		} finally {
			agent.dispose();
		}
		const said = answers(sandbox.agentDir);
		expect(said).toEqual([
			{ provider: "castro-test", text: "" },
			{
				provider: "castro-test",
				text: "",
				error: expect.stringMatching(/^castro-test hit its 5-hour limit, which resets at \d\d:\d\d, in (1h 59m|2h)$/),
			},
			{ provider: "castro-test-2", text: "Carried on." },
		]);
		// A message saying where the session moved, and why, carried the work on.
		const [session] = sessions(sandbox.agentDir);
		expect(session?.find((entry) => entry.customType === "castro-carry-on")?.details).toMatchObject({
			account: "castro-test-2",
			limit: expect.stringContaining("castro-test hit its 5-hour limit"),
		});
	});

	test("a model you chose while the run worked answers the limit, without the picker", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 3" } }] },
			fiveHourLimit(),
			{ text: "Carried on." },
		]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Sleep\r");
			await agent.waitForScreen("sleep 3", 30_000);
			agent.write("\x0c");
			await agent.waitForScreen("Models of the accounts the default list names");
			agent.write("\x1b[B\r");
			await agent.waitForScreen("This session moves to castro-test-2 as its turn ends");
			await agent.waitForScreen("Carried on.", 30_000);
			expect(agent.screen()).not.toContain("Pick a model to carry the work on with.");
		} finally {
			agent.dispose();
		}
		expect(answers(sandbox.agentDir).map((answer) => answer.provider)).toEqual([
			"castro-test",
			"castro-test",
			"castro-test-2",
		]);
	});

	test("Esc leaves the session stopped, which never asks the spent account again", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [fiveHourLimit(), { text: "Asked again." }, { text: "Hello again." }]);
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Hello\r");
			await agent.waitForScreen("Pick a model to carry the work on with.", 30_000);
			agent.write("\x1b");
			// Typed only once the picker is gone, so the terminal does not read Esc and the next key as one.
			await eventually(() => !agent.screen().includes("Pick a model"), "the picker closing");
			expect(agent.screen()).toMatch(/● castro-test hit its 5-hour limit, which resets at/);
			expect(agent.screen()).not.toContain("Retrying");
			expect(answers(sandbox.agentDir)).toHaveLength(1);
			// The next message is yours to send, as before.
			agent.write("Try again\r");
			await agent.waitForScreen("Asked again.", 30_000);
		} finally {
			agent.dispose();
		}
	});

	test("says what ran out without a terminal, and pi does not retry it", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [fiveHourLimit(), { text: "Asked again." }]);
		const result = await sandbox.run([...model.args, "-p", "Hello"], { env: model.env });
		expect(result.status).toBe(1);
		expect(result.stderr).toMatch(/castro-test hit its 5-hour limit, which resets at \d\d:\d\d/);
		expect(result.stdout).not.toContain("Asked again.");
	});

	test("past the size a switch hands off at, a continued session on the account you pick carries the work on", async ({
		sandbox,
	}) => {
		mkdirSync(join(sandbox.home, ".castro"), { recursive: true });
		writeFileSync(settingsFile(sandbox.home), "[handoff]\nidle-threshold = 10_000\n");
		const handoff = ["## What I was doing", "Reading the log.", "## What comes next", "Read the rest."].join("\n\n");
		const model = scriptedModel(sandbox, [fiveHourLimit(), { text: handoff }, { text: "Read the rest." }]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const log = Array.from({ length: 2000 }, (_, i) => `Line ${i} of the build log, which goes on and on`).join("\n");
		const agent = sandbox.startTerminal([...model.args, `Read this log:\n${log}`], { env: model.env });
		try {
			await agent.waitForScreen("Pick a model to carry the work on with.", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Read the rest.", 30_000);
			await agent.waitForScreen("scripted castro-test-2");
		} finally {
			agent.dispose();
		}
		const [first, continued] = sessions(sandbox.agentDir);
		expect(first?.some((entry) => entry.customType === "castro-handed-off")).toBe(true);
		expect(continued?.find((entry) => entry.customType === "castro-handoff")?.details).toMatchObject({
			reason: "limit",
			account: "castro-test-2",
			limit: expect.stringContaining("castro-test hit its 5-hour limit"),
		});
		expect(continued?.some((entry) => entry.customType === "castro-carry-on")).toBe(true);
		// The handoff is written on the account the session moved to, as the spent one cannot answer.
		const said = answers(sandbox.agentDir);
		expect(said.find((answer) => answer.text.startsWith("## What I was doing"))?.provider).toBe("castro-test-2");
		expect(said.at(-1)).toEqual({ provider: "castro-test-2", text: "Read the rest." });
	});
});
