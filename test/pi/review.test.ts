// Checkpoints and review in the agent (the spec's "Edits and review"), with Castro as you run it: every turn is
// checkpointed at its start and end, /review lists it, u undoes it once you confirm, and your next message tells the
// agent what you reverted.
import { execFileSync } from "node:child_process";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { turnsOfSession } from "../../src/checkpoints/checkpoints.ts";
import { AGENT_READY, CastroSandbox, STARTUP_MS } from "../support/sandbox.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");

const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(castroPackage);
		await use(sandbox);
		await sandbox.dispose();
	},
});

async function eventually<T>(ask: () => T | Promise<T>, done: (answer: T) => boolean, ms = 20_000): Promise<T> {
	const deadline = Date.now() + ms;
	let answer = await ask();
	while (!done(answer)) {
		if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(answer)} after ${ms} ms`);
		await new Promise((resolve) => setTimeout(resolve, 100));
		answer = await ask();
	}
	return answer;
}

/** The text of each message you sent in the sandbox's one session. */
function userMessages(sandbox: CastroSandbox): string[] {
	const [file] = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
	if (!file) return [];
	return readFileSync(join(sandbox.agentDir, file), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((entry) => entry.type === "message" && entry.message.role === "user")
		.map((entry) =>
			entry.message.content
				.filter((part: { type: string }) => part.type === "text")
				.map((part: { text: string }) => part.text)
				.join(""),
		);
}

describe("checkpoints and review", () => {
	test("checkpoint every turn, which /review lists and u undoes, and your next message names it", async ({
		sandbox,
	}) => {
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", sandbox.cwd, "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
		git("init", "-q", "-b", "main");
		const app = join(sandbox.cwd, "app.txt");
		writeFileSync(app, "first line\n");
		git("add", ".");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "first", newText: "changed" }] } },
				],
			},
			{ text: "Changed it." },
			{ text: "Noted." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Change the first line\r");
			await agent.waitForScreen("Changed it.", 30_000);
			expect(readFileSync(app, "utf8")).toBe("changed line\n");
			const session = await eventually(
				() => git("for-each-ref", "--format=%(refname:lstrip=3)", "refs/castro/sessions/"),
				(refs) => refs !== "",
			);
			const [turn] = await eventually(
				() => turnsOfSession(sandbox.cwd, session),
				(turns) => turns.length === 1,
			);
			expect(turn).toMatchObject({ turn: 1, title: "Change the first line", files: 1 });
			// Your branch, index and stash are as they were.
			expect(git("status", "--porcelain")).toBe("M app.txt");
			expect(git("stash", "list")).toBe("");

			agent.write("/review\r");
			await agent.waitForScreen("Last turn: Change the first line");
			await agent.waitForScreen("This session");
			agent.write("u");
			await agent.waitForScreen("Undo the turn");
			agent.write("\r");
			await eventually(
				() => readFileSync(app, "utf8"),
				(text) => text === "first line\n",
			);
			await agent.waitForScreen('Undid the turn "Change the first line"');

			agent.write("And now?\r");
			await agent.waitForScreen("Noted.", 30_000);
			const sent = await eventually(
				() => userMessages(sandbox),
				(messages) => messages.length === 2,
			);
			expect(sent[1]).toBe('And now?\n\nReverted in review: the turn "Change the first line"');
		} finally {
			agent.dispose();
		}
	});

	test("say a folder outside git has no checkpoints to review", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("/review\r");
			await agent.waitForScreen("This folder is outside git, so Castro takes no checkpoints of it");
		} finally {
			agent.dispose();
		}
	});
});
