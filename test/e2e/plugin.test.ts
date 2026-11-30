// Castro's herdr plugin, installed as you would install Castro (the spec's "Processes"): the editor pane, links,
// stopping editor servers no open herdr workspace uses, and bringing editors back after herdr restarts.
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { type EditorServerRecord, isRecordedServerLive, liveEditorServers } from "../../src/editor/server.ts";
import { editorSocketOf } from "../../src/herdr/editor-pane.ts";
import type { TestHerdr } from "../support/herdr.ts";
import { castroTest as test } from "./fixtures.ts";

interface Pane {
	pane_id: string;
	tab_id: string;
	workspace_id: string;
	focused: boolean;
}

interface Tab {
	tab_id: string;
	label: string;
	focused: boolean;
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

// Each wait only bounds a hang, so it allows for a machine busy with the rest of the suite.
async function waitFor<T>(what: string, find: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const found = await find();
		if (found !== undefined) return found;
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** A workspace on a folder of its own in the test's root, focused, and its root pane. */
async function newWorkspace(
	herdr: TestHerdr,
	name: string,
): Promise<{ workspace: string; pane: string; folder: string }> {
	const folder = join(herdr.root, name);
	mkdirSync(folder, { recursive: true });
	const created = await herdr.cli<{ workspace: { workspace_id: string }; root_pane: { pane_id: string } }>(
		"workspace",
		"create",
		"--cwd",
		folder,
		"--focus",
	);
	return { workspace: created.workspace.workspace_id, pane: created.root_pane.pane_id, folder: realpathSync(folder) };
}

/** Runs one of the plugin's actions where you are, as its shortcut does, and waits for it to finish. */
async function invoke(herdr: TestHerdr, action: string): Promise<void> {
	const invoked = await herdr.cli<{ log: { log_id: string } }>("plugin", "action", "invoke", `castro.${action}`);
	await finished(herdr, invoked.log.log_id);
}

async function finished(herdr: TestHerdr, logId: string): Promise<void> {
	const log = await waitFor(`castro.${logId}`, async () => {
		const { logs } = await herdr.cli<{ logs: { log_id: string; status: string; stderr?: string }[] }>(
			"plugin",
			"log",
			"list",
			"--plugin",
			"castro",
		);
		const found = logs.find((entry) => entry.log_id === logId);
		return found && found.status !== "running" ? found : undefined;
	});
	if (log.status !== "succeeded") throw new Error(`The plugin's command ${log.status}: ${log.stderr}`);
}

/** Waits for the plugin's hooks for an event, run since a time, to finish. */
async function hooksRan(herdr: TestHerdr, event: string, since: number): Promise<void> {
	await waitFor(`The plugin's ${event} hooks`, async () => {
		const { logs } = await herdr.cli<{ logs: { event?: string; status: string; started_unix_ms: number }[] }>(
			"plugin",
			"log",
			"list",
			"--plugin",
			"castro",
		);
		const ran = logs.filter((log) => log.event === event && log.started_unix_ms >= since);
		return ran.length > 0 && ran.every((log) => log.status !== "running") ? true : undefined;
	});
}

/** The editor server an editor in a pane is attached to, if it shows one. */
async function editorIn(herdr: TestHerdr, pane: string): Promise<string | undefined> {
	const info = await herdr
		.cli<{ process_info: { foreground_processes?: { argv?: string[] }[] } }>("pane", "process-info", "--pane", pane)
		.catch(() => undefined);
	for (const process of info?.process_info.foreground_processes ?? []) {
		const socket = editorSocketOf(process.argv ?? []);
		if (socket) return socket;
	}
	return undefined;
}

/** The pane of a workspace that shows an editor, once one does. */
async function editorPane(herdr: TestHerdr, workspace: string): Promise<Pane & { socket: string }> {
	return waitFor(`An editor in ${workspace}`, async () => {
		for (const pane of await panes(herdr, workspace)) {
			const socket = await editorIn(herdr, pane.pane_id);
			if (socket) return { ...pane, socket };
		}
		return undefined;
	});
}

async function panes(herdr: TestHerdr, workspace: string): Promise<Pane[]> {
	return (await herdr.cli<{ panes: Pane[] }>("pane", "list", "--workspace", workspace)).panes;
}

async function tabs(herdr: TestHerdr, workspace: string): Promise<Tab[]> {
	return (await herdr.cli<{ tabs: Tab[] }>("tab", "list", "--workspace", workspace)).tabs;
}

function serverOf(herdr: TestHerdr, folder: string): EditorServerRecord {
	const record = liveEditorServers(herdr.home).find((server) => server.workspace === folder);
	if (!record) throw new Error(`No editor server runs for ${folder}`);
	return record;
}

async function inEditor<T>(socket: string, lua: string): Promise<T> {
	const connection = await EditorConnection.connect(socket);
	try {
		return await connection.request<T>("nvim_exec_lua", [lua, []]);
	} finally {
		await connection.close();
	}
}

describe("Castro's herdr plugin", () => {
	test("opens the editor in a tab of its own named editor, and focuses it when it is there", async ({ herdr }) => {
		const { workspace, folder } = await newWorkspace(herdr, "project");
		const [rootTab] = await tabs(herdr, workspace);
		await invoke(herdr, "open-editor");
		const editor = await editorPane(herdr, workspace);
		const server = serverOf(herdr, folder);
		expect(editor.socket).toBe(server.socket);
		expect(await tabs(herdr, workspace)).toContainEqual(
			expect.objectContaining({ tab_id: editor.tab_id, label: "editor", focused: true }),
		);
		// It remembers the herdr workspace it was opened for.
		const remembered = await inEditor<Record<string, Record<string, number>>>(
			server.socket,
			"return require('castro.herdr').remembered()",
		);
		expect(Object.values(remembered).flatMap((workspaces) => Object.keys(workspaces))).toEqual([workspace]);

		await herdr.cli("tab", "focus", rootTab?.tab_id ?? "");
		await invoke(herdr, "open-editor");
		expect((await panes(herdr, workspace)).find((p) => p.focused)?.pane_id).toBe(editor.pane_id);
		expect(await tabs(herdr, workspace)).toHaveLength(2);
		expect(liveEditorServers(herdr.home)).toHaveLength(1);
	});

	test("opens a new editor when the editor server the editor pane shows is stopping", async ({ herdr }) => {
		const { workspace, folder } = await newWorkspace(herdr, "project");
		await invoke(herdr, "open-editor");
		const first = await editorPane(herdr, workspace);
		const stopping = serverOf(herdr, folder);
		// Stopping for a few seconds, as while Roslyn takes its time to stop.
		await inEditor(
			stopping.socket,
			"vim.lsp.get_clients = function() return { { stop = function() end } } end require('castro.idle').stop('you asked')",
		);
		await invoke(herdr, "open-editor");
		const second = await editorPane(herdr, workspace);
		expect(second.pane_id).not.toBe(first.pane_id);
		expect(second.focused).toBe(true);
		expect(serverOf(herdr, folder).pid).not.toBe(stopping.pid);
	});

	test("brings the editor beside the pane you are in, opening one there or moving it, and sends it back", async ({
		herdr,
	}) => {
		const { workspace, pane } = await newWorkspace(herdr, "project");
		const [rootTab] = await tabs(herdr, workspace);
		await invoke(herdr, "open-editor-beside");
		const beside = await editorPane(herdr, workspace);
		expect(beside.tab_id).toBe(rootTab?.tab_id);
		expect(beside.focused).toBe(true);
		await herdr.cli("pane", "close", beside.pane_id);

		// One in its own tab moves beside the pane you are in, and its tab closes.
		await invoke(herdr, "open-editor");
		const ownTab = await editorPane(herdr, workspace);
		expect(ownTab.tab_id).not.toBe(rootTab?.tab_id);
		await herdr.cli("tab", "focus", rootTab?.tab_id ?? "");
		await invoke(herdr, "open-editor-beside");
		const moved = await editorPane(herdr, workspace);
		expect(moved.pane_id).toBe(ownTab.pane_id);
		expect(moved.tab_id).toBe(rootTab?.tab_id);
		expect((await tabs(herdr, workspace)).map((tab) => tab.tab_id)).toEqual([rootTab?.tab_id]);
		expect((await panes(herdr, workspace)).map((p) => p.pane_id).sort()).toEqual([pane, moved.pane_id].sort());

		// Beside you already, it goes back to a tab of its own, and you stay in your pane.
		await herdr.cli("pane", "focus", "--pane", moved.pane_id, "--direction", "left");
		await invoke(herdr, "open-editor-beside");
		const sentBack = await editorPane(herdr, workspace);
		expect(sentBack.pane_id).toBe(moved.pane_id);
		expect(sentBack.tab_id).not.toBe(rootTab?.tab_id);
		expect(await tabs(herdr, workspace)).toEqual([
			expect.objectContaining({ tab_id: rootTab?.tab_id, focused: true }),
			expect.objectContaining({ tab_id: sentBack.tab_id, label: "editor", focused: false }),
		]);
		expect((await panes(herdr, workspace)).find((p) => p.focused)?.pane_id).toBe(pane);

		// Sent back from the editor itself, it takes you with it.
		await invoke(herdr, "open-editor-beside");
		expect((await editorPane(herdr, workspace)).tab_id).toBe(rootTab?.tab_id);
		await invoke(herdr, "open-editor-beside");
		const followed = await editorPane(herdr, workspace);
		expect(followed.tab_id).not.toBe(rootTab?.tab_id);
		expect(followed.focused).toBe(true);
		expect(await tabs(herdr, workspace)).toContainEqual(
			expect.objectContaining({ tab_id: followed.tab_id, label: "editor", focused: true }),
		);

		// Alone in its tab, it stays there.
		await invoke(herdr, "open-editor-beside");
		expect(await editorPane(herdr, workspace)).toMatchObject({
			pane_id: followed.pane_id,
			tab_id: followed.tab_id,
			focused: true,
		});
		expect(await tabs(herdr, workspace)).toHaveLength(2);
	});

	test("opens a Ctrl+clicked file link at its line in the editor of the workspace it was clicked in", async ({
		herdr,
	}) => {
		const client = herdr.attachClient();
		try {
			const { workspace, pane, folder } = await newWorkspace(herdr, "project");
			// A file of another checkout opens in this workspace's editor all the same.
			const elsewhere = join(herdr.root, "elsewhere");
			mkdirSync(elsewhere);
			const file = join(elsewhere, "notes with space.md");
			writeFileSync(file, Array.from({ length: 80 }, (_, index) => `note ${index + 1}`).join("\n"));
			const url = `castro://${new URL(`file://${file}`).pathname}#L42`;
			const links = join(herdr.root, "links.txt");
			writeFileSync(links, `\x1b]8;;${url}\x1b\\open-me\x1b]8;;\x1b\\\n`);
			await herdr.cli("pane", "run", pane, `cat ${shellQuote(links)}`);
			await client.waitForScreen("open-me");
			const at = client.find("open-me");
			if (!at) throw new Error(`The link is not on the screen:\n${client.screen()}`);
			client.click(at, { ctrl: true });

			const editor = await editorPane(herdr, workspace);
			expect(editor.socket).toBe(serverOf(herdr, folder).socket);
			const shown = await waitFor("The file to open at its line", async () => {
				const where = await inEditor<{ file: string; line: number }>(
					editor.socket,
					"return { file = vim.api.nvim_buf_get_name(0), line = vim.fn.line('.') }",
				);
				return where.line === 42 ? where : undefined;
			});
			expect(shown.file).toBe(realpathSync(file));
			expect(liveEditorServers(herdr.home)).toHaveLength(1);
		} finally {
			client.dispose();
		}
	});

	test("stops an editor server once no herdr workspace that used it is open", async ({ herdr }) => {
		// Closed through herdr, which says which workspace closed.
		const first = await newWorkspace(herdr, "closed");
		await invoke(herdr, "open-editor");
		await editorPane(herdr, first.workspace);
		const closed = serverOf(herdr, first.folder);
		await herdr.cli("workspace", "close", first.workspace);
		await waitFor("The closed workspace's editor server to stop", async () =>
			isRecordedServerLive(closed) ? undefined : true,
		);

		// Gone with its last pane's program, which herdr closes without saying so.
		const second = await newWorkspace(herdr, "exited");
		await herdr.cli("pane", "run", second.pane, "exec castro editor");
		const editor = await editorPane(herdr, second.workspace);
		const exited = serverOf(herdr, second.folder);
		expect(editor.socket).toBe(exited.socket);
		// One that a workspace still open uses keeps running.
		const kept = await newWorkspace(herdr, "kept");
		await invoke(herdr, "open-editor");
		await editorPane(herdr, kept.workspace);
		await herdr.cli("pane", "send-text", editor.pane_id, ":q\r");
		await waitFor("The exited workspace's editor server to stop", async () =>
			isRecordedServerLive(exited) ? undefined : true,
		);
		expect(isRecordedServerLive(serverOf(herdr, kept.folder))).toBe(true);
	});

	test("keeps an editor server for the workspace you moved its editor pane to", async ({ herdr }) => {
		const first = await newWorkspace(herdr, "first");
		await invoke(herdr, "open-editor");
		const editor = await editorPane(herdr, first.workspace);
		const server = serverOf(herdr, first.folder);
		const second = await newWorkspace(herdr, "second");
		await herdr.cli("pane", "move", editor.pane_id, "--workspace", second.workspace, "--new-tab");
		const moved = await editorPane(herdr, second.workspace);

		const closed = Date.now();
		await herdr.cli("workspace", "close", first.workspace);
		await hooksRan(herdr, "workspace.closed", closed);
		// The workspace it moved to still uses the editor server once its editor quits.
		const quit = Date.now();
		await herdr.cli("pane", "send-text", moved.pane_id, ":q\r");
		await hooksRan(herdr, "pane.exited", quit);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		expect(isRecordedServerLive(server)).toBe(true);

		// And stops with that workspace.
		await herdr.cli("workspace", "close", second.workspace);
		await waitFor("The editor server to stop", async () => (isRecordedServerLive(server) ? undefined : true));
	});

	test("runs castro editor again in the panes that held an editor before herdr restarted", async ({ herdr }) => {
		const { workspace, pane, folder } = await newWorkspace(herdr, "project");
		await invoke(herdr, "open-editor");
		const ownPane = await editorPane(herdr, workspace);
		await herdr.cli("pane", "run", pane, "castro editor");
		await waitFor("castro editor in the root pane", async () => editorIn(herdr, pane));
		const server = serverOf(herdr, folder);

		// Twice, as each restart brings back the editors the last one brought back.
		for (let restart = 0; restart < 2; restart++) {
			await herdr.stopServer();
			await herdr.startServer();
			for (const restarted of [pane, ownPane.pane_id]) {
				await waitFor(`The editor again in ${restarted}`, async () => editorIn(herdr, restarted));
			}
		}
		// The editor server outlived herdr, so each editor shows what it showed before.
		expect(serverOf(herdr, folder).pid).toBe(server.pid);
		expect(liveEditorServers(herdr.home)).toHaveLength(1);
		expect(await tabs(herdr, workspace)).toContainEqual(expect.objectContaining({ label: "editor" }));

		// The editor pane closes with its editor, as before; the root pane keeps its shell.
		await herdr.cli("pane", "send-text", ownPane.pane_id, ":q\r");
		await waitFor("The editor pane to close", async () =>
			(await panes(herdr, workspace)).some((p) => p.pane_id === ownPane.pane_id) ? undefined : true,
		);
		await herdr.cli("pane", "send-text", pane, ":q\r");
		await waitFor("The root pane's editor to quit", async () => ((await editorIn(herdr, pane)) ? undefined : true));
		expect((await panes(herdr, workspace)).map((p) => p.pane_id)).toEqual([pane]);
	});

	test("is registered from the current version again when herdr starts, as a rollback while it was stopped needs", async ({
		herdr,
	}) => {
		const versions = join(herdr.home, ".castro", "install", "versions");
		const current = readFileSync(join(herdr.home, ".castro", "install", "current"), "utf8").trim();
		const manifest = (build: string) => join(versions, build, "herdr-plugin", "herdr-plugin.toml");
		const registered = async () =>
			(await herdr.cli<{ plugins: { manifest_path: string }[] }>("plugin", "list", "--plugin", "castro", "--json"))
				.plugins[0]?.manifest_path;
		await herdr.stopServer();
		// Another installed version, as the one a rollback left, has the plugin registered.
		const other = `${current}.other`;
		cpSync(join(versions, current), join(versions, other), { recursive: true, verbatimSymlinks: true });
		await herdr.cliText("plugin", "link", manifest(other));
		expect(await registered()).toBe(realpathSync(manifest(other)));

		await herdr.startServer();
		await waitFor("The plugin to be registered from the current version", async () =>
			(await registered()) === realpathSync(manifest(current)) ? true : undefined,
		);
		expect(readFileSync(join(herdr.home, ".castro", "logs", "castro.log"), "utf8")).toContain(
			`herdr: herdr has the plugin registered from Castro ${other}, not Castro ${current}; linked it from Castro ${current}.`,
		);
	});

	test("leaves the editors alone after herdr's live handoff, which keeps them running", async ({ herdr }) => {
		const { workspace, pane } = await newWorkspace(herdr, "project");
		await invoke(herdr, "open-editor");
		const ownPane = await editorPane(herdr, workspace);
		await herdr.cli("pane", "run", pane, "castro editor");
		const socket = await waitFor("castro editor in the root pane", async () => editorIn(herdr, pane));
		const before = await inEditor<number>(socket, "return vim.b.changedtick");

		const handedOff = Date.now();
		await herdr.cliText("server", "live-handoff");
		await hooksRan(herdr, "startup", handedOff);
		// Nothing was typed into either editor.
		expect(await inEditor<number>(socket, "return vim.b.changedtick")).toBe(before);
		expect(await inEditor<{ mode: string }>(socket, "return vim.api.nvim_get_mode()")).toEqual(
			expect.objectContaining({ mode: "n" }),
		);
		for (const kept of [pane, ownPane.pane_id]) expect(await editorIn(herdr, kept)).toBe(socket);

		// Their records are kept, so a restart after the handoff still brings them back.
		await herdr.stopServer();
		await herdr.startServer();
		for (const restarted of [pane, ownPane.pane_id]) {
			await waitFor(`The editor again in ${restarted}`, async () => editorIn(herdr, restarted));
		}
	});
});
