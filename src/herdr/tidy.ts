// The herdr plugin's hooks (the spec's "Processes"). herdr names only the id of a workspace that closed, and closes one
// whose last pane's program exited without saying so, so whenever a workspace closes, a pane's program exits and herdr
// starts, every editor server is told which workspaces of this herdr session are open; one that no open herdr
// workspace uses, with no editor attached, stops (nvim/lua/castro/herdr.lua). When herdr starts, castro editor also
// runs again in each pane it ran in before herdr restarted, so the editor returns where you left it.
import { realpathSync } from "node:fs";
import { EditorConnection, EditorRequestError } from "../editor/rpc.ts";
import { isRecordedServerLive, liveEditorServers } from "../editor/server.ts";
import { log } from "../log.ts";
import { isRunningCastro } from "../setup/running.ts";
import type { HerdrApi } from "./api.ts";
import { type EditorPaneRecord, editorPaneRecords, forgetEditorPane } from "./editor-pane-records.ts";

/** How long an editor server may take to answer before the hook leaves it to its own idle stop. */
const ANSWER_TIMEOUT_MS = 10_000;

/** Tells every editor server which workspaces of the herdr session are open, and forgets editors herdr ended. */
export async function tidyEditorServers(api: HerdrApi, home: string): Promise<void> {
	const listedAt = Date.now();
	const open = (await api.workspaces()).map((workspace) => workspace.workspace_id);
	await Promise.all(
		liveEditorServers(home).map(async (record) => {
			try {
				const outcome = await forget(record.socket, api.socket, open, listedAt);
				if (outcome === "stopping") log("herdr", `stopped the editor server for ${record.workspace}`, home);
			} catch (error) {
				// An editor server of a version before the herdr plugin was never used from herdr.
				if (error instanceof EditorRequestError && error.message.includes("castro.herdr")) return;
				// One that stopped meanwhile needs telling nothing.
				if (!isRecordedServerLive(record)) return;
				// One too busy to answer keeps running, and its idle stop handles it.
				log("herdr", `could not tell the editor server for ${record.workspace}: ${(error as Error).message}`, home);
			}
		}),
	);
	await forgetEndedEditors(api, home, listedAt);
}

async function forget(socket: string, session: string, open: string[], listedAt: number): Promise<string> {
	const connecting = EditorConnection.connect(socket);
	let connection: EditorConnection | undefined;
	try {
		connection = await withTimeout(connecting, ANSWER_TIMEOUT_MS);
		return await withTimeout(
			connection.request<string>("nvim_exec_lua", [
				"return require('castro.herdr').forget(...)",
				[session, open, listedAt],
			]),
			ANSWER_TIMEOUT_MS,
		);
	} finally {
		// A connection made after giving up on it is closed as it arrives.
		if (connection) await connection.close();
		else connecting.then((late) => late.close()).catch(() => {});
	}
}

/** Forgets the records of editors in panes herdr no longer has, recorded before it listed its panes. */
async function forgetEndedEditors(api: HerdrApi, home: string, listedAt: number): Promise<void> {
	const records = editorPaneRecords(api.socket, home);
	if (records.length === 0) return;
	const panes = new Set((await api.panes()).map((pane) => pane.pane_id));
	for (const record of records) {
		if (!panes.has(record.pane) && record.at < listedAt) forgetEditorPane(record, home);
	}
}

/**
 * Runs castro editor again, through the launcher, in each pane it ran in before herdr restarted that came back as a
 * shell with nothing running in it: as the shell's own program where it was the pane's own, as in the plugin's editor
 * pane, so the pane closes with the editor as before, and as a command where it ran in a shell. A pane whose castro
 * editor still runs, as after herdr's live handoff, keeps its record and is left alone.
 */
export async function bringBackEditors(api: HerdrApi, home: string, launcher: string): Promise<void> {
	for (const record of editorPaneRecords(api.socket, home)) {
		try {
			await bringBackEditor(api, record, launcher, home);
		} catch (error) {
			log("herdr", `could not run castro editor again in ${record.pane}: ${(error as Error).message}`, home);
		}
	}
}

async function bringBackEditor(api: HerdrApi, record: EditorPaneRecord, launcher: string, home: string) {
	// Its foreground looks like a shell's when castro editor is the pane's own program, so only castro can tell.
	if (isRunningCastro(record.pid, record.at)) return;
	const pane = await api.pane(record.pane);
	if (!pane) return forgetEditorPane(record, home);
	const info = await api.processInfo(record.pane);
	if (!info.shell_pid || info.foreground_process_group_id !== info.shell_pid) return;
	const cd = sameFolder(pane.cwd, record.cwd) ? "" : `cd ${shellQuote(record.cwd)} && `;
	const command = `${cd}${record.ownsPane ? "exec " : ""}${shellQuote(launcher)} editor`;
	await api.request("pane.send_input", { pane_id: record.pane, text: command, keys: ["Enter"] });
	// Unless the castro editor it runs has recorded the pane again already.
	forgetEditorPane(record, home);
	log("herdr", `ran castro editor again in ${record.pane}, as before herdr restarted`, home);
}

function sameFolder(a: string | undefined, b: string): boolean {
	if (!a) return false;
	try {
		return realpathSync(a) === realpathSync(b);
	} catch {
		return false;
	}
}

function shellQuote(value: string): string {
	return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'"'"'`)}'`;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s`)), ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
