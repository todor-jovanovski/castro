// The herdr plugin's hooks (the spec's "Processes"). herdr names only the id of a workspace that closed, and closes one
// whose last pane's program exited without saying so, so whenever a workspace closes, a pane's program exits and herdr
// starts, every editor server is told which workspaces of this herdr session are open, and which of them show an
// editor of it, as one you moved there does; one that no open herdr workspace uses, with no editor attached, stops
// (nvim/lua/castro/herdr.lua). When herdr starts, castro editor also runs again in each pane it ran in before herdr
// restarted, so the editor returns where you left it.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lock } from "proper-lockfile";
import { EditorConnection, EditorRequestError } from "../editor/rpc.ts";
import { isRecordedServerLive, liveEditorServers } from "../editor/server.ts";
import { log } from "../log.ts";
import { isRunningCastro } from "../setup/running.ts";
import type { HerdrApi, HerdrPane } from "./api.ts";
import { editorsShown } from "./editor-pane.ts";
import {
	type EditorPaneRecord,
	editorPaneRecords,
	forgetEditorPane,
	forgetGoneSessions,
} from "./editor-pane-records.ts";
import { forgetClosedWorkspaces } from "./last-agents.ts";

/** How long an editor server may take to answer before the hook leaves it to its own idle stop. */
const ANSWER_TIMEOUT_MS = 10_000;

/**
 * Tells every editor server which workspaces of the herdr session are open, and forgets editors herdr ended. One pass
 * runs at a time in a herdr session: a hook that finds one running asks it for another pass and exits, so hooks never
 * pile up behind an editor server too busy to answer and take the plugin commands herdr runs at once (32) from your
 * actions and links.
 */
export async function tidyEditorServers(api: HerdrApi, home: string): Promise<void> {
	const files = tidyFiles(api.socket, home);
	mkdirSync(files.dir, { recursive: true });
	writeFileSync(files.asked, "");
	// One that asked after the pass below took the last ask, and found this one still holding the lock, is run here.
	while (existsSync(files.asked)) {
		const release = await lock(files.key, { lockfilePath: files.lock, realpath: false, stale: 20_000 }).catch(
			(error: NodeJS.ErrnoException) => {
				if (error.code === "ELOCKED") return undefined;
				throw error;
			},
		);
		// The pass running takes this ask.
		if (!release) return;
		try {
			while (takeAsk(files.asked)) await tidyPass(api, home);
		} finally {
			await release();
		}
	}
}

/** Where a herdr session's tidy passes ask for and take turns, in ~/.castro/herdr/tidy. */
function tidyFiles(session: string, home: string) {
	const dir = join(home, ".castro", "herdr", "tidy");
	const id = createHash("sha256").update(session).digest("hex").slice(0, 16);
	return { dir, key: join(dir, id), lock: join(dir, `${id}.lock`), asked: join(dir, `${id}.asked`) };
}

function takeAsk(asked: string): boolean {
	try {
		rmSync(asked);
		return true;
	} catch {
		return false;
	}
}

async function tidyPass(api: HerdrApi, home: string): Promise<void> {
	const listedAt = Date.now();
	const open = (await api.workspaces()).map((workspace) => workspace.workspace_id);
	const panes = await api.panes();
	const showing = new Map<string, Set<string>>();
	for (const { pane, socket } of await editorsShown(api, panes)) {
		showing.set(socket, (showing.get(socket) ?? new Set()).add(pane.workspace_id));
	}
	await Promise.all(
		liveEditorServers(home).map(async (record) => {
			try {
				const shown = [...(showing.get(record.socket) ?? [])];
				const outcome = await forget(record.socket, [api.socket, open, listedAt, shown]);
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
	forgetEndedEditors(api.socket, home, panes, listedAt);
	forgetGoneSessions(home);
	forgetClosedWorkspaces(api.socket, open, listedAt, home);
}

async function forget(socket: string, args: unknown[]): Promise<string> {
	const connecting = EditorConnection.connect(socket);
	let connection: EditorConnection | undefined;
	try {
		connection = await withTimeout(connecting, ANSWER_TIMEOUT_MS);
		return await withTimeout(
			connection.request<string>("nvim_exec_lua", ["return require('castro.herdr').forget(...)", args]),
			ANSWER_TIMEOUT_MS,
		);
	} finally {
		// A connection made after giving up on it is closed as it arrives.
		if (connection) await connection.close();
		else connecting.then((late) => late.close()).catch(() => {});
	}
}

/** Forgets the records of editors in panes herdr no longer has, recorded before it listed its panes. */
function forgetEndedEditors(session: string, home: string, panes: readonly HerdrPane[], listedAt: number): void {
	const listed = new Set(panes.map((pane) => pane.pane_id));
	for (const record of editorPaneRecords(session, home)) {
		if (!listed.has(record.pane) && record.at < listedAt) forgetEditorPane(record, home);
	}
}

/**
 * Runs castro editor again, through the launcher, in each pane it ran in before herdr restarted that came back as a
 * shell with nothing running in it, once that shell has started: as the shell's own program where it was the pane's
 * own, as in the plugin's editor pane, so the pane closes with the editor as before, and as a command where it ran in a
 * shell. A pane whose castro editor still runs, as after herdr's live handoff, keeps its record and is left alone.
 */
export async function bringBackEditors(
	api: HerdrApi,
	home: string,
	launcher: string,
	shellStartMs: number = SHELL_START_MS,
): Promise<void> {
	await Promise.all(
		editorPaneRecords(api.socket, home).map(async (record) => {
			try {
				await bringBackEditor(api, record, launcher, home, shellStartMs);
			} catch (error) {
				log("herdr", `could not run castro editor again in ${record.pane}: ${(error as Error).message}`, home);
			}
		}),
	);
}

/**
 * Whether a pane's castro editor still runs in it, as after herdr's live handoff, rather than a castro editor herdr's
 * restart ended, which may still be exiting as the new server's startup hook runs, on a busy Mac. One that is the
 * pane's own program looks like the pane's shell in process-info, and one run in a shell is among its foreground
 * processes, by its pid alone, since castro changes its title.
 */
async function stillRuns(api: HerdrApi, record: EditorPaneRecord): Promise<boolean> {
	if (!isRunningCastro(record.pid, record.at)) return false;
	const info = await api.processInfo(record.pane).catch(() => undefined);
	if (!info) return false;
	return (
		info.shell_pid === record.pid || (info.foreground_processes ?? []).some((process) => process.pid === record.pid)
	);
}

/**
 * How long a restored pane's shell may take to start, as on a busy Mac, before its editor is left out. While it starts,
 * what its startup files run, such as macOS's path_helper, can be in the foreground for a moment.
 */
const SHELL_START_MS = 60_000;

/** Waits for a restored pane's shell to start and wait for a command, and says whether it did. */
async function shellStarted(api: HerdrApi, pane: string, timeoutMs: number): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const info = await api.processInfo(pane).catch(() => undefined);
		if (info?.shell_pid && info.foreground_process_group_id === info.shell_pid) return true;
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
}

async function bringBackEditor(
	api: HerdrApi,
	record: EditorPaneRecord,
	launcher: string,
	home: string,
	shellStartMs: number,
) {
	if (await stillRuns(api, record)) return;
	const pane = await api.pane(record.pane);
	if (!pane) return forgetEditorPane(record, home);
	if (!(await shellStarted(api, record.pane, shellStartMs))) {
		log("herdr", `left out castro editor in ${record.pane}, whose shell did not start or runs something else`, home);
		return;
	}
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
