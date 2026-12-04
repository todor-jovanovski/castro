// pi's sessions as castro import brings them over. A session is a JSONL file of entries, in a folder per working
// directory, which pi only appends to once it is written; so a copy taken earlier is a prefix of pi's file until either
// side continues the session.
import { closeSync, openSync, readFileSync, readSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomically } from "../../atomic-write.ts";
import { listVisible } from "./files.ts";

const NEWLINE = 0x0a;

export interface SessionToImport {
	from: string;
	to: string;
	size: number;
	/** Whether Castro has an earlier copy, from an import before pi continued the session. */
	continued: boolean;
}

/**
 * The sessions Castro does not have, and those it has an earlier copy of that pi has continued since. A session
 * continued in Castro, or rewritten by pi, stays as Castro has it.
 */
export function sessionsToImport(from: string, to: string): SessionToImport[] {
	const found: SessionToImport[] = [];
	for (const folder of listVisible(from)) {
		for (const name of listVisible(join(from, folder)).filter((file) => file.endsWith(".jsonl"))) {
			const source = join(from, folder, name);
			const target = join(to, folder, name);
			const size = fileSize(source);
			const castroSize = fileSize(target);
			if (size === undefined) continue;
			if (castroSize === undefined) {
				if (hasWholeEntry(source)) found.push({ from: source, to: target, size, continued: false });
			} else if (castroSize < size && continuedInPi(source, target)) {
				found.push({ from: source, to: target, size, continued: true });
			}
		}
	}
	return found;
}

/**
 * Copies the sessions to import as they are now, each whole or not at all, with pi's modification time, by which pi
 * finds the session to continue in a folder.
 */
export function importSessions(from: string, to: string): void {
	for (const session of sessionsToImport(from, to)) {
		const { atime, mtime } = statSync(session.from);
		writeFileAtomically(session.to, wholeEntries(readFileSync(session.from)));
		utimesSync(session.to, atime, mtime);
	}
}

function continuedInPi(piFile: string, castroFile: string): boolean {
	const castro = readFileSync(castroFile);
	const pi = wholeEntries(readFileSync(piFile));
	return pi.length > castro.length && pi.subarray(0, castro.length).equals(castro);
}

/** The entries pi has finished writing: a copy taken while pi appends one leaves out its unfinished line. */
function wholeEntries(content: Buffer): Buffer {
	return content.subarray(0, content.lastIndexOf(NEWLINE) + 1);
}

/** Whether pi has finished writing at least one entry of the file, read only as far as the first. */
function hasWholeEntry(path: string): boolean {
	const fd = openSync(path, "r");
	try {
		const chunk = Buffer.alloc(64 * 1024);
		for (let position = 0; ; ) {
			const read = readSync(fd, chunk, 0, chunk.length, position);
			if (read === 0) return false;
			if (chunk.subarray(0, read).includes(NEWLINE)) return true;
			position += read;
		}
	} finally {
		closeSync(fd);
	}
}

/** The size of a regular file, or undefined for anything else or nothing. */
function fileSize(path: string): number | undefined {
	try {
		const stats = statSync(path);
		return stats.isFile() ? stats.size : undefined;
	} catch {
		return undefined;
	}
}
