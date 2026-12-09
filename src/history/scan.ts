// Brings the session index up to date with pi's session files (the spec's "Tasks and sessions" and "Session history"):
// each file is read from where the last scan stopped, line by line, so a scan reads only what the files gained and never
// holds a whole file; the first one reads them all. Each line adds to its session's digest and, for a session active in
// the months the history index keeps, its words to the index; a session past them has its words dropped, and one that
// comes back into them is read again from its start. When you set how long session files are kept, it deletes older
// ones first, with their handoffs. It runs off the agent's main thread (src/history/scan-in-background.ts), and imports
// nothing of pi's.
import { createReadStream, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextMacrotask } from "node:timers/promises";
import { folderOnly, workspaceOf } from "../editor/workspace.ts";
import { handoffFile } from "../handoffs/handoff-file.ts";
import { log } from "../log.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { DEFAULT_SETTINGS, type HistorySettings } from "../settings.ts";
import { searchableText, UNSEARCHED_OUTPUT } from "./messages.ts";
import { didSomething, emptyDigest, readEntry, type SessionDigest, timeOf } from "./session-facts.ts";
import { type EntryWords, SessionIndex } from "./session-index.ts";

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
	/** The session files deleted as older than you keep them. */
	deleted: number;
	ms: number;
}

export interface ScanOptions {
	home?: string;
	/** pi's session folder, holding one folder of session files per working folder. */
	sessionsDir: string;
	/** The project folder of a session's working folder; by default its workspace's. */
	projectOf?: (cwd: string) => string;
	/** How many months the history index keeps, and how long session files are kept. */
	history?: HistorySettings;
	/** The session files open in an agent, which are never deleted; by default those of the open sessions' records. */
	openFiles?: () => ReadonlySet<string>;
	now?: number;
}

/** The time so many months before another. */
export function monthsBefore(time: number, months: number): number {
	const date = new Date(time);
	date.setMonth(date.getMonth() - months);
	return date.getTime();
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
 * Whether a long line may matter: a tool's result when it ends a command the session waits on, or when its words are
 * searched, as every tool's are but read's and history's; a prompt while the session has no title, or when its words
 * are searched. Its start says which, since pi writes the message's role first.
 */
function mayMatter(bytes: Buffer, digest: SessionDigest, words: boolean): boolean {
	const head = bytes.subarray(0, HEAD_BYTES).toString("utf8");
	const role = /"role":"(\w+)"/.exec(head)?.[1];
	if (role === "toolResult") {
		const id = /"toolCallId":"([^"]+)"/.exec(head)?.[1];
		if (id !== undefined && id in digest.pending) return true;
		const tool = /"toolName":"([^"]+)"/.exec(head)?.[1];
		return words && (tool === undefined || !UNSEARCHED_OUTPUT.has(tool));
	}
	if (role === "user") return words || digest.prompt === undefined;
	return true;
}

interface LineReader {
	/** Whether a long line is passed over, which its start tells. */
	passOver(head: Buffer): boolean;
	/** A whole line, and where in the file it starts. */
	line(bytes: Buffer, at: number): void;
}

/**
 * Reads a file's whole lines from one byte to another; returns how many bytes they took. A long line passed over is
 * skipped as it streams by, so no line is held whole unless it is read.
 */
async function readLines(file: string, start: number, end: number, reader: LineReader): Promise<number> {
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
				if (kept > LONG_LINE && !checked) {
					checked = true;
					passing = reader.passOver(Buffer.concat(parts, Math.min(kept, HEAD_BYTES)));
					if (passing) {
						parts = [];
						kept = 0;
					}
				}
			}
			if (at === -1) break;
			if (!passing && kept > 0) {
				reader.line(parts.length === 1 ? (parts[0] as Buffer) : Buffer.concat(parts, kept), start + consumed);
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

/** The files of the open sessions, which a scan never deletes. */
function openSessionFiles(home: string): Set<string> {
	return new Set(openSessions(home).flatMap((record) => (record.session.file ? [record.session.file] : [])));
}

/** Brings the index up to date with every session file; a file it cannot read is left for the next scan. */
export async function scanSessions({
	home = homedir(),
	sessionsDir,
	projectOf = (cwd) => projectOfFolder(cwd, home),
	history = DEFAULT_SETTINGS.history,
	openFiles = () => openSessionFiles(home),
	now = Date.now(),
}: ScanOptions): Promise<ScanResult> {
	const started = performance.now();
	const result: ScanResult = { files: 0, read: 0, bytes: 0, deleted: 0, ms: 0 };
	const projects = new Map<string, string>();
	const wordsSince = monthsBefore(now, history.indexMonths);
	const deleteBefore =
		history.deleteSessionsAfterMonths === undefined ? undefined : monthsBefore(now, history.deleteSessionsAfterMonths);
	let open: ReadonlySet<string> | undefined;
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
				if (deleteBefore !== undefined && mtime < deleteBefore && known?.project && known.digest.id) {
					open ??= openFiles();
					if (!open.has(file)) {
						rmSync(file, { force: true });
						rmSync(handoffFile(known.project, known.digest.id), { force: true });
						index.forget(file);
						result.deleted++;
						continue;
					}
				}
				const words = mtime >= wordsSince;
				const unchanged = known !== undefined && known.size === size && known.mtime === mtime;
				if (unchanged && known.words === words) continue;
				if (unchanged && known.words) {
					index.dropWords(file);
					continue;
				}
				// A file that shrank, or changed without growing, was written again, as pi does when it migrates one; a
				// session back in the months the history index keeps is read again for its words.
				const fresh =
					!known || size < known.size || (size === known.size && mtime !== known.mtime) || (words && !known.words);
				const from = fresh ? 0 : known.size;
				const digest = fresh ? emptyDigest() : known.digest;
				const entries: EntryWords[] = [];
				const consumed = await readLines(file, from, size, {
					passOver: (head) => !mayMatter(head, digest, words),
					line: (bytes, at) => {
						let entry: unknown;
						try {
							entry = JSON.parse(bytes.toString("utf8"));
						} catch {
							return;
						}
						readEntry(digest, entry);
						if (!words) return;
						const text = searchableText(entry);
						if (!text) return;
						const { id, timestamp } = entry as { id?: unknown; timestamp?: unknown };
						entries.push({
							...(typeof id === "string" ? { entry: id } : {}),
							offset: at,
							length: bytes.length,
							time: timeOf(timestamp) ?? mtime,
							text,
						});
					},
				});
				result.read++;
				result.bytes += consumed;
				let project = fresh ? undefined : known?.project;
				if (project === undefined && digest.cwd) {
					const cwd = digest.cwd;
					project = projects.get(cwd) ?? projectOf(cwd);
					projects.set(cwd, project);
				}
				index.save(
					{ file, size: from + consumed, mtime, project, digest, something: didSomething(digest), words },
					known?.size,
					{ fresh, entries },
				);
			} catch (error) {
				log("history", `could not index ${file}: ${(error as Error).message}`, home);
			}
		}
	} finally {
		index.close();
	}
	if (result.deleted > 0) {
		log(
			"history",
			`deleted ${result.deleted} session files older than ${history.deleteSessionsAfterMonths} months, with their handoffs`,
			home,
		);
	}
	result.ms = Math.round(performance.now() - started);
	return result;
}
