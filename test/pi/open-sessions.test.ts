// Open sessions (ADR-0023) with the built castro: an agent in a terminal publishes its session with its state, takes
// the orchestrator's commands, shows the orchestrator over its transcript with /sessions, and withdraws its record as it
// quits.
import { describe, expect } from "vitest";
import { sendSessionCommand } from "../../src/sessions/commands.ts";
import { type OpenSessionRecord, openSessions } from "../../src/sessions/open-sessions.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

async function eventually(
	home: string,
	done: (records: OpenSessionRecord[]) => boolean,
	ms = 30_000,
): Promise<OpenSessionRecord[]> {
	const deadline = Date.now() + ms;
	let records = openSessions(home);
	while (!done(records)) {
		if (Date.now() > deadline) throw new Error(`the open sessions are still ${JSON.stringify(records, null, 2)}`);
		await new Promise((resolve) => setTimeout(resolve, 100));
		records = openSessions(home);
	}
	return records;
}

describe("an open session", () => {
	test("is published with its state, takes the orchestrator's commands, and goes as its agent quits", {
		timeout: 120_000,
	}, async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [
			{ text: "Hello! What should I work on?" },
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 30" } }] },
			{ toolCalls: [{ name: "castro_test_ask", arguments: {} }] },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			const [opened] = await eventually(sandbox.home, (records) => records.length === 1);
			expect(opened).toMatchObject({
				cwd: sandbox.cwd,
				workspace: sandbox.cwd,
				state: "idle",
				model: { provider: "castro-test", id: "scripted" },
			});
			const socket = opened?.socket ?? "";

			expect(await sendSessionCommand(socket, { command: "message", text: "Say hello" })).toEqual({
				ok: true,
				said: "Sent",
			});
			await agent.waitForScreen("Hello! What should I work on?", 30_000);
			await eventually(sandbox.home, ([record]) =>
				record?.state === "idle" && record.detail === "Hello! What should I work on?"
					? record.session.title === "Say hello"
					: false,
			);

			await sendSessionCommand(socket, { command: "message", text: "Run the tests" });
			await eventually(sandbox.home, ([record]) => record?.state === "working" && record.detail === "$ sleep 30");
			expect(await sendSessionCommand(socket, { command: "stop" })).toEqual({ ok: true, said: "Stopped its run" });
			await eventually(sandbox.home, ([record]) => record?.state === "idle" && record.detail === "stopped");

			// A question a tool asked without the run's signal holds the run, so stopping it dismisses the question too.
			await sendSessionCommand(socket, { command: "message", text: "Ask me" });
			await eventually(sandbox.home, ([record]) => record?.state === "waiting" && record.detail === "Castro test tool");
			expect(await sendSessionCommand(socket, { command: "stop" })).toEqual({
				ok: true,
				said: 'Stopped its run and dismissed its question "Castro test tool"',
			});
			await eventually(sandbox.home, ([record]) => record?.state === "idle" && record.detail === "stopped");
			expect(agent.screen()).not.toContain("Carry on?");

			agent.write("/castro-test-confirm\r");
			await eventually(sandbox.home, ([record]) => record?.state === "waiting" && record.detail === "Castro test");
			expect(await sendSessionCommand(socket, { command: "message", text: "Hello?" })).toEqual({
				ok: false,
				error: 'It is waiting for your answer to "Castro test"; go to it to answer',
			});
			expect(await sendSessionCommand(socket, { command: "stop" })).toEqual({
				ok: false,
				error: 'It is not working, but waits for your answer to "Castro test"; go to it',
			});
			agent.write("\x1b");
			await eventually(sandbox.home, ([record]) => record?.state === "idle");

			const listed = await sandbox.run(["sessions", "--list"]);
			expect(listed.stdout).toMatch(/ {2}idle +Say hello {2}— stopped {2}\(pid \d+\)/);

			// The orchestrator over the transcript asks nothing of you, so the session stays idle.
			agent.write("/sessions\r");
			await agent.waitForScreen("castro sessions", 30_000);
			await agent.waitForScreen("Say hello (this one)");
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(openSessions(sandbox.home)[0]?.state).toBe("idle");
			agent.write("q");
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(agent.screen()).not.toContain("castro sessions");

			agent.write("\x04");
			await agent.waitForExit();
			expect(openSessions(sandbox.home)).toEqual([]);
		} finally {
			agent.dispose();
		}
	});
});
