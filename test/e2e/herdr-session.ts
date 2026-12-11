// What the end-to-end tests ask of a throwaway herdr session with Castro installed: its workspaces, panes and tabs,
// the plugin's actions and hooks, and the editors and editor servers they show.
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { EditorConnection } from "../../src/editor/rpc.ts";
import { type EditorServerRecord, liveEditorServers } from "../../src/editor/server.ts";
import { editorSocketOf } from "../../src/herdr/editor-pane.ts";
import type { TestHerdr } from "../support/herdr.ts";
import type { TerminalSession } from "../support/terminal.ts";

export interface Pane {
	pane_id: string;
	tab_id: string;
	workspace_id: string;
	focused: boolean;
	agent?: string;
}

export interface Tab {
	tab_id: string;
	label: string;
	focused: boolean;
}

export const shellQuote = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`;

/**
 * Shows a file in a pane as the last thing the pane will show, once the attached client has drawn it, where it can be
 * clicked: herdr refuses a Ctrl+click on a pane whose content changed since the client drew it, as when a shell's
 * prompt follows the output, and passes it on as a plain click. The pane's shell gives way to a command that shows
 * nothing more.
 */
export async function showToClick(herdr: TestHerdr, client: TerminalSession, pane: string, file: string, text: string) {
	await herdr.cli("pane", "run", pane, `cat ${shellQuote(file)}; exec sleep 86400`);
	await client.waitForScreen(text);
	await client.waitForStillScreen();
}

// Each wait only bounds a hang, so it allows for a machine busy with the rest of the suite.
export async function waitFor<T>(what: string, find: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const found = await find();
		if (found !== undefined) return found;
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** A workspace on a folder of its own in the test's root, focused, and its root pane. */
export async function newWorkspace(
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
export async function invoke(herdr: TestHerdr, action: string): Promise<void> {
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
export async function hooksRan(herdr: TestHerdr, event: string, since: number): Promise<void> {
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
export async function editorIn(herdr: TestHerdr, pane: string): Promise<string | undefined> {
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
export async function editorPane(herdr: TestHerdr, workspace: string): Promise<Pane & { socket: string }> {
	return waitFor(`An editor in ${workspace}`, async () => {
		for (const pane of await panes(herdr, workspace)) {
			const socket = await editorIn(herdr, pane.pane_id);
			if (socket) return { ...pane, socket };
		}
		return undefined;
	});
}

export async function panes(herdr: TestHerdr, workspace: string): Promise<Pane[]> {
	return (await herdr.cli<{ panes: Pane[] }>("pane", "list", "--workspace", workspace)).panes;
}

export async function tabs(herdr: TestHerdr, workspace: string): Promise<Tab[]> {
	return (await herdr.cli<{ tabs: Tab[] }>("tab", "list", "--workspace", workspace)).tabs;
}

export function serverOf(herdr: TestHerdr, folder: string): EditorServerRecord {
	const record = liveEditorServers(herdr.home).find((server) => server.workspace === folder);
	if (!record) throw new Error(`No editor server runs for ${folder}`);
	return record;
}

export async function inEditor<T>(socket: string, lua: string): Promise<T> {
	const connection = await EditorConnection.connect(socket);
	try {
		return await connection.request<T>("nvim_exec_lua", [lua, []]);
	} finally {
		await connection.close();
	}
}
