// Restarting the agent with the built castro, run from its folder: /restart continues the session in the same process
// and terminal, asking first when restarting stops something, and /restart-and-clear starts a new session there.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, inject } from "vitest";
import { type OpenSessionRecord, openSessions } from "../../src/sessions/open-sessions.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { type ScriptStep, scriptedModel } from "./scripted-model.ts";

/** The castro.js the sandbox runs, which a castro run from its folder starts again. */
const SCRIPT = join(inject("castroPackage"), "bin", "castro.js");

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function eventually(check: () => boolean, what: string, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** The one open session, once it is the one the check looks for. */
async function openSession(
	home: string,
	check: (record: OpenSessionRecord) => boolean,
	what: string,
): Promise<OpenSessionRecord> {
	let found: OpenSessionRecord | undefined;
	await eventually(() => {
		const records = openSessions(home);
		found = records.length === 1 && records[0] && check(records[0]) ? records[0] : undefined;
		return found !== undefined;
	}, what);
	return found as OpenSessionRecord;
}

describe("restarting the agent", () => {
	test("/restart continues the session in the same process, and /restart-and-clear starts a new one", async ({
		sandbox,
	}) => {
		const pidFile = join(sandbox.root, "pid");
		const model = scriptedModel(sandbox, [
			{ text: "Before the restart." },
			{
				toolCalls: [
					{ name: "bash", arguments: { command: `echo $$ > ${pidFile}; sleep 60`, run_in_background: true } },
				],
			},
			{ text: "Started it." },
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 30" } }] },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			const first = await openSession(sandbox.home, () => true, "the agent's open session");
			agent.write("Hello\r");
			await agent.waitForScreen("Before the restart.", 30_000);
			agent.write("Run it\r");
			await agent.waitForScreen("Started it.", 30_000);
			await eventually(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() !== "", "the pid file");
			const shell = Number(readFileSync(pidFile, "utf8"));

			// Restarting stops the command in the background, so it asks first, and No leaves everything as it was.
			agent.write("/restart\r");
			await agent.waitForScreen("Restart Castro?");
			await agent.waitForScreen("Restarting stops the command running in the background, as quitting does.");
			agent.write("\x1b");
			await eventually(() => !agent.screen().includes("Restart Castro?"), "the question closing");
			expect(alive(shell)).toBe(true);
			expect(openSessions(sandbox.home)[0]?.started).toBe(first.started);

			// A run under way stops too; Yes stops it and restarts once it has. The castro that starts reads the script
			// anew, so its answer tells it from the one before.
			const after: ScriptStep[] = [{ text: "After the restart." }];
			writeFileSync(join(sandbox.root, "script.json"), JSON.stringify(after));
			agent.write("Wait a while\r");
			await eventually(() => openSessions(sandbox.home)[0]?.detail === "$ sleep 30", "the run starting its command");
			agent.write("/restart\r");
			await agent.waitForScreen("Restart Castro?");
			await agent.waitForScreen(
				"Restarting stops the agent's run and the command running in the background, as quitting does.",
			);
			agent.write("\r");
			const restarted = await openSession(
				sandbox.home,
				(record) => record.started > first.started,
				"the restarted agent's open session",
			);
			expect(restarted.pid).toBe(first.pid);
			expect(restarted.session.id).toBe(first.session.id);
			await eventually(() => !alive(shell), "the command in the background stopping");
			await agent.waitForScreen("Before the restart.", 30_000);
			expect(agent.screen()).not.toContain("To resume this session");
			agent.write("Again\r");
			await agent.waitForScreen("After the restart.", 30_000);

			agent.write("/restart-and-clear\r");
			const cleared = await openSession(
				sandbox.home,
				(record) => record.started > restarted.started,
				"the agent's open session after /restart-and-clear",
			);
			expect(cleared.pid).toBe(first.pid);
			expect(cleared.session.id).not.toBe(first.session.id);
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			expect(agent.screen()).not.toContain("Before the restart.");

			agent.write("\x04");
			expect((await agent.waitForExit()).exitCode).toBe(0);
			const log = readFileSync(join(sandbox.home, ".castro", "logs", "castro.log"), "utf8");
			expect(log).toContain(`restart: restarting on ${SCRIPT}, continuing ${first.session.id}`);
			expect(log).toContain(`restart: restarting on ${SCRIPT} in a new session`);
		} finally {
			agent.dispose();
		}
	});
});
