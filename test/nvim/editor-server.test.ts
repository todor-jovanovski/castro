// The editor server lifecycle (ADR-0011): started detached when first needed, under a lock, replaced when dead, and
// stopped by itself when unused.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, describe, expect, inject } from "vitest";
import { EditorConnection } from "../../src/editor/rpc.ts";
import {
	type EditorServerRecord,
	type EditorServerRuntime,
	editorServerPaths,
	ensureEditorServer,
	isRecordedServerLive,
	liveEditorServers,
	readRecord,
} from "../../src/editor/server.ts";
import { workspaceOf } from "../../src/editor/workspace.ts";

interface Sandbox {
	home: string;
	workspace: string;
	runtime: (overrides?: Partial<EditorServerRuntime>) => EditorServerRuntime;
}

const test = base.extend<{ sandbox: Sandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: async ({}, use) => {
		// A short home folder, so the editor server's socket fits macOS's limit without falling back to /tmp.
		const home = realpathSync(mkdtempSync("/tmp/castro-h-"));
		const workspace = join(home, "work");
		mkdirSync(workspace);
		const castroPackage = inject("castroPackage");
		const runtime = (overrides: Partial<EditorServerRuntime> = {}): EditorServerRuntime => ({
			build: "0.1.0+test",
			versionDir: castroPackage,
			neovim: inject("neovimProgram"),
			neovimVersion: "test",
			plugins: inject("editorPlugins"),
			node: inject("nodeProgram"),
			script: join(castroPackage, "bin", "castro.js"),
			toolsDir: inject("toolsDir"),
			languageServers: join(home, ".castro", "language-servers.json"),
			home,
			env: { PATH: process.env.PATH, HOME: home, TMPDIR: `${home}/` },
			...overrides,
		});
		await use({ home, workspace, runtime });
		for (const record of liveEditorServers(home)) process.kill(record.pid, "SIGKILL");
		rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	},
});

const castroLog = (home: string) => {
	try {
		return readFileSync(join(home, ".castro", "logs", "castro.log"), "utf8");
	} catch {
		return "";
	}
};

async function waitUntil(condition: () => boolean, ms = 20_000): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (!condition()) {
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	return true;
}

async function connect(record: EditorServerRecord) {
	return EditorConnection.connect(record.socket);
}

describe("editor servers", () => {
	test("start detached when first needed, in their workspace, and are found again", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime());
		expect(record.socket).toBe(editorServerPaths(workspace.root, sandbox.home).socket);
		expect(record.socket.startsWith(join(sandbox.home, ".castro", "editor-servers"))).toBe(true);
		expect(readRecord(editorServerPaths(workspace.root, sandbox.home).record)).toEqual(record);
		const editor = await connect(record);
		expect(await editor.request("nvim_call_function", ["getcwd", []])).toBe(workspace.root);
		await editor.close();

		expect((await ensureEditorServer(workspace, sandbox.runtime())).pid).toBe(record.pid);
		expect(liveEditorServers(sandbox.home)).toEqual([record]);
		expect(castroLog(sandbox.home)).toContain(`started an editor server for ${workspace.root}, pid ${record.pid}`);
	});

	test("are started once when two commands need one at the same time", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const [first, second, third] = await Promise.all(
			[1, 2, 3].map(() => ensureEditorServer(workspace, sandbox.runtime())),
		);
		expect(second?.pid).toBe(first?.pid);
		expect(third?.pid).toBe(first?.pid);
		expect(castroLog(sandbox.home).match(/started an editor server/g)).toHaveLength(1);
	});

	test("are replaced when they died", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const dead = await ensureEditorServer(workspace, sandbox.runtime());
		process.kill(dead.pid, "SIGKILL");
		expect(await waitUntil(() => !isRecordedServerLive(dead))).toBe(true);
		const replacement = await ensureEditorServer(workspace, sandbox.runtime());
		expect(replacement.pid).not.toBe(dead.pid);
		expect(castroLog(sandbox.home)).toContain(`replacing the editor server for ${workspace.root}, pid ${dead.pid}`);
	});

	test("stop themselves when unused, and a command then starts another", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime({ idleStopMs: 1500 });
		const first = await ensureEditorServer(workspace, runtime);
		expect(await waitUntil(() => !isRecordedServerLive(first))).toBe(true);
		// Its record stays until a command or an update forgets it.
		const paths = editorServerPaths(workspace.root, sandbox.home);
		expect(liveEditorServers(sandbox.home)).toEqual([]);
		expect(readRecord(paths.record)).toBeUndefined();
		expect(castroLog(sandbox.home)).toMatch(
			/stopping the editor server for .*: no editor and no agent request for 0 minutes/,
		);
		expect((await ensureEditorServer(workspace, runtime)).pid).not.toBe(first.pid);
	});

	test("never stop while an editor is attached, or with unsaved changes", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime({ idleStopMs: 1000 }));
		const attachedEditor = await connect(record);
		await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		const editor = await connect(record);
		writeFileSync(join(workspace.root, "notes.txt"), "draft\n");
		await editor.request("nvim_command", [`edit ${join(workspace.root, "notes.txt")}`]);
		const buffer = await editor.request<number>("nvim_get_current_buf");
		await editor.request("nvim_buf_set_lines", [buffer, 0, 1, false, ["unsaved"]]);
		await new Promise((resolve) => setTimeout(resolve, 3000));
		expect(isRecordedServerLive(record)).toBe(true);

		// Detached, the unsaved change still keeps it up.
		await attachedEditor.close();
		await new Promise((resolve) => setTimeout(resolve, 3000));
		expect(isRecordedServerLive(record)).toBe(true);

		// Saved, nothing does.
		await editor.request("nvim_exec_lua", ["vim.api.nvim_buf_call(..., function() vim.cmd.write() end)", [buffer]]);
		await editor.close();
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
	});

	test("say which buffer holds unsaved changes, and count none in a buffer with no file and no text", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime({ idleStopMs: 1000 }));
		const editor = await connect(record);
		const busy = () => editor.request<string | null>("nvim_exec_lua", ["return require('castro.idle').busy()", []]);
		const first = await editor.request<number>("nvim_get_current_buf");
		await editor.request("nvim_buf_set_lines", [first, 0, -1, false, ["typed"]]);
		expect(await busy()).toBe("unsaved changes in a buffer with no file");

		mkdirSync(join(workspace.root, "notes"));
		writeFileSync(join(workspace.root, "notes", "draft.txt"), "draft\n");
		await editor.request("nvim_command", ["hide edit notes/draft.txt"]);
		const draft = await editor.request<number>("nvim_get_current_buf");
		await editor.request("nvim_buf_set_lines", [draft, 0, 1, false, ["unsaved"]]);
		await editor.request("nvim_buf_set_lines", [first, 0, -1, false, [""]]);
		expect(await editor.request("nvim_get_option_value", ["modified", { buf: first }])).toBe(true);
		expect(await busy()).toBe("unsaved changes in notes/draft.txt");

		// What was typed in the first buffer and deleted again keeps nothing up.
		await editor.request("nvim_exec_lua", ["vim.api.nvim_buf_call(..., function() vim.cmd.write() end)", [draft]]);
		expect(await busy()).toBeNull();
		await editor.close();
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
	});

	test("are stopped by :CastroStop, which says what of yours keeps them, and by :CastroStop! anyway", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime());
		const editor = await connect(record);
		writeFileSync(join(workspace.root, "notes.txt"), "draft\n");
		await editor.request("nvim_command", ["edit notes.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, 1, false, ["unsaved"]]);
		const stop = (command: string) =>
			editor.request<string>("nvim_exec_lua", [
				`local said
				local notify = vim.notify
				vim.notify = function(message) said = message end
				vim.cmd(...)
				vim.notify = notify
				return said`,
				[command],
			]);
		expect(await stop("CastroStop")).toBe(
			"The editor server keeps running: unsaved changes in notes.txt; :CastroStop! stops it anyway.",
		);

		// What Castro is installing holds off even :CastroStop!.
		await editor.request("nvim_exec_lua", [
			"local tools = require('castro.tools') _G.working = tools.working tools.working = function() return 'castro running ensure-tools' end",
			[],
		]);
		expect(await stop("CastroStop!")).toBe(
			"The editor server keeps running: castro running ensure-tools; try again when it is done.",
		);
		await editor.request("nvim_exec_lua", ["require('castro.tools').working = _G.working", []]);
		expect(isRecordedServerLive(record)).toBe(true);

		editor.notify("nvim_command", ["CastroStop!"]);
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
		expect(readFileSync(join(workspace.root, "notes.txt"), "utf8")).toBe("draft\n");
		// Written as src/log.ts writes its lines.
		expect(castroLog(sandbox.home)).toContain(
			` ${record.pid} editor: stopping the editor server for ${workspace.root}: you asked, discarding unsaved changes in notes.txt\n`,
		);
		expect(castroLog(sandbox.home)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \d+ editor: stopping/m);
		await editor.close();
	});

	test("are never doubled when one does not answer: the command says so", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime({ claimTimeoutMs: 1000 });
		const record = await ensureEditorServer(workspace, runtime);
		const editor = await connect(record);
		// Busy for three seconds without running its event loop.
		editor.notify("nvim_exec_lua", ["local start = vim.uv.hrtime() while vim.uv.hrtime() - start < 3e9 do end", []]);
		await expect(ensureEditorServer(workspace, runtime)).rejects.toThrow(
			`The editor server for ${workspace.root}, pid ${record.pid}, has not answered for 1 s; it may be busy`,
		);
		expect(liveEditorServers(sandbox.home)).toEqual([record]);
		await editor.close();
	});

	test("that cannot start say why, and leave nothing behind", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		await expect(
			ensureEditorServer(workspace, sandbox.runtime({ neovim: join(sandbox.home, "no-such-nvim") })),
		).rejects.toThrow(
			`Could not start an editor server for ${workspace.root}: spawn ${join(sandbox.home, "no-such-nvim")} ENOENT`,
		);
		expect(liveEditorServers(sandbox.home)).toEqual([]);
	});

	test("belong to no pane: what they start never learns the pane that started them", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const herdr = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_TAB_ID: "w1:t1", HERDR_SOCKET_PATH: "/herdr.sock" };
		const record = await ensureEditorServer(
			workspace,
			sandbox.runtime({ env: { ...sandbox.runtime().env, ...herdr } }),
		);
		const editor = await connect(record);
		const seen = await editor.request<string>("nvim_exec_lua", [
			"return vim.fn.system({ '/bin/sh', '-c', 'printf %s \"$HERDR_PANE_ID,$HERDR_TAB_ID,$HERDR_SOCKET_PATH\"' })",
			[],
		]);
		expect(seen).toBe(",,/herdr.sock");
		await editor.close();
	});

	test("are kept by an agent's requests", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime({ idleStopMs: 1500 }));
		const agent = await connect(record);
		for (let second = 0; second < 4; second++) {
			await agent.request("nvim_exec_lua", ["require('castro.idle').touch()", []]);
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		expect(isRecordedServerLive(record)).toBe(true);
		await agent.close();
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
	});
});
