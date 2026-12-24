// Ask before editing with Castro as you run it (docs/phase-3-plan.md step 6): /ask turns it on for the session, which
// the status line shows and the system prompt tells the agent; each edit and write then waits in a dialog, where you
// reject it with what you say to the agent, accept it, or stop the turn, and its key turns it off again.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { ASK_GUIDELINE } from "../../src/agent/ask-before-editing.ts";
import type { CastroSandbox } from "../support/sandbox.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { scriptedModel, systemPrompts } from "./scripted-model.ts";

/** Ctrl+Option+Shift+P as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const TOGGLE_ASK = "\x1b[112;8u";

/** The text of each result of a tool in the sandbox's one session. */
function toolResults(sandbox: CastroSandbox, tool: string): string[] {
	const [file] = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
	if (!file) return [];
	return readFileSync(join(sandbox.agentDir, file), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((entry) => entry.type === "message" && entry.message.role === "toolResult")
		.filter((entry) => entry.message.toolName === tool)
		.map((entry) => entry.message.content.map((part: { text?: string }) => part.text ?? "").join(""));
}

describe("ask before editing", () => {
	test("has each edit wait for you to reject it, accept it or stop the turn, while the session asks", async ({
		sandbox,
	}) => {
		const app = join(sandbox.cwd, "app.txt");
		writeFileSync(app, "first line\n");
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "first", newText: "1st" }] } }] },
			{ text: "Left it as it was." },
			{ toolCalls: [{ name: "write", arguments: { path: "notes/new.txt", content: "brand new\n" } }] },
			{ text: "Wrote it." },
			{ toolCalls: [{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "line", newText: "row" }] } }] },
		]);
		const agent = sandbox.startTerminal(model.args, {
			env: { ...model.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("/ask\r");
			await agent.waitForScreen("Ask before editing is on");
			await agent.waitForScreen("asks before editing");

			agent.write("Shorten it\r");
			await agent.waitForScreen("Edit app.txt?", 30_000);
			agent.write("n");
			await agent.waitForScreen("What should the agent do instead?");
			agent.write("Keep the words\r");
			await agent.waitForScreen("Left it as it was.", 30_000);
			expect(readFileSync(app, "utf8")).toBe("first line\n");
			expect(toolResults(sandbox, "edit")).toEqual([
				"The user rejected this edit, so app.txt is unchanged. They said: Keep the words",
			]);

			agent.write("Write notes\r");
			await agent.waitForScreen("Create notes/new.txt?", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Wrote it.", 30_000);
			expect(readFileSync(join(sandbox.cwd, "notes", "new.txt"), "utf8")).toBe("brand new\n");

			agent.write("Rename it\r");
			await agent.waitForScreen("Edit app.txt?", 30_000);
			agent.write("\x1b");
			await agent.waitForScreen(/Editing app\.txt +stopped/, 30_000);
			expect(readFileSync(app, "utf8")).toBe("first line\n");

			agent.write(TOGGLE_ASK);
			await agent.waitForScreen("Ask before editing is off");
			const prompts = systemPrompts(results);
			expect(prompts).toHaveLength(3);
			for (const prompt of prompts) expect(prompt).toContain(ASK_GUIDELINE);
		} finally {
			agent.dispose();
		}
	});

	test("is off in a new session, whose system prompt says nothing of it", async ({ sandbox }) => {
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "write", arguments: { path: "plain.txt", content: "made\n" } }] },
			{ text: "Made it." },
		]);
		const agent = sandbox.startTerminal(model.args, {
			env: { ...model.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Make it\r");
			await agent.waitForScreen("Made it.", 30_000);
			expect(readFileSync(join(sandbox.cwd, "plain.txt"), "utf8")).toBe("made\n");
			expect(systemPrompts(results)[0]).not.toContain(ASK_GUIDELINE);
		} finally {
			agent.dispose();
		}
	});
});
