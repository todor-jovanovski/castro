// The editor server lifecycle (ADR-0011): started detached when first needed, under a lock, replaced when dead, and
// stopped by itself when unused.
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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
	setAsideDir,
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

/** A herdr session's socket, in the session's folder, which herdr keeps until the session is deleted. */
function herdrSession(home: string, name: string): string {
	const folder = join(home, "herdr", "sessions", name);
	mkdirSync(folder, { recursive: true });
	return join(folder, "herdr.sock");
}

async function connect(record: EditorServerRecord) {
	return EditorConnection.connect(record.socket);
}

/** The first things the editor server says once an editor attaches, as one does after it started. */
async function notifications(editor: EditorConnection, count: number): Promise<string[]> {
	await editor.request("nvim_exec_lua", [
		"_G.said = {} vim.notify = function(message) table.insert(_G.said, message) end",
		[],
	]);
	await editor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
	const said = () => editor.request<string[]>("nvim_exec_lua", ["return _G.said", []]);
	const deadline = Date.now() + 10_000;
	while ((await said()).length < count && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return said();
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

	test("never stop while an editor is attached, and stop with unsaved changes once none is", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime({ idleStopMs: 1000 }));
		const attachedEditor = await connect(record);
		await attachedEditor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		const editor = await connect(record);
		writeFileSync(join(workspace.root, "notes.txt"), "draft\n");
		await editor.request("nvim_command", [`edit ${join(workspace.root, "notes.txt")}`]);
		await editor.request("nvim_buf_set_lines", [0, 0, 1, false, ["changed"]]);
		await editor.request("nvim_command", ["hide enew"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["unsaved"]]);
		await new Promise((resolve) => setTimeout(resolve, 3000));
		expect(isRecordedServerLive(record)).toBe(true);

		// Detached, what autosave cannot save is set aside rather than keep it up.
		await attachedEditor.close();
		await editor.close();
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
		expect(castroLog(sandbox.home)).toMatch(
			/stopping the editor server for .*: no editor and no agent request for 0 minutes; set aside unsaved changes in a buffer with no file\n/,
		);
		expect(readFileSync(join(workspace.root, "notes.txt"), "utf8")).toBe("changed\n");
	});

	test("set unsaved changes aside when they stop, and the next one restores them with their undo history", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const first = await ensureEditorServer(workspace, runtime);
		let editor = await connect(first);
		const scratch = await editor.request<number>("nvim_get_current_buf");
		await editor.request("nvim_buf_set_lines", [scratch, 0, -1, false, ["typed", "with\u0000zero"]]);
		// A new file in a folder that is not there yet, which autosave cannot write.
		await editor.request("nvim_command", ["hide edit drafts/draft.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["one", "two"]]);
		// Two changes, the second of which u undoes after the restore; setting undolevels ends an undo block.
		await editor.request("nvim_exec_lua", [
			"vim.cmd('normal! ggAx') vim.o.undolevels = vim.o.undolevels vim.cmd('normal! Gdd') vim.bo.fileformat = 'dos'",
			[],
		]);
		// A buffer with no file whose text was typed and deleted again holds nothing to set aside.
		await editor.request("nvim_command", ["enew"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["gone"]]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, [""]]);
		editor.notify("nvim_command", ["CastroStop"]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(first))).toBe(true);
		expect(castroLog(sandbox.home)).toContain(
			"you asked; set aside unsaved changes in a buffer with no file and drafts/draft.txt\n",
		);
		expect(readdirSync(setAsideDir(workspace.root, sandbox.home)).length).toBeGreaterThan(0);

		const second = await ensureEditorServer(workspace, runtime);
		editor = await connect(second);
		const said = await notifications(editor, 1);
		const buffers = await editor.request<{ name: string; lines: string[]; modified: boolean; ff: string }[]>(
			"nvim_exec_lua",
			[
				`return vim.tbl_map(function(buffer)
					return { name = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ':.'), lines = vim.api.nvim_buf_get_lines(buffer, 0, -1, false), modified = vim.bo[buffer].modified, ff = vim.bo[buffer].fileformat }
				end, vim.tbl_filter(function(buffer) return vim.bo[buffer].buflisted end, vim.api.nvim_list_bufs()))`,
				[],
			],
		);
		expect(buffers).toContainEqual({ name: "", lines: ["typed", "with\u0000zero"], modified: true, ff: "unix" });
		expect(buffers).toContainEqual({ name: "drafts/draft.txt", lines: ["onex"], modified: true, ff: "dos" });
		expect(said).toContain(
			"Restored the unsaved changes set aside when this workspace's editor server stopped: a buffer with no file and drafts/draft.txt.",
		);
		const undone = await editor.request<string[]>("nvim_exec_lua", [
			"vim.cmd('buffer drafts/draft.txt') vim.cmd('silent undo') return vim.api.nvim_buf_get_lines(0, 0, -1, false)",
			[],
		]);
		expect(undone).toEqual(["onex", "two"]);
		expect(existsSync(setAsideDir(workspace.root, sandbox.home))).toBe(false);
		expect(castroLog(sandbox.home)).toContain("restored set-aside changes in 2 buffers\n");
		await editor.close();
	});

	test("keep running, and say why, when their unsaved changes cannot be set aside", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime());
		const editor = await connect(record);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["typed"]]);
		// A file where the folder would go, as a full disk or lost permissions would stop it being written.
		mkdirSync(join(sandbox.home, ".castro", "set-aside"), { recursive: true });
		writeFileSync(setAsideDir(workspace.root, sandbox.home), "");
		const said = await editor.request<string>("nvim_exec_lua", [
			"local said vim.notify = function(message) said = message end vim.cmd('CastroStop') return said",
			[],
		]);
		expect(said).toMatch(/^The editor server keeps running: its unsaved changes could not be set aside \(.+\)\.$/);
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(isRecordedServerLive(record)).toBe(true);
		expect(await editor.request("nvim_exec_lua", ["return require('castro.idle').claim()", []])).toBe("ok");
		expect(castroLog(sandbox.home)).toContain(`not stopping the editor server for ${workspace.root}: `);
		await editor.close();
	});

	test("leave set aside only what they held as they stopped, after a write while stopping or a stop that failed", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		let record = await ensureEditorServer(workspace, runtime);
		let editor = await connect(record);
		// Buffers with no file, which autosave cannot save.
		const [saved, changed] = await editor.request<number[]>("nvim_exec_lua", [
			`local buffers = {}
			for _ = 1, 2 do
				vim.cmd('hide enew')
				vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'mine' })
				table.insert(buffers, vim.api.nvim_get_current_buf())
			end
			return buffers`,
			[],
		]);
		// What you do right after :CastroStop, before it exits.
		editor.notify("nvim_exec_lua", [
			`local saved, changed = ...
			require('castro.idle').stop('you asked')
			vim.cmd('silent buffer ' .. saved .. ' | silent write saved.txt')
			vim.api.nvim_buf_set_lines(changed, 0, -1, false, { 'mine, then more' })`,
			[saved, changed],
		]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);

		record = await ensureEditorServer(workspace, runtime);
		editor = await connect(record);
		expect(await notifications(editor, 1)).toEqual([
			"Restored the unsaved changes set aside when this workspace's editor server stopped: a buffer with no file.",
		]);
		expect(
			await editor.request("nvim_exec_lua", [
				"return vim.tbl_map(function(buffer) return vim.api.nvim_buf_get_lines(buffer, 0, -1, false) end, vim.tbl_filter(function(buffer) return vim.bo[buffer].modified end, vim.api.nvim_list_bufs()))",
				[],
			]),
		).toEqual([["mine, then more"]]);
		expect(readFileSync(join(workspace.root, "saved.txt"), "utf8")).toBe("mine\n");

		// A stop that could not set everything aside, as a disk filling up halfway would, leaves nothing set aside, and
		// :CastroStop! then discards the changes as it says.
		await editor.request("nvim_command", ["hide enew"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine again"]]);
		const failed = await editor.request<[boolean, string?]>("nvim_exec_lua", [
			`local encode, written = vim.json.encode, 0
			vim.json.encode = function(...) written = written + 1 if written == 2 then error('disk full') end return encode(...) end
			local stopped, err = require('castro.idle').stop('no editor and no agent request for 180 minutes')
			vim.json.encode = encode
			return { stopped, err }`,
			[],
		]);
		expect(failed).toEqual([false, expect.stringContaining("disk full")]);
		expect(existsSync(setAsideDir(workspace.root, sandbox.home))).toBe(false);
		editor.notify("nvim_command", ["CastroStop!"]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
		expect(existsSync(setAsideDir(workspace.root, sandbox.home))).toBe(false);
	});

	test("restore changes to a file another editor server has open, without asking about its swap file", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const first = await ensureEditorServer(workspace, runtime);
		let editor = await connect(first);
		const shared = join(workspace.root, "shared.txt");
		writeFileSync(shared, "base\n");
		// Another workspace's editor server, as a link from that checkout opens it there, holds a swap file for it.
		const otherRoot = join(sandbox.home, "other");
		mkdirSync(otherRoot);
		const other = await connect(await ensureEditorServer(workspaceOf(otherRoot, sandbox.home), runtime));
		await other.request("nvim_command", [`edit ${shared}`]);
		await other.request("nvim_buf_set_lines", [0, 0, -1, false, ["theirs"]]);
		expect(await other.request("nvim_call_function", ["swapname", ["%"]])).not.toBe("");
		expect(await waitUntil(() => readFileSync(shared, "utf8") === "theirs\n")).toBe(true);
		// The save writes the undo file after the file, which a request answered after it has finished waits for.
		await other.request("nvim_eval", ["1"]);
		await editor.request("nvim_command", ["edit shared.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine"]]);
		// Written again meanwhile, so autosave leaves this one's changes unsaved.
		writeFileSync(shared, "theirs again\n");
		editor.notify("nvim_command", ["CastroStop"]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(first))).toBe(true);

		editor = await connect(await ensureEditorServer(workspace, runtime));
		expect(
			await editor.request("nvim_exec_lua", [
				"local buffer = vim.fn.bufnr(...) return { vim.api.nvim_buf_get_lines(buffer, 0, -1, false), vim.bo[buffer].readonly }",
				[shared],
			]),
		).toEqual([["mine"], false]);
		await editor.close();
		await other.close();
	});

	test("show a file that changed on disk since its changes were set aside beside them, and say so", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const first = await ensureEditorServer(workspace, runtime);
		let editor = await connect(first);
		writeFileSync(join(workspace.root, "pulled.txt"), "base\n");
		writeFileSync(join(workspace.root, "deleted.txt"), "base\n");
		writeFileSync(join(workspace.root, "meanwhile.txt"), "base\n");
		await editor.request("nvim_command", ["hide edit meanwhile.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine meanwhile"]]);
		// Changed on disk while its changes were unsaved, which Neovim would have warned of, and the same since.
		writeFileSync(join(workspace.root, "meanwhile.txt"), "theirs, written while yours were unsaved\n");
		// Files you may not write, which autosave leaves unsaved.
		await editor.request("nvim_command", ["hide edit pulled.txt"]);
		chmodSync(join(workspace.root, "pulled.txt"), 0o444);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine"]]);
		await editor.request("nvim_command", ["hide edit deleted.txt"]);
		chmodSync(join(workspace.root, "deleted.txt"), 0o444);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine too"]]);
		editor.notify("nvim_command", ["CastroStop"]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(first))).toBe(true);
		// As a git pull would.
		chmodSync(join(workspace.root, "pulled.txt"), 0o644);
		writeFileSync(join(workspace.root, "pulled.txt"), "theirs\n");
		rmSync(join(workspace.root, "deleted.txt"));

		editor = await connect(await ensureEditorServer(workspace, runtime));
		const said = await notifications(editor, 4);
		expect(said).toContain(
			"meanwhile.txt changed on disk since you last saved it; your changes are in its buffer, beside the file on disk in tab 2.",
		);
		expect(said).toContain(
			"pulled.txt changed on disk since you last saved it; your changes are in its buffer, beside the file on disk in tab 3.",
		);
		expect(said).toContain("deleted.txt is gone from disk, so its changes are all there is of it until you save them.");
		const tab = await editor.request<{ name: string; lines: string[]; diff: boolean }[]>("nvim_exec_lua", [
			`return vim.tbl_map(function(window)
				local buffer = vim.api.nvim_win_get_buf(window)
				return { name = vim.fn.fnamemodify(vim.api.nvim_buf_get_name(buffer), ':.'), lines = vim.api.nvim_buf_get_lines(buffer, 0, -1, false), diff = vim.wo[window].diff }
			end, vim.api.nvim_tabpage_list_wins(vim.api.nvim_list_tabpages()[3]))`,
			[],
		]);
		expect(tab).toEqual([
			{ name: "pulled.txt (on disk)", lines: ["theirs"], diff: true },
			{ name: "pulled.txt", lines: ["mine"], diff: true },
		]);
		await editor.close();
	});

	test("show a file that was new when its changes were set aside, and is on disk now, beside them", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const first = await ensureEditorServer(workspace, runtime);
		let editor = await connect(first);
		// In a folder that is not there yet, so autosave cannot write it.
		await editor.request("nvim_command", ["edit fresh/new.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["mine"]]);
		editor.notify("nvim_command", ["CastroStop"]);
		await editor.closed;
		expect(await waitUntil(() => !isRecordedServerLive(first))).toBe(true);
		mkdirSync(join(workspace.root, "fresh"));
		writeFileSync(join(workspace.root, "fresh", "new.txt"), "theirs\n");

		editor = await connect(await ensureEditorServer(workspace, runtime));
		expect(await notifications(editor, 2)).toContain(
			"fresh/new.txt is on disk now, though it was not when its changes were set aside; your changes are in its buffer, beside the file on disk in tab 2.",
		);
		const onDisk = await editor.request<string[]>("nvim_exec_lua", [
			"return vim.api.nvim_buf_get_lines(vim.fn.bufnr('fresh/new.txt (on disk)'), 0, -1, false)",
			[],
		]);
		expect(onDisk).toEqual(["theirs"]);
		await editor.close();
	});

	test("are stopped by :CastroStop, which says what of yours keeps them, and by :CastroStop! anyway", async ({
		sandbox,
	}) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const record = await ensureEditorServer(workspace, sandbox.runtime());
		const editor = await connect(record);
		writeFileSync(join(workspace.root, "notes.txt"), "draft\n");
		await editor.request("nvim_command", ["edit notes.txt"]);
		await editor.request("nvim_buf_set_lines", [0, 0, 1, false, ["changed"]]);
		await editor.request("nvim_command", ["hide enew"]);
		await editor.request("nvim_buf_set_lines", [0, 0, -1, false, ["unsaved"]]);
		await editor.request("nvim_command", ["hide terminal sleep 60"]);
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
			"The editor server keeps running: a running terminal job; :CastroStop! stops it anyway.",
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

		// What autosave can save is saved, and what it cannot is discarded.
		editor.notify("nvim_command", ["CastroStop!"]);
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
		expect(readFileSync(join(workspace.root, "notes.txt"), "utf8")).toBe("changed\n");
		expect(existsSync(setAsideDir(workspace.root, sandbox.home))).toBe(false);
		// Written as src/log.ts writes its lines.
		expect(castroLog(sandbox.home)).toContain(
			` ${record.pid} editor: stopping the editor server for ${workspace.root}: you asked, discarding a running terminal job and unsaved changes in a buffer with no file\n`,
		);
		expect(castroLog(sandbox.home)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \d+ editor: stopping/m);
		await editor.close();
	});

	test("stop once no herdr workspace that used them is open and no editor is attached", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const session = herdrSession(sandbox.home, "work");
		const other = herdrSession(sandbox.home, "default");
		const record = await ensureEditorServer(workspace, runtime, { session, workspace: "w1" });
		await ensureEditorServer(workspace, runtime, { session, workspace: "w2" });
		await ensureEditorServer(workspace, runtime, { session: other, workspace: "w1" });
		const editor = await connect(record);
		await editor.request("nvim_ui_attach", [80, 24, { ext_linegrid: true }]);
		const agent = await connect(record);
		// As the herdr plugin's hooks tell it, with the workspaces each herdr session has open, listed a moment after the
		// claims above, since a claim in the same millisecond may have come after the list, and those of them that show
		// an editor of it.
		const forget = async (from: string, open: string[], listedAt?: number, showing: string[] = []) => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return agent.request<string>("nvim_exec_lua", [
				"return require('castro.herdr').forget(...)",
				[from, open, listedAt ?? Date.now(), showing],
			]);
		};

		expect(await forget(session, ["w2"])).toBe("used by an open herdr workspace");
		// Each herdr session forgets only its own workspaces.
		expect(await forget(session, [])).toBe("used by an open herdr workspace");
		// A workspace that claimed it after herdr listed what is open is one that list could not know of.
		const listedAt = Date.now() - 1000;
		await ensureEditorServer(workspace, runtime, { session, workspace: "w3" });
		expect(await forget(session, [], listedAt)).toBe("used by an open herdr workspace");
		expect(await forget(session, [])).toBe("used by an open herdr workspace");
		// A workspace showing an editor of it uses it, as one you moved an editor pane to does.
		expect(await forget(session, ["w4"], undefined, ["w4"])).toBe("used by an open herdr workspace");
		expect(await forget(other, [])).toBe("used by an open herdr workspace");
		expect(await forget(session, ["w4"])).toBe("used by an open herdr workspace");
		// A herdr session that was deleted, with its folder, uses it no more.
		rmSync(dirname(session), { recursive: true });
		expect(await forget(other, [])).toBe("an editor is attached");
		expect(castroLog(sandbox.home)).toContain(`herdr session ${session} is gone`);
		expect(isRecordedServerLive(record)).toBe(true);

		// The editor that kept it running leaves, as when herdr closes its pane with the workspace.
		await editor.close();
		expect(await waitUntil(() => !isRecordedServerLive(record))).toBe(true);
		expect(castroLog(sandbox.home)).toContain(
			"stopping the editor server for " +
				`${workspace.root}: no herdr workspace that used it is open and no editor is attached\n`,
		);
		await agent.close();
	});

	test("are never stopped from herdr when never used from it, nor while a terminal job runs", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		const runtime = sandbox.runtime();
		const record = await ensureEditorServer(workspace, runtime);
		const agent = await connect(record);
		const session = herdrSession(sandbox.home, "default");
		const forget = () =>
			agent.request<string>("nvim_exec_lua", ["return require('castro.herdr').forget(...)", [session, [], Date.now()]]);
		expect(await forget()).toBe("never used from herdr");

		await ensureEditorServer(workspace, runtime, { session, workspace: "w1" });
		await agent.request("nvim_command", ["hide terminal sleep 60"]);
		expect(await forget()).toBe("a running terminal job");
		expect(isRecordedServerLive(record)).toBe(true);
		await agent.close();
	});

	test("are never doubled when one does not answer: the command says so", async ({ sandbox }) => {
		const workspace = workspaceOf(sandbox.workspace, sandbox.home);
		// Started with the usual wait for its first claim, which a busy machine's new Neovim may take over a second to answer.
		const record = await ensureEditorServer(workspace, sandbox.runtime());
		const editor = await connect(record);
		// Busy for three seconds without running its event loop.
		editor.notify("nvim_exec_lua", ["local start = vim.uv.hrtime() while vim.uv.hrtime() - start < 3e9 do end", []]);
		await expect(ensureEditorServer(workspace, sandbox.runtime({ claimTimeoutMs: 1000 }))).rejects.toThrow(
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
