// The agent and the editor, with Castro installed as you would install it: the location line your messages carry
// from an attached editor, unfocused by its key, and the editor tools, answered through an editor server the agent
// starts when none runs.
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { liveEditorServers } from "../../src/editor/server.ts";
import { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins } from "../support/seed-editor-plugins.ts";
import { TerminalSession } from "../support/terminal.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");

const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(castroPackage);
		await use(sandbox);
		for (const record of liveEditorServers(sandbox.home)) process.kill(record.pid, "SIGKILL");
		sandbox.dispose();
	},
});

/** Installs castro into the sandbox's home, as you would, and returns the environment of a shell that has it. */
async function install(sandbox: CastroSandbox): Promise<Record<string, string>> {
	const env = {
		PATH: `${join(sandbox.home, ".local", "bin")}:${process.env.PATH}`,
		CASTRO_NODE_MIRROR: inject("nodeMirror"),
		CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
	};
	seedEditorPlugins(sandbox.home, castroPackage);
	const installed = await sandbox.run(["update", "--from", castroPackage], { env, timeoutMs: 120_000 });
	expect(installed.status, installed.stderr).toBe(0);
	return { ...sandbox.env, ...env };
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

async function eventually<T>(ask: () => T, done: (answer: T) => boolean, ms = 20_000): Promise<T> {
	const deadline = Date.now() + ms;
	let answer = ask();
	while (!done(answer)) {
		if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(answer)} after ${ms} ms`);
		await new Promise((resolve) => setTimeout(resolve, 100));
		answer = ask();
	}
	return answer;
}

/** Ctrl+Option+Shift+U as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const TOGGLE_UNFOCUSED = "\x1b[117;8u";

describe("the agent and the editor", () => {
	test("your messages carry the location line while an editor is attached, and say once when you turn unfocused", {
		timeout: 180_000,
	}, async ({ sandbox }) => {
		const env = await install(sandbox);
		mkdirSync(join(sandbox.cwd, "src"));
		writeFileSync(join(sandbox.cwd, "src", "app.ts"), "const first = 1;\nconst second = first + 1;\n");
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const editor = TerminalSession.start(castro, ["editor", "src/app.ts:2:7"], { cwd: sandbox.cwd, env });
		const model = scriptedModel(sandbox, [
			{ text: "First reply." },
			{ text: "Second reply." },
			{ text: "Third reply." },
		]);
		let agent: TerminalSession | undefined;
		try {
			await editor.waitForScreen("const second", 30_000);
			agent = TerminalSession.start(castro, model.args, { cwd: sandbox.cwd, env: { ...env, ...model.env } });
			// The status line shows where the next message points.
			await agent.waitForScreen("editor: src/app.ts:2", 30_000);

			agent.write("Explain this\r");
			await agent.waitForScreen("First reply.", 30_000);
			expect(
				(
					await eventually(
						() => userMessages(sandbox),
						(sent) => sent.length === 1,
					)
				)[0],
			).toBe('Explain this\n\nEditor: src/app.ts:2:7 on "second"');

			agent.write(TOGGLE_UNFOCUSED);
			await agent.waitForScreen("editor: unfocused");
			agent.write("Something else\r");
			await agent.waitForScreen("Second reply.", 30_000);
			agent.write("And more\r");
			await agent.waitForScreen("Third reply.", 30_000);
			expect(
				await eventually(
					() => userMessages(sandbox),
					(sent) => sent.length === 3,
				),
			).toEqual([
				'Explain this\n\nEditor: src/app.ts:2:7 on "second"',
				"Something else\n\nEditor: not shared",
				"And more",
			]);
		} finally {
			agent?.dispose();
			editor.write(":CastroStop!\r");
			await editor.waitForExit().catch(() => undefined);
			editor.dispose();
		}
	});

	test("the editor tools start the workspace's editor server, and say when a file has no language server", {
		timeout: 180_000,
	}, async ({ sandbox }) => {
		const env = await install(sandbox);
		writeFileSync(join(sandbox.cwd, "notes.txt"), "plain words\n");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "definition", arguments: { path: "notes.txt", line: 1, symbol: "words" } }] },
			{ text: "Done." },
		]);
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const result = await sandbox.exec(castro, [...model.args, "--mode", "json", "-p", "Where is it defined?"], {
			env: { ...env, ...model.env },
			timeoutMs: 60_000,
		});
		expect(result.status, result.stderr).toBe(0);
		const ended = result.stdout
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => JSON.parse(line))
			.find((event) => event.type === "tool_execution_end");
		expect(ended).toMatchObject({ toolName: "definition", isError: true });
		expect(JSON.stringify(ended.result)).toContain("There is no language server for text files such as notes.txt");
		expect(liveEditorServers(sandbox.home).map((record) => record.workspace)).toEqual([sandbox.cwd]);
	});
});
