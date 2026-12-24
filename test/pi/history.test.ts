// Session history with the built castro (the spec's "Session history"): a later session's agent finds what an earlier one
// ran with its history tool, /history lists the earlier session's match and resumes it with Enter, and castro history
// prints it in any shell.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import type { CastroSandbox } from "../support/sandbox.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { repository } from "./repository.ts";
import { scriptedModel } from "./scripted-model.ts";

/** The text of every history tool result in the sandbox's sessions. */
function historyResults(sandbox: CastroSandbox): string[] {
	const root = join(sandbox.agentDir, "sessions");
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.flatMap((dir) => readdirSync(join(root, dir)).map((name) => join(root, dir, name)))
		.flatMap((file) => readFileSync(file, "utf8").split("\n").filter(Boolean))
		.map((line) => JSON.parse(line) as { message?: { role: string; toolName?: string; content: { text?: string }[] } })
		.flatMap((entry) =>
			entry.message?.role === "toolResult" && entry.message.toolName === "history"
				? [entry.message.content.map((part) => part.text ?? "").join("")]
				: [],
		);
}

describe("session history", () => {
	test("is searched by the agent, listed and resumed by /history, and printed by castro history", async ({
		sandbox,
	}) => {
		repository(sandbox, "feat/deploy");
		const first = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "bash", arguments: { command: "echo 'ECONNRESET at the flux capacitor'" } }] },
			{ text: "Gave up for today." },
		]);
		const earlier = sandbox.startTerminal(first.args, { env: first.env });
		try {
			await earlier.waitForScreen(AGENT_READY, STARTUP_MS);
			earlier.write("Deploy it now\r");
			await earlier.waitForScreen("Gave up for today.", 30_000);
			earlier.write("\x04");
			await earlier.waitForExit();
		} finally {
			earlier.dispose();
		}

		const second = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "history", arguments: { action: "search", words: "flux capacitor" } }] },
			{ text: "It failed at the capacitor before." },
		]);
		const later = sandbox.startTerminal(second.args, { env: second.env });
		try {
			await later.waitForScreen(AGENT_READY, STARTUP_MS);
			later.write("Why did the deploy fail?\r");
			await later.waitForScreen("It failed at the capacitor before.", 30_000);
			const [found] = historyResults(sandbox);
			expect(found).toMatch(/^Sessions whose messages, commands or output match, the latest match first:\n- Session /);
			expect(found).toMatch(/\(output, [^)]+\): ECONNRESET at the flux capacitor/);

			later.write("/history flux\r");
			await later.waitForScreen("╭─ History", 10_000);
			await later.waitForScreen(/❯ output +ECONNRESET at the flux capacitor/, 30_000);
			await later.waitForScreen(/call +bash: echo 'ECONNRESET at the flux capacitor'/, 10_000);
			later.write("\r");
			// The earlier session, resumed in this agent, in place of the one searching.
			const deadline = Date.now() + 30_000;
			while (later.screen().includes("╭─ History") || later.screen().includes("It failed at the capacitor")) {
				if (Date.now() > deadline) throw new Error(`/history did not resume the session:\n${later.screen()}`);
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
			await later.waitForScreen("Gave up for today.", 30_000);
			later.write("\x04");
			await later.waitForExit();
		} finally {
			later.dispose();
		}

		const printed = await sandbox.run(["history", "flux", "capacitor"]);
		expect(printed.status, printed.stderr).toBe(0);
		expect(printed.stdout).toMatch(/^(just now|\d+m ago) · [0-9a-f-]{13} · \d+ matches$/m);
		expect(printed.stdout).toContain("ECONNRESET at the flux capacitor");
		expect(printed.stdout).toMatch(/castro --session ~\/\.castro\/agent\/sessions\/.+\.jsonl/);
	});
});
