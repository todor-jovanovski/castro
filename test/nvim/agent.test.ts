// The agent's connection to its workspace's editor server (ADR-0020), driven through Castro's own EditorLink against a
// real editor server: where you are, pushed as it changes; what you send from the editor; your answers to proposed
// edits given there; and the editor tools, answered by a real vtsls.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import {
	type EditAnswerFromEditor,
	EditorLink,
	NOT_ANSWERING_MS,
	type SentFromEditor,
} from "../../src/agent/editor-link.ts";
import type { FileDiagnostics, FoundLocations } from "../../src/agent/editor-tools.ts";
import type { EditorState } from "../../src/agent/location-line.ts";
import { type EditorConnection, EditorRequestAbandonedError } from "../../src/editor/rpc.ts";
import { type EditorServerRuntime, editorServerPaths } from "../../src/editor/server.ts";
import { test as base } from "./fixtures.ts";

// A first run installs vtsls from its pinned release.
const INSTALL = { timeout: 180_000 };

interface Agent {
	link: EditorLink;
	states: (EditorState | undefined)[];
	sent: SentFromEditor[];
	answers: EditAnswerFromEditor[];
	/** Waits until a state satisfies done, and returns it. */
	state(done: (state: EditorState | undefined) => boolean): Promise<EditorState | undefined>;
}

/**
 * Waits until an answer satisfies done, for as long as the agent's link lets an editor server take to answer, which only
 * bounds a hang: on a loaded Intel runner, tests of under a second have taken 15.
 */
async function eventually<T>(ask: () => T, done: (answer: T) => boolean, ms = NOT_ANSWERING_MS): Promise<T> {
	const deadline = Date.now() + ms;
	let answer = ask();
	while (!done(answer)) {
		if (Date.now() > deadline) throw new Error(`still ${JSON.stringify(answer)} after ${ms} ms`);
		await new Promise((resolve) => setTimeout(resolve, 50));
		answer = ask();
	}
	return answer;
}

const test = base.extend<{ agent: Agent; screen: EditorConnection }>({
	agent: async ({ editorServer }, use) => {
		editorServer.recordAsWorkspaceEditorServer();
		const states: (EditorState | undefined)[] = [];
		const sent: SentFromEditor[] = [];
		const answers: EditAnswerFromEditor[] = [];
		const link = new EditorLink({
			workspace: editorServer.workspace,
			home: editorServer.home,
			herdrUse: async () => undefined,
			// The editor server runs, so it is claimed, never started.
			runtime: () => ({ home: editorServer.home }) as EditorServerRuntime,
			onState: (state) => states.push(state),
			onSend: (what) => sent.push(what),
			onEditAnswer: (answer) => answers.push(answer),
		});
		link.start();
		try {
			await eventually(
				() => link.connected,
				(connected) => connected,
			);
		} catch (error) {
			throw new Error(
				`The agent did not connect to the editor server.\nCastro's log:\n${editorServer.castroLog(3000)}`,
				{
					cause: error,
				},
			);
		}
		await use({
			link,
			states,
			sent,
			answers,
			state: (done) =>
				eventually(
					() => states.at(-1),
					(state) => done(state),
				),
		});
		await link.stop();
	},
	/** An editor attached to the editor server, as castro editor attaches one. */
	screen: async ({ editorServer }, use) => {
		const connection = await editorServer.connect();
		await connection.request("nvim_ui_attach", [100, 30, { ext_linegrid: true }]);
		await use(connection);
		await connection.close();
	},
});

describe("the agent's connection", () => {
	test("is made again a little later when the editor server it found did not take it", async ({ editorServer }) => {
		editorServer.recordAsWorkspaceEditorServer();
		// Its socket is not there yet, as when it does not answer.
		const socket = editorServerPaths(editorServer.workspace.root, editorServer.home).socket;
		renameSync(socket, `${socket}.away`);
		const link = new EditorLink({
			workspace: editorServer.workspace,
			home: editorServer.home,
			herdrUse: async () => undefined,
			runtime: () => ({ home: editorServer.home }) as EditorServerRuntime,
			onState: () => {},
			onSend: () => {},
			onEditAnswer: () => {},
		});
		try {
			link.start();
			await new Promise((resolve) => setTimeout(resolve, 1500));
			expect(link.connected).toBe(false);
			renameSync(`${socket}.away`, socket);
			await eventually(
				() => link.connected,
				(connected) => connected,
			);
		} finally {
			await link.stop();
		}
	});
});

describe("where you are", () => {
	test("is pushed to the agent as it changes, and stops when no editor is attached", async ({
		editorServer,
		agent,
		screen,
	}) => {
		const file = join(editorServer.home, "notes.txt");
		writeFileSync(file, "first line\nsecond line here\nthird\n");
		await screen.request("nvim_command", [`edit ${file}`]);
		await screen.request("nvim_win_set_cursor", [0, [2, 7]]);
		const moved = await agent.state((state) => state?.location?.line === 2);
		expect(moved).toEqual({
			attached: true,
			location: { path: file, line: 2, column: 8, word: "line", errors: 0 },
		});

		await screen.request("nvim_input", ["v"]);
		await screen.request("nvim_input", ["llll"]);
		const selected = await agent.state((state) => state?.location?.selection !== undefined);
		expect(selected?.location?.selection).toEqual({ from: 2, to: 2, text: "line " });
		await screen.request("nvim_input", ["j"]);
		const lines = await agent.state((state) => state?.location?.selection?.to === 3);
		expect(lines?.location?.selection).toEqual({ from: 2, to: 3 });
		await screen.request("nvim_input", ["<Esc>"]);

		await screen.request("nvim_exec_lua", [
			"local ns = vim.api.nvim_create_namespace('test') vim.diagnostic.set(ns, 0, { { lnum = 0, col = 0, message = 'broken', severity = vim.diagnostic.severity.ERROR } })",
			[],
		]);
		expect((await agent.state((state) => state?.location?.errors === 1))?.location?.errors).toBe(1);

		await screen.request("nvim_ui_detach", []);
		expect(await agent.state((state) => state?.attached === false)).toEqual({ attached: false });
	});

	test("is the file window you were last in, not the window you are in", async ({ editorServer, agent, screen }) => {
		const file = join(editorServer.home, "code.txt");
		writeFileSync(file, "alpha beta\n");
		await screen.request("nvim_command", [`edit ${file}`]);
		await screen.request("nvim_command", ["botright new"]);
		await screen.request("nvim_command", ["setlocal buftype=nofile"]);
		const state = await agent.state((current) => current?.location !== undefined);
		expect(state?.location?.path).toBe(file);
	});
});

describe("sending from the editor", () => {
	test("delivers the selection to the agent you last sent a message, outside herdr", async ({
		editorServer,
		agent,
		screen,
	}) => {
		const file = join(editorServer.home, "app.ts");
		writeFileSync(file, "const a = 1;\nconst b = 2;\nconst c = 3;\n");
		await screen.request("nvim_command", [`edit ${file}`]);
		agent.link.messaged();
		await screen.request("nvim_input", ["Vj"]);
		await screen.request("nvim_exec_lua", ["require('castro.actions').run('send-to-agent')", []]);
		const [sent] = await eventually(
			() => agent.sent,
			(sent) => sent.length > 0,
		);
		expect(sent).toMatchObject({
			path: file,
			from: 1,
			to: 2,
			filetype: "typescript",
			text: "const a = 1;\nconst b = 2;",
			diagnostics: [],
		});
		expect((await screen.request<{ mode: string }>("nvim_get_mode")).mode).toBe("n");
	});

	test("delivers the errors under the cursor, with their lines", async ({ editorServer, agent, screen }) => {
		const file = join(editorServer.home, "app.ts");
		writeFileSync(file, "const a = 1;\nconst b: number = 'x';\n");
		await screen.request("nvim_command", [`edit ${file}`]);
		await screen.request("nvim_exec_lua", [
			"local ns = vim.api.nvim_create_namespace('test') vim.diagnostic.set(ns, 0, { { lnum = 1, col = 6, end_col = 7, message = 'Type string is not number', code = 2322, source = 'typescript', severity = vim.diagnostic.severity.ERROR } })",
			[],
		]);
		await screen.request("nvim_win_set_cursor", [0, [2, 6]]);
		await screen.request("nvim_exec_lua", ["require('castro.actions').run('send-to-agent')", []]);
		const [sent] = await eventually(
			() => agent.sent,
			(sent) => sent.length > 0,
		);
		expect(sent?.diagnostics).toEqual([
			{
				line: 2,
				column: 7,
				severity: "error",
				code: "2322",
				source: "typescript",
				message: "Type string is not number",
				text: "const b: number = 'x';",
			},
		]);
	});
});

describe("answering a proposed edit in the editor", () => {
	test("gives the agent that proposed it your answer, after what you left on the right is written", async ({
		editorServer,
		agent,
		screen,
	}) => {
		await screen.request("nvim_exec_lua", [
			"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
			[],
		]);
		const notes = join(editorServer.home, "notes.txt");
		writeFileSync(notes, "one\ntwo\n");
		mkdirSync(join(editorServer.home, "edits"));
		const file = join(editorServer.home, "edits", "notes.txt");
		writeFileSync(file, "one\nTWO\n");
		const open = (pid: number) =>
			screen.request("nvim_exec_lua", [
				"require('castro.proposed_edit').open(...)",
				[{ path: notes, file, left: notes, shown: "notes.txt", agent: pid }],
			]);
		const said = () => screen.request<string[]>("nvim_exec_lua", ["return _G.said", []]);
		const answered = (count: number) =>
			eventually(
				() => agent.answers,
				(answers) => answers.length >= count,
			);

		await open(process.pid);
		const right = await screen.request<number>("nvim_exec_lua", [
			"return require('castro.proposed_edit').current().buffer",
			[],
		]);
		await screen.request("nvim_buf_set_lines", [right, 1, 2, true, ["Two"]]);
		await screen.request("nvim_exec_lua", ["require('castro.actions').run('accept-edit')", []]);
		expect((await answered(1))[0]).toEqual({ file, accept: true });
		expect(readFileSync(file, "utf8")).toBe("one\nTwo\n");

		await screen.request("nvim_command", ["CastroReject Keep it in capitals"]);
		expect((await answered(2))[1]).toEqual({ file, reject: "Keep it in capitals" });
		// Asked what the agent should do instead, where the command says nothing; nothing goes when you cancel.
		await screen.request("nvim_exec_lua", ["vim.ui.input = function(_, done) done('  Shorter  ') end", []]);
		await screen.request("nvim_exec_lua", ["require('castro.actions').run('reject-edit')", []]);
		expect((await answered(3))[2]).toEqual({ file, reject: "Shorter" });
		await screen.request("nvim_exec_lua", ["vim.ui.input = function(_, done) done(nil) end", []]);
		await screen.request("nvim_command", ["CastroReject"]);

		// Outside its tab, and from an agent that is not connected, it says so and gives nothing.
		await screen.request("nvim_command", ["tabnew"]);
		await screen.request("nvim_command", ["CastroAccept"]);
		expect(await said()).toContain("No proposed edit of the agent's is open in this tab");
		await open(1);
		await screen.request("nvim_command", ["CastroAccept"]);
		expect(await said()).toContain(
			"The agent that proposed this edit is not connected to this editor; answer it in the agent",
		);
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(agent.answers).toHaveLength(3);
	});
});

describe("the editor tools", () => {
	test(
		"answer definitions, usages and diagnostics from vtsls, with progress while it loads",
		INSTALL,
		async ({ editorServer, agent }) => {
			const project = join(editorServer.home, "project");
			mkdirSync(project);
			writeFileSync(join(project, "tsconfig.json"), '{ "compilerOptions": { "strict": true } }\n');
			writeFileSync(join(project, "greet.ts"), 'export function greet(name: string) {\n  return "Hi " + name;\n}\n');
			writeFileSync(
				join(project, "main.ts"),
				'import { greet } from "./greet";\ngreet("you");\nconst n: number = greet("me");\n',
			);
			const progress: string[] = [];
			const definition = await agent.link.request<FoundLocations>(
				"definition",
				{ path: join(project, "main.ts"), line: 2, symbol: "greet", occurrence: null },
				{ onProgress: (text) => progress.push(text) },
			);
			expect(definition.files).toEqual([
				{ path: join(project, "greet.ts"), line: 1, column: 17, text: "export function greet(name: string) {" },
			]);
			expect(progress.length).toBeGreaterThan(0);

			const usages = await agent.link.request<FoundLocations>("usages", {
				path: join(project, "greet.ts"),
				line: 1,
				symbol: "greet",
				occurrence: null,
			});
			expect(usages.files.map((found) => `${found.path.slice(project.length + 1)}:${found.line}`).sort()).toEqual([
				"main.ts:1",
				"main.ts:2",
				"main.ts:3",
			]);

			const { files } = await agent.link.request<{ files: FileDiagnostics[] }>("diagnostics", {
				paths: [join(project, "main.ts"), join(project, "greet.ts")],
			});
			expect(files.map((file) => file.path)).toEqual([join(project, "main.ts"), join(project, "greet.ts")]);
			expect(files[0]?.diagnostics).toMatchObject([{ line: 3, severity: "error", source: "ts" }]);
			expect(files[1]?.diagnostics).toEqual([]);
		},
	);

	test("say so when the symbol is not on the line, or the file type has no language server", async ({
		editorServer,
		agent,
	}) => {
		const file = join(editorServer.home, "notes.txt");
		writeFileSync(file, "nothing here\n");
		await expect(
			agent.link.request("definition", { path: file, line: 1, symbol: "missing", occurrence: null }),
		).rejects.toThrow('"missing" is not on line 1 of notes.txt, which reads: nothing here');
		await expect(
			agent.link.request("definition", { path: file, line: 1, symbol: "here", occurrence: null }),
		).rejects.toThrow("There is no language server for text files such as notes.txt");
		await expect(
			agent.link.request("usages", {
				path: join(editorServer.home, "gone.ts"),
				line: 1,
				symbol: "x",
				occurrence: null,
			}),
		).rejects.toThrow("gone.ts does not exist");
		expect(
			await agent.link.request<{ files: FileDiagnostics[] }>("diagnostics", {
				paths: [join(editorServer.home, "gone.ts")],
			}),
		).toEqual({ files: [{ path: join(editorServer.home, "gone.ts"), diagnostics: [], missing: true }] });
	});

	test("fail when the editor server stops before it answers", INSTALL, async ({ editorServer, agent }) => {
		const file = join(editorServer.home, "dying.ts");
		writeFileSync(file, "export const dying = 1;\n");
		const asked = agent.link.request(
			"usages",
			{ path: file, line: 1, symbol: "dying", occurrence: null },
			{ onProgress: () => editorServer.kill() },
		);
		await expect(asked).rejects.toThrow("stopped before it answered");
	});

	test(
		"are abandoned when cancelled, which cancels them in the editor server",
		INSTALL,
		async ({ editorServer, agent, editor }) => {
			const file = join(editorServer.home, "slow.ts");
			writeFileSync(file, "export const slow = 1;\n");
			const cancel = new AbortController();
			const asked = agent.link.request(
				"usages",
				{ path: file, line: 1, symbol: "slow", occurrence: null },
				{ signal: cancel.signal, onProgress: () => cancel.abort() },
			);
			await expect(asked).rejects.toBeInstanceOf(EditorRequestAbandonedError);
			// The editor server forgets the request, cancelling what it waited for.
			const deadline = Date.now() + 10_000;
			while ((await editor.request<number>("nvim_exec_lua", ["return require('castro.request').pending()", []])) > 0) {
				if (Date.now() > deadline) throw new Error("the editor server kept the abandoned request");
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		},
	);
});
