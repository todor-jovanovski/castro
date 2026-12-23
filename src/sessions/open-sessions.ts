// Open sessions (ADR-0023): every agent running in pi's interactive mode, in herdr or any terminal, publishes a record
// of itself in ~/.castro/open-sessions, <pid>.json, and takes commands on a socket of its own, so the orchestrator
// lists every open session with its state, and stops it or sends it a message. A record goes when its agent quits,
// and one an agent left behind, as when it was killed, goes once a reader finds its process gone.

import { execFile } from "node:child_process";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import type { CastermPlace } from "../casterm/api.ts";
import { processExists } from "../processes.ts";
import { PROCESS_TITLE } from "../setup/running.ts";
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
	/** Whether the agent takes /restart, which agents of versions from before it do not. */
	restarts?: boolean;
	/** Where the agent takes commands. */
	socket: string;
	cwd: string;
	/** The root of the workspace the session's folder is in. */
	workspace: string;
	/** The herdr pane the agent runs in, by the herdr server's socket, which names its session. */
	herdr?: { session: string; pane: string };
	/** The Casterm pane the agent runs in. */
	casterm?: CastermPlace;
	session: { id: string; file?: string; title?: string };
	/** The folder under ~/.castro/projects of the project its workspace belongs to. */
	project?: string;
	/** The session's task, whose name and plan's progress show in place of its title. */
	task?: SessionTask;
	/** When its agent last changed a file with its edit or write tool, in milliseconds since the epoch. */
	changed?: number;
	state: SessionState;
	/** When it entered its state, in milliseconds since the epoch. */
	since: number;
	/** What it is doing, the question it waits on, why it failed, or the start of its last answer: one line. */
	detail?: string;
	model?: { provider: string; id: string; name?: string; thinking?: string };
	context?: { tokens: number | null; window: number; percent: number | null };
	/** How many commands its agent runs in the background, when it runs any. */
	background?: number;
	/** When it last changed, in milliseconds since the epoch. */
	updated: number;
}

export interface SessionTask {
	id: string;
	name: string;
	/** Its name with the plan's progress, as restart-command 2/5. */
	label: string;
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

/** A process as macOS lists it: its command, which is castro's title for an agent, and when it started. */
export interface ProcessFacts {
	command: string;
	/** In milliseconds since the epoch. */
	started: number;
}

/**
 * What macOS says of some pids, in one ps, without blocking; a pid that is gone is left out. Undefined when ps did not
 * run or finish, which tells nothing of any pid.
 */
export async function processFacts(pids: readonly number[]): Promise<Map<number, ProcessFacts> | undefined> {
	const facts = new Map<number, ProcessFacts>();
	if (pids.length === 0) return facts;
	const listed = await new Promise<string | undefined>((resolve) =>
		execFile(
			"/bin/ps",
			["-o", "pid=,lstart=,comm=", "-p", pids.join(",")],
			{ env: { ...process.env, LC_ALL: "C" }, timeout: 5000 },
			// ps exits 1 when one of the pids is gone, and lists the rest; an error without an exit code is ps not
			// starting, or its timeout.
			(error, stdout) => resolve(error && typeof error.code !== "number" ? undefined : (stdout ?? "")),
		),
	);
	if (listed === undefined) return undefined;
	for (const line of listed.split("\n")) {
		const match = /^\s*(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/.exec(line);
		if (!match) continue;
		const started = Date.parse(match[2] ?? "");
		if (!Number.isNaN(started)) facts.set(Number(match[1]), { command: (match[3] ?? "").trim(), started });
	}
	return facts;
}

/**
 * Tells live agents from records left behind. Whether a pid exists costs nothing to ask, but whether it is the castro
 * that wrote a record, rather than one that reused its pid, costs a ps, so a record's agent is confirmed once, for
 * every record at a time, in the background, and trusted while its pid exists, since a pid is not reused while its
 * process lives. Until then, a record whose pid exists counts as open.
 */
export class Liveness {
	readonly #confirmed = new Set<string>();
	readonly #dead = new Set<string>();
	readonly #facts: typeof processFacts;
	readonly #exists: (pid: number) => boolean;

	constructor(facts = processFacts, exists = processExists) {
		this.#facts = facts;
		this.#exists = exists;
	}

	isLive(record: OpenSessionRecord): boolean {
		const key = keyOf(record);
		if (this.#dead.has(key)) return false;
		if (this.#exists(record.pid)) return true;
		this.#confirmed.delete(key);
		return false;
	}

	/** Asks about the records not yet confirmed; says which are another program's, or another castro's, pid. */
	async confirm(records: readonly OpenSessionRecord[]): Promise<OpenSessionRecord[]> {
		const asked = records.filter((record) => !this.#confirmed.has(keyOf(record)) && !this.#dead.has(keyOf(record)));
		if (asked.length === 0) return [];
		const facts = await this.#facts(asked.map((record) => record.pid));
		// Asked again next time.
		if (!facts) return [];
		const dead: OpenSessionRecord[] = [];
		for (const record of asked) {
			const fact = facts.get(record.pid);
			// ps gives whole seconds.
			const live = fact?.command === PROCESS_TITLE && fact.started <= record.started + 1000;
			if (live) this.#confirmed.add(keyOf(record));
			else {
				this.#dead.add(keyOf(record));
				dead.push(record);
			}
		}
		return dead;
	}
}

function keyOf(record: OpenSessionRecord): string {
	return `${record.pid}@${record.started}`;
}

const sharedLiveness = new Liveness();

function readOpenSessions(home: string): OpenSessionRecord[] {
	const dir = openSessionsDir(home);
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return [];
	}
	// One being written is read whole or not at all, and one that is unreadable is left to its agent.
	return entries.flatMap((entry) => (/^\d+\.json$/.test(entry) ? (readOpenSession(join(dir, entry)) ?? []) : []));
}

/**
 * The records of every open session, forgetting those whose process is gone; cheap enough to call on every change, as
 * it asks macOS only whether each pid exists. confirmOpenSessions tells the agents from pids reused since.
 */
export function openSessions(home: string = homedir(), liveness: Liveness = sharedLiveness): OpenSessionRecord[] {
	const open: OpenSessionRecord[] = [];
	for (const record of readOpenSessions(home)) {
		if (liveness.isLive(record)) open.push(record);
		else forgetOpenSession(record, home);
	}
	return open;
}

/** Confirms the open sessions' agents not yet confirmed, forgetting the records of pids reused; says if any went. */
export async function confirmOpenSessions(
	home: string = homedir(),
	liveness: Liveness = sharedLiveness,
): Promise<boolean> {
	const dead = await liveness.confirm(openSessions(home, liveness));
	for (const record of dead) forgetOpenSession(record, home);
	return dead.length > 0;
}

/** Removes a record whose agent is gone, unless a new agent with the same pid has replaced it meanwhile. */
function forgetOpenSession(record: OpenSessionRecord, home: string): void {
	const current = readOpenSession(openSessionPaths(record.pid, home).record);
	if (current && current.started !== record.started) return;
	removeOpenSession(record.pid, home);
}
