// Editor servers (ADR-0002, ADR-0011): the first command that needs a workspace's editor server starts it, detached,
// listening at a socket derived from the workspace, under a lock so two commands never start two; a command that
// finds it dead starts a new one. Each keeps a record beside its socket, which commands check before trusting the
// socket, and which pruning reads to keep the version an editor server runs. A command run in a herdr pane names the
// herdr workspace it claims the editor server for, which the herdr plugin stops it by (src/herdr/tidy.ts).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { lock, lockSync } from "proper-lockfile";
import { keysPaths } from "../keymap/places.ts";
import { log, logFile } from "../log.ts";
import { processCommand, processExists, startedBy } from "../processes.ts";
import { neovimEnvironment, neovimInit } from "./neovim-environment.ts";
import { EditorConnection } from "./rpc.ts";
import { type Workspace, withoutRepositoryVariables } from "./workspace.ts";

/** What castro keeps beside an editor server's socket. */
export interface EditorServerRecord {
	/** The workspace's root, which a command checks before trusting the socket. */
	workspace: string;
	socket: string;
	pid: number;
	/** When it started, in milliseconds since the epoch. */
	started: number;
	/** The Castro version it runs, which pruning keeps while it runs. */
	castro: string;
	neovim: string;
}

/** Everything an editor server runs with, from the installed version of Castro that starts it. */
export interface EditorServerRuntime {
	/** The installed version's id. */
	build: string;
	/** The installed version's folder, which holds the Neovim configuration as nvim/. */
	versionDir: string;
	neovim: string;
	neovimVersion: string;
	/** The plugin folder for the version's lockfiles. */
	plugins: string;
	/** Castro's own Node and castro.js, which the editor server runs for what it asks castro to do. */
	node: string;
	script: string;
	toolsDir: string;
	languageServers: string;
	home: string;
	/** How long an editor server stays up unused; 3 hours unless a test says otherwise. */
	idleStopMs?: number;
	/** How long a live editor server may take to answer before a command gives up on it; 30 s unless a test says otherwise. */
	claimTimeoutMs?: number;
	/** The environment castro was started with, which the programs the editor server starts get. */
	env: NodeJS.ProcessEnv;
}

/** The herdr workspace a command uses an editor server for, in the herdr session whose socket it names. */
export interface HerdrUse {
	session: string;
	workspace: string;
}

export const DEFAULT_IDLE_STOP_MS = 3 * 60 * 60 * 1000;

/** macOS's limit on a socket's path, less its terminating zero. */
const MAX_SOCKET_PATH = 103;

/** What names a workspace's editor server's files: the first 16 hex digits of the SHA-256 of the workspace's root. */
function editorServerId(root: string): string {
	return createHash("sha256").update(root).digest("hex").slice(0, 16);
}

/** Where a workspace's set-aside changes live, named like its editor server's socket, until the next one restores them. */
export function setAsideDir(root: string, home: string = homedir()): string {
	return join(home, ".castro", "set-aside", editorServerId(root));
}

/** Where a workspace's editor server listens and keeps its record and its log. */
export function editorServerPaths(
	root: string,
	home: string = homedir(),
): { socket: string; record: string; log: string; lock: string } {
	const id = editorServerId(root);
	let dir = join(home, ".castro", "editor-servers");
	if (join(dir, `${id}.sock`).length > MAX_SOCKET_PATH) dir = `/tmp/castro-${userInfo().uid}`;
	return {
		socket: join(dir, `${id}.sock`),
		record: join(dir, `${id}.json`),
		log: join(dir, `${id}.log`),
		lock: join(dir, `${id}.lock`),
	};
}

/** The editor server's folder, created for this user alone; the one under /tmp is checked to be this user's own. */
function ensureServerDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (!dir.startsWith("/tmp/")) return;
	const owner = spawnSync("/usr/bin/stat", ["-f", "%u %Lp", dir], { encoding: "utf8" }).stdout.trim();
	if (owner !== `${userInfo().uid} 700`)
		throw new Error(`${dir} is not a folder only you can open, so Castro does not use it`);
}

export function readRecord(path: string): EditorServerRecord | undefined {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as EditorServerRecord;
	} catch {
		return undefined;
	}
}

/** Whether a process is a live Neovim, rather than gone or another program that reused its pid. */
export function isLiveNeovim(pid: number): boolean {
	return processExists(pid) && /(^|\/)nvim$/.test(processCommand(pid) ?? "");
}

/**
 * Whether the editor server a record describes still runs: its pid is a live Neovim that started before the record
 * was written, rather than one of yours that reused the pid since.
 */
export function isRecordedServerLive(record: EditorServerRecord): boolean {
	return isLiveNeovim(record.pid) && startedBy(record.pid, record.started);
}

/** How long a live editor server may take to answer a claim, as when it is busy, before a command gives up on it. */
const CLAIM_TIMEOUT_MS = 30_000;

/** A live editor server whose record names this workspace, claimed for use, or undefined if there is none. */
async function claimExisting(
	root: string,
	home: string,
	use: HerdrUse | undefined,
	timeoutMs = CLAIM_TIMEOUT_MS,
): Promise<EditorServerRecord | undefined | "stopping"> {
	const paths = editorServerPaths(root, home);
	const record = readRecord(paths.record);
	if (!record || record.workspace !== root || !isRecordedServerLive(record) || !existsSync(paths.socket)) {
		return undefined;
	}
	let timer: NodeJS.Timeout | undefined;
	// Never another one beside it, since it holds the socket: a command says so rather than wait forever.
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() =>
				reject(
					new Error(
						`The editor server for ${root}, pid ${record.pid}, has not answered for ${timeoutMs / 1000} s; it may be busy`,
					),
				),
			timeoutMs,
		);
	});
	let connection: EditorConnection | undefined;
	try {
		connection = await Promise.race([EditorConnection.connect(paths.socket).catch(() => undefined), timeout]);
		if (!connection) return undefined;
		const answer = await Promise.race([
			connection.request<string>("nvim_exec_lua", ["return require('castro.idle').claim(...)", use ? [use] : []]),
			timeout,
		]);
		return answer === "ok" ? record : "stopping";
	} finally {
		clearTimeout(timer);
		await connection?.close();
	}
}

/**
 * The workspace's editor server, claimed for use, for the herdr workspace named if any: the running one, or one
 * started now. A dead one, or one stopping itself, is replaced.
 */
export async function ensureEditorServer(
	workspace: Workspace,
	runtime: EditorServerRuntime,
	use?: HerdrUse,
): Promise<EditorServerRecord> {
	const { home } = runtime;
	const existing = await claimExisting(workspace.root, home, use, runtime.claimTimeoutMs);
	if (existing && existing !== "stopping") return existing;

	const paths = editorServerPaths(workspace.root, home);
	ensureServerDir(dirname(paths.socket));
	const release = await lock(paths.socket, {
		...workspaceLock(paths),
		// Another command may be starting it; wait for that rather than start another.
		retries: { retries: 300, minTimeout: 100, maxTimeout: 200 },
	}).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ELOCKED") throw error;
		throw new Error(`Another castro has been starting the editor server for ${workspace.root} for a minute; try again`);
	});
	try {
		// Started by the command that held the lock before this one.
		const claimed = await claimExisting(workspace.root, home, use, runtime.claimTimeoutMs);
		if (claimed && claimed !== "stopping") return claimed;
		await waitForExit(readRecord(paths.record));
		const previous = readRecord(paths.record);
		if (previous) {
			log("editor", `replacing the editor server for ${workspace.root}, pid ${previous.pid}, which is gone`, home);
		}
		rmSync(paths.record, { force: true });
		rmSync(paths.socket, { force: true });
		const record = await start(workspace, runtime, paths);
		const claim = await claimExisting(workspace.root, home, use, runtime.claimTimeoutMs);
		if (!claim || claim === "stopping")
			throw new Error(`The editor server for ${workspace.root} stopped as it started`);
		return record;
	} finally {
		await release();
	}
}

/**
 * The lock a workspace's editor server is started under, taken on its socket, which need not exist: proper-lockfile
 * keeps the locks a process holds by what they lock, so each workspace's must lock something of its own.
 */
function workspaceLock(paths: { lock: string }) {
	return { lockfilePath: paths.lock, realpath: false, stale: 30_000 };
}

/** Waits for an editor server that is stopping itself to exit, so its socket is free. */
async function waitForExit(record: EditorServerRecord | undefined): Promise<void> {
	if (!record) return;
	const deadline = Date.now() + 15_000;
	while (isRecordedServerLive(record)) {
		if (Date.now() > deadline) {
			throw new Error(`The editor server for ${record.workspace}, pid ${record.pid}, is neither answering nor exiting`);
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/**
 * An editor server belongs to no pane, so it drops herdr's variables naming the pane and tab that started it; a castro
 * started in one of its terminals would otherwise report to that pane.
 */
function withoutPaneVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const { HERDR_PANE_ID: _pane, HERDR_TAB_ID: _tab, ...rest } = env;
	return rest;
}

async function start(
	workspace: Workspace,
	runtime: EditorServerRuntime,
	paths: ReturnType<typeof editorServerPaths>,
): Promise<EditorServerRecord> {
	const env = neovimEnvironment(
		withoutPaneVariables(withoutRepositoryVariables(runtime.env)),
		{ configHome: runtime.versionDir, plugins: runtime.plugins, editorHome: join(runtime.home, ".castro", "nvim") },
		"editor-server",
		{
			castro: { node: runtime.node, script: runtime.script },
			toolsDir: runtime.toolsDir,
			languageServers: runtime.languageServers,
			workspace,
			logFile: logFile(runtime.home),
			setAsideDir: setAsideDir(workspace.root, runtime.home),
			idleStopMs: runtime.idleStopMs ?? DEFAULT_IDLE_STOP_MS,
			keysFile: keysPaths(runtime.home).editor,
		},
	);
	// What the editor server prints, such as an error in the configuration, goes to its own log.
	const output = openSync(paths.log, "w");
	const child = spawn(runtime.neovim, ["--headless", "--listen", paths.socket, "-u", neovimInit(runtime.versionDir)], {
		cwd: workspace.root,
		env,
		detached: true,
		stdio: ["ignore", output, output],
	});
	child.unref();
	closeSync(output);
	let spawnError: Error | undefined;
	child.once("error", (error) => {
		spawnError = error;
	});
	const pid = child.pid;
	if (pid === undefined) {
		await new Promise((resolve) => setImmediate(resolve));
		throw new Error(`Could not start an editor server for ${workspace.root}: ${spawnError?.message ?? "no process"}`);
	}
	const deadline = Date.now() + 20_000;
	while (!(await answers(paths.socket))) {
		if (!isLiveNeovim(pid) || Date.now() > deadline) {
			// One that is merely slow would otherwise keep running with no record, holding the socket.
			child.kill("SIGKILL");
			const printed = readFileSync(paths.log, "utf8").trim();
			throw new Error(`The editor server for ${workspace.root} did not start${printed ? `:\n${printed}` : ""}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	const record: EditorServerRecord = {
		workspace: workspace.root,
		socket: paths.socket,
		pid,
		started: Date.now(),
		castro: runtime.build,
		neovim: runtime.neovimVersion,
	};
	const temporary = `${paths.record}.${process.pid}.tmp`;
	writeFileSync(temporary, `${JSON.stringify(record, null, "\t")}\n`);
	renameSync(temporary, paths.record);
	log("editor", `started an editor server for ${workspace.root}, pid ${pid}, on Castro ${runtime.build}`, runtime.home);
	return record;
}

async function answers(socket: string): Promise<boolean> {
	const connection = await EditorConnection.connect(socket).catch(() => undefined);
	if (!connection) return false;
	await connection.close();
	return true;
}

/** The records of every live editor server, forgetting those of editor servers that are gone. */
export function liveEditorServers(home: string = homedir()): EditorServerRecord[] {
	const dirs = [join(home, ".castro", "editor-servers"), `/tmp/castro-${userInfo().uid}`];
	const live: EditorServerRecord[] = [];
	for (const dir of dirs) {
		let entries: string[];
		try {
			entries = readdirSync(dir);
		} catch {
			continue;
		}
		for (const entry of entries.filter((name) => name.endsWith(".json"))) {
			const record = readRecord(join(dir, entry));
			if (record && isRecordedServerLive(record)) live.push(record);
			else if (record) forgetDeadServer(dir, entry);
		}
	}
	return live;
}

/**
 * Removes the record of an editor server that is gone, holding its workspace's lock, under which a command replaces
 * the record as it starts the next one; left to that command if it holds the lock.
 */
function forgetDeadServer(dir: string, entry: string): void {
	const record = join(dir, entry);
	const paths = { socket: record.replace(/\.json$/, ".sock"), lock: record.replace(/\.json$/, ".lock") };
	let release: () => void;
	try {
		release = lockSync(paths.socket, workspaceLock(paths));
	} catch {
		return;
	}
	try {
		const current = readRecord(record);
		if (current && !isRecordedServerLive(current)) rmSync(record, { force: true });
	} finally {
		release();
	}
}
