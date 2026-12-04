// Open sessions (ADR-0023): every agent running in pi's interactive mode, in herdr or any terminal, publishes a record
// of itself in ~/.castro/open-sessions, <pid>.json, and takes commands on a socket of its own, so the orchestrator
// lists every open session with its state, and stops it or sends it a message. A record goes when its agent quits,
// and one an agent left behind, as when it was killed, goes once a reader finds its process gone.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { processExists } from "../processes.ts";
import { isRunningCastro } from "../setup/running.ts";
import { socketPath } from "../socket-paths.ts";

/**
 * What a session is doing: working on a run, waiting for you to answer a question, idle until your next message, or
 * idle after its last run failed.
 */
export type SessionState = "working" | "waiting" | "idle" | "failed";

export interface OpenSessionRecord {
	pid: number;
	/** When the agent first published its record, in milliseconds since the epoch, which tells it from a reused pid. */
	started: number;
	/** The Castro build the agent runs. */
	castro: string;
	/** Where the agent takes commands. */
	socket: string;
	cwd: string;
	/** The root of the workspace the session's folder is in. */
	workspace: string;
	/** The herdr pane the agent runs in, by the herdr server's socket, which names its session. */
	herdr?: { session: string; pane: string };
	session: { id: string; file?: string; title?: string };
	state: SessionState;
	/** When it entered its state, in milliseconds since the epoch. */
	since: number;
	/** What it is doing, the question it waits on, why it failed, or the start of its last answer: one line. */
	detail?: string;
	model?: { provider: string; id: string; name?: string; thinking?: string };
	context?: { tokens: number | null; window: number; percent: number | null };
	/** When it last changed, in milliseconds since the epoch. */
	updated: number;
}

export function openSessionsDir(home: string = homedir()): string {
	return join(home, ".castro", "open-sessions");
}

export function openSessionPaths(pid: number, home: string = homedir()): { record: string; socket: string } {
	const dir = openSessionsDir(home);
	return { record: join(dir, `${pid}.json`), socket: socketPath(dir, `session-${pid}.sock`) };
}

export function writeOpenSession(record: OpenSessionRecord, home: string = homedir()): void {
	writeFileAtomically(openSessionPaths(record.pid, home).record, `${JSON.stringify(record, null, "\t")}\n`);
}

export function removeOpenSession(pid: number, home: string = homedir()): void {
	const paths = openSessionPaths(pid, home);
	rmSync(paths.record, { force: true });
	rmSync(paths.socket, { force: true });
}

export function readOpenSession(file: string): OpenSessionRecord | undefined {
	try {
		const record = JSON.parse(readFileSync(file, "utf8")) as OpenSessionRecord;
		return Number.isSafeInteger(record.pid) && typeof record.socket === "string" ? record : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Tells live agents from records left behind. Asking macOS what a pid runs, and since when, costs two processes, so a
 * record found live once is trusted while its pid exists: a pid is not reused while its process lives.
 */
export class Liveness {
	readonly #confirmed = new Set<string>();
	readonly #isCastro: (pid: number, since: number) => boolean;
	readonly #exists: (pid: number) => boolean;

	constructor(isCastro = isRunningCastro, exists = processExists) {
		this.#isCastro = isCastro;
		this.#exists = exists;
	}

	isLive(record: OpenSessionRecord): boolean {
		const key = `${record.pid}@${record.started}`;
		if (this.#confirmed.has(key)) {
			if (this.#exists(record.pid)) return true;
			this.#confirmed.delete(key);
			return false;
		}
		if (!this.#isCastro(record.pid, record.started)) return false;
		this.#confirmed.add(key);
		return true;
	}
}

const sharedLiveness = new Liveness();

/** The records of every open session, forgetting those whose agent is gone. */
export function openSessions(home: string = homedir(), liveness: Liveness = sharedLiveness): OpenSessionRecord[] {
	const dir = openSessionsDir(home);
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	const open: OpenSessionRecord[] = [];
	for (const entry of entries) {
		const pid = /^(\d+)\.json$/.exec(entry)?.[1];
		if (!pid) continue;
		const record = readOpenSession(join(dir, entry));
		// One being written is read whole or not at all, and one that is unreadable is left to its agent.
		if (!record) continue;
		if (liveness.isLive(record)) open.push(record);
		else forgetOpenSession(record, home);
	}
	return open;
}

/** Removes a record whose agent is gone, unless a new agent with the same pid has replaced it meanwhile. */
function forgetOpenSession(record: OpenSessionRecord, home: string): void {
	const current = readOpenSession(openSessionPaths(record.pid, home).record);
	if (current && current.started !== record.started) return;
	removeOpenSession(record.pid, home);
}
