// Each herdr workspace's last agent (the spec's "Storage"): the one the switch between the editor and the agent last
// left, or that you last sent a message from, recorded in ~/.castro/herdr/last-agents, one file per herdr workspace,
// so the switch, and what the editor sends, go to that agent while it is open. A record goes once herdr no longer has
// its workspace, or its herdr session was deleted.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";

export interface LastAgent {
	/** The herdr server's socket, which names its session. */
	session: string;
	workspace: string;
	pane: string;
	/** When it was recorded, in milliseconds since the epoch. */
	at: number;
}

export function lastAgentsDir(home: string = homedir()): string {
	return join(home, ".castro", "herdr", "last-agents");
}

function recordFile(session: string, workspace: string, home: string): string {
	const id = createHash("sha256").update(`${session}\0${workspace}`).digest("hex").slice(0, 16);
	return join(lastAgentsDir(home), `${id}.json`);
}

export function recordLastAgent(record: LastAgent, home: string = homedir()): void {
	writeFileAtomically(recordFile(record.session, record.workspace, home), `${JSON.stringify(record, null, "\t")}\n`);
}

/** The pane of a herdr workspace's last agent, if one was recorded. */
export function lastAgent(session: string, workspace: string, home: string = homedir()): string | undefined {
	return readRecord(recordFile(session, workspace, home))?.pane;
}

/**
 * Forgets the records of a herdr session's workspaces that are not open, as listed at a time, and those of herdr
 * sessions that were deleted, whose folder, holding their socket, herdr session delete removes.
 */
export function forgetClosedWorkspaces(session: string, open: readonly string[], listedAt: number, home: string): void {
	const dir = lastAgentsDir(home);
	let entries: string[];
	try {
		entries = readdirSync(dir);
	} catch {
		return;
	}
	for (const entry of entries.filter((name) => name.endsWith(".json"))) {
		const file = join(dir, entry);
		const record = readRecord(file);
		if (!record) continue;
		const closed = record.session === session && !open.includes(record.workspace) && record.at < listedAt;
		if (closed || !existsSync(dirname(record.session))) rmSync(file, { force: true });
	}
}

function readRecord(file: string): LastAgent | undefined {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as LastAgent;
	} catch {
		return undefined;
	}
}
