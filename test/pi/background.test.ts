// Background commands with the built castro: the agent starts one with bash's run_in_background, the footer counts it,
// Down in the empty message editor shows it, its end reaches the agent as a message that starts a turn, a key moves a
// command running in the foreground there, s stops one without a turn, and they stop as the agent quits.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

/** Ctrl+Option+B as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const MOVE_TO_BACKGROUND = "\x1b[98;7u";

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function eventually(check: () => boolean, what: string, ms = 20_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

describe("background commands", () => {
	test("run on while the agent goes on, report their end, move there from the foreground and stop", async ({
		sandbox,
	}) => {
		const pidFile = join(sandbox.root, "pid");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{
						name: "bash",
						arguments: { command: "echo line one; sleep 2; echo finished-ok", run_in_background: true },
					},
				],
			},
			{ text: "Started it." },
			{ toolCalls: [{ name: "background", arguments: { action: "output", id: "bg1" } }] },
			{ text: "It finished." },
			{ toolCalls: [{ name: "bash", arguments: { command: "echo fg-before; sleep 3; echo fg-after" } }] },
			{ text: "Moved it." },
			{ text: "The moved one finished." },
			{
				toolCalls: [
					{ name: "bash", arguments: { command: `echo $$ > ${pidFile}; sleep 60`, run_in_background: true } },
				],
			},
			{ text: "Started the long one." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Run it\r");
			await agent.waitForScreen("Started it.", 30_000);
			await agent.waitForScreen("▸ 1 in the background ↓");
			await eventually(() => openSessions(sandbox.home)[0]?.background === 1, "the record counting it");
			expect(openSessions(sandbox.home)[0]?.state).toBe("idle");

			// Down in the empty message editor shows it, with its output.
			agent.write("\x1b[B");
			await agent.waitForScreen("In the background");
			await agent.waitForScreen("line one");
			await agent.waitForScreen(/bg1 +running +\$ echo line one; sleep 2; echo finished-ok/);
			agent.write("q");

			// Its end reaches the agent as a message, which starts a turn.
			await agent.waitForScreen("● bg1 exited with code 0", 30_000);
			await agent.waitForScreen("It finished.", 30_000);
			expect(agent.screen()).not.toContain("in the background ↓");

			// The key moves the command the agent waits on to the background, and the agent goes on.
			agent.write("Run another\r");
			await agent.waitForScreen("fg-before", 30_000);
			agent.write(MOVE_TO_BACKGROUND);
			await agent.waitForScreen("The user moved this command to the background as bg2", 10_000);
			await agent.waitForScreen("Moved it.");
			await agent.waitForScreen("● bg2 exited with code 0", 30_000);
			await agent.waitForScreen("The moved one finished.", 30_000);

			// One you stop tells the agent without starting a turn.
			agent.write("Run the long one\r");
			await agent.waitForScreen("Started the long one.", 30_000);
			await eventually(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the pid file");
			const shell = Number(readFileSync(pidFile, "utf8"));
			expect(alive(shell)).toBe(true);
			agent.write("\x1b[B");
			await agent.waitForScreen(/bg3 +running/);
			agent.write("s");
			await agent.waitForScreen("Stopped bg3", 10_000);
			agent.write("q");
			await agent.waitForScreen("● bg3 stopped by the user", 10_000);
			expect(alive(shell)).toBe(false);

			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("stop as the agent quits", async ({ sandbox }) => {
		const pidFile = join(sandbox.root, "pid");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{ name: "bash", arguments: { command: `echo $$ > ${pidFile}; sleep 60`, run_in_background: true } },
				],
			},
			{ text: "Started it." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Run it\r");
			await agent.waitForScreen("Started it.", 30_000);
			await eventually(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the pid file");
			const shell = Number(readFileSync(pidFile, "utf8"));
			expect(alive(shell)).toBe(true);
			agent.write("\x04");
			await agent.waitForExit();
			await eventually(() => !alive(shell), "the command stopping");
		} finally {
			agent.dispose();
		}
	});
});
