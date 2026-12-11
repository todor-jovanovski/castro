// The agent and the editor, with Castro installed as you would install it: the location line your messages carry
// from an attached editor, unfocused by its key, and the editor tools, answered through an editor server the agent
// starts when none runs.
import { execFileSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test as base, describe, expect, inject } from "vitest";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { liveEditorServers } from "../../src/editor/server.ts";
import { CastroSandbox } from "../support/sandbox.ts";
import { seedEditorPlugins, seedSearchTools } from "../support/seed-editor-plugins.ts";
import { TerminalSession } from "../support/terminal.ts";
import { scriptedModel } from "./scripted-model.ts";

const castroPackage = inject("castroPackage");

const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		const sandbox = new CastroSandbox(castroPackage);
		await use(sandbox);
		for (const record of liveEditorServers(sandbox.home)) process.kill(record.pid, "SIGKILL");
		await sandbox.dispose();
	},
});

/** Installs castro into the sandbox's home, as you would, and returns the environment of a shell that has it. */
async function install(sandbox: CastroSandbox): Promise<Record<string, string>> {
	const env = {
		PATH: `${join(sandbox.home, ".local", "bin")}:${process.env.PATH}`,
		CASTRO_NODE_MIRROR: inject("nodeMirror"),
		CASTRO_NEOVIM_MIRROR: inject("neovimMirror"),
	};
	await seedEditorPlugins(sandbox.home, castroPackage);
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

/** Ctrl+Option+Shift+U as the Kitty keyboard protocol reports it, as WezTerm sends it with Castro's keys. */
const TOGGLE_UNFOCUSED = "\x1b[117;8u";

describe("the agent and the editor", () => {
	test("your messages carry the location line while an editor is attached, and say once when you turn unfocused", async ({
		sandbox,
	}) => {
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

	test("the editor tools start the workspace's editor server, and say when a file has no language server", async ({
		sandbox,
	}) => {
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

	test("the agent's edit to a file open in the editor goes through the editor, where u undoes it", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		const notes = join(sandbox.cwd, "notes.txt");
		writeFileSync(notes, "first line\nsecond line\n");
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const editor = TerminalSession.start(castro, ["editor", "notes.txt:2"], { cwd: sandbox.cwd, env });
		try {
			await editor.waitForScreen("second line", 30_000);
			const model = scriptedModel(sandbox, [
				{
					toolCalls: [
						{ name: "edit", arguments: { path: "notes.txt", edits: [{ oldText: "first", newText: "agent's" }] } },
					],
				},
				{ text: "Done." },
			]);
			const result = await sandbox.exec(castro, [...model.args, "-p", "Change it"], {
				env: { ...env, ...model.env },
				timeoutMs: 60_000,
			});
			expect(result.status, result.stderr).toBe(0);
			expect(readFileSync(notes, "utf8")).toBe("agent's line\nsecond line\n");
			expect(readFileSync(join(sandbox.home, ".castro", "logs", "castro.log"), "utf8")).toContain(
				`changed ${notes} through the editor server's loaded copy`,
			);
			await editor.waitForScreen("agent's line", 10_000);

			editor.write("u");
			await editor.waitForScreen("first line", 10_000);
			await eventually(
				() => readFileSync(notes, "utf8"),
				(text) => text === "first line\nsecond line\n",
			);
		} finally {
			editor.write(":CastroStop!\r");
			await editor.waitForExit().catch(() => undefined);
			editor.dispose();
		}
	});

	test("review opens the agent's last turn in the workspace's editor server", async ({ sandbox }) => {
		const env = await install(sandbox);
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", sandbox.cwd, "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
		git("init", "-q", "-b", "main");
		writeFileSync(join(sandbox.cwd, "app.txt"), "first line\n");
		git("add", ".");
		git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first");
		const model = scriptedModel(sandbox, [
			{
				toolCalls: [
					{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "first", newText: "changed" }] } },
				],
			},
			{ text: "Changed it." },
		]);
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const agent = TerminalSession.start(castro, model.args, { cwd: sandbox.cwd, env: { ...env, ...model.env } });
		try {
			await agent.waitForScreen("ctx", 30_000);
			agent.write("Change it\r");
			await agent.waitForScreen("Changed it.", 30_000);
			agent.write("/review\r");
			await agent.waitForScreen("last turn: Change it", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Opened it in this workspace's editor", 60_000);
			const [server] = liveEditorServers(sandbox.home);
			if (!server) throw new Error("No editor server runs");
			const editor = await EditorConnection.connect(server.socket);
			try {
				const open = await eventually(
					() =>
						editor.request<{ label?: string; files?: string[] } | null>("nvim_exec_lua", [
							`local review = require("castro.review").current()
							local view = require("diffview.lib").get_current_view()
							if not review or not view then return nil end
							return { label = review.label, files = vim.tbl_map(function(file) return file.path end, view.files.working) }`,
							[],
						]),
					(answer) => Boolean(answer?.files?.length),
				);
				expect(open).toEqual({ label: 'the turn "Change it"', files: ["app.txt"] });
			} finally {
				await editor.close();
			}
		} finally {
			agent.dispose();
		}
	});

	test("a proposed edit you change in the editor is made as you leave it, and one you reject there is not", async ({
		sandbox,
	}) => {
		const env = await install(sandbox);
		const app = join(sandbox.cwd, "app.txt");
		writeFileSync(app, "first line\nsecond line\n");
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "first", newText: "1st" }] } }] },
			{ toolCalls: [{ name: "edit", arguments: { path: "app.txt", edits: [{ oldText: "second", newText: "2nd" }] } }] },
			{ text: "Took yours." },
		]);
		const castro = join(sandbox.home, ".local", "bin", "castro");
		const agent = TerminalSession.start(castro, model.args, { cwd: sandbox.cwd, env: { ...env, ...model.env } });
		let editor: EditorConnection | undefined;
		try {
			await agent.waitForScreen("ctx", 30_000);
			agent.write("/ask on\r");
			await agent.waitForScreen("Ask before editing is on");
			agent.write("Shorten it\r");
			await agent.waitForScreen("Edit app.txt?", 30_000);
			agent.write("e");
			await agent.waitForScreen("Opened it in this workspace's editor", 60_000);
			const [server] = liveEditorServers(sandbox.home);
			if (!server) throw new Error("No editor server runs");
			editor = await EditorConnection.connect(server.socket);
			const connected = editor;
			const opened = await eventually(
				() =>
					connected.request<{ path: string; buffer: number } | null>("nvim_exec_lua", [
						"return require('castro.proposed_edit').current()",
						[],
					]),
				(edit) => edit !== null,
			);
			expect(opened?.path).toBe(app);
			// What you leave on the right is what you accept.
			await editor.request("nvim_exec_lua", [
				"vim.api.nvim_buf_set_lines(..., 0, 1, true, { 'the first line' })",
				[opened?.buffer],
			]);
			agent.write("\r");
			// Answered, the edit is gone from the editor.
			await eventually(
				() => connected.request("nvim_exec_lua", ["return require('castro.proposed_edit').current() == nil", []]),
				(gone) => gone === true,
			);
			// The edit closes there as the dialog ends, and the agent's edit tool then writes your file.
			await eventually(
				() => readFileSync(app, "utf8"),
				(text) => text === "the first line\nsecond line\n",
			);

			// The next one is answered in the editor, which gives the agent what you say there.
			await agent.waitForScreen("2nd", 30_000);
			agent.write("e");
			await eventually(
				() => connected.request<unknown>("nvim_exec_lua", ["return require('castro.proposed_edit').current()", []]),
				(edit) => edit !== null,
				60_000,
			);
			await editor.request("nvim_command", ["CastroReject Leave the second line"]);
			await agent.waitForScreen("Took yours.", 30_000);
			expect(readFileSync(app, "utf8")).toBe("the first line\nsecond line\n");
			const [file] = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
			const told = readFileSync(join(sandbox.agentDir, file ?? ""), "utf8");
			expect(told).toContain("The user changed this edit before accepting it, so app.txt changed as follows instead:");
			expect(told).toContain("+the first line");
			expect(told).toContain("The user rejected this edit, so app.txt is unchanged. They said: Leave the second line");
			expect(
				await editor.request("nvim_exec_lua", ["return require('castro.proposed_edit').current() == nil", []]),
			).toBe(true);
			// And its folder of the agent's own goes as the agent quits.
			const edits = join(sandbox.env.TMPDIR ?? "", "castro-proposed-edits");
			expect(existsSync(edits)).toBe(true);
			agent.write("\x04");
			await agent.waitForExit();
			expect(readdirSync(edits)).toEqual([]);
		} finally {
			await editor?.close();
			agent.dispose();
		}
	});

	test("file references are castro: links, in the agent's text, tool headers and tool output", async ({ sandbox }) => {
		// pi's grep runs Castro's ripgrep, which an offline castro links only when it is installed.
		await seedSearchTools(sandbox.home, castroPackage);
		mkdirSync(join(sandbox.cwd, "src"));
		writeFileSync(
			join(sandbox.cwd, "src", "app.ts"),
			"const first = 1;\nconst second = first + 1;\nconst third = 3;\nconst fourth = 4;\n",
		);
		const model = scriptedModel(sandbox, [
			{ toolCalls: [{ name: "read", arguments: { path: "src/app.ts", offset: 3 } }] },
			{ toolCalls: [{ name: "grep", arguments: { pattern: "= 1;", path: "src" } }] },
			{
				toolCalls: [
					{
						name: "edit",
						arguments: { path: "src/app.ts", edits: [{ oldText: "const fourth = 4;", newText: "const fourth = 40;" }] },
					},
				],
			},
			{ text: "See `src/app.ts:2` and src/app.ts:1:7, but not src/gone.ts:3." },
		]);
		// herdr's panes pass hyperlinks on, as pi finds from TERM_PROGRAM.
		const agent = sandbox.startTerminal([...model.args, "--tools", "read,grep,edit"], {
			env: { ...model.env, TERM_PROGRAM: "herdr" },
		});
		try {
			await agent.waitForScreen("ctx", 30_000);
			agent.write("Look\r");
			await agent.waitForScreen("but not src/gone.ts:3", 30_000);
			const links = agent
				.output()
				.split("\x1b]8;;")
				.slice(1)
				.map((link) =>
					link.slice(0, Math.min(...[link.indexOf("\x1b"), link.indexOf("\x07")].filter((at) => at >= 0))),
				);
			const file = pathToFileURL(join(sandbox.cwd, "src", "app.ts")).href.replace(/^file:/, "castro:");
			const screen = agent.screen();
			// read's header at the line it starts at, grep's folder and the line it found, edit's header at its change,
			// and the text's references.
			expect(links, screen).toContain(`${file}#L3`);
			expect(links, screen).toContain(pathToFileURL(join(sandbox.cwd, "src")).href.replace(/^file:/, "castro:"));
			expect(links, screen).toContain(`${file}#L1`);
			expect(links, screen).toContain(`${file}#L4`);
			expect(links, screen).toContain(`${file}#L2`);
			expect(links, screen).toContain(`${file}#L1C7`);
			expect(links.some((link) => link.startsWith("file:"))).toBe(false);
			expect(links.some((link) => link.includes("gone.ts"))).toBe(false);
			expect(readlinkSync(join(sandbox.agentDir, "bin", "rg"))).toContain(
				join(sandbox.home, ".castro", "tools", "ripgrep@"),
			);
		} finally {
			agent.dispose();
		}
	});
});
