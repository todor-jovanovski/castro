// Brings the session index up to date with pi's session files (the spec's "Tasks and sessions"): each file is read from
// where the last scan stopped, line by line, so a scan reads only what the files gained and never holds a whole file;
// the first one reads them all. It runs off the agent's main thread (src/history/scan-in-background.ts), and imports
// nothing of pi's.
import { createReadStream, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import { folderOnly, workspaceOf } from "../editor/workspace.ts";
import { log } from "../log.ts";
import { didSomething, emptyDigest, readEntry, type SessionDigest } from "./session-facts.ts";
import { SessionIndex } from "./session-index.ts";

const NEWLINE = 0x0a;
/** Lines longer than this are read only when what they hold may matter, which their start tells. */
const LONG_LINE = 16 * 1024;
/** How much of a line's start tells what it holds. */
const HEAD_BYTES = 600;
/** How many bytes a scan reads between giving the event loop a turn. */
const YIELD_BYTES = 4 * 1024 * 1024;

export interface ScanResult {
	files: number;
	/** The files that gained something since the last scan. */
	read: number;
	bytes: number;
	ms: number;
}

export interface ScanOptions {
	home?: string;
	/** pi's session folder, holding one folder of session files per working folder. */
	sessionsDir: string;
	/** The project folder of a session's working folder; by default its workspace's. */
	projectOf?: (cwd: string) => string;
}

/** The project folder of a working folder, which may be gone: then the folder alone identifies it. */
function projectOfFolder(cwd: string, home: string): string {
	try {
		return workspaceOf(cwd, home).projectDir;
	} catch {
		return folderOnly(cwd, home).projectDir;
	}
}

function sessionFiles(sessionsDir: string): string[] {
	let dirs: string[];
	try {
		dirs = readdirSync(sessionsDir);
	} catch {
		return [];
	}
	const files: string[] = [];
	for (const dir of dirs) {
		let names: string[];
		try {
			names = readdirSync(join(sessionsDir, dir));
		} catch {
			continue;
		}
		for (const name of names) if (name.endsWith(".jsonl")) files.push(join(sessionsDir, dir, name));
	}
	return files;
}

/**
 * Whether a long line may matter to the digest: a tool's result only when it ends a command the session waits on, and
 * a prompt only while the session has no title. Its start says which, since pi writes the message's role first.
 */
function mayMatter(bytes: Buffer, digest: SessionDigest): boolean {
	const head = bytes.subarray(0, HEAD_BYTES).toString("utf8");
	const role = /"role":"(\w+)"/.exec(head)?.[1];
	if (role === "toolResult") {
		const id = /"toolCallId":"([^"]+)"/.exec(head)?.[1];
		return id !== undefined && id in digest.pending;
	}
	if (role === "user") return digest.prompt === undefined;
	return true;
}

function readLine(bytes: Buffer, digest: SessionDigest, checked: boolean): void {
	if (!checked && bytes.length > LONG_LINE && !mayMatter(bytes, digest)) return;
	let entry: unknown;
	try {
		entry = JSON.parse(bytes.toString("utf8"));
	} catch {
		return;
	}
	readEntry(digest, entry);
}

/**
 * Reads a file's whole lines from one byte to another into a digest; returns how many bytes they took. A long line that
 * does not matter is passed over as it streams by, so no line is held whole unless it is read.
 */
async function readLines(file: string, start: number, end: number, digest: SessionDigest): Promise<number> {
	if (start >= end) return 0;
	let consumed = 0;
	/** The line under way: its parts kept so far, how many bytes it has, and whether it is passed over. */
	let parts: Buffer[] = [];
	let kept = 0;
	let length = 0;
	let passing = false;
	let checked = false;
	let sinceYield = 0;
	const stream = createReadStream(file, { start, end: end - 1, highWaterMark: 256 * 1024 });
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		let from = 0;
		while (from < chunk.length) {
			const at = chunk.indexOf(NEWLINE, from);
			const to = at === -1 ? chunk.length : at;
			length += to - from;
			if (!passing) {
				parts.push(chunk.subarray(from, to));
				kept += to - from;
				if (at === -1 && kept > LONG_LINE && !checked) {
					checked = true;
					if (!mayMatter(Buffer.concat(parts, HEAD_BYTES), digest)) {
						passing = true;
						parts = [];
						kept = 0;
					}
				}
			}
			if (at === -1) break;
			if (!passing && kept > 0) {
				readLine(parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts, kept), digest, checked);
			}
			consumed += length + 1;
			parts = [];
			kept = 0;
			length = 0;
			passing = false;
			checked = false;
			from = at + 1;
		}
		sinceYield += chunk.length;
		if (sinceYield >= YIELD_BYTES) {
			sinceYield = 0;
			await nextMacrotask();
		}
	}
	return consumed;
}

/** Brings the index up to date with every session file; a file it cannot read is left for the next scan. */
export async function scanSessions({
	home = homedir(),
	sessionsDir,
	projectOf = (cwd) => projectOfFolder(cwd, home),
}: ScanOptions): Promise<ScanResult> {
	const started = performance.now();
	const result: ScanResult = { files: 0, read: 0, bytes: 0, ms: 0 };
	const projects = new Map<string, string>();
	const index = SessionIndex.open(home);
	try {
		const files = sessionFiles(sessionsDir);
		index.forgetAllBut(new Set(files));
		for (const file of files) {
			result.files++;
			try {
				const { size, mtimeMs } = statSync(file);
				const mtime = Math.floor(mtimeMs);
				const known = index.known(file);
				if (known && known.size === size && known.mtime === mtime) continue;
				// A file that shrank, or changed without growing, was written again, as pi does when it migrates one.
				const fresh = !known || size < known.size || (size === known.size && mtime !== known.mtime);
				const from = fresh ? 0 : known.size;
				const digest = fresh ? emptyDigest() : known.digest;
				const consumed = await readLines(file, from, size, digest);
				result.read++;
				result.bytes += consumed;
				let project = fresh ? undefined : known?.project;
				if (project === undefined && digest.cwd) {
					const cwd = digest.cwd;
					project = projects.get(cwd) ?? projectOf(cwd);
					projects.set(cwd, project);
				}
				index.save(
					{ file, size: from + consumed, mtime, project, digest, something: didSomething(digest) },
					known?.size,
				);
			} catch (error) {
				log("history", `could not index ${file}: ${(error as Error).message}`, home);
			}
		}
	} finally {
		index.close();
	}
	result.ms = Math.round(performance.now() - started);
	return result;
}
